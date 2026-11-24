import {createInterface} from "node:readline";
import {stdin, stdout} from "node:process";
import {closeSync, constants, fchmodSync, fsyncSync, openSync, readSync, statSync, unlinkSync, writeSync} from "node:fs";
import {realpathSync} from "node:fs";
import {readdir, stat} from "node:fs/promises";
import path from "node:path";
import {pathToFileURL} from "node:url";
import * as projects from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/writing-projects-protocol.js";
import * as preview from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/protocol.js";
import {readJson, writeJson} from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/streaming-payload.js";
import {InputSerde, OutputSerde, inputOperation, type Input, type Output} from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/writing-project.js";
import {fileKindPolicyKind} from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/writing-file.js";
import {validateRelativePath} from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/resource-path.js";
import type {DataRows} from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/data.js";
import type {Manuscript} from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/writing-project.js";
import type {SnapshotRef} from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/native-snapshot.js";

interface Identity {readonly packageKey: string; readonly instanceId: string}

class WritingProjectHost {
  #identity: Identity | undefined;
  #closed = false;

  async handle(request: projects.Request, inputRoot: string): Promise<projects.Response> {
    if (this.#closed) throw new Error("writing_host_lifecycle_invalid");
    if (this.#identity === undefined) {
      if (request.body.kind !== "initialize") throw new Error("writing_host_lifecycle_invalid");
      this.#identity = {packageKey: request.packageKey, instanceId: request.instanceId};
      return this.response(request, {kind: "initialized", capability: projects.CAPABILITY_ID, version: projects.CAPABILITY_VERSION});
    }
    if (this.#identity.packageKey !== request.packageKey || this.#identity.instanceId !== request.instanceId) {
      throw new Error("writing_host_identity_mismatch");
    }
    switch (request.body.kind) {
      case "initialize": throw new Error("writing_host_lifecycle_invalid");
      case "shutdown": this.#closed = true; return this.response(request, {kind: "shutdownComplete"});
      case "projects": return this.response(request, await this.projectResponse(request, inputRoot));
      case "previewImport":
        return this.response(request, {kind: "previewImportResult", outcome: await previewImport(request.body.sourcePath, inputRoot)});
    }
  }

  private async projectResponse(request: projects.Request, inputRoot: string): Promise<projects.ResponseBody> {
    if (request.body.kind !== "projects") throw new Error("writing_host_protocol_invalid");
    const body = request.body;
    if (!new Set(["prepareStatus", "finishStatus", "checkRootKind", "listProjects", "getProject", "prepareAgentFileChanges", "prepareFileChange", "planFileChange", "prepareRecoveryClear", "prepareCreation"]).has(body.operation)) {
      // Project decisions are being migrated operation by operation. Returning the
      // authored failure keeps Core from treating an absent implementation as success.
      return {kind: "projectFailure", failure: "inputInvalid", message: `writing_project_operation_not_migrated:${body.operation}`};
    }
    const input = readSnapshot(body.snapshot, inputRoot);
    if (inputOperation(input) !== body.operation) throw new Error("writing_host_protocol_invalid");
    const decision = input.kind === "prepareStatus"
      ? {kind: "statusPrepared" as const, manuscriptId: input.manuscriptId}
      : input.kind === "finishStatus" && input.affectedRows === 0n
        ? {kind: "rejected" as const, reason: "manuscriptNotFound" as const}
        : input.kind === "finishStatus" && input.manuscript !== null
          ? {kind: "project" as const, manuscript: projectFromRows(input.manuscript, input.manuscriptId)}
      : input.kind === "listProjects"
        ? {kind: "projects" as const, items: input.rows.rows.map((row, index) => projectFromRow(row, index))}
      : input.kind === "getProject"
        ? projectDecision(input.rows, input.manuscriptId)
      : input.kind === "prepareAgentFileChanges"
        ? {kind: "agentFileChangesPrepared" as const, policies: input.relativePaths.map(relativePath => ({relativePath, fileKind: fileKindPolicyKind(FILE_KIND_POLICY, relativePath), editable: !relativePath.trim().toLowerCase().endsWith(".bib")}))}
      : input.kind === "prepareFileChange"
        ? fileChangeDecision(input.request)
      : input.kind === "planFileChange"
        ? fileChangePlanDecision(input.request, input.manuscript)
      : input.kind === "prepareRecoveryClear"
        ? recoveryClearDecision(input.manuscriptId, input.relativePath)
      : input.kind === "prepareCreation"
        ? creationDecision(input.manuscriptId, input.draft)
      : input.kind === "checkRootKind" && fileKindPolicyKind(FILE_KIND_POLICY, input.relativePath) === "tex"
        ? {kind: "rootKindAccepted" as const, relativePath: input.relativePath}
        : {kind: "rejected" as const, reason: "invalidPath" as const};
    const output: Output = {input, decision};
    const payload = writeSnapshot(request, output, inputRoot);
    return {kind: "projectResult", payload};
  }

  private response(request: projects.Request, body: projects.ResponseBody): projects.Response {
    return {protocolVersion: request.protocolVersion, pluginId: request.pluginId, packageKey: request.packageKey,
      instanceId: request.instanceId, requestId: request.requestId, body};
  }
}

function projectFromRows(rows: DataRows, manuscriptId: string): Manuscript {
  if (rows.rows.length > 1) throw new Error("writing_host_input_invalid: manuscript has multiple rows");
  const row = rows.rows[0];
  if (row === undefined) throw new Error("writing_host_input_invalid: status readback is missing");
  if (row.length !== 7) throw new Error("writing_host_input_invalid: manuscript row has invalid columns");
  return projectFromRow(row, 0, manuscriptId);
}

function projectFromRow(row: readonly {readonly kind: string; readonly value: unknown}[], index: number, manuscriptId?: string): Manuscript {
  if (row.length !== 7) throw new Error(`writing_host_input_invalid: manuscript row ${index} has invalid columns`);
  const values = row.map((value, column) => {
    if (value.kind !== "text") throw new Error(`writing_host_input_invalid: manuscript row column ${column} requires text`);
    if (typeof value.value !== "string") throw new Error(`writing_host_input_invalid: manuscript row column ${column} requires text`);
    return value.value;
  });
  const [id, projectId, title, rootPath, status, createdAt, updatedAt] = values;
  if (manuscriptId !== undefined && id !== manuscriptId || projectId === undefined || title === undefined || rootPath === undefined || status === undefined || createdAt === undefined || updatedAt === undefined) {
    throw new Error("writing_host_input_invalid: manuscript has another identity");
  }
  return {id, projectId, title, rootPath, status, createdAt, updatedAt};
}

function projectDecision(rows: DataRows, manuscriptId: string): {readonly kind: "project"; readonly manuscript: Manuscript} | {readonly kind: "rejected"; readonly reason: "manuscriptNotFound"} {
  if (rows.rows.length > 1) throw new Error("writing_host_input_invalid: manuscript has multiple rows");
  const row = rows.rows[0];
  return row === undefined ? {kind: "rejected", reason: "manuscriptNotFound"} : {kind: "project", manuscript: projectFromRow(row, 0, manuscriptId)};
}

function fileChangeDecision(request: {readonly kind: "rename"; readonly manuscriptId: string; readonly fromPath: string; readonly toPath: string} | {readonly kind: "delete"; readonly manuscriptId: string; readonly relativePath: string}):
  {readonly kind: "fileChangePrepared"; readonly request: typeof request} | {readonly kind: "rejected"; readonly reason: {readonly managedBibliography: string}} {
  const paths = request.kind === "rename" ? [request.fromPath, request.toPath] : [request.relativePath];
  const managed = paths.find(pathValue => pathValue.trim().toLowerCase().endsWith(".bib"));
  return managed === undefined ? {kind: "fileChangePrepared", request} : {kind: "rejected", reason: {managedBibliography: managed}};
}

function fileChangePlanDecision(request: {readonly kind: "rename"; readonly manuscriptId: string; readonly fromPath: string; readonly toPath: string} | {readonly kind: "delete"; readonly manuscriptId: string; readonly relativePath: string}, rows: DataRows):
  {readonly kind: "fileChange"; readonly plan: {readonly request: typeof request; readonly manuscript: Manuscript; readonly action: object}} | {readonly kind: "rejected"; readonly reason: string} {
  const manuscript = projectDecision(rows, request.manuscriptId.trim());
  if (manuscript.kind === "rejected") return manuscript;
  const project = manuscript.manuscript;
  const prepared = fileChangeDecision(request);
  if (prepared.kind === "rejected") return prepared;
  if (request.kind === "rename") {
    return {kind: "fileChange", plan: {request, manuscript: project, action: {
      kind: "rename", touchDestination: request.toPath.trim().toLowerCase().endsWith(".ranote"), onUnindexed: "fileNotFound",
      rootMetadata: project.rootPath === request.fromPath.trim() ? {kind: "ready", metadata: {title: project.title, rootPath: request.toPath}} : null,
    }}};
  }
  if (project.rootPath === request.relativePath.trim() || request.relativePath.trim() === "references.bib") return {kind: "rejected", reason: "invalidPath"};
  return {kind: "fileChange", plan: {request, manuscript: project, action: {kind: "delete"}}};
}

function recoveryClearDecision(manuscriptId: string, relativePath: string): {readonly kind: "recoveryClearPrepared"; readonly manuscriptId: string; readonly relativePath: string} | {readonly kind: "rejected"; readonly reason: "invalidPath"} {
  try {validateRelativePath(relativePath); return {kind: "recoveryClearPrepared", manuscriptId, relativePath};}
  catch {return {kind: "rejected", reason: "invalidPath"};}
}

function creationDecision(manuscriptId: string, draft: {readonly projectId: string | null; readonly title: string; readonly rootPath: string | null}): object {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(manuscriptId) || /^0{8}-0{4}-0{4}-0{4}-0{12}$/u.test(manuscriptId)) return {kind: "rejected", reason: "invalidManuscript"};
  const title = draft.title.trim(), rootPath = draft.rootPath ?? "main.tex";
  let metadata: object;
  if (title.length === 0 || [...title].length > 180) metadata = {kind: "rejected", reason: "invalidManuscript"};
  else {try {validateRelativePath(rootPath); metadata = {kind: "ready", metadata: {title, rootPath}};} catch {metadata = {kind: "rejected", reason: "invalidPath"};}}
  const initialTemplate = (metadata as {readonly kind: string}).kind === "ready" ? {kind: "tex", content: `\\documentclass{article}\n\\usepackage[utf8]{inputenc}\n\\title{${title.replace(/[{}]/gu, "")}}\n\\begin{document}\n\\maketitle\n\n\\bibliographystyle{plain}\n\\bibliography{references}\n\\end{document}\n`} : null;
  return {kind: "creation", plan: {manuscriptId, scope: {kind: draft.projectId?.trim() ? "existing" : "standalone", projectId: draft.projectId?.trim() || "__standalone_writing__"}, metadata, initialTemplate}};
}

const FILE_KIND_POLICY = {
  formatVersion: 1,
  kinds: {tex: "tex", bib: "bib", png: "image", jpg: "image", jpeg: "image", pdf: "image", eps: "image", svg: "image",
    sty: "style", cls: "style", bst: "style", bbx: "style", cbx: "style"},
  textKinds: ["tex", "bib", "style"], fallbackKind: "other",
} as const;

function snapshotPath(inputRoot: string, relativeHandle: string): string {
  const root = path.resolve(inputRoot), candidate = path.resolve(root, relativeHandle);
  if (candidate !== root && !candidate.startsWith(`${root}${path.sep}`)) throw new Error("writing_host_snapshot_invalid");
  return candidate;
}

function readSnapshot(reference: SnapshotRef, inputRoot: string): Input {
  const file = snapshotPath(inputRoot, reference.relativeHandle);
  let descriptor: number;
  try {descriptor = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));}
  catch (cause) {throw new Error(`writing_host_snapshot_io:${String(cause)}`, {cause});}
  try {
    const metadata = statSync(file, {bigint: true});
    if (!metadata.isFile() || metadata.size !== reference.byteSize) throw new Error("writing_host_snapshot_integrity_mismatch");
    return readJson({read(buffer: Uint8Array): number {return readSync(descriptor, buffer);}}, reference.byteSize, reference.sha256, InputSerde);
  } finally {closeSync(descriptor);}
}

function writeSnapshot(request: projects.Request, value: Output, inputRoot: string): SnapshotRef {
  const file = snapshotPath(inputRoot, projects.resultHandle(request.requestId));
  let descriptor: number;
  try {descriptor = openSync(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);}
  catch (cause) {throw new Error(`writing_host_snapshot_io:${String(cause)}`, {cause});}
  let complete = false;
  try {
    const [, digest] = writeJson({
      write(bytes: Uint8Array): number {return writeSync(descriptor, bytes);},
      flush(): void {fsyncSync(descriptor);},
    }, value, OutputSerde);
    fchmodSync(descriptor, 0o400);
    complete = true;
    return projects.resultReference(request, digest.byteSize, digest.sha256);
  } finally {
    closeSync(descriptor);
    if (!complete) {try {unlinkSync(file);} catch { /* Preserve the original write failure. */ }}
  }
}

async function previewImport(sourcePath: string, inputRoot: string): Promise<preview.PreviewOutcome> {
  const source = sourcePath.trim();
  if (source === "" || source.includes("\u0000")) return {status: "failure", error: {code: "invalid_input", message: "稿件路径无效"}};
  let real: string;
  try {real = realpathSync(source);} catch {return {status: "failure", error: {code: "storage_error", message: "稿件路径无法读取"}};}
  const root = path.resolve(inputRoot), resolved = path.resolve(real);
  if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`) && !path.isAbsolute(source)) {
    return {status: "failure", error: {code: "unsafe_path", message: "稿件路径不在允许范围内"}};
  }
  try {
    const info = await stat(resolved);
    if (info.isFile()) return {status: "success", preview: {fileCount: 1n, byteSize: BigInt(info.size), rootCandidates: [path.basename(resolved)]}};
    if (!info.isDirectory()) return {status: "failure", error: {code: "invalid_input", message: "稿件路径不是文件或目录"}};
    const files: {readonly relativePath: string; readonly size: number}[] = [];
    await collect(resolved, resolved, files);
    const bytes = files.reduce((sum, file) => sum + BigInt(file.size), 0n);
    const candidates = files.map(file => file.relativePath).filter(file => /\.(?:tex|bib|bst|sty|cls)$/iu.test(file)).slice(0, 128);
    return {status: "success", preview: {fileCount: BigInt(files.length), byteSize: bytes, rootCandidates: candidates}};
  } catch {return {status: "failure", error: {code: "storage_error", message: "稿件目录读取失败"}};}
}

async function collect(root: string, current: string, files: {readonly relativePath: string; readonly size: number}[]): Promise<void> {
  if (files.length > 10_000) throw new Error("file_limit");
  for (const entry of (await readdir(current, {withFileTypes: true})).sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name === "." || entry.name === ".." || entry.name.startsWith(".")) continue;
    const full = path.join(current, entry.name), relativePath = path.relative(root, full).split(path.sep).join("/");
    if (entry.isSymbolicLink()) throw new Error("symlink");
    if (entry.isDirectory()) await collect(root, full, files);
    else if (entry.isFile()) files.push({relativePath, size: (await stat(full)).size});
  }
}

export async function run(inputRoot = process.env.RESEARCH_ASSISTANT_PLUGIN_HOST_ROOT ?? process.cwd()): Promise<void> {
  const host = new WritingProjectHost();
  const lines = createInterface({input: stdin, crlfDelay: Infinity});
  for await (const line of lines) {
    if (line.length === 0) throw new Error("writing_host_protocol_invalid");
    const request = projects.decodeRequest(new TextEncoder().encode(line));
    const response = await host.handle(request, inputRoot);
    // The SDK wire encoder already appends the framing newline. Adding a second
    // one creates an empty request on the next readline turn and poisons the
    // host before Core can consume the response.
    stdout.write(new TextDecoder().decode(projects.encodeResponse(response)));
    if (response.body.kind === "shutdownComplete") {lines.close(); break;}
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  run().catch(cause => {console.error(cause instanceof Error ? cause.message : String(cause)); process.exitCode = 2;});
}
