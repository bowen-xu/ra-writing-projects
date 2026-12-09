import {createInterface} from "node:readline";
import {createHash} from "node:crypto";
import {stdin, stdout} from "node:process";
import {closeSync, constants, fchmodSync, fsyncSync, lstatSync, openSync, readFileSync, readdirSync, readSync, statSync, unlinkSync, writeSync} from "node:fs";
import {realpathSync} from "node:fs";
import {readdir, stat} from "node:fs/promises";
import path from "node:path";
import {pathToFileURL} from "node:url";
import * as projects from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/project-files-protocol.js";
import * as preview from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/protocol.js";
import {readJson, writeJson} from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/streaming-payload.js";
import {InputSerde, OutputSerde, inputOperation, type Input, type Output} from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/writing-project.js";
import {fileKindPolicyKind} from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/writing-file.js";
import type {FileSavePreparation, WritingNotePreparation} from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/writing-file.js";
import {validateRelativePath} from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/resource-path.js";
import type {DataRows, DataValue} from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/data.js";
import {NoteDocumentSerde, type NoteDocumentAnalysis} from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/note-document.js";
import {DocumentCheckpointSerde, type CheckpointInput, type CheckpointRecord, type CheckpointWrite, type DocumentCheckpoint} from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/writing-checkpoint.js";
import type {ContextInput} from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/writing-context.js";
import type {ContextText} from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/agent-shapes.js";
import type {Input as CompileInput} from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/writing-compile/decisions.js";
import {bibliographyProofDecision} from "./publication-proof.mts";
import {bibliographyRegenerationDecision} from "./bibliography-regeneration.mts";
import {parseInverseCandidates} from "./compile-synctex.mts";
import {contextDecision, filesDecision, projectFromRow, readProject, rowInteger, rowText, rowsFiles} from "./context-source.mts";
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
      : input.kind === "hostFiles"
        ? hostFilesDecision(input.manuscriptId, input.rows)
      : input.kind === "citationMetadata"
        ? citationMetadataDecision(input.metadataKind, input.manuscriptId, input.manuscript, input.data)
      : input.kind === "checkpoint"
        ? checkpointDecision(input.input)
      : input.kind === "context"
        ? contextDecision(input.input)
      : input.kind === "compile"
        ? compileDecision(input.input)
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

function projectDecision(rows: DataRows, manuscriptId: string): {readonly kind: "project"; readonly manuscript: Manuscript} | {readonly kind: "rejected"; readonly reason: "manuscriptNotFound"} {
  if (rows.rows.length > 1) throw new Error("writing_host_input_invalid: manuscript has multiple rows");
  const row = rows.rows[0];
  return row === undefined ? {kind: "rejected", reason: "manuscriptNotFound"} : {kind: "project", manuscript: projectFromRow(row, 0, manuscriptId)};
}

function readExists(rows: DataRows, group: string): boolean {
  if (rows.rows.length !== 1 || rows.rows[0]?.length !== 1) throw new Error(`writing_host_input_invalid: ${group} snapshot shape`);
  const value = rows.rows[0]?.[0];
  if (value?.kind !== "integer" || typeof value.value !== "bigint") throw new Error(`writing_host_input_invalid: ${group} requires integer`);
  return value.value !== 0n;
}

function rowOptionalText(row: readonly DataValue[], column: number, group: string, index: number): string | null {
  const value = row[column];
  if (value?.kind === "null") return null;
  if (value?.kind !== "text") throw new Error(`writing_host_input_invalid: ${group} row ${index} column ${column} requires text or null`);
  return value.value;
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
  if (input.phase === "inverseCandidates") {const candidates = parseInverseCandidates(input.rawOutput); return {kind: "compile", decision: {kind: "inverseCandidates", candidates}};}
  if (input.phase === "inverseResolved") return input.locations.length > 0 ? {kind: "compile", decision: {kind: "inverseLocations", locations: input.locations}} : {kind: "compile", decision: {kind: "rejected", reason: input.invalidInput && !input.generatedInput ? "invalidPath" : "synctexNoResult"}};
  const status = input.state === "cancelled" ? "cancelled" : input.state === "timedOut" ? "timedOut" : input.successful ? "succeeded" : "failed"; const diagnostics = [...compileDiagnostics(input.rawOutput), ...(status === "failed" && !compileDiagnostics(input.rawOutput).some(item => item.severity === "error") ? [{severity: "error", message: "LaTeX 编译失败，请查看原始日志", file: null, line: null, column: null}] : [])]; return {kind: "compile", decision: {kind: "completion", status, diagnostics}};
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
  // Leaving the loop does not close readline. A failed request must release
  // stdin so this process exits and Core observes the failure at once instead
  // of waiting out its request deadline on a host that will never answer.
  try {
    for await (const line of lines) {
      if (line.length === 0) throw new Error("writing_host_protocol_invalid");
      const request = projects.decodeRequest(new TextEncoder().encode(line));
      const response = await host.handle(request, inputRoot);
      // The SDK wire encoder already appends the framing newline. Adding a second
      // one creates an empty request on the next readline turn and poisons the
      // host before Core can consume the response.
      stdout.write(new TextDecoder().decode(projects.encodeResponse(response)));
      if (response.body.kind === "shutdownComplete") break;
    }
  } finally {lines.close();}
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  run().catch(cause => {console.error(cause instanceof Error ? cause.message : String(cause)); process.exitCode = 2;});
}
