/** The project transfer operations: the import preview, a project imported
 * from a directory or a ZIP archive, a duplicated manuscript, and resource
 * files imported into one. Core's `core.external-files` participant reads the
 * user's paths and copies under the limits and refusals the writing host
 * applied; this module keeps the host's decisions — which root an import
 * takes, how a duplicate is titled, and how bibliography keys are normalized.
 *
 * An import is one write operation: its manuscript row, its file index and
 * its bibliography commit together. Until then the new directory is only the
 * operation's own, so a failed one removes it, as the original did. */

import {randomUUID} from "node:crypto";
import path from "node:path";
import {
  BackendFailure,
  type JsonValue,
  type OperationContext,
  type OperationHandler,
} from "@research-assistant/workbench-backend-sdk/plugin-backend";
import {validateRelativePath} from "@research-assistant/workbench-backend-sdk/resource-path";
import {adopt, adoptWithOriginals} from "./bibliography-adoption.ts";
import {reported, writeOperation} from "./bibliography-operation.ts";
import {publish} from "./bibliography-publication.ts";
import {regenerate} from "./bibliography-recovery.ts";
import type {BibliographyRuntime} from "./bibliography-runtime.ts";
import {type ManuscriptRecord, requireObject, requireOptionalString, requireString, requireStringArray, textParam} from "./rows.ts";
import {STANDALONE_PROJECT_ID, validateTitle} from "./operations-workspace.ts";
import {
  RESOURCE_FILE_LIMIT,
  duplicateTitleDecision,
  normalizeResourcesDecision,
  previewCandidatesDecision,
  resourceSourceDecision,
  rootCandidatesDecision,
  selectRootDecision,
  transferRejected,
} from "./transfer-decisions.ts";
import {MANUSCRIPT_ROOT, fileKindOf, isObject, requireManuscript, sourcePath} from "./workspace-files.ts";
import {WritingError} from "./writing-error.ts";

const EXTERNAL_FILES = "core.external-files";
const WORKSPACE_FILES = "core.workspace-files";
/** The original transfer limits: a project or a resource batch is at most
 * this large. */
const MAX_TRANSFER_BYTES = 512 * 1024 * 1024;
/** The start of a TeX file the original read to find a document class. */
const TEX_HEAD_BYTES = 8 * 1024 * 1024;
/** Files indexed by one statement, so an import of thousands of files stays
 * well inside Core's statement budget. */
const INDEX_BATCH = 200;

/** A file an import brought in, with the size and hash it is indexed with. */
interface ImportedFile {
  readonly relativePath: string;
  byteSize: number;
  sha256: string;
}

/** A resource file brought into a manuscript, not yet indexed. */
interface StagedResource extends ImportedFile {
  /** What an imported `.bib` file held before its keys were normalized. */
  originalBibtex: string | null;
}

/** What a project import and a duplicate report. */
type ImportedProject = {
  readonly manuscript: ManuscriptRecord;
  readonly fileCount: number;
  readonly rootCandidates: readonly string[];
};

/** What a resource import reports. */
type ResourceImport = {
  readonly importedPaths: readonly string[];
  readonly byteSize: number;
};

type SourceObservation =
  | {readonly kind: "file"; readonly byteSize: number; readonly name: string}
  | {readonly kind: "directory"; readonly byteSize: number; readonly files: readonly string[]};

/** The address of a manuscript's `source/` directory. */
function sourceDirectory(manuscriptId: string): Readonly<Record<string, JsonValue>> {
  return {adoptedRoot: MANUSCRIPT_ROOT, scope: manuscriptId, subpath: "source"};
}

/** What Core reported about an external path. */
function observationOf(value: JsonValue): SourceObservation {
  const invalid = (): never => {
    throw new BackendFailure("storage_error", "外部路径检查返回格式无效。");
  };
  if (!isObject(value)) return invalid();
  if (value.kind === "file" && typeof value.byteSize === "number" && typeof value.name === "string") {
    return {kind: "file", byteSize: value.byteSize, name: value.name};
  }
  if (value.kind === "directory" && typeof value.byteSize === "number" && Array.isArray(value.files)) {
    const files: string[] = [];
    for (const file of value.files) {
      if (typeof file !== "string") return invalid();
      files.push(file);
    }
    return {kind: "directory", byteSize: value.byteSize, files};
  }
  return invalid();
}

/** The files an import copied, as Core lists them. */
function importedFiles(value: JsonValue, message: string): ImportedFile[] {
  if (!isObject(value) || !Array.isArray(value.files)) throw new BackendFailure("storage_error", message);
  const files: ImportedFile[] = [];
  for (const file of value.files) {
    if (!isObject(file) || typeof file.relativePath !== "string" || typeof file.byteSize !== "number" || typeof file.sha256 !== "string") {
      throw new BackendFailure("storage_error", message);
    }
    files.push({relativePath: file.relativePath, byteSize: file.byteSize, sha256: file.sha256});
  }
  return files;
}

/** A preview that could not read its source, as the preview always reported
 * it. The path is absolute by the time Core sees it, so a refusal here is
 * about what is at it. */
function previewFailure(cause: unknown): unknown {
  if (!(cause instanceof BackendFailure)) return cause;
  if (cause.code === "invalid_input") return transferRejected("invalid_input", "稿件路径不是文件或目录");
  if (cause.code === "not_found") return transferRejected("storage_error", "稿件路径无法读取");
  return transferRejected("storage_error", "稿件目录读取失败");
}

/** A source an import could not inspect or copy: the path itself, its
 * directory listing, or — for an archive — its checks. */
function sourceFailure(cause: unknown, archive: boolean): unknown {
  if (!(cause instanceof BackendFailure)) return cause;
  const code = cause.code;
  if (archive && (code === "invalid_input" || code === "file_too_large" || code === "unsafe_path")) {
    return transferRejected(code, `ZIP 归档检查失败：${cause.message}`);
  }
  if (code === "invalid_input") return transferRejected("invalid_input", "稿件路径不是文件或目录");
  if (code === "not_found") return transferRejected("storage_error", "稿件路径读取失败：找不到源路径。");
  if (code === "file_too_large") return transferRejected("storage_error", `稿件路径读取失败：${cause.message}`);
  return cause;
}

/** A resource Core refused to bring in, with the original refusal: an
 * unusable path, a symbolic link, or a source that cannot be read. */
function resourceFailure(cause: unknown): unknown {
  if (!(cause instanceof BackendFailure)) return cause;
  if (cause.code === "invalid_input") return new WritingError("InvalidPath").failure();
  if (cause.code === "unsafe_path") return new WritingError("SymlinkNotAllowed").failure();
  if (cause.code === "not_found") return new WritingError("Io", cause).failure();
  return cause;
}

/** The start of a TeX file as text, read as leniently as the original did:
 * discovery only looks for `\documentclass`. A file beyond Core's single read
 * limit is not read, and is then no candidate. */
async function texHead(runtime: BibliographyRuntime, relativePath: string): Promise<string> {
  let value: JsonValue;
  try {
    value = await runtime.context.callParticipant(WORKSPACE_FILES, "readBytes", {...sourceDirectory(runtime.manuscriptId), relativePath: sourcePath(relativePath)});
  } catch (cause) {
    if (cause instanceof BackendFailure && cause.code === "file_too_large") return "";
    throw cause;
  }
  if (!isObject(value) || typeof value.bytesBase64 !== "string") throw new BackendFailure("storage_error", "稿件文件读取返回格式无效。");
  return Buffer.from(value.bytesBase64, "base64").subarray(0, TEX_HEAD_BYTES).toString("utf8");
}

/** Brings an external directory or ZIP archive into the new manuscript's
 * `source/` directory. Core lists it under the original limits and refusals;
 * a file is an archive, checked as one before anything is copied. */
async function copyExternalProject(context: OperationContext, sourcePath: string, manuscriptId: string): Promise<ImportedFile[]> {
  if (sourcePath === "" || sourcePath.includes("\0") || !path.isAbsolute(sourcePath)) {
    throw transferRejected("invalid_input", "稿件路径必须是绝对路径");
  }
  let archive = false;
  let copied: JsonValue;
  try {
    const address = {sourcePath, includeHidden: true};
    const observed = observationOf(await context.callParticipant(EXTERNAL_FILES, "inspectPath", {...address, archives: false}));
    if (observed.kind === "file") {
      archive = true;
      await context.callParticipant(EXTERNAL_FILES, "inspectPath", address);
    }
    copied = await context.callParticipant(EXTERNAL_FILES, "importPathToWorkspace", {...sourceDirectory(manuscriptId), ...address});
  } catch (cause) {
    throw sourceFailure(cause, archive);
  }
  return importedFiles(copied, "工程文件导入返回格式无效。");
}

/** Copies a manuscript's whole `source/` directory into a new one. The
 * original duplicated a project by importing the manuscript's own directory. */
async function copyManuscript(context: OperationContext, sourceId: string, manuscriptId: string): Promise<ImportedFile[]> {
  await context.callParticipant(WORKSPACE_FILES, "copyScope", {
    scope: sourceId, adoptedRoot: MANUSCRIPT_ROOT, subpath: "source",
    targetScope: manuscriptId, targetAdoptedRoot: MANUSCRIPT_ROOT, targetSubpath: "source",
  });
  const listed = await context.callParticipant(WORKSPACE_FILES, "list", {...sourceDirectory(manuscriptId), includeHash: true});
  if (!isObject(listed) || !Array.isArray(listed.entries)) throw new BackendFailure("storage_error", "稿件文件列举返回格式无效。");
  const files: ImportedFile[] = [];
  for (const entry of listed.entries) {
    if (!isObject(entry) || typeof entry.relativePath !== "string" || typeof entry.kind !== "string") {
      throw new BackendFailure("storage_error", "稿件文件列举返回格式无效。");
    }
    if (entry.kind !== "file") continue;
    if (typeof entry.byteSize !== "number" || typeof entry.sha256 !== "string") throw new BackendFailure("storage_error", "稿件文件列举返回格式无效。");
    files.push({relativePath: entry.relativePath, byteSize: entry.byteSize, sha256: entry.sha256});
  }
  return files;
}

/** Indexes an import's files, in batches, and marks the manuscript touched. */
async function indexImported(context: OperationContext, manuscriptId: string, files: readonly ImportedFile[]): Promise<void> {
  for (let start = 0; start < files.length; start += INDEX_BATCH) {
    const batch = files.slice(start, start + INDEX_BATCH).map(file => ({
      relativePath: file.relativePath, kind: fileKindOf(file.relativePath), byteSize: file.byteSize, sha256: file.sha256,
    }));
    await context.write("project-file-index-many", [textParam(manuscriptId), textParam(JSON.stringify(batch))]);
  }
  await context.write("project-touch", [textParam(manuscriptId)]);
}

/** Rewrites imported `.bib` and `.tex` files whose citation keys were invalid
 * or taken, as the original normalized a project on import. Returns what each
 * `.bib` file held before, and updates the size and hash of what it rewrote. */
async function normalizeProject(runtime: BibliographyRuntime, files: readonly ImportedFile[]): Promise<readonly (readonly [string, string])[]> {
  const sources: (readonly [string, string])[] = [];
  for (const file of files) {
    if (fileKindOf(file.relativePath) === "bib") sources.push([file.relativePath, (await runtime.files.read(file.relativePath)).content]);
  }
  if (sources.length === 0) return sources;
  const plan = normalizeResourcesDecision(sources, []);
  if (Object.keys(plan.mapping).length === 0) return sources;
  const rewritten = new Map<string, string>(plan.files);
  for (const file of files) {
    if (fileKindOf(file.relativePath) !== "tex") continue;
    const source = (await runtime.files.read(file.relativePath)).content;
    const next = resourceSourceDecision(source, plan.mapping, false);
    if (next !== source) rewritten.set(file.relativePath, next);
  }
  for (const file of files) {
    const next = rewritten.get(file.relativePath);
    if (next === undefined) continue;
    file.sha256 = await runtime.files.save(file.relativePath, next, null);
    file.byteSize = Buffer.byteLength(next, "utf8");
  }
  return sources;
}

/** Finishes an imported project inside its operation: finds its root,
 * normalizes its bibliography keys, indexes its files and joins the managed
 * bibliography. */
async function settleImport(runtime: BibliographyRuntime, title: string, files: ImportedFile[], requestedRoot: string | null): Promise<ImportedProject> {
  const heads = new Map<string, string>();
  for (const file of files) {
    if (file.relativePath.toLowerCase().endsWith(".tex")) heads.set(file.relativePath, await texHead(runtime, file.relativePath));
  }
  const candidates = rootCandidatesDecision([...heads.keys()], relative => heads.get(relative) ?? "");
  const originals = await normalizeProject(runtime, files);
  const root = selectRootDecision(candidates, requestedRoot);
  await indexImported(runtime.context, runtime.manuscriptId, files);
  await runtime.context.write("project-update", [textParam(runtime.manuscriptId), textParam(title), textParam(root)]);
  await adoptWithOriginals(runtime, originals);
  await regenerate(runtime, false);
  return {manuscript: await requireManuscript(runtime.context, runtime.manuscriptId), fileCount: files.length, rootCandidates: candidates};
}

/** Creates the manuscript record and brings the project in; whatever fails,
 * the record rolls back with the operation and the new directory goes. */
async function importProject(
  context: OperationContext,
  title: string,
  source: string | {readonly scope: string},
  requestedRoot: string | null,
): Promise<ImportedProject> {
  const manuscriptId = randomUUID();
  await context.callParticipant("core.projects", "ensure", {id: STANDALONE_PROJECT_ID, title: "论文写作", summary: ""});
  await context.write("project-insert", [textParam(manuscriptId), textParam(STANDALONE_PROJECT_ID), textParam(title), textParam("main.tex")]);
  try {
    const files = typeof source === "string"
      ? await copyExternalProject(context, source, manuscriptId)
      : await copyManuscript(context, source.scope, manuscriptId);
    return await writeOperation(context, manuscriptId, runtime => settleImport(runtime, title, files, requestedRoot), {journaled: false});
  } catch (cause) {
    await context.callParticipant(WORKSPACE_FILES, "remove", {adoptedRoot: MANUSCRIPT_ROOT, scope: manuscriptId, relativePath: ""}).catch(() => undefined);
    throw reported(cause);
  }
}

/** Brings resource files into a manuscript's directory. Each one is logged as
 * created, so a failure removes it again; an imported `.bib` file keeps the
 * text it arrived with. */
async function copyResources(runtime: BibliographyRuntime, destination: string, sources: readonly string[]): Promise<StagedResource[]> {
  let copied: JsonValue;
  try {
    copied = await runtime.context.callParticipant(EXTERNAL_FILES, "importFilesToWorkspace", {
      ...sourceDirectory(runtime.manuscriptId), destinationDirectory: destination, sourcePaths: [...sources],
      maxFileBytes: MAX_TRANSFER_BYTES, maxTotalBytes: MAX_TRANSFER_BYTES,
    });
  } catch (cause) {
    throw resourceFailure(cause);
  }
  const staged: StagedResource[] = importedFiles(copied, "资源文件导入返回格式无效。").map(file => ({...file, originalBibtex: null}));
  for (const file of staged) {
    await runtime.files.recordCreated(sourcePath(file.relativePath), file.sha256);
    if (fileKindOf(file.relativePath) === "bib") file.originalBibtex = (await runtime.files.read(file.relativePath)).content;
  }
  return staged;
}

/** Gives imported `.bib` files keys the manuscript does not use yet. The
 * manuscript's bibliography is brought up to date first, so its keys are
 * known; an existing document that cites a key which has to change refuses
 * the batch, as only a project import migrates documents. */
async function normalizeResources(runtime: BibliographyRuntime, staged: readonly StagedResource[]): Promise<void> {
  const sources: (readonly [string, string])[] = [];
  for (const file of staged) if (file.originalBibtex !== null) sources.push([file.relativePath, file.originalBibtex]);
  if (sources.length === 0) return;
  await adopt(runtime);
  await publish(runtime);
  const manuscriptId = runtime.manuscriptId;
  const occupied = [
    ...await runtime.strings("project-bibliography-adoption-occupied", [textParam(manuscriptId)]),
    ...await runtime.strings("project-bibliography-adoption-bound-keys", [textParam(manuscriptId)]),
  ];
  const plan = normalizeResourcesDecision(sources, occupied);
  if (Object.keys(plan.documentMapping).length !== 0) {
    for (const file of await runtime.fileList()) {
      if (file.kind === "tex") resourceSourceDecision((await runtime.files.read(file.relativePath)).content, plan.documentMapping, true);
    }
  }
  for (const file of staged) {
    const normalized = plan.files.find(([relativePath]) => relativePath === file.relativePath);
    let next: string | null = null;
    if (normalized !== undefined) next = normalized[1];
    else if (fileKindOf(file.relativePath) === "tex" && Object.keys(plan.mapping).length !== 0) {
      const source = (await runtime.files.read(file.relativePath)).content;
      const rewritten = resourceSourceDecision(source, plan.mapping, false);
      if (rewritten !== source) next = rewritten;
    }
    if (next === null) continue;
    file.sha256 = await runtime.files.save(file.relativePath, next, file.sha256);
    file.byteSize = Buffer.byteLength(next, "utf8");
  }
}

/** Imports resource files: copies, normalizes, indexes, and — when a `.bib`
 * file came in — has the imported entries adopted and the bibliography
 * regenerated. */
async function importResources(runtime: BibliographyRuntime, destination: string, sources: readonly string[]): Promise<ResourceImport> {
  const staged = await copyResources(runtime, destination, sources);
  await normalizeResources(runtime, staged);
  await indexImported(runtime.context, runtime.manuscriptId, staged);
  const originals: (readonly [string, string])[] = [];
  for (const file of staged) if (file.originalBibtex !== null) originals.push([file.relativePath, file.originalBibtex]);
  if (originals.length !== 0) {
    await adoptWithOriginals(runtime, originals);
    await publish(runtime);
    await regenerate(runtime, false);
  }
  return {importedPaths: staged.map(file => file.relativePath), byteSize: staged.reduce((total, file) => total + file.byteSize, 0)};
}

export function createWritingTransferHandlers(): Readonly<Record<string, OperationHandler>> {
  return {
    async preview_runtime_writing_project_import(context) {
      const record = requireObject(context.payload, "工程导入预览请求无效。");
      const sourcePath = requireString(record, "sourcePath", "稿件路径无效").trim();
      if (sourcePath === "" || sourcePath.includes("\0")) throw transferRejected("invalid_input", "稿件路径无效");
      if (!path.isAbsolute(sourcePath)) throw transferRejected("unsafe_path", "稿件路径不在允许范围内");
      let observed: SourceObservation;
      try {
        observed = observationOf(await context.callParticipant(EXTERNAL_FILES, "inspectPath", {sourcePath, archives: false}));
      } catch (cause) {
        throw previewFailure(cause);
      }
      if (observed.kind === "file") return {fileCount: 1, byteSize: observed.byteSize, rootCandidates: [observed.name]};
      return {fileCount: observed.files.length, byteSize: observed.byteSize, rootCandidates: previewCandidatesDecision(observed.files)};
    },

    async import_runtime_manuscript_project(context) {
      const record = requireObject(context.payload, "工程导入请求无效。");
      const title = validateTitle(requireString(record, "title", "稿件信息无效"));
      const sourcePath = requireString(record, "sourcePath", "稿件路径无效").trim();
      const requested = requireOptionalString(record, "rootPath", "稿件根文件路径无效");
      return await importProject(context, title, sourcePath, requested === null || requested.trim() === "" ? null : requested);
    },

    async duplicate_runtime_manuscript(context) {
      const record = requireObject(context.payload, "复制稿件请求无效。");
      const source = await requireManuscript(context, requireString(record, "manuscriptId", "稿件标识无效").trim());
      // A duplicate reports its manuscript, as it always did.
      return (await importProject(context, duplicateTitleDecision(source.title), {scope: source.id}, source.rootPath)).manuscript;
    },

    async import_runtime_manuscript_resources(context) {
      const record = requireObject(context.payload, "资源导入请求无效。");
      const sources = requireStringArray(record, "sourcePaths", "资源导入请求无效。");
      if (sources.length === 0 || sources.length > RESOURCE_FILE_LIMIT) throw new WritingError("FileTooLarge").failure();
      const destination = requireString(record, "destinationDirectory", "稿件路径无效").trim();
      try {
        validateRelativePath(destination);
      } catch {
        throw new WritingError("InvalidPath").failure();
      }
      const manuscriptId = requireString(record, "manuscriptId", "稿件标识无效").trim();
      await requireManuscript(context, manuscriptId);
      return await writeOperation(context, manuscriptId, runtime => importResources(runtime, destination, sources));
    },
  };
}
