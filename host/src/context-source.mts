/** Reading the manuscript files of an Agent context: the decisions of this package,
 * and the row readers its other project decisions share with them. The host answers
 * the ProjectFiles protocol with these functions, one decision per request; the
 * backend's context source operation runs the same functions where it reads the file. */
import {createHash} from "node:crypto";
import {encodeJsonValue} from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/json-wire.js";
import type {DataRows, DataValue} from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/data.js";
import type {ContextDecision, ContextInput, WritingContextError, WritingContextRequest} from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/writing-context.js";
import type {ContextText} from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/agent-shapes.js";
import type {Decision, Manuscript, ManuscriptFile} from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/writing-project.js";
import {validateRelativePath} from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/resource-path.js";

export function projectFromRow(row: readonly {readonly kind: string; readonly value: unknown}[], index: number, manuscriptId?: string): Manuscript {
  if (row.length !== 7) throw new Error(`writing_host_input_invalid: manuscript row ${index} has invalid columns`);
  const values = row.map((value, column) => {
    if (value.kind !== "text") throw new Error(`writing_host_input_invalid: manuscript row column ${column} requires text`);
    if (typeof value.value !== "string") throw new Error(`writing_host_input_invalid: manuscript row column ${column} requires text`);
    return value.value;
  });
  const [id, projectId, title, rootPath, status, createdAt, updatedAt] = values;
  // The row has seven columns; the first check is for a reader that treats a column as possibly absent.
  if (id === undefined || manuscriptId !== undefined && id !== manuscriptId || projectId === undefined || title === undefined || rootPath === undefined || status === undefined || createdAt === undefined || updatedAt === undefined) {
    throw new Error("writing_host_input_invalid: manuscript has another identity");
  }
  return {id, projectId, title, rootPath, status, createdAt, updatedAt};
}

export function readProject(rows: DataRows, manuscriptId: string): Manuscript | undefined {
  if (rows.rows.length > 1) throw new Error("writing_host_input_invalid: manuscript has multiple rows");
  const row = rows.rows[0];
  if (row === undefined) return undefined;
  const manuscript = projectFromRow(row, 0, manuscriptId);
  return manuscript;
}

export function rowText(row: readonly DataValue[], column: number, group: string, index: number): string {
  const value = row[column];
  if (value?.kind !== "text") throw new Error(`writing_host_input_invalid: ${group} row ${index} column ${column} requires text`);
  return value.value;
}

export function rowInteger(row: readonly DataValue[], column: number, group: string, index: number): bigint {
  const value = row[column];
  if (value?.kind !== "integer") throw new Error(`writing_host_input_invalid: ${group} row ${index} column ${column} requires integer`);
  return value.value;
}

export function rowsFiles(rows: DataRows, manuscriptId: string): readonly ManuscriptFile[] {
  return rows.rows.map((row, index) => {
    if (row.length !== 6) throw new Error(`writing_host_input_invalid: file row ${index} has invalid columns`);
    const id = rowText(row, 0, "file", index);
    if (id !== manuscriptId) throw new Error("writing_host_input_invalid: file has another manuscript identity");
    return {manuscriptId: id, relativePath: rowText(row, 1, "file", index), kind: rowText(row, 2, "file", index), sizeBytes: rowInteger(row, 3, "file", index), sha256: rowText(row, 4, "file", index), modifiedAt: rowText(row, 5, "file", index)};
  });
}

export function filesDecision(manuscriptId: string, manuscriptRows: DataRows, files: DataRows | null): Decision {
  if (readProject(manuscriptRows, manuscriptId) === undefined) return {kind: "rejected", reason: "manuscriptNotFound"};
  if (files === null) throw new Error("writing_host_input_invalid: files snapshot missing");
  return {kind: "files", files: rowsFiles(files, manuscriptId)};
}

export const MAX_CONTEXT_BYTES = 8n * 1024n * 1024n;
/** Why this package refuses to read a context source. */
export type ContextRejection = Extract<WritingContextError, "invalidInput" | "conflict" | "unavailable" | "budget">;
export function contextRejected(reason: ContextRejection): Decision { return {kind: "context", decision: {phase: "rejected", reason}}; }
export function contextValidate(request: WritingContextRequest): "invalidInput" | "budget" | null {
  if (request.files.length === 0 || request.files.length > 256) return "invalidInput";
  const paths = new Set<string>(); let bytes = 0n;
  for (const file of request.files) {try {validateRelativePath(file.relativePath);} catch {return "invalidInput";} if (paths.has(file.relativePath) || !/^[0-9a-f]{64}$/iu.test(file.expectedDiskSha256)) return "invalidInput"; paths.add(file.relativePath); if (file.buffer !== null) bytes += BigInt(Buffer.byteLength(file.buffer.text, "utf8")); if (bytes > MAX_CONTEXT_BYTES) return "budget";}
  return null;
}
function utf16Offset(text: string, target: bigint): number | null {let units = 0n; for (let index = 0; index < text.length;) {if (units === target) return index; const code = text.codePointAt(index)!; const width = code > 0xffff ? 2n : 1n; units += width; index += code > 0xffff ? 2 : 1; if (units > target) return null;} return units === target ? text.length : null;}
export function contextDecision(input: ContextInput): Decision {
  if (input.phase === "validate") {const reason = contextValidate(input.request); return reason === null ? {kind: "context", decision: {phase: "validated"}} : contextRejected(reason);}
  if (input.phase === "currentFile") {const row = input.rows.rows[0]; if (row?.length !== 1 || row[0]?.kind !== "text") return contextRejected("unavailable"); return {kind: "context", decision: {phase: "currentFile", request: {manuscriptId: input.manuscriptId, files: [{relativePath: input.relativePath, expectedDiskSha256: row[0].value, buffer: null, selection: null}]}}};}
  if (input.phase === "project") {const project = readProject(input.rows, input.manuscriptId); return project?.status === "active" ? {kind: "context", decision: {phase: "projectAccepted"}} : contextRejected("unavailable");}
  if (input.phase === "registered") return input.files.some(file => file.relativePath === input.relativePath && file.kind !== "image") ? {kind: "context", decision: {phase: "registered"}} : contextRejected("unavailable");
  const file = input.file; if (input.diskHash.toLowerCase() !== file.expectedDiskSha256.toLowerCase()) return contextRejected("conflict");
  const fullText = file.buffer?.text ?? input.disk; const materializedBytes = Math.max(Buffer.byteLength(input.disk, "utf8"), file.buffer === null ? 0 : Buffer.byteLength(file.buffer.text, "utf8")); let start = 0, end = fullText.length;
  if (file.selection !== null) {if (file.selection.startUtf16 >= file.selection.endUtf16) return contextRejected("invalidInput"); const left = utf16Offset(fullText, file.selection.startUtf16), right = utf16Offset(fullText, file.selection.endUtf16); if (left === null || right === null || left >= right) return contextRejected("invalidInput"); start = left; end = right;}
  const text = fullText.slice(start, end), usedBytes = input.usedBytes + BigInt(materializedBytes); if (usedBytes > MAX_CONTEXT_BYTES) return contextRejected("budget");
  const revision = `sha256:${createHash("sha256").update(fullText).digest("hex")}`, sourceId = `writing:${createHash("sha256").update(`${input.manuscriptId}/${file.relativePath}`).digest("hex")}`;
  const source: ContextText = {sourceId, kind: "manuscript", resourceId: file.relativePath, revision, anchor: Buffer.from(encodeJsonValue({manuscriptId: input.manuscriptId, diskSha256: input.diskHash, bufferRevision: file.buffer?.revision ?? null, startUtf16: file.selection?.startUtf16 ?? null, endUtf16: file.selection?.endUtf16 ?? null})).toString("utf8"), text};
  return {kind: "context", decision: {phase: "materialized", source, usedBytes}};
}

/** What the read needs from outside: the rows of this package's tables, and the file. */
export interface ContextSourceRead {
  readonly manuscriptId: string;
  readonly relativePath: string;
  /** The registered digest of the file, as `project-context-current-file` selects it. */
  current(): Promise<DataRows>;
  project(): Promise<DataRows>;
  files(): Promise<DataRows>;
  /** The file as it is on disk: its text and the digest of those bytes. */
  disk(): Promise<readonly [string, string]>;
}
export type ContextSourceResult = {readonly ok: true; readonly sources: readonly ContextText[]} | {readonly ok: false; readonly rejection: ContextRejection};
type PhaseDecision<Phase extends ContextDecision["phase"]> = Extract<ContextDecision, {phase: Phase}>;

/** The decisions of reading one file for a context, in the order the host is asked
 * for them: which file is current, that the request, the project and the file are
 * valid, then the source made of what is on disk. */
export async function readContextSource(read: ContextSourceRead): Promise<ContextSourceResult> {
  const refused = (rejection: ContextRejection): ContextSourceResult => ({ok: false, rejection});
  const decided = <Phase extends ContextDecision["phase"]>(input: ContextInput, phase: Phase): PhaseDecision<Phase> | ContextRejection => {
    const decision = contextDecision(input);
    return decision.kind !== "context" ? "unavailable" : decision.decision.phase === "rejected" ? decision.decision.reason
      : decision.decision.phase === phase ? decision.decision as PhaseDecision<Phase> : "unavailable";
  };
  const current = decided({phase: "currentFile", manuscriptId: read.manuscriptId, relativePath: read.relativePath, rows: await read.current()}, "currentFile");
  if (typeof current === "string") return refused(current);
  const request = current.request;
  const validated = decided({phase: "validate", request}, "validated");
  if (typeof validated === "string") return refused(validated);
  const projectRows = await read.project();
  const project = decided({phase: "project", manuscriptId: read.manuscriptId, rows: projectRows}, "projectAccepted");
  if (typeof project === "string") return refused(project);
  const listed = filesDecision(read.manuscriptId, projectRows, await read.files());
  if (listed.kind !== "files") return refused("unavailable");
  const sources: ContextText[] = [];
  let usedBytes = 0n;
  for (const file of request.files) {
    const registered = decided({phase: "registered", relativePath: file.relativePath, files: listed.files.filter(entry => entry.relativePath === file.relativePath)}, "registered");
    if (typeof registered === "string") return refused(registered);
    let disk: readonly [string, string];
    try {disk = await read.disk();} catch {return refused("unavailable");}
    const materialized = decided({phase: "materialize", manuscriptId: read.manuscriptId, file, disk: disk[0], diskHash: disk[1], usedBytes}, "materialized");
    if (typeof materialized === "string") return refused(materialized);
    usedBytes = materialized.usedBytes;
    sources.push(materialized.source);
  }
  return {ok: true, sources};
}
