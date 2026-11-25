import {createInterface} from "node:readline";
import {createHash} from "node:crypto";
import {inflateRawSync} from "node:zlib";
import {isDeepStrictEqual} from "node:util";
import {stdin, stdout} from "node:process";
import {closeSync, constants, fchmodSync, fsyncSync, lstatSync, openSync, readFileSync, readdirSync, readSync, statSync, unlinkSync, writeSync} from "node:fs";
import {realpathSync} from "node:fs";
import {readdir, stat} from "node:fs/promises";
import path from "node:path";
import {pathToFileURL} from "node:url";
import * as projects from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/writing-projects-protocol.js";
import * as preview from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/protocol.js";
import {readJson, writeJson} from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/streaming-payload.js";
import {InputSerde, OutputSerde, inputOperation, type Input, type Output} from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/writing-project.js";
import {fileKindPolicyKind} from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/writing-file.js";
import type {FileSavePreparation, WritingNotePreparation} from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/writing-file.js";
import {validateRelativePath} from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/resource-path.js";
import type {DataRows, DataValue} from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/data.js";
import {NoteDocumentSerde, type NoteDocumentAnalysis} from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/note-document.js";
import type {DirectoryInput, DirectoryDecision, DirectoryPlan, DirectoryRequest, DirectoryStage, DirectoryPathChange} from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/writing-directory.js";
import type {Input as TransferInput, SourceInspection} from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/writing-transfer.js";
import {DocumentCheckpointSerde, type CheckpointInput, type CheckpointRecord, type CheckpointWrite, type DocumentCheckpoint} from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/writing-checkpoint.js";
import type {CatalogInput, PreparationScope, ItemEffect} from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/writing-catalog.js";
import type {ContextInput} from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/writing-context.js";
import type {ContextText} from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/agent-shapes.js";
import type {QueryInput, QueryPlan} from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/writing-catalog-query.js";
import type {PageCatalogQuery} from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/note-catalog-query.js";
import type {Input as CompileInput} from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/writing-compile/decisions.js";
import {MAX_BYTES as NOTE_ASSET_MAX_BYTES, type ImportInput} from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/writing-note-asset.js";
import type {PublicationInput, ProjectBibliographyEntry} from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/writing-bibliography.js";
import {bibliographyProofDecision} from "./publication-proof.mts";
import type {Input as MutationInput} from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/writing-bibliography/mutation.js";
import type {AdoptionInput} from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/writing-bibliography/adoption.js";
import type {Input as RekeyInput} from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/writing-bibliography/rekey.js";
import type {EntryInput} from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/writing-bibliography.js";
import {exportLiterature, parseBibtex, type LiteratureDraft} from "../../.dependencies/sdk/web/core/lib/index.js";
import type {JsonValue} from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/json-wire.js";
import type {Manuscript, ManuscriptFile, WritingSession, RecoveryDraft, WritingSessionDraft, RecoveryDraftInput, UpdateManuscriptRequest, Decision, CreationPlan, MetadataDecision, SaveFileRequest, Rejection, CitationBinding, BibliographyStatus, CitationMetadataKind} from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/writing-project.js";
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
      : input.kind === "verifyCreation"
        ? verifyCreationDecision(input.plan, input.projectExists)
      : input.kind === "prepareUpdate"
        ? updateDecision(input.request, input.manuscript)
      : input.kind === "prepareDeletion"
        ? deletionDecision(input.manuscriptId, input.manuscript)
      : input.kind === "verifyDeletion"
        ? verifyDeletionDecision(input.manuscriptId, input.activeCompile)
      : input.kind === "listFiles"
        ? filesDecision(input.manuscriptId, input.manuscript, input.files)
      : input.kind === "getSession"
        ? sessionDecision(input.manuscriptId, input.manuscript, input.session)
      : input.kind === "prepareSession"
        ? sessionPreparationDecision(input.draft)
      : input.kind === "listRecoveryDrafts"
        ? recoveryDraftsDecision(input.manuscriptId, input.manuscript, input.drafts)
      : input.kind === "prepareRecoveryDraft"
        ? recoveryDraftPreparationDecision(input.draft, input.manuscript)
      : input.kind === "projectRecoveryDraft"
        ? recoveryDraftDecision(input.manuscriptId, input.relativePath, input.rows)
      : input.kind === "prepareFileRecovery"
        ? fileRecoveryDecision(input.manuscriptId, input.pending)
      : input.kind === "prepareFileSave"
        ? fileSavePreparationDecision(input.request, input.noteTitle)
      : input.kind === "finishFileSave"
        ? fileSaveDecision(input.preparation, input.manuscript, input.noteAnalysis)
      : input.kind === "directory"
        ? directoryDecision(input.input)
      : input.kind === "hostFiles"
        ? hostFilesDecision(input.manuscriptId, input.rows)
      : input.kind === "citationMetadata"
        ? citationMetadataDecision(input.metadataKind, input.manuscriptId, input.manuscript, input.data)
      : input.kind === "transfer"
        ? transferDecision(input.input)
      : input.kind === "checkpoint"
        ? checkpointDecision(input.input)
      : input.kind === "catalogPreparation"
        ? catalogDecision(input.input)
      : input.kind === "context"
        ? contextDecision(input.input)
      : input.kind === "catalogQuery"
        ? catalogQueryDecision(input.input)
      : input.kind === "compile"
        ? compileDecision(input.input)
      : input.kind === "noteAsset"
        ? noteAssetDecision(input.input)
      : input.kind === "bibliographyPublication"
        ? publicationDecision(input.input)
      : input.kind === "bibliographyMutation"
        ? mutationDecision(input.input)
      : input.kind === "bibliographyAdoption"
        ? adoptionDecision(input.input)
      : input.kind === "bibliographyRekey"
        ? rekeyDecision(input.input)
      : input.kind === "bibliographyEntries"
        ? entriesDecision(input.input)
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

function readProject(rows: DataRows, manuscriptId: string): Manuscript | undefined {
  if (rows.rows.length > 1) throw new Error("writing_host_input_invalid: manuscript has multiple rows");
  const row = rows.rows[0];
  if (row === undefined) return undefined;
  const manuscript = projectFromRow(row, 0, manuscriptId);
  return manuscript;
}

function readExists(rows: DataRows, group: string): boolean {
  if (rows.rows.length !== 1 || rows.rows[0]?.length !== 1) throw new Error(`writing_host_input_invalid: ${group} snapshot shape`);
  const value = rows.rows[0]?.[0];
  if (value?.kind !== "integer" || typeof value.value !== "bigint") throw new Error(`writing_host_input_invalid: ${group} requires integer`);
  return value.value !== 0n;
}

function rowText(row: readonly DataValue[], column: number, group: string, index: number): string {
  const value = row[column];
  if (value?.kind !== "text") throw new Error(`writing_host_input_invalid: ${group} row ${index} column ${column} requires text`);
  return value.value;
}

function rowOptionalText(row: readonly DataValue[], column: number, group: string, index: number): string | null {
  const value = row[column];
  if (value?.kind === "null") return null;
  if (value?.kind !== "text") throw new Error(`writing_host_input_invalid: ${group} row ${index} column ${column} requires text or null`);
  return value.value;
}

function rowInteger(row: readonly DataValue[], column: number, group: string, index: number): bigint {
  const value = row[column];
  if (value?.kind !== "integer") throw new Error(`writing_host_input_invalid: ${group} row ${index} column ${column} requires integer`);
  return value.value;
}

function rowsFiles(rows: DataRows, manuscriptId: string): readonly ManuscriptFile[] {
  return rows.rows.map((row, index) => {
    if (row.length !== 6) throw new Error(`writing_host_input_invalid: file row ${index} has invalid columns`);
    const id = rowText(row, 0, "file", index);
    if (id !== manuscriptId) throw new Error("writing_host_input_invalid: file has another manuscript identity");
    return {manuscriptId: id, relativePath: rowText(row, 1, "file", index), kind: rowText(row, 2, "file", index), sizeBytes: rowInteger(row, 3, "file", index), sha256: rowText(row, 4, "file", index), modifiedAt: rowText(row, 5, "file", index)};
  });
}

function rowsSession(rows: DataRows, manuscriptId: string): WritingSession | null {
  if (rows.rows.length > 1) throw new Error("writing_host_input_invalid: session has multiple rows");
  const row = rows.rows[0];
  if (row === undefined) return null;
  if (row.length !== 6) throw new Error("writing_host_input_invalid: session row has invalid columns");
  const id = rowText(row, 0, "session", 0);
  if (id !== manuscriptId) throw new Error("writing_host_input_invalid: session has another manuscript identity");
  try {
    return {manuscriptId: id, openPaths: JSON.parse(rowText(row, 1, "session", 0)), activePath: rowOptionalText(row, 2, "session", 0), cursorState: JSON.parse(rowText(row, 3, "session", 0)), layoutState: JSON.parse(rowText(row, 4, "session", 0)), updatedAt: rowText(row, 5, "session", 0)};
  } catch (cause) { throw new Error(`writing_host_input_invalid: session JSON: ${String(cause)}`, {cause}); }
}

function rowsRecoveryDrafts(rows: DataRows, manuscriptId: string): readonly RecoveryDraft[] {
  return rows.rows.map((row, index) => {
    if (row.length !== 5) throw new Error(`writing_host_input_invalid: draft row ${index} has invalid columns`);
    const id = rowText(row, 0, "draft", index);
    if (id !== manuscriptId) throw new Error("writing_host_input_invalid: draft has another manuscript identity");
    return {manuscriptId: id, relativePath: rowText(row, 1, "draft", index), baseSha256: rowText(row, 2, "draft", index), content: rowText(row, 3, "draft", index), updatedAt: rowText(row, 4, "draft", index)};
  });
}

function metadataDecision(titleInput: string, rootPath: string): MetadataDecision {
  const title = titleInput.trim();
  if (title.length === 0 || [...title].length > 180) return {kind: "rejected", reason: "invalidManuscript"};
  try {validateRelativePath(rootPath); return {kind: "ready", metadata: {title, rootPath}};}
  catch {return {kind: "rejected", reason: "invalidPath"};}
}

function verifyCreationDecision(plan: CreationPlan, projectExists: DataRows): Decision {
  if (plan.scope.kind === "existing" && !readExists(projectExists, "project existence")) return {kind: "rejected", reason: "projectNotFound"};
  if (plan.scope.kind === "standalone" && (plan.scope.projectId !== "__standalone_writing__" || projectExists.rows.length !== 0)) throw new Error("writing_host_input_invalid: project scope snapshot mismatch");
  return {kind: "creation", plan};
}

function updateDecision(request: UpdateManuscriptRequest, rows: DataRows): Decision {
  const current = readProject(rows, request.manuscriptId.trim());
  if (current === undefined) return {kind: "rejected", reason: "manuscriptNotFound"};
  return {kind: "metadata", manuscriptId: current.id, decision: metadataDecision(request.title ?? current.title, request.rootPath ?? current.rootPath)};
}

function deletionDecision(manuscriptId: string, rows: DataRows): Decision {
  const current = readProject(rows, manuscriptId);
  if (current === undefined) return {kind: "rejected", reason: "manuscriptNotFound"};
  return current.status === "archived" ? {kind: "deletionNeedsCompileCheck", manuscriptId} : {kind: "rejected", reason: "manuscriptMustBeArchived"};
}

function verifyDeletionDecision(manuscriptId: string, activeCompile: DataRows): Decision {
  return readExists(activeCompile, "active compile") ? {kind: "rejected", reason: "compileAlreadyRunning"} : {kind: "deletion", manuscriptId};
}

function filesDecision(manuscriptId: string, manuscriptRows: DataRows, files: DataRows | null): Decision {
  if (readProject(manuscriptRows, manuscriptId) === undefined) return {kind: "rejected", reason: "manuscriptNotFound"};
  if (files === null) throw new Error("writing_host_input_invalid: files snapshot missing");
  return {kind: "files", files: rowsFiles(files, manuscriptId)};
}

function sessionDecision(manuscriptId: string, manuscriptRows: DataRows, session: DataRows | null): Decision {
  if (readProject(manuscriptRows, manuscriptId) === undefined) return {kind: "rejected", reason: "manuscriptNotFound"};
  if (session === null) throw new Error("writing_host_input_invalid: session snapshot missing");
  return {kind: "session", session: rowsSession(session, manuscriptId)};
}

function sessionPreparationDecision(draft: WritingSessionDraft): Decision {
  try {for (const pathValue of draft.openPaths) validateRelativePath(pathValue); if (draft.activePath !== null) validateRelativePath(draft.activePath); return {kind: "sessionPrepared", draft};}
  catch {return {kind: "rejected", reason: "invalidPath"};}
}

function recoveryDraftsDecision(manuscriptId: string, manuscriptRows: DataRows, drafts: DataRows | null): Decision {
  if (readProject(manuscriptRows, manuscriptId) === undefined) return {kind: "rejected", reason: "manuscriptNotFound"};
  if (drafts === null) throw new Error("writing_host_input_invalid: drafts snapshot missing");
  return {kind: "recoveryDrafts", drafts: rowsRecoveryDrafts(drafts, manuscriptId)};
}

function recoveryDraftPreparationDecision(draft: RecoveryDraftInput, manuscriptRows: DataRows): Decision {
  if (readProject(manuscriptRows, draft.manuscriptId.trim()) === undefined) return {kind: "rejected", reason: "manuscriptNotFound"};
  try {validateRelativePath(draft.relativePath); if (draft.baseSha256.length !== 64 || Buffer.byteLength(draft.content, "utf8") > 8 * 1024 * 1024) return {kind: "rejected", reason: "invalidManuscript"};}
  catch {return {kind: "rejected", reason: "invalidPath"};}
  return {kind: "recoveryDraftPrepared", draft, retention: {perManuscript: 20n, total: 200n}};
}

function recoveryDraftDecision(manuscriptId: string, relativePath: string, rows: DataRows): Decision {
  const drafts = rowsRecoveryDrafts(rows, manuscriptId);
  if (drafts.length === 0) throw new Error("writing_host_input_invalid: saved draft missing");
  if (drafts.length !== 1) throw new Error("writing_host_input_invalid: saved draft has multiple rows");
  const draft = drafts[0]!;
  if (draft.relativePath !== relativePath) throw new Error("writing_host_input_invalid: saved draft path mismatch");
  return {kind: "recoveryDraft", draft};
}

function fileRecoveryDecision(manuscriptId: string, pending: DataRows): Decision {
  if (pending.rows.length > 1) throw new Error("writing_host_input_invalid: citation key writes has multiple rows");
  const row = pending.rows[0];
  if (row === undefined) return {kind: "fileRecovery", manuscriptId, recovery: null};
  if (row.length !== 1) throw new Error("writing_host_input_invalid: citation key writes row has invalid columns");
  const payload = rowText(row, 0, "citation key writes", 0);
  try {return {kind: "fileRecovery", manuscriptId, recovery: {writes: JSON.parse(payload), fileKind: "tex"}};}
  catch (cause) {throw new Error(`writing_host_input_invalid: citation key writes JSON: ${String(cause)}`, {cause});}
}

function prepareWritingNote(content: string): WritingNotePreparation {
  try {
    const value = JSON.parse(content) as {readonly schemaVersion?: unknown; readonly noteId?: unknown; readonly blocks?: unknown};
    if (value.schemaVersion !== 1) return {kind: "invalid", cause: "writing_note_version_invalid：不支持的写作笔记版本。"};
    if (typeof value.noteId !== "string" || value.noteId.length === 0 || [...value.noteId].length > 128) return {kind: "invalid", cause: "writing_note_identity_invalid：写作笔记标识为空或过长。"};
    if (!Array.isArray(value.blocks)) return {kind: "invalid", cause: "writing_note_blocks_invalid：写作笔记块结构无效。"};
    const document = NoteDocumentSerde.decode(new TextEncoder().encode(JSON.stringify({schemaVersion: 1, pageId: "projection", title: null, blocks: value.blocks})));
    return {kind: "document", note: {noteId: value.noteId, document}};
  } catch (cause) {
    return {kind: "invalid", cause: `writing_note_json_invalid：${String(cause)}；原始文件已保留。`};
  }
}

function fileSavePreparationDecision(request: SaveFileRequest, noteTitle: string): Decision {
  const relativePath = request.relativePath.trim();
  if (relativePath.toLowerCase().endsWith(".bib")) return {kind: "rejected", reason: {managedBibliography: relativePath}};
  const note: WritingNotePreparation = relativePath.toLowerCase().endsWith(".ranote")
    ? noteTitle.length === 0 ? {kind: "invalid" as const, cause: "writing_note_title_invalid：写作笔记文件名为空。"} : prepareWritingNote(request.content)
    : {kind: "ignored" as const};
  return {kind: "fileSavePrepared", preparation: {request, fileKind: fileKindPolicyKind(FILE_KIND_POLICY, relativePath), note}};
}

function fileSaveDecision(preparation: FileSavePreparation, manuscriptRows: DataRows, analysis: NoteDocumentAnalysis | null): Decision {
  if (readProject(manuscriptRows, preparation.request.manuscriptId.trim()) === undefined) return {kind: "rejected", reason: "manuscriptNotFound"};
  let catalog: {readonly kind: "ignored"} | {readonly kind: "invalid"; readonly cause: string} | {readonly kind: "ready"; readonly noteId: string; readonly text: string; readonly foldedText: string};
  if (preparation.note.kind === "ignored" && analysis === null) catalog = {kind: "ignored"};
  else if (preparation.note.kind === "invalid" && analysis === null) catalog = {kind: "invalid", cause: preparation.note.cause ?? "writing_note_blocks_invalid：写作笔记无效。"};
  else if (preparation.note.kind === "document" && preparation.note.note !== undefined && analysis !== null && isDeepStrictEqual(preparation.note.note.document, analysis.document)) {
    catalog = analysis.result.kind === "ready" ? {kind: "ready", noteId: preparation.note.note.noteId, text: analysis.result.text, foldedText: analysis.result.foldedText} : {kind: "invalid", cause: `writing_note_blocks_invalid：${analysis.result.cause}`};
  } else throw new Error("writing_host_input_invalid: Core note analysis does not match the prepared document");
  return {kind: "fileSave", plan: {preparation, catalog, duplicateIdentityCause: "writing_note_identity_duplicate：同一写作项目中存在重复的笔记标识，请核对文件。"}};
}

function directoryReady<T>(value: T): DirectoryStage<T> { return {state: "ready", value}; }
function directoryUnavailable<T>(): DirectoryStage<T> { return {state: "unavailable"}; }
function directoryRejected<T>(reason: Rejection): DirectoryStage<T> {
  return {state: "rejected", reason: {kind: "domain", reason}};
}
function pathWithin(pathValue: string, directory: string): boolean { return pathValue === directory || pathValue.startsWith(`${directory}/`); }
function relocatePath(pathValue: string, fromPath: string, toPath: string): string {
  if (pathValue === fromPath) return toPath;
  return pathValue.startsWith(`${fromPath}/`) ? `${toPath}/${pathValue.slice(fromPath.length + 1)}` : pathValue;
}
function directoryPathChanges(request: DirectoryRequest, paths: readonly string[], drafts: boolean): readonly DirectoryPathChange[] {
  return paths.filter(pathValue => pathWithin(pathValue, request.kind === "rename" ? request.fromPath : request.relativePath)).map(pathValue => {
    if (request.kind === "rename") return {path: pathValue, target: relocatePath(pathValue, request.fromPath, request.toPath), rejection: null};
    return {path: pathValue, target: null, rejection: drafts ? (() => {try {validateRelativePath(pathValue); return null;} catch {return "invalidPath" as const;}})() : null};
  });
}
function directorySession(request: DirectoryRequest, rows: DataRows | null): DirectoryStage<WritingSessionDraft | null> {
  if (rows === null) return directoryUnavailable();
  const current = rowsSession(rows, request.manuscriptId.trim());
  if (current === null) return directoryReady(null);
  let draft = {manuscriptId: request.manuscriptId.trim(), openPaths: [...current.openPaths] as string[], activePath: current.activePath, cursorState: current.cursorState, layoutState: current.layoutState} as {manuscriptId: string; openPaths: string[]; activePath: string | null; cursorState: unknown; layoutState: unknown};
  if (request.kind === "rename") {
    draft.openPaths = draft.openPaths.map(pathValue => relocatePath(pathValue, request.fromPath, request.toPath));
    draft.activePath = draft.activePath === null ? null : relocatePath(draft.activePath, request.fromPath, request.toPath);
    draft.cursorState = relocateJsonKeys(draft.cursorState, request.fromPath, request.toPath);
  } else {
    draft.openPaths = draft.openPaths.filter(pathValue => !pathWithin(pathValue, request.relativePath));
    if (draft.activePath !== null && pathWithin(draft.activePath, request.relativePath)) draft.activePath = null;
    draft.cursorState = removeJsonKeys(draft.cursorState, request.relativePath);
  }
  return sessionPreparationDecision(draft as WritingSessionDraft).kind === "sessionPrepared" ? directoryReady(draft as WritingSessionDraft) : directoryRejected("invalidPath");
}
function relocateJsonKeys(value: unknown, fromPath: string, toPath: string): unknown {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).map(([key, nested]) => [relocatePath(key, fromPath, toPath), nested]));
}
function removeJsonKeys(value: unknown, relativePath: string): unknown {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter(([key]) => !pathWithin(key, relativePath)).map(([key, nested]) => [key, nested]));
}
function directoryManuscript(request: DirectoryRequest, rows: DataRows | null): DirectoryStage<Manuscript> {
  if (rows === null) return directoryUnavailable();
  const current = readProject(rows, request.manuscriptId.trim());
  if (current === undefined) return directoryRejected("manuscriptNotFound");
  if (request.kind === "delete" && pathWithin(current.rootPath, request.relativePath)) return directoryRejected("invalidPath");
  return directoryReady(current);
}
function directoryDecision(input: DirectoryInput): Decision {
  const request = input.request;
  if (input.phase === "preflight") {
    const manuscript = request.kind === "rename" ? directoryReady(null) : (() => {
      const stage = directoryManuscript(request, input.manuscript);
      return stage.state === "ready" ? directoryReady(null) : stage as DirectoryStage<null>;
    })();
    let files: DirectoryStage<null>;
    if (input.files === null) files = directoryUnavailable();
    else {
      try {for (const file of rowsFiles(input.files, request.manuscriptId.trim())) if (pathWithin(file.relativePath, request.kind === "rename" ? request.fromPath : request.relativePath) && file.relativePath.trim().toLowerCase().endsWith(".bib")) throw {managedBibliography: file.relativePath}; files = directoryReady(null);}
      catch (reason) {files = directoryRejected(typeof reason === "object" && reason !== null && "managedBibliography" in reason ? {managedBibliography: String(reason.managedBibliography)} : "invalidPath");}
    }
    return {kind: "directory", decision: {phase: "preflight", manuscript, files}};
  }
  const paths = (() => {try {validateRelativePath(request.kind === "rename" ? request.fromPath : request.relativePath); if (request.kind === "rename") validateRelativePath(request.toPath); return directoryReady(null) as DirectoryStage<null>;} catch {return directoryRejected<null>("invalidPath");}})();
  const manuscript = directoryManuscript(request, input.manuscript);
  const files: DirectoryStage<readonly DirectoryPathChange[]> = input.files === null ? directoryUnavailable<readonly DirectoryPathChange[]>() : directoryReady(directoryPathChanges(request, rowsFiles(input.files, request.manuscriptId.trim()).map(file => file.relativePath), false));
  const drafts: DirectoryStage<readonly DirectoryPathChange[]> = input.drafts === null ? directoryUnavailable<readonly DirectoryPathChange[]>() : directoryReady(directoryPathChanges(request, rowsRecoveryDrafts(input.drafts, request.manuscriptId.trim()).map(draft => draft.relativePath), true));
  const session = directorySession(request, input.session);
  let metadata: DirectoryStage<{readonly title: string; readonly rootPath: string} | null>;
  if (request.kind === "delete") metadata = directoryReady(null);
  else if (manuscript.state !== "ready") metadata = directoryUnavailable();
  else {
    const decision = metadataDecision(manuscript.value.title, relocatePath(manuscript.value.rootPath, request.fromPath, request.toPath));
    metadata = decision.kind === "ready" ? directoryReady(decision.metadata) : directoryRejected(decision.reason);
  }
  const plan: DirectoryPlan = {paths, manuscript, files, drafts, session, metadata, onUnindexedFile: "fileNotFound"};
  return {kind: "directory", decision: {phase: "relations", plan}};
}

function citationBindings(rows: DataRows, manuscriptId: string): readonly CitationBinding[] {
  return rows.rows.map((row, index) => {
    if (row.length !== 7) throw new Error(`writing_host_input_invalid: citation binding row ${index} has invalid columns`);
    const id = rowText(row, 0, "citation binding", index);
    if (id !== manuscriptId) throw new Error("writing_host_input_invalid: citation binding has another manuscript identity");
    return {manuscriptId: id, literatureItemId: rowText(row, 1, "citation binding", index), citationKey: rowText(row, 2, "citation binding", index), bibtexEntry: rowText(row, 3, "citation binding", index), state: rowText(row, 4, "citation binding", index), pinnedAt: rowText(row, 5, "citation binding", index), updatedAt: rowText(row, 6, "citation binding", index)};
  });
}
function bibliographyStatus(rows: DataRows): BibliographyStatus {
  if (rows.rows.length > 1) throw new Error("writing_host_input_invalid: bibliography status has multiple rows");
  const row = rows.rows[0];
  if (row === undefined) return {relativePath: "references.bib", contentHash: null, generatedAt: null, status: "ready", warnings: []};
  if (row.length !== 4) throw new Error("writing_host_input_invalid: bibliography status row has invalid columns");
  return {relativePath: rowText(row, 0, "bibliography status", 0), contentHash: rowOptionalText(row, 1, "bibliography status", 0), generatedAt: rowOptionalText(row, 2, "bibliography status", 0), status: rowText(row, 3, "bibliography status", 0), warnings: []};
}
function hostFilesDecision(manuscriptId: string, rows: DataRows): Decision {
  return {kind: "hostFiles", items: rowsFiles(rows, manuscriptId).map(file => ({relativePath: file.relativePath, kind: file.kind, sha256: file.sha256}))};
}
function citationMetadataDecision(kind: CitationMetadataKind, manuscriptId: string, manuscriptRows: DataRows, data: DataRows | null): Decision {
  if (readProject(manuscriptRows, manuscriptId) === undefined) return {kind: "rejected", reason: "manuscriptNotFound"};
  if (data === null) throw new Error("writing_host_input_invalid: citation metadata snapshot missing");
  return kind === "bindings" ? {kind: "citationBindings", items: citationBindings(data, manuscriptId)} : {kind: "bibliographyStatus", status: bibliographyStatus(data)};
}

function transferRejected(code: "invalid_input" | "file_too_large" | "unsafe_path" | "storage_error", message: string): Decision {
  return {kind: "transfer", decision: {kind: "rejected", code, message}};
}
function transferRelativeFiles(root: string): readonly string[] {
  const files: string[] = [];
  const visit = (directory: string): void => {
    for (const entry of readdirSync(directory, {withFileTypes: true}).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(directory, entry.name), relative = path.relative(root, full).split(path.sep).join("/");
      const metadata = lstatSync(full);
      if (metadata.isSymbolicLink()) throw new Error("unsafe_path");
      if (entry.isDirectory()) visit(full);
      else if (entry.isFile()) {validateRelativePath(relative); files.push(relative);}
    }
  };
  visit(root); return files;
}
function transferInspection(root: string): SourceInspection {
  const files = transferRelativeFiles(root);
  const byteSize = files.reduce((sum, relative) => sum + BigInt(statSync(path.join(root, relative)).size), 0n);
  if (files.length > 10_000 || byteSize > 512n * 1024n * 1024n) throw new Error("file_too_large");
  const rootCandidates = files.filter(relative => relative.toLowerCase().endsWith(".tex") && readFileSync(path.join(root, relative)).subarray(0, 8 * 1024 * 1024).toString("utf8").includes("\\documentclass")).sort((a, b) => (a === "main.tex" ? -1 : b === "main.tex" ? 1 : a.localeCompare(b)));
  return {files, byteSize, rootCandidates};
}
function zipInspection(source: string): {readonly inspection: SourceInspection; readonly entries: readonly {readonly archiveIndex: bigint; readonly relativePath: string; readonly byteSize: bigint}[]; readonly headers: readonly {readonly name: string; readonly size: bigint; readonly compressedSize: bigint; readonly crc32: number; readonly isDir: boolean; readonly isFile: boolean; readonly isSymlink: boolean; readonly encrypted: boolean}[]} {
  const bytes = readFileSync(source), eocd = (() => {for (let offset = bytes.length - 22; offset >= Math.max(0, bytes.length - 65_557); offset--) if (bytes.readUInt32LE(offset) === 0x06054b50) return offset; return -1;})();
  if (eocd < 0) throw new Error("invalid zip end record");
  const count = bytes.readUInt16LE(eocd + 10), directoryOffset = bytes.readUInt32LE(eocd + 16), headers: {name: string; size: bigint; compressedSize: bigint; crc32: number; isDir: boolean; isFile: boolean; isSymlink: boolean; encrypted: boolean}[] = [], raw: {index: number; path: string; size: bigint; compressedSize: bigint; crc32: number; method: number; flags: number; localOffset: number; isSymlink: boolean}[] = [];
  let cursor = directoryOffset;
  for (let index = 0; index < count; index++) {
    if (cursor + 46 > bytes.length || bytes.readUInt32LE(cursor) !== 0x02014b50) throw new Error("invalid zip central directory");
    const flags = bytes.readUInt16LE(cursor + 8), method = bytes.readUInt16LE(cursor + 10), crc32 = bytes.readUInt32LE(cursor + 16), compressedSize = bytes.readUInt32LE(cursor + 20), size = bytes.readUInt32LE(cursor + 24), nameLength = bytes.readUInt16LE(cursor + 28), extraLength = bytes.readUInt16LE(cursor + 30), commentLength = bytes.readUInt16LE(cursor + 32), external = bytes.readUInt32LE(cursor + 38), localOffset = bytes.readUInt32LE(cursor + 42), name = bytes.subarray(cursor + 46, cursor + 46 + nameLength).toString("utf8");
    const isDir = name.endsWith("/"), isSymlink = (external >>> 16 & 0xf000) === 0xa000, isFile = !isDir;
    headers.push({name, size: BigInt(size), compressedSize: BigInt(compressedSize), crc32, isDir, isFile, isSymlink, encrypted: (flags & 1) !== 0});
    if (!isDir && !name.startsWith("__MACOSX/")) raw.push({index, path: name, size: BigInt(size), compressedSize: BigInt(compressedSize), crc32, method, flags, localOffset, isSymlink});
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  if (raw.length > 10_000) throw new Error("file_too_large");
  const total = raw.reduce((sum, entry) => sum + entry.size, 0n); if (total > 512n * 1024n * 1024n) throw new Error("file_too_large");
  for (const entry of raw) {if (entry.flags & 1 || entry.isSymlink) throw new Error("unsafe_path"); if (entry.size > 0n && entry.compressedSize === 0n || entry.size > entry.compressedSize * 1000n) throw new Error("file_too_large");}
  const first = raw[0]?.path.split("/")[0], prefix = first !== undefined && raw.every(entry => entry.path.startsWith(`${first}/`)) ? `${first}/` : "", seen = new Set<string>(), entries = raw.map(entry => {const relativePath = entry.path.startsWith(prefix) ? entry.path.slice(prefix.length) : entry.path; try {validateRelativePath(relativePath);} catch {throw new Error("invalid path");} if (seen.has(relativePath)) throw new Error("duplicate zip path"); seen.add(relativePath); return {archiveIndex: BigInt(entry.index), relativePath, byteSize: entry.size};}).sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  const content = (entry: typeof raw[number]): Buffer => {if (entry.localOffset + 30 > bytes.length || bytes.readUInt32LE(entry.localOffset) !== 0x04034b50) throw new Error("invalid zip local header"); const nameLength = bytes.readUInt16LE(entry.localOffset + 26), extraLength = bytes.readUInt16LE(entry.localOffset + 28), compressed = bytes.subarray(entry.localOffset + 30 + nameLength + extraLength, entry.localOffset + 30 + nameLength + extraLength + Number(entry.compressedSize)); return entry.method === 0 ? compressed : entry.method === 8 ? inflateRawSync(compressed) : Buffer.alloc(0);};
  const rootCandidates = entries.filter(entry => entry.relativePath.toLowerCase().endsWith(".tex") && entry.byteSize <= 8n * 1024n * 1024n).filter(entry => {const original = raw.find(value => value.index === Number(entry.archiveIndex)); return original !== undefined && content(original).toString("utf8").includes("\\documentclass");}).map(entry => entry.relativePath).sort((a, b) => a === "main.tex" ? -1 : b === "main.tex" ? 1 : a.localeCompare(b));
  return {inspection: {files: entries.map(entry => entry.relativePath), byteSize: total, rootCandidates}, entries, headers};
}
function transferDecision(input: TransferInput): Decision {
  if (input.kind === "selectRoot") {
    if (input.candidates.length === 0) return transferRejected("invalid_input", "稿件根文件候选为空");
    if (input.requested !== null) {
      const requested = input.requested.trim();
      try {validateRelativePath(requested);} catch {return transferRejected("invalid_input", "稿件根文件路径无效");}
      return input.candidates.includes(requested) ? {kind: "transfer", decision: {kind: "root", relativePath: requested}} : transferRejected("invalid_input", "稿件根文件不存在");
    }
    return {kind: "transfer", decision: {kind: "root", relativePath: input.candidates.includes("main.tex") ? "main.tex" : input.candidates[0]!}};
  }
  if (input.kind === "duplicateTitle") return {kind: "transfer", decision: {kind: "title", title: `${[...input.title].slice(0, 175).join("")}（副本）`}};
  if (input.kind === "discoverRoots") {
    try {for (const relative of input.files) validateRelativePath(relative); const candidates = input.files.filter(relative => relative.toLowerCase().endsWith(".tex") && readFileSync(path.join(input.directory, relative)).subarray(0, 8 * 1024 * 1024).toString("utf8").includes("\\documentclass")).sort((a, b) => (a === "main.tex" ? -1 : b === "main.tex" ? 1 : a.localeCompare(b))); return {kind: "transfer", decision: {kind: "roots", candidates}};} catch {return transferRejected("invalid_input", "稿件根文件发现失败");}
  }
  const source = input.kind === "inspectExport" ? input.directory : input.sourcePath.trim();
  if (!path.isAbsolute(source)) return transferRejected("invalid_input", "稿件路径必须是绝对路径");
  try {
    const metadata = lstatSync(source);
    if (metadata.isSymbolicLink()) return transferRejected("unsafe_path", "稿件路径不能是符号链接");
    if (metadata.isDirectory()) return {kind: "transfer", decision: {kind: "directory", inspection: transferInspection(source)}};
    if (input.kind === "inspectExport") return transferRejected("invalid_input", "导出路径不是目录");
    try {const zip = zipInspection(source); return {kind: "transfer", decision: {kind: "zip", entries: zip.entries, headers: zip.headers}};} catch (cause) {const message = String(cause); return transferRejected(message.includes("unsafe") ? "unsafe_path" : message.includes("large") ? "file_too_large" : "invalid_input", `ZIP 归档检查失败：${message}`);}
  } catch (cause) {return transferRejected("storage_error", `稿件路径读取失败：${String(cause)}`);}
}

const MAX_CHECKPOINT_VERSION = 9_007_199_254_740_991n;
function checkpointIdentity(value: string): boolean { return value.length > 0 && [...value].length <= 128 && ![...value].some(char => char <= "\u001f"); }
function checkpointHash(value: string): boolean { return /^[0-9a-f]{64}$/u.test(value); }
function checkpointInvalid(checkpoint: DocumentCheckpoint): Rejection | null {
  try {validateRelativePath(checkpoint.relativePath);} catch {return "invalidPath";}
  if (!checkpointIdentity(checkpoint.manuscriptId) || checkpoint.schemaVersion !== 1 || checkpoint.version > MAX_CHECKPOINT_VERSION || checkpoint.savedVersion > checkpoint.version || !checkpointHash(checkpoint.savedSha256)) return "invalidCheckpoint";
  if (Buffer.byteLength(checkpoint.content, "utf8") > 8 * 1024 * 1024 || Buffer.byteLength(checkpoint.reviewBaseline, "utf8") > 8 * 1024 * 1024) return "fileTooLarge";
  const operations = new Set<string>();
  for (const operation of checkpoint.operations) if (!checkpointIdentity(operation.operationId) || !checkpointIdentity(operation.conversationId) || !checkpointIdentity(operation.requestId) || !checkpointHash(operation.resultSha256) || operations.has(operation.operationId)) return "invalidCheckpoint"; else operations.add(operation.operationId);
  const receipt = checkpoint.editorReceipt;
  if (receipt !== null) {
    if (Buffer.byteLength(receipt.text, "utf8") > 8 * 1024 * 1024 || (receipt.stateVersion !== null && receipt.stateVersion > checkpoint.version) || !checkpointIdentity(receipt.sessionId) || !checkpointIdentity(receipt.revision)) return "invalidCheckpoint";
    const digest = createHash("sha256").update(receipt.text).digest("hex");
    if (!checkpoint.operations.some(operation => operation.operationId === receipt.operationId && operation.resultSha256 === digest)) return "invalidCheckpoint";
  }
  const intent = checkpoint.saveIntent;
  if (intent !== null && (!checkpointIdentity(intent.operationId) || intent.version > checkpoint.version || intent.version < checkpoint.savedVersion || !checkpointHash(intent.expectedSha256) || !checkpointHash(intent.targetSha256))) return "invalidCheckpoint";
  return null;
}
function checkpointWriteInvalid(write: CheckpointWrite): Rejection | null {
  const invalid = checkpointInvalid(write.checkpoint); if (invalid !== null) return invalid;
  if (write.expectedRevision !== null && (write.expectedRevision === 0n || write.expectedRevision > MAX_CHECKPOINT_VERSION)) return "invalidCheckpoint";
  return null;
}
function checkpointPlan(write: CheckpointWrite, current: CheckpointRecord | null): {readonly kind: "save"; readonly plan: {readonly write: CheckpointWrite; readonly record: CheckpointRecord; readonly writeRequired: boolean}} | {readonly kind: "rejected"; readonly reason: Rejection} {
  const invalid = checkpointWriteInvalid(write); if (invalid !== null) return {kind: "rejected", reason: invalid};
  const next = write.checkpoint;
  if (current !== null) {
    const currentInvalid = checkpointInvalid(current.checkpoint); if (currentInvalid !== null) return {kind: "rejected", reason: currentInvalid};
    if (current.checkpoint.manuscriptId !== next.manuscriptId || current.checkpoint.relativePath !== next.relativePath) return {kind: "rejected", reason: "invalidCheckpoint"};
    if (isDeepStrictEqual(current.checkpoint, next)) return {kind: "save", plan: {write, record: current, writeRequired: false}};
    const prefix = next.operations.length >= current.checkpoint.operations.length && current.checkpoint.operations.every((operation, index) => isDeepStrictEqual(operation, next.operations[index]));
    const receiptAdvances = current.checkpoint.editorReceipt === null || isDeepStrictEqual(current.checkpoint.editorReceipt, next.editorReceipt) || next.editorReceipt !== null && next.operations.slice(current.checkpoint.operations.length).some(operation => operation.operationId === next.editorReceipt?.operationId);
    if (next.version < current.checkpoint.version || next.savedVersion < current.checkpoint.savedVersion || !prefix || !receiptAdvances || next.version === current.checkpoint.version && (next.content !== current.checkpoint.content || next.reviewBaseline !== current.checkpoint.reviewBaseline)) return {kind: "rejected", reason: "checkpointConflict"};
  }
  if (current?.revision !== write.expectedRevision) return {kind: "rejected", reason: "checkpointConflict"};
  const revision = current === null ? 1n : current.revision + 1n;
  return revision > MAX_CHECKPOINT_VERSION ? {kind: "rejected", reason: "checkpointConflict"} : {kind: "save", plan: {write, record: {revision, checkpoint: next}, writeRequired: true}};
}
function checkpointDecision(input: CheckpointInput): Decision {
  if (input.phase === "validate") {const invalid = checkpointWriteInvalid(input.write); return {kind: "checkpoint", decision: invalid === null ? {phase: "validated", write: input.write} : {phase: "rejected", reason: invalid}};}
  if (input.phase === "save") {const result = checkpointPlan(input.write, input.current); return {kind: "checkpoint", decision: result.kind === "save" ? {phase: "save", plan: result.plan} : {phase: "rejected", reason: result.reason}};}
  if (input.rows.rows.length > 1) throw new Error("writing_host_input_invalid: writing checkpoint has multiple rows");
  const row = input.rows.rows[0];
  if (row === undefined) return {kind: "checkpoint", decision: input.required ? {phase: "rejected", reason: "checkpointConflict"} : {phase: "read", record: null}};
  if (row.length !== 2) throw new Error("writing_host_input_invalid: writing checkpoint row has invalid columns");
  if (row[0]?.kind !== "integer" || row[0].value < 0n || row[1]?.kind !== "text") throw new Error("writing_host_input_invalid: writing checkpoint row types");
  try {const checkpoint = DocumentCheckpointSerde.decode(new TextEncoder().encode(row[1].value)); const invalid = checkpointInvalid(checkpoint); if (invalid !== null || checkpoint.manuscriptId !== input.manuscriptId || checkpoint.relativePath !== input.relativePath) return {kind: "checkpoint", decision: {phase: "rejected", reason: invalid ?? "invalidCheckpoint"}}; return {kind: "checkpoint", decision: {phase: "read", record: {revision: row[0].value, checkpoint}}};}
  catch (cause) {throw new Error(`writing_host_input_invalid: writing checkpoint JSON: ${String(cause)}`, {cause});}
}

function catalogStatuses(scope: PreparationScope): readonly [string, string] { return scope === "active" ? ["active", "active"] : scope === "archived" ? ["archived", "archived"] : ["active", "archived"]; }
function catalogPending(rows: DataRows): readonly {readonly manuscriptId: string; readonly path: string; readonly hash: string}[] {
  return rows.rows.map((row, index) => {if (row.length !== 3) throw new Error(`writing_host_input_invalid: pending writing note row ${index} has invalid columns`); return {manuscriptId: rowText(row, 0, "pending writing note", index), path: rowText(row, 1, "pending writing note", index), hash: rowText(row, 2, "pending writing note", index)};});
}
function catalogPrepareItem(item: {readonly file: {readonly manuscriptId: string; readonly path: string; readonly hash: string}; readonly read: {readonly kind: "read"; readonly content: string; readonly hash: string} | {readonly kind: "failed"; readonly cause: string}; readonly noteTitle: string}): {readonly input: typeof item; readonly note: WritingNotePreparation | null} {
  const note = item.read.kind === "read" && item.read.hash === item.file.hash ? prepareWritingNote(item.read.content) : null;
  return {input: item, note};
}
function catalogDecision(input: CatalogInput): Decision {
  if (input.phase === "batch") return {kind: "catalogPreparation", decision: {phase: "batch", statuses: catalogStatuses(input.scope)}};
  if (input.phase === "pending") return {kind: "catalogPreparation", decision: {phase: "pending", files: catalogPending(input.rows)}};
  if (input.phase === "prepareItem") return {kind: "catalogPreparation", decision: {phase: "prepareItem", preparation: catalogPrepareItem(input.item)}};
  if (input.phase === "finish") {
    if (input.rows.rows.length !== 1 || input.rows.rows[0]?.length !== 2) throw new Error("writing_host_input_invalid: writing note counts snapshot shape");
    return {kind: "catalogPreparation", decision: {phase: "finish", result: {processedCount: input.processedCount, pendingCount: rowInteger(input.rows.rows[0]!, 0, "writing note counts", 0), errorCount: rowInteger(input.rows.rows[0]!, 1, "writing note counts", 0)}}};
  }
  const expected = catalogPrepareItem(input.preparation.input);
  if (!isDeepStrictEqual(expected, input.preparation)) throw new Error("writing_host_input_invalid: Core note analysis does not match catalog preparation");
  let effect: ItemEffect;
  const read = input.preparation.input.read;
  if (input.preparation.note !== null) {
    const note = input.preparation.note;
    if (input.analysis === null || !isDeepStrictEqual(note.kind === "document" ? note.note.document : null, input.analysis.document)) throw new Error("writing_host_input_invalid: Core note analysis does not match catalog note");
    effect = input.analysis.result.kind === "ready" ? {kind: "record", projection: {kind: "ready", noteId: note.kind === "document" ? note.note.noteId : "", text: input.analysis.result.text, foldedText: input.analysis.result.foldedText}} : {kind: "record", projection: {kind: "invalid", cause: `writing_note_blocks_invalid：${input.analysis.result.cause}`}};
  } else if (read.kind === "read" && input.analysis === null) effect = {kind: "externalChange"};
  else if (read.kind === "failed" && input.analysis === null) effect = {kind: "error", cause: `writing_note_catalog_read_failed：${read.cause}`};
  else throw new Error("writing_host_input_invalid: catalog item analysis mismatch");
  return {kind: "catalogPreparation", decision: {phase: "finishItem", plan: {preparation: input.preparation, effect, duplicateIdentityCause: "writing_note_identity_duplicate：同一写作项目中存在重复的笔记标识，请核对文件。"}}};
}

const MAX_CONTEXT_BYTES = 8n * 1024n * 1024n;
function contextRejected(reason: "invalidInput" | "conflict" | "unavailable" | "budget"): Decision { return {kind: "context", decision: {phase: "rejected", reason}}; }
function contextValidate(request: {readonly manuscriptId: string; readonly files: readonly {readonly relativePath: string; readonly expectedDiskSha256: string; readonly buffer: {readonly revision: string; readonly text: string} | null; readonly selection: {readonly startUtf16: bigint; readonly endUtf16: bigint} | null}[]}): "invalidInput" | "budget" | null {
  if (request.files.length === 0 || request.files.length > 256) return "invalidInput";
  const paths = new Set<string>(); let bytes = 0n;
  for (const file of request.files) {try {validateRelativePath(file.relativePath);} catch {return "invalidInput";} if (paths.has(file.relativePath) || !/^[0-9a-f]{64}$/iu.test(file.expectedDiskSha256)) return "invalidInput"; paths.add(file.relativePath); if (file.buffer !== null) bytes += BigInt(Buffer.byteLength(file.buffer.text, "utf8")); if (bytes > MAX_CONTEXT_BYTES) return "budget";}
  return null;
}
function utf16Offset(text: string, target: bigint): number | null {let units = 0n; for (let index = 0; index < text.length;) {if (units === target) return index; const code = text.codePointAt(index)!; const width = code > 0xffff ? 2n : 1n; units += width; index += code > 0xffff ? 2 : 1; if (units > target) return null;} return units === target ? text.length : null;}
function contextDecision(input: ContextInput): Decision {
  if (input.phase === "validate") {const reason = contextValidate(input.request); return reason === null ? {kind: "context", decision: {phase: "validated"}} : contextRejected(reason);}
  if (input.phase === "currentFile") {const row = input.rows.rows[0]; if (row?.length !== 1 || row[0]?.kind !== "text") return contextRejected("unavailable"); return {kind: "context", decision: {phase: "currentFile", request: {manuscriptId: input.manuscriptId, files: [{relativePath: input.relativePath, expectedDiskSha256: row[0].value, buffer: null, selection: null}]}}};}
  if (input.phase === "project") {const project = readProject(input.rows, input.manuscriptId); return project?.status === "active" ? {kind: "context", decision: {phase: "projectAccepted"}} : contextRejected("unavailable");}
  if (input.phase === "registered") return input.files.some(file => file.relativePath === input.relativePath && file.kind !== "image") ? {kind: "context", decision: {phase: "registered"}} : contextRejected("unavailable");
  const file = input.file; if (input.diskHash.toLowerCase() !== file.expectedDiskSha256.toLowerCase()) return contextRejected("conflict");
  const fullText = file.buffer?.text ?? input.disk; const materializedBytes = Math.max(Buffer.byteLength(input.disk, "utf8"), file.buffer === null ? 0 : Buffer.byteLength(file.buffer.text, "utf8")); let start = 0, end = fullText.length;
  if (file.selection !== null) {if (file.selection.startUtf16 >= file.selection.endUtf16) return contextRejected("invalidInput"); const left = utf16Offset(fullText, file.selection.startUtf16), right = utf16Offset(fullText, file.selection.endUtf16); if (left === null || right === null || left >= right) return contextRejected("invalidInput"); start = left; end = right;}
  const text = fullText.slice(start, end), usedBytes = input.usedBytes + BigInt(materializedBytes); if (usedBytes > MAX_CONTEXT_BYTES) return contextRejected("budget");
  const revision = `sha256:${createHash("sha256").update(fullText).digest("hex")}`, sourceId = `writing:${createHash("sha256").update(`${input.manuscriptId}/${file.relativePath}`).digest("hex")}`;
  const source: ContextText = {sourceId, kind: "manuscript", resourceId: file.relativePath, revision, anchor: JSON.stringify({manuscriptId: input.manuscriptId, diskSha256: input.diskHash, bufferRevision: file.buffer?.revision ?? null, startUtf16: file.selection?.startUtf16 ?? null, endUtf16: file.selection?.endUtf16 ?? null}), text};
  return {kind: "context", decision: {phase: "materialized", source, usedBytes}};
}

function queryPrepare(query: PageCatalogQuery): {readonly plan: QueryPlan} | {readonly problem: {readonly kind: "invalidInput"; readonly cause: string}} {
  if (!["all", "independent", "dependent"].includes(query.category) || !["recent", "favorites", "archive", "trash"].includes(query.view) || query.limit !== null && (query.limit < 1n || query.limit > 200n) || query.cursor !== null && query.cursor.length > 8192) return {problem: {kind: "invalidInput", cause: "writing_note_catalog_query_invalid：写作笔记查询范围或分页无效。"}};
  const terms = (query.search ?? "").trim().split(/\s+/u).filter(Boolean), sort = query.sort;
  const field = sort?.field ?? "updatedAt", direction = sort?.direction ?? "descending";
  if (!["ascending", "descending"].includes(direction) || !["title", "source", "category", "updatedAt"].includes(field)) return {problem: {kind: "invalidInput", cause: "writing_note_catalog_sort_invalid：排序字段或方向无效。"}};
  const order = `${field === "updatedAt" ? "time" : field}-${field === "category" ? "up" : direction === "ascending" ? "up" : "down"}` as QueryPlan["order"];
  const scope = createHash("sha256").update(JSON.stringify([query.category, query.view, sort, terms])).digest("hex");
  let cursor: QueryPlan["cursor"] = {kind: "absent"};
  if (query.cursor !== null) {
    try {
      const parsed = JSON.parse(query.cursor) as {schema?: unknown; revision?: unknown; scope?: unknown; id?: unknown};
      const revision = typeof parsed.revision === "number" && Number.isSafeInteger(parsed.revision) && parsed.revision >= 0
        ? BigInt(parsed.revision)
        : typeof parsed.revision === "string" && /^\d+$/u.test(parsed.revision) ? BigInt(parsed.revision) : null;
      if (parsed.schema !== 1 || parsed.scope !== scope || typeof parsed.id !== "string" || revision === null) cursor = {kind: "rejected", problem: {kind: "invalidInput", cause: "writing_note_catalog_cursor_scope：写作笔记游标不属于当前查询。"}};
      else cursor = {kind: "ready", cursor: {schema: 1, revision, scope, id: parsed.id}};
    } catch {cursor = {kind: "rejected", problem: {kind: "invalidInput", cause: "writing_note_catalog_cursor_invalid：写作笔记游标无效。"}};}
  }
  return {plan: {query, terms: terms.map(raw => ({raw, parameter: raw.length < 3 || raw.includes("\u0000") ? raw : `"${raw.replaceAll('"', '""')}"`, scan: raw.length < 3 || raw.includes("\u0000")})), order, scope, cursor, includes: query.view !== "trash" && (terms.length > 0 || query.category !== "independent" && query.view !== "favorites"), status: query.view === "archive" ? "archived" : "active", limit: query.limit ?? 20n, versions: ["writing-note-text/v1", "note-collation/v1", "rfc3339-utc-ms-floor-v1"]}};
}
function catalogQueryDecision(input: QueryInput): Decision {
  if (input.phase === "prepare") {const prepared = queryPrepare(input.query); return {kind: "catalogQuery", decision: "plan" in prepared ? {phase: "prepared", plan: prepared.plan} : {phase: "rejected", problem: prepared.problem}};}
  const prepared = queryPrepare(input.plan.query); if (!("plan" in prepared) || !isDeepStrictEqual(prepared.plan, input.plan)) throw new Error("writing_host_input_invalid: catalog query plan mismatch");
  if (input.plan.cursor.kind === "rejected") return {kind: "catalogQuery", decision: {phase: "rejected", problem: input.plan.cursor.problem}};
  const read = input.snapshot.read;
  if (input.plan.cursor.kind === "ready" && input.plan.cursor.cursor.revision !== input.snapshot.revision) return {kind: "catalogQuery", decision: {phase: "rejected", problem: {kind: "catalogChanged", currentRevision: input.snapshot.revision}}};
  if (!input.plan.includes) return read.stage === "excluded" ? {kind: "catalogQuery", decision: {phase: "page", page: {items: [], revision: input.snapshot.revision, nextCursor: null, pendingCount: 0n, errorCount: 0n, issues: []}}} : (() => {throw new Error("writing_host_input_invalid: excluded catalog snapshot mismatch");})();
  if (read.stage === "versionMismatch") return {kind: "catalogQuery", decision: {phase: "rejected", problem: {kind: "indexFailed", cause: "writing_note_catalog_version：写作笔记查询投影版本不匹配。"}}};
  if (read.stage === "timestampInvalid") return {kind: "catalogQuery", decision: {phase: "rejected", problem: {kind: "indexFailed", cause: `writing_note_catalog_timestamp_invalid：写作笔记编辑时间无效（manuscriptId=${read.manuscriptId}，path=${read.path}）。`}}};
  if (read.stage === "cursorMissing") return {kind: "catalogQuery", decision: {phase: "rejected", problem: {kind: "invalidInput", cause: "writing_note_catalog_cursor_missing：写作笔记游标对象不存在。"}}};
  if (read.stage !== "ready") throw new Error("writing_host_input_invalid: catalog query snapshot stage mismatch");
  const items = read.items.rows.map((row, index) => {if (row.length !== 8) throw new Error(`writing_host_input_invalid: catalog item row ${index} has invalid columns`); const manuscriptId = rowText(row, 5, "catalog item", index); return {id: rowText(row, 0, "catalog item", index), title: rowText(row, 1, "catalog item", index), snippet: rowText(row, 7, "catalog item", index), category: "dependent", owner: {kind: "manuscript", id: manuscriptId, label: rowText(row, 2, "catalog item", index)}, updatedAt: rowText(row, 3, "catalog item", index), status: rowText(row, 4, "catalog item", index), isFavorite: false, target: {kind: "writing", manuscriptId, path: rowText(row, 6, "catalog item", index)}};});
  const page = {items: items.slice(0, Number(input.plan.limit)), revision: input.snapshot.revision, nextCursor: null as string | null, pendingCount: 0n, errorCount: 0n, issues: read.issues.rows.slice(0, 5).map((row, index) => {if (row.length !== 3) throw new Error(`writing_host_input_invalid: catalog issue row ${index} has invalid columns`); return {manuscriptId: rowText(row, 0, "catalog issue", index), path: rowText(row, 1, "catalog issue", index), cause: rowText(row, 2, "catalog issue", index)};})};
  for (const row of read.counts.rows) {if (row.length !== 2) throw new Error("writing_host_input_invalid: catalog count row shape"); const state = rowText(row, 0, "catalog count", 0), count = rowInteger(row, 1, "catalog count", 0); if (state === "pending") page.pendingCount = count; else page.errorCount = count;}
  if (items.length > Number(input.plan.limit)) {const last = page.items.at(-1); if (last !== undefined) {const revision = page.revision <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(page.revision) : page.revision.toString(); page.nextCursor = JSON.stringify({schema: 1, revision, scope: input.plan.scope, id: last.id});}}
  return {kind: "catalogQuery", decision: {phase: "page", page}};
}

function floatBits(value: number): bigint {const bytes = new ArrayBuffer(8), view = new DataView(bytes); view.setFloat64(0, value, false); return view.getBigUint64(0, false);}
function bitsFloat(value: bigint): number {const bytes = new ArrayBuffer(8), view = new DataView(bytes); view.setBigUint64(0, value, false); return view.getFloat64(0, false);}
function compileDiagnostics(raw: string): readonly {readonly severity: string; readonly message: string; readonly file: string | null; readonly line: bigint | null; readonly column: bigint | null}[] {
  const seen = new Set<string>(), output: {severity: string; message: string; file: string | null; line: bigint | null; column: bigint | null}[] = [];
  for (const line of raw.split(/\r?\n/u)) {const match = /^(.+?):(\d+):\s*(.+)$/u.exec(line.trim()); if (!match) continue; const file = match[1]!.replace(/^\.\//u, ""); try {validateRelativePath(file);} catch {continue;} const message = match[3]!.trim().slice(0, 1000); if (!message) continue; const severity = /warning/iu.test(message) ? "warning" : /error|undefined control sequence/iu.test(message) || message.startsWith("!") ? "error" : "info"; const key = `${severity}\u0000${message}\u0000${file}\u0000${match[2]}`; if (seen.has(key)) continue; seen.add(key); output.push({severity, message, file, line: BigInt(match[2]!), column: null}); if (output.length >= 500) break;}
  return output;
}
function compileDecision(input: CompileInput): Decision {
  if (input.phase === "validateForward") {try {if (input.line <= 0 || input.runId !== null && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(input.runId)) throw 0; validateRelativePath(input.relativePath); return {kind: "compile", decision: {kind: "accepted"}};} catch {return {kind: "compile", decision: {kind: "rejected", reason: "invalidPath"}};}}
  if (input.phase === "validateInverse") {const x = bitsFloat(input.xBits), y = bitsFloat(input.yBits); return input.page > 0 && Number.isFinite(x) && Number.isFinite(y) && x >= 0 && y >= 0 && (input.runId === null || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(input.runId)) ? {kind: "compile", decision: {kind: "accepted"}} : {kind: "compile", decision: {kind: "rejected", reason: "invalidPath"}};}
  if (input.phase === "validateEngine" || input.phase === "engineArgument") {const argument = input.engine === "pdflatex" ? "pdf" : input.engine === "xelatex" ? "xelatex" : input.engine === "lualatex" ? "lualatex" : null; return argument === null ? {kind: "compile", decision: {kind: "rejected", reason: "invalidEngine"}} : {kind: "compile", decision: input.phase === "validateEngine" ? {kind: "accepted"} : {kind: "engineArgument", argument}};}
  if (input.phase === "projectToolchain") {const available = name => input.tools.some(tool => tool.name === name && tool.available), latexmk = available("latexmk"), supportedEngines = ["pdflatex", "xelatex", "lualatex"].filter(name => latexmk && available(name)); return {kind: "compile", decision: {kind: "toolchain", toolchain: {available: supportedEngines.length > 0, tools: input.tools, supportedEngines, checkedAt: input.checkedAt}}};}
  if (input.phase === "validateToolchain") return input.toolchain.available && input.toolchain.supportedEngines.includes(input.engine) ? {kind: "compile", decision: {kind: "accepted"}} : {kind: "compile", decision: {kind: "rejected", reason: "toolchainUnavailable"}};
  if (input.phase === "flags") return {kind: "compile", decision: {kind: "flags", flags: [input.options.stopOnFirstError ? "haltOnError" : "force", ...(input.options.draft ? ["draftGraphics" as const] : []), ...(input.options.fromScratch ? ["fromScratch" as const] : [])]}};
  if (input.phase === "diagnostics") return {kind: "compile", decision: {kind: "diagnostics", items: compileDiagnostics(input.rawOutput)}};
  if (input.phase === "projectRun") return {kind: "compile", decision: {kind: "run", run: input.run.status === "timed_out" ? {...input.run, status: "timedOut"} : input.run}};
  if (input.phase === "forwardOutput") {const locations: {page: number; xBits: bigint; yBits: bigint; widthBits: bigint; heightBits: bigint}[] = []; let current: {page: number; x?: number; y?: number; width: number; height: number} | null = null; for (const line of input.rawOutput.split(/\r?\n/u)) {const [key, raw] = line.split(/:(.*)/u).map(value => value?.trim()); if (key === "Page") {if (current?.x !== undefined && current.y !== undefined) locations.push({page: current.page, xBits: floatBits(current.x), yBits: floatBits(current.y), widthBits: floatBits(current.width), heightBits: floatBits(current.height)}); current = {page: Number(raw), width: 0, height: 0};} else if (current && key === "x") current.x = Number(raw); else if (current && key === "y") current.y = Number(raw); else if (current && key === "W") current.width = Number(raw); else if (current && key === "H") current.height = Number(raw);} if (current?.x !== undefined && current.y !== undefined) locations.push({page: current.page, xBits: floatBits(current.x), yBits: floatBits(current.y), widthBits: floatBits(current.width), heightBits: floatBits(current.height)}); return locations.length === 0 ? {kind: "compile", decision: {kind: "rejected", reason: "synctexNoResult"}} : {kind: "compile", decision: {kind: "forwardLocations", locations}};}
  if (input.phase === "inverseCandidates") {const items: {input: string; line: number; column: number | null}[] = []; let current: {input: string; line?: number; column: number | null} | null = null, generatedInput = false; for (const line of input.rawOutput.split(/\r?\n/u)) {const [key, raw] = line.split(/:(.*)/u).map(value => value?.trim()); if (key === "Input") {if (current?.line !== undefined) items.push({input: current.input, line: current.line, column: current.column}); current = {input: raw ?? "", column: null}; generatedInput ||= /\.(?:aux|bbl|bcf|blg|fdb_latexmk|fls|log|out|toc)$/u.test(raw ?? "");} else if (current && key === "Line") current.line = Number(raw); else if (current && key === "Column") current.column = Number(raw);} if (current?.line !== undefined) items.push({input: current.input, line: current.line, column: current.column}); return {kind: "compile", decision: {kind: "inverseCandidates", candidates: {items, generatedInput}}};}
  if (input.phase === "inverseResolved") return input.locations.length > 0 ? {kind: "compile", decision: {kind: "inverseLocations", locations: input.locations}} : {kind: "compile", decision: {kind: "rejected", reason: input.invalidInput && !input.generatedInput ? "invalidPath" : "synctexNoResult"}};
  const status = input.state === "cancelled" ? "cancelled" : input.state === "timedOut" ? "timedOut" : input.successful ? "succeeded" : "failed"; const diagnostics = [...compileDiagnostics(input.rawOutput), ...(status === "failed" && !compileDiagnostics(input.rawOutput).some(item => item.severity === "error") ? [{severity: "error", message: "LaTeX 编译失败，请查看原始日志", file: null, line: null, column: null}] : [])]; return {kind: "compile", decision: {kind: "completion", status, diagnostics}};
}
function noteAssetDecision(input: ImportInput): Decision {
  if (input.byteSize > BigInt(NOTE_ASSET_MAX_BYTES)) return {kind: "noteAsset", decision: {kind: "rejected", reason: "tooLarge"}};
  if (input.displayName.length === 0 || Buffer.byteLength(input.displayName, "utf8") > 1024 || /[/\\\u0000]/u.test(input.displayName)) return {kind: "noteAsset", decision: {kind: "rejected", reason: "invalidPath"}};
  const allowed = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "application/pdf", "text/plain", "application/octet-stream"]);
  return allowed.has(input.mimeType) ? {kind: "noteAsset", decision: {kind: "validated"}} : {kind: "noteAsset", decision: {kind: "rejected", reason: "invalidManuscript"}};
}
function publicationRejected(reason: {readonly kind: "invalidPath"} | {readonly kind: "invalidBibtexEntry"} | {readonly kind: "bibliographyImport"; readonly cause: string}): Decision { return {kind: "bibliographyPublication", decision: {kind: "rejected", reason}}; }

const BIBTEX_KEY = /^[A-Za-z][A-Za-z0-9_:+.-]{0,127}$/u;

function bibliographyError(cause: unknown): {readonly kind: "bibliographyImport"; readonly cause: string} {
  return {kind: "bibliographyImport", cause: cause instanceof Error ? cause.message : String(cause)};
}

function bibliographyKey(value: string): boolean { return BIBTEX_KEY.test(value); }

function entrySpan(source: string, start: number): {readonly end: number; readonly key: string} | null {
  const open = source.indexOf("{", start);
  const paren = source.indexOf("(", start);
  const delimiter = open < 0 ? paren : paren < 0 ? open : Math.min(open, paren);
  if (delimiter < 0) return null;
  const close = source[delimiter] === "{" ? "}" : ")";
  let depth = 0;
  let quote = false;
  for (let index = delimiter; index < source.length; index += 1) {
    const char = source[index]!;
    if (char === '"' && source[index - 1] !== "\\") quote = !quote;
    if (quote) continue;
    if (char === source[delimiter]) depth += 1;
    else if (char === close) {
      depth -= 1;
      if (depth === 0) {
        const body = source.slice(delimiter + 1, index);
        const comma = body.indexOf(",");
        const key = comma < 0 ? body.trim() : body.slice(0, comma).trim();
        return key.length === 0 ? null : {end: index + 1, key};
      }
    }
  }
  return null;
}

function rawBibtexEntries(source: string): readonly {readonly raw: string; readonly key: string; readonly start: number; readonly end: number}[] {
  const entries: {raw: string; key: string; start: number; end: number}[] = [];
  for (let cursor = 0; cursor < source.length;) {
    const at = source.indexOf("@", cursor);
    if (at < 0) break;
    const name = source.slice(at + 1).match(/^[A-Za-z]+/u)?.[0] ?? "";
    if (name.length === 0) { cursor = at + 1; continue; }
    const span = entrySpan(source, at + 1 + name.length);
    if (span === null) { cursor = at + 1; continue; }
    const raw = source.slice(at, span.end);
    try {
      if (parseBibtex(raw).length > 0 && name.toLowerCase() !== "string" && name.toLowerCase() !== "preamble" && name.toLowerCase() !== "comment") entries.push({raw, key: span.key, start: at, end: span.end});
    } catch { /* malformed source is reported by the caller */ }
    cursor = span.end;
  }
  return entries;
}

function rewriteBibtexKey(raw: string, key: string): string {
  return raw.replace(/^(\s*@\w+\s*[({]\s*)[^,}\s]+/u, `$1${key}`);
}

function rewriteCitationKeys(text: string, mapping: Readonly<Record<string, string>>): string {
  return text.replace(/(\\(?:[A-Za-z]*cite[A-Za-z]*|nocite)\*?(?:\s*\[[^\]]*\]\s*)*\{)([^{}]*)(\})/gu, (_all, prefix: string, keys: string, suffix: string) => `${prefix}${keys.split(",").map(key => mapping[key.trim()] ?? key.trim()).join(",")}${suffix}`);
}

function normalizedBibtexKey(raw: string, lower: boolean, occupied: Set<string>): string {
  const base = bibliographyKey(raw) ? (lower ? raw.toLowerCase() : raw) : `reference${createHash("sha256").update(raw).digest("hex").slice(0, 12)}`;
  let key = base;
  for (let suffix = 2; occupied.has(lower ? key.toLowerCase() : key); suffix += 1) {
    const serial = String(suffix);
    key = `${base.slice(0, Math.max(1, 128 - serial.length))}${serial}`;
  }
  occupied.add(lower ? key.toLowerCase() : key);
  return key;
}

function parseImportedFiles(physicalFiles: readonly (readonly [string, string])[], originals: readonly (readonly [string, string])[] | null, occupiedInput: readonly string[], lowerKeys: boolean): readonly {readonly path: string; readonly original: string; readonly support: string; readonly entries: readonly {readonly key: string; readonly originalKey: string; readonly original: string; readonly normalized: string; readonly metadata: JsonValue}[]}[] {
  const occupied = new Set(occupiedInput.map(value => lowerKeys ? value.toLowerCase() : value));
  const parseSources = physicalFiles.map(([pathValue, text]) => [pathValue, originals?.find(([candidate]) => candidate === pathValue)?.[1] ?? text] as const);
  const all = parseSources.flatMap(([, text]) => rawBibtexEntries(text).map(entry => ({...entry, parsed: parseBibtex(entry.raw)[0]})));
  if (all.some(entry => entry.parsed === undefined) || all.length === 0 && parseSources.some(([, text]) => /@/u.test(text))) throw new Error("BibTeX parser returned no entry");
  const seenOriginal = new Set<string>();
  for (const entry of all) { if (seenOriginal.has(entry.key)) throw new Error(`duplicate BibTeX key: ${entry.key}`); seenOriginal.add(entry.key); }
  const reserved = new Set(occupied);
  const mapping = new Map<string, string>();
  for (const entry of all) if (bibliographyKey(entry.key)) { const key = lowerKeys ? entry.key.toLowerCase() : entry.key; if (!reserved.has(key)) { mapping.set(entry.key, key); reserved.add(key); } }
  for (const entry of all) if (!mapping.has(entry.key)) mapping.set(entry.key, normalizedBibtexKey(entry.key, lowerKeys, reserved));
  return parseSources.map(([pathValue, text]) => {
    const entries = rawBibtexEntries(text);
    let support = text;
    for (const entry of [...entries].reverse()) support = `${support.slice(0, entry.start)}${support.slice(entry.end)}`;
    return {path: pathValue, original: text, support, entries: entries.map(entry => {
      const draft = parseBibtex(entry.raw)[0];
      if (draft === undefined) throw new Error(`BibTeX parser returned no entry: ${entry.key}`);
      const key = mapping.get(entry.key)!;
      let normalized = rewriteBibtexKey(entry.raw, key);
      normalized = normalized.replace(/(\b(?:crossref|xref|xdata|related|entryset)\s*=\s*["{]?)([^"},\s]+(?:\s*,\s*[^"}]+)*)(["}]?)/giu, (_all, prefix: string, value: string, suffix: string) => `${prefix}${value.split(",").map(part => mapping.get(part.trim()) ?? part.trim()).join(",")}${suffix}`);
      const metadata = {...draft, bibtexKey: key, rawBibtex: normalized} as unknown as JsonValue;
      return {key, originalKey: entry.key, original: entry.raw, normalized, metadata};
    })};
  });
}

function jsonObject(value: JsonValue): Record<string, JsonValue> | null { return value !== null && typeof value === "object" && !Array.isArray(value) ? value as unknown as Record<string, JsonValue> : null; }

function libraryBibtex(template: string, key: string, item: JsonValue): string {
  const parsed = parseBibtex(template)[0];
  if (parsed === undefined || !bibliographyKey(key)) throw new Error("invalid BibTeX entry");
  const source = jsonObject(item) ?? {};
  const merged: Record<string, unknown> = {...parsed, ...source, bibtexKey: key, rawBibtex: template};
  for (const field of ["title", "abstractText", "containerTitle", "conferenceName", "proceedingsTitle", "place", "volume", "issue", "pages", "doi", "url", "language"]) if (typeof merged[field] !== "string") merged[field] = "";
  if (source.issuedYear === null) delete merged.issuedYear;
  else if (typeof merged.issuedYear !== "number") merged.issuedYear = parsed.issuedYear;
  if (typeof merged.itemType !== "string") merged.itemType = parsed.itemType;
  const creators = Array.isArray(source.creators) ? source.creators : parsed.creators;
  merged.creators = creators ?? [];
  const draft = merged as unknown as LiteratureDraft;
  let result = exportLiterature([draft], "bibtex").trim();
  const known = new Set(["title", "abstract", "author", "editor", "translator", "year", "date", "journaltitle", "journal", "eventtitle", "booktitle", "address", "volume", "number", "pages", "doi", "url", "language"]);
  const custom = [...template.matchAll(/(?:,|\{)\s*([A-Za-z][A-Za-z0-9_-]*)\s*=\s*(\{[^{}]*\}|"[^"]*"|[^,}\n]+)/gu)].filter(match => !known.has(match[1]!.toLowerCase()));
  if (custom.length > 0) result = result.replace(/\s*\}\s*$/u, (_match) => "," + custom.map(match => `${match[1]}=${match[2]}`).join(",") + "}");
  return result;
}
function publicationDecision(input: PublicationInput): Decision {
  if (input.kind === "regeneration") {const expected = input.previous.relativePath === input.target ? input.previous.contentHash : null; const unchanged = input.bindingsEmpty && input.supplementalEmpty && input.original === null; const plan: {readonly kind: "unchanged"} | {readonly kind: "conflict"; readonly expected: string | null} | {readonly kind: "register"} = unchanged ? {kind: "unchanged"} : !input.force && input.original?.[1] !== expected ? {kind: "conflict", expected} : {kind: "register"}; return {kind: "bibliographyPublication", decision: {kind: "regeneration", plan}};}
  if (input.kind === "proof") return {kind: "bibliographyPublication", decision: bibliographyProofDecision(input.input)};
  if (input.kind === "legacyRecovery") {if (input.registered) return {kind: "bibliographyPublication", decision: {kind: "legacyRecovery", plan: {kind: "ready", force: false, userPath: null}}}; if (input.referenceIsFile === null) return {kind: "bibliographyPublication", decision: {kind: "legacyRecovery", plan: {kind: "needIsFile", path: "references.bib"}}}; if (!input.referenceIsFile) return {kind: "bibliographyPublication", decision: {kind: "legacyRecovery", plan: {kind: "ready", force: true, userPath: null}}}; if (!input.referenceRead) return {kind: "bibliographyPublication", decision: {kind: "legacyRecovery", plan: {kind: "needReferenceRead", path: "references.bib"}}}; const first = input.probes[0]; if (first === undefined) return {kind: "bibliographyPublication", decision: {kind: "legacyRecovery", plan: {kind: "needExists", path: "bibliography-backup.txt"}}}; if (first[0] !== "bibliography-backup.txt") return publicationRejected({kind: "invalidPath"}); if (!first[1]) return {kind: "bibliographyPublication", decision: {kind: "legacyRecovery", plan: {kind: "ready", force: true, userPath: "local.bib"}}}; for (let index = 1; index < input.probes.length; index++) {const expected = `bibliography-backup-${index + 1}.txt`, probe = input.probes[index]!; if (probe[0] !== expected) return publicationRejected({kind: "invalidPath"}); if (!probe[1]) return {kind: "bibliographyPublication", decision: {kind: "legacyRecovery", plan: {kind: "ready", force: true, userPath: expected}}};} return {kind: "bibliographyPublication", decision: {kind: "legacyRecovery", plan: {kind: "needExists", path: `bibliography-backup-${input.probes.length + 1}.txt`}}};}
  if (input.kind === "verify") return {kind: "bibliographyPublication", decision: {kind: "verified", matches: input.actualSha256 === (input.expected || null)}};
  if (input.kind === "sourcePaths") return {kind: "bibliographyPublication", decision: {kind: "sourcePaths", paths: [...new Set([...input.files.filter(file => file.kind === "tex").map(file => file.relativePath), input.rootPath])]}};
  if (input.kind === "target") {const declared = [...new Set(input.declared.length === 0 ? ["references.bib"] : input.declared)].sort(); const target = declared.includes("references.bib") ? "references.bib" : input.registered.find(pathValue => declared.includes(pathValue)) ?? declared[0]!; return {kind: "bibliographyPublication", decision: {kind: "target", declared, target}};}
  if (input.kind === "declarations") {const values = new Set(input.declared); const uncommented = input.source.split(/\r?\n/u).map(line => line.replace(/(^|\s)%.*$/u, "$1")).join("\n"); for (const match of uncommented.matchAll(/\\(?:bibliography|addbibresource)(?:\s*\[[^\]]*\])?\s*\{([^{}]+)\}/gu)) for (const raw of match[1]!.split(",")) {const name = raw.trim(), pathValue = name.toLowerCase().endsWith(".bib") ? name : `${name}.bib`; try {validateRelativePath(pathValue);} catch {return publicationRejected({kind: "invalidPath"});} values.add(pathValue);} return {kind: "bibliographyPublication", decision: {kind: "declarations", declared: [...values].sort()}};}
  if (input.kind === "supplemental") {const declared = new Set(input.declared), entries: string[] = [], sourcePaths = new Set<string>(); for (const row of input.entries) if (row.memberPaths.every(pathValue => !declared.has(pathValue))) {entries.push(row.bibtexEntry); for (const pathValue of row.memberPaths) sourcePaths.add(pathValue);} return {kind: "bibliographyPublication", decision: {kind: "supplemental", projection: {entries, supportPaths: input.registered.filter(pathValue => sourcePaths.has(pathValue))}}};}
  if (input.kind === "retention") {if (input.preserveImported && input.automatic.length === 0) return {kind: "bibliographyPublication", decision: {kind: "retained", keys: []}}; if (input.sources === null) return {kind: "bibliographyPublication", decision: {kind: "needSources"}}; const known = [...input.imported, ...input.automatic], knownKeys = new Set(known.map(row => row[0])), retained = new Set(input.preserveImported ? input.imported.map(row => row[0]) : []); for (const source of input.sources) {if (/\\(?:[A-Za-z]*cite[A-Za-z]*|nocite)\*?\s*(?:\[[^\]]*\]\s*)*\{([^}]*)\}/gu.test(source)) {const matches = source.matchAll(/\{([^{}]*)\}/gu); for (const match of matches) for (const key of match[1]!.split(",").map(value => value.trim()).filter(Boolean)) {if (key === "*") return {kind: "bibliographyPublication", decision: {kind: "retained", keys: known.map(row => row[0]).sort()}}; if (knownKeys.has(key)) retained.add(key);}}} return {kind: "bibliographyPublication", decision: {kind: "retained", keys: [...retained].sort()}};}
  if (input.kind === "compare") return {kind: "bibliographyPublication", decision: {kind: "compared", result: input.actualSha256 === input.targetSha256 ? {kind: "current"} : input.actualSha256 !== (input.previous || null) ? {kind: "conflict"} : {kind: "write", expected: input.previous || null}}};
  if (input.kind === "content") {const file = input.file; let entries = [...file.entries], support = file.support; if (file.path === file.target) {if (file.automatic === null) return {kind: "bibliographyPublication", decision: {kind: "needAutomatic"}}; const imported = new Set(file.automatic.importedKeys), retained = new Set(file.automatic.retainedKeys); entries = entries.concat(file.supplementalEntries, file.automatic.bindings.filter(binding => !imported.has(binding.citationKey) && retained.has(binding.citationKey)).map(binding => binding.bibtexEntry)); support = `${file.support}\n${file.supplementalSupport}`;} const content = `% Managed by Research Assistant. Edit entries in the bibliography manager.\n${support.trim()}\n${entries.join("\n\n")}\n`, sha256 = createHash("sha256").update(content).digest("hex"); return {kind: "bibliographyPublication", decision: {kind: "content", content: {content, sha256}}};}
  return publicationRejected({kind: "invalidBibtexEntry"});
}
function mutationRejected(reason: object): Decision { return {kind: "bibliographyMutation", decision: {kind: "rejected", reason}} as Decision; }
function mutationValidKey(value: string): boolean {return value.length <= 128 && /^[A-Za-z][A-Za-z0-9_:+.-]*$/u.test(value);}
function mutationDecision(input: MutationInput): Decision {
  if (input.phase === "prepareSearch") return input.scope !== "project" && input.scope !== "library" ? mutationRejected({kind: "invalidManuscript"}) : !input.libraryAvailable ? mutationRejected({kind: "literatureUnavailable"}) : {kind: "bibliographyMutation", decision: {kind: "searchScope", projectOnly: input.scope === "project"}};
  if (input.phase === "projectSearch") return {kind: "bibliographyMutation", decision: {kind: "candidates", items: input.hits.map(hit => ({...hit, warnings: [hit.firstAuthor.trim() === "" ? "缺少作者" : null, hit.issuedYear === null ? "缺少年份" : null, hit.title.trim() === "" ? "缺少标题" : null].filter((value): value is string => value !== null)}))}};
  if (input.phase === "validateDraft") {const draft = input.draft as {title?: unknown}; return typeof draft.title === "string" && draft.title.trim() !== "" ? {kind: "bibliographyMutation", decision: {kind: "accepted"}} : mutationRejected({kind: "bibliography", cause: {kind: "invalidBibtexEntry"}});}
  if (input.phase === "selectLink") {const source = input.entryId.startsWith("binding:") ? input.entryId.slice("binding:".length) : null; return source !== null && source !== input.itemId ? mutationRejected({kind: "citationSourceNotFound"}) : {kind: "bibliographyMutation", decision: {kind: "link", source}};}
  if (input.phase === "bindKey") {const requested = input.requested !== null && mutationValidKey(input.requested) ? input.requested.toLowerCase() : null, imported = input.imported !== null && mutationValidKey(input.imported) ? input.imported.toLowerCase() : null, occupied = new Set(input.occupied.map(value => value.toLowerCase())); let key = input.pinned ?? requested ?? imported ?? "reference"; key = key.toLowerCase(); if (occupied.has(key)) {for (let suffix = 2; ; suffix++) {const candidate = `${key.slice(0, Math.max(1, 128 - String(suffix).length))}${suffix}`; if (!occupied.has(candidate)) {key = candidate; break;}}} return {kind: "bibliographyMutation", decision: {kind: "key", key}};}
  if (input.phase === "removeKeys") {const used = new Set(input.used); return {kind: "bibliographyMutation", decision: {kind: "remove", keys: input.keys.filter(key => !used.has(key))}};}
  if (input.phase === "selectUpdate") {const selected = input.entries.find(entry => entry.id === input.entryId); if (selected === undefined) return mutationRejected({kind: "bibliography", cause: {kind: "invalidBibtexEntry"}}); if (selected.libraryItemId !== null && !input.libraryAvailable) return mutationRejected({kind: "literatureUnavailable"}); const fields = ["itemType", "title", "abstractText", "issuedYear", "containerTitle", "conferenceName", "proceedingsTitle", "place", "volume", "issue", "pages", "doi", "url", "language", "creators"], patch: Record<string, JsonValue> = {}; const draft = input.draft as Record<string, JsonValue>, current = selected.current as Record<string, JsonValue>; for (const field of fields) if (!isDeepStrictEqual(draft[field] ?? null, current[field] ?? null)) patch[field] = draft[field] ?? null; return {kind: "bibliographyMutation", decision: {kind: "updateSelection", selected: selected.current, patch}};}
  if (input.phase === "update") {
    if (input.linked !== null) return mutationRejected({kind: "managedBibliography", cause: "文献库条目请在对照中更新"});
    if (input.current !== input.expected) return mutationRejected({kind: "fileConflict"});
    const selected = jsonObject(input.selected);
    const patch = jsonObject(input.patch as unknown as JsonValue);
    const template = selected?.rawBibtex;
    if (typeof template !== "string" || patch === null) return mutationRejected({kind: "bibliography", cause: {kind: "invalidBibtexEntry"}});
    try {
      const next = libraryBibtex(template, input.key, {...selected, ...patch});
      return {kind: "bibliographyMutation", decision: {kind: "text", text: next}};
    } catch (cause) { return mutationRejected({kind: "bibliography", cause: {kind: "invalidBibtexEntry"}}); }
  }
  return mutationRejected({kind: "bibliography", cause: {kind: "invalidBibtexEntry"}});
}
function adoptionRejected(reason: object): Decision {return {kind: "bibliographyAdoption", decision: {kind: "rejected", reason}} as Decision;}
function adoptionToken(value: unknown): string {return typeof value === "string" ? [...value].filter(char => /[\p{L}\p{N}]/u.test(char)).join("").toLowerCase() : "";}
function adoptionDecision(input: AdoptionInput): Decision {
  if (input.kind === "resourcePath") return {kind: "bibliographyAdoption", decision: {kind: "resourcePath", fileKind: fileKindPolicyKind(FILE_KIND_POLICY, input.relativePath), managedBibliography: input.relativePath.trim().toLowerCase().endsWith(".bib")}};
  if (input.kind === "publication") return {kind: "bibliographyAdoption", decision: {kind: "publicationChosen", result: input.always ? "publish" : input.proofCurrent === null ? "needProof" : input.proofCurrent ? "verify" : "publish"}};
  if (input.kind === "selectFile") {if (!input.file.relativePath.trim().toLowerCase().endsWith(".bib") || input.known) return {kind: "bibliographyAdoption", decision: {kind: "selected", result: "skip"}}; if (input.file.relativePath === "references.bib") return {kind: "bibliographyAdoption", decision: {kind: "selected", result: input.generated.kind === "unqueried" ? "needGeneratedHash" : input.generated.value === input.file.sha256 ? "skip" : "read"}}; return {kind: "bibliographyAdoption", decision: {kind: "selected", result: "read"}};}
  if (input.kind === "validateEntry") {if (input.originals === null || input.originals.some(([pathValue]) => pathValue === input.path) || input.entry.key === input.entry.originalKey || !input.files.some(file => file.kind === "tex")) return {kind: "bibliographyAdoption", decision: {kind: "entryAccepted"}}; return adoptionRejected({kind: "bibliographyImport", cause: `引用键 ${input.entry.originalKey} 需要迁移；原文件已保留，请通过项目导入统一规范化`});}
  if (input.kind === "matchLibrary") {const draft = input.draft as any; const author = (value: any): string => {const creators = value?.creators; return Array.isArray(creators) && creators.length > 0 ? adoptionToken(creators[0]?.familyName) : "";}; const matches = input.candidates.filter(candidate => {const item = candidate as any; return input.exactDoi || ((input.normalizedDoi === "" || typeof item.doi !== "string" || item.doi === "") && adoptionToken(item.title) === adoptionToken(draft.title) && item.issuedYear === draft.issuedYear && author(draft) !== "" && author(item) === author(draft));}); return {kind: "bibliographyAdoption", decision: {kind: "libraryMatched", item: matches.length === 1 ? {some: matches[0]} : null}};}
  if (input.kind === "normalizeBinding") {
    try {
      if (!bibliographyKey(input.key) || rawBibtexEntries(input.entry).length !== 1) throw new Error("invalid BibTeX entry");
      return {kind: "bibliographyAdoption", decision: {kind: "canonicalEntry", text: rewriteBibtexKey(input.entry.trim(), input.key)}};
    } catch { return adoptionRejected({kind: "invalidBibtexEntry"}); }
  }
  if (input.kind === "fromLibrary") {
    if (input.template === null) return adoptionRejected({kind: "invalidBibtexEntry"});
    try { return {kind: "bibliographyAdoption", decision: {kind: "canonicalEntry", text: libraryBibtex(input.template, input.key, input.item)}};
    } catch { return adoptionRejected({kind: "invalidBibtexEntry"}); }
  }
  if (input.kind === "canonicalEntry") {
    if (input.library === null) return {kind: "bibliographyAdoption", decision: {kind: "canonicalEntry", text: input.entry.normalized}};
    try {
      const metadata = jsonObject(input.entry.metadata);
      const raw = typeof metadata?.rawBibtex === "string" ? metadata.rawBibtex : input.entry.normalized;
      return {kind: "bibliographyAdoption", decision: {kind: "canonicalEntry", text: libraryBibtex(raw, input.entry.key, input.library.some)}};
    } catch { return adoptionRejected({kind: "invalidBibtexEntry"}); }
  }
  if (input.kind === "parse") {
    try { return {kind: "bibliographyAdoption", decision: {kind: "parsed", files: parseImportedFiles(input.physicalFiles, input.originals, input.occupied, input.originals !== null)}}; }
    catch (cause) { return adoptionRejected(bibliographyError(cause)); }
  }
  if (input.kind === "normalizeResources") {
    try {
      const parsed = parseImportedFiles(input.sources, null, input.occupied, true);
      const mapping: Record<string, string> = {};
      for (const file of parsed) for (const entry of file.entries) if (entry.key !== entry.originalKey) mapping[entry.originalKey] = entry.key;
      const occupied = new Set(input.occupied);
      const documentMapping = Object.fromEntries(Object.entries(mapping).filter(([old]) => !occupied.has(old)));
      const files = parsed.map(file => [file.path, `${file.support}\n${file.entries.map(entry => entry.normalized).join("\n\n")}\n`] as const);
      return {kind: "bibliographyAdoption", decision: {kind: "resourcesNormalized", plan: {files, mapping, documentMapping}}};
    } catch (cause) { return adoptionRejected(bibliographyError(cause)); }
  }
  if (input.kind === "resourceSource") {
    try {
      const text = rewriteCitationKeys(input.source, input.mapping);
      if (input.existing && text !== input.source) return adoptionRejected({kind: "bibliographyImport", cause: "现有正文使用了需要规范化的引用键。请通过项目导入同时迁移正文；本次资源未导入。"});
      return {kind: "bibliographyAdoption", decision: {kind: "resourceSource", text}};
    } catch { return adoptionRejected({kind: "invalidBibtexEntry"}); }
  }
  return adoptionRejected({kind: "invalidBibtexEntry"});
}
function rekeyRejected(reason: object): Decision {return {kind: "bibliographyRekey", decision: {kind: "rejected", reason}} as Decision;}
function rekeySource(source: string, mapping: Readonly<Record<string, string>>): string {return source.replace(/(\\(?:[A-Za-z]*cite[A-Za-z]*|nocite)\*?\s*(?:\[[^\]]*\]\s*)*\{)([^}]*)(\})/gu, (_all, prefix: string, keys: string, suffix: string) => `${prefix}${keys.split(",").map(key => mapping[key.trim()] ?? key.trim()).join(",")}${suffix}`);}
function rekeyDecision(input: RekeyInput): Decision {
  if (input.phase === "mapping") {const identities = new Set<string>(), keys = new Set<string>(), mapping: Record<string, string> = {}; for (const assignment of input.assignments) {if (!mutationValidKey(assignment.to) || !mutationValidKey(assignment.baseKey) || identities.has(assignment.referenceId) || keys.has(assignment.to)) return rekeyRejected({kind: "bibliography", cause: {kind: "invalidBibtexEntry"}}); identities.add(assignment.referenceId); keys.add(assignment.to); const entry = input.entries.find(row => row.id === assignment.referenceId); if (entry === undefined) return rekeyRejected({kind: "citationSourceNotFound"}); if (entry.citationKey === assignment.to) continue; if (entry.citationKey !== assignment.from) return rekeyRejected({kind: "project", cause: "checkpointConflict"}); mapping[assignment.from] = assignment.to;} for (const entry of input.entries) if (!identities.has(entry.id) && keys.has(entry.citationKey)) return rekeyRejected({kind: "bibliography", cause: {kind: "invalidBibtexEntry"}}); return {kind: "bibliographyRekey", decision: {kind: "mapping", mapping}};}
  if (input.phase === "source") return {kind: "bibliographyRekey", decision: {kind: "source", text: rekeySource(input.source, input.mapping)}};
  if (input.phase === "temporaryOwners") return {kind: "bibliographyRekey", decision: {kind: "temporaryOwners", owners: input.keys.filter(([, key]) => input.mapping[key] !== undefined).map(([owner]) => owner)}};
  if (input.phase === "canonical") return {kind: "bibliographyRekey", decision: {kind: "canonical", key: input.mapping[input.key] ?? input.key, text: rekeySource(input.source, input.mapping)}};
  if (input.record === null) return {kind: "bibliographyRekey", decision: {kind: "checkpoint", checkpoint: null}};
  const invalid = checkpointInvalid(input.record.checkpoint); if (invalid !== null || input.record.checkpoint.manuscriptId !== input.manuscriptId || input.record.checkpoint.relativePath !== input.relativePath) return rekeyRejected({kind: "project", cause: invalid ?? "invalidCheckpoint"}); if (input.record.checkpoint.saveIntent !== null || input.record.checkpoint.savedSha256 !== input.actualSha256 || input.record.checkpoint.content !== input.text) return rekeyRejected({kind: "project", cause: "checkpointConflict"}); const nextContent = rekeySource(input.next, input.mapping), nextBaseline = rekeySource(input.record.checkpoint.reviewBaseline, input.mapping), changed = nextContent !== input.record.checkpoint.content || nextBaseline !== input.record.checkpoint.reviewBaseline; if (!changed) return {kind: "bibliographyRekey", decision: {kind: "checkpoint", checkpoint: null}}; const checkpoint = {...input.record.checkpoint, version: input.record.checkpoint.version + 1n, savedVersion: input.record.checkpoint.version + 1n, content: nextContent, reviewBaseline: nextBaseline, savedSha256: createHash("sha256").update(nextContent).digest("hex")}; return {kind: "bibliographyRekey", decision: {kind: "checkpoint", checkpoint}};
}
function entriesRejected(reason: object): Decision {return {kind: "bibliographyEntries", decision: {kind: "rejected", reason}} as Decision;}
function entriesDecision(input: EntryInput): Decision {
  if (input.kind === "prepareImported") {
    try {
      const parsed = parseBibtex(`${input.support}\n${input.rows.map(row => row.bibtexEntry).join("\n")}`);
      const byKey = new Map(parsed.map(draft => [draft.bibtexKey, draft]));
      return {kind: "bibliographyEntries", decision: {kind: "importedPrepared", entries: input.rows.map(row => ({manuscriptId: input.manuscriptId, record: row, current: (byKey.get(row.citationKey) ? {some: {...byKey.get(row.citationKey), bibtexKey: row.citationKey} as unknown as JsonValue} : null)}))}};
    } catch (cause) { return entriesRejected({kind: "bibliographyImport", cause: cause instanceof Error ? cause.message : String(cause)}); }
  }
  if (input.kind === "finishImported") {if (input.entry.current === null) return entriesRejected({kind: "invalidBibtexEntry"}); const record = input.entry.record; return {kind: "bibliographyEntries", decision: {kind: "entry", entry: {id: record.id, manuscriptId: input.entry.manuscriptId, citationKey: record.citationKey, baseKey: input.baseKey, originalKey: record.originalKey, originalBibtex: record.originalBibtex, bibtexEntry: record.bibtexEntry, imported: input.imported, current: input.entry.current, libraryItemId: record.libraryItemId, libraryItem: input.libraryItem, paths: input.paths}}};}
  if (input.kind === "prepareAutomatic") {
    if (input.occupiedKeys.includes(input.binding.citationKey)) return {kind: "bibliographyEntries", decision: {kind: "automaticPrepared", entry: null}};
    try {
      const draft = parseBibtex(input.binding.bibtexEntry)[0];
      if (draft === undefined) throw new Error("invalid BibTeX entry");
      return {kind: "bibliographyEntries", decision: {kind: "automaticPrepared", entry: {manuscriptId: input.manuscriptId, referenceId: `binding:${input.binding.literatureItemId}`, binding: input.binding, metadata: {...draft, bibtexKey: input.binding.citationKey, rawBibtex: input.binding.bibtexEntry} as unknown as JsonValue, readLibrary: input.binding.state === "active"}}};
    } catch { return entriesRejected({kind: "invalidBibtexEntry"}); }
  }
  const entry = input.entry; const libraryItem = entry.readLibrary ? input.libraryItem : null; return {kind: "bibliographyEntries", decision: {kind: "entry", entry: {id: entry.referenceId, manuscriptId: entry.manuscriptId, citationKey: entry.binding.citationKey, baseKey: input.baseKey, originalKey: entry.binding.citationKey, originalBibtex: entry.binding.bibtexEntry, bibtexEntry: entry.binding.bibtexEntry, imported: entry.metadata, current: entry.metadata, libraryItemId: entry.binding.literatureItemId, libraryItem, paths: ["references.bib"]}}};
}

function fileChangeDecision(request: {readonly kind: "rename"; readonly manuscriptId: string; readonly fromPath: string; readonly toPath: string} | {readonly kind: "delete"; readonly manuscriptId: string; readonly relativePath: string}):
  {readonly kind: "fileChangePrepared"; readonly request: typeof request} | {readonly kind: "rejected"; readonly reason: {readonly managedBibliography: string}} {
  const paths = request.kind === "rename" ? [request.fromPath, request.toPath] : [request.relativePath];
  const managed = paths.find(pathValue => pathValue.trim().toLowerCase().endsWith(".bib"));
  return managed === undefined ? {kind: "fileChangePrepared", request} : {kind: "rejected", reason: {managedBibliography: managed}};
}

function fileChangePlanDecision(request: {readonly kind: "rename"; readonly manuscriptId: string; readonly fromPath: string; readonly toPath: string} | {readonly kind: "delete"; readonly manuscriptId: string; readonly relativePath: string}, rows: DataRows): Decision {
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

function creationDecision(manuscriptId: string, draft: {readonly projectId: string | null; readonly title: string; readonly rootPath: string | null}): Decision {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(manuscriptId) || /^0{8}-0{4}-0{4}-0{4}-0{12}$/u.test(manuscriptId)) return {kind: "rejected", reason: "invalidManuscript"};
  const title = draft.title.trim(), rootPath = draft.rootPath ?? "main.tex";
  let metadata: MetadataDecision;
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
