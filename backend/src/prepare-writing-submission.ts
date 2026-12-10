/** The preparation of a writing submission, in a transaction of this package (plan 5.18,
 * fourth step). Core states the request and the identity of the receipt it computed, and —
 * when it asks for a preparation — the host's part of the record: the frozen application
 * facts (the remote-compaction freeze, the application skills and their prompts, the user
 * input, the text and the model) and the user layer of the configuration directory. What
 * the preparation is for is stated with it: the revision of the conversation a manual
 * compaction is prepared against (`compactRevision`), or the queue's part of a preparation
 * of one of the queue's families — a queued message's preview or a queued compaction — (the
 * input it claims, the revisions it expects and Core's frozen command of the request). This
 * package decides the manuscript's scope and materializes the parts of its own kind — the
 * file context, the workspace instruction layers and configuration, the workspace skills and
 * their prompts, with the trust Core keeps matched against the identity of the workspace —
 * and settles Core's records through the `core.agent-sessions` participant: the receipt with
 * its epoch, the submission with its grants, and — with the submission, in the same step —
 * the queue's admission before the record and its records after it. Selections of other
 * kinds are materialized by the shared engine, which the package asks (`materializeContext`),
 * as they are its to read.
 *
 * The workspace instruction layers, configuration and skills of a trusted workspace are
 * materialized by `preparation-instructions.ts` over the file primitives, with the trust
 * Core keeps matched against the workspace identity and the user layer of the resolution
 * chain frozen by the host (`userLayer`, as Core states it beside the request).
 *
 * A failure of records is reported with the class of the host's SQL operations (`invalid`,
 * `conflict`, `corrupt`, `unavailable`), the phase of its step and a cause without private
 * data; `unbound` ends the request as unbound and `invalid_input` as invalid. The phases and
 * the causes are the ones the host's own preparation gave the same refusals while it
 * materialized the submission itself (`MATERIALIZATION` for a refusal of the materialization,
 * the record's step for Core's), because the application reads a failed preparation as rejected
 * by them. */
import {createHash} from "node:crypto";
import {BackendFailure, type JsonValue, type OperationContext, type OperationHandler} from "@research-assistant/workbench-backend-sdk/plugin-backend";
import {decodeJsonValue, encodeJsonValue, isJsonObject, type JsonValue as WireJsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {ContextText} from "@research-assistant/workbench-backend-sdk/agent-shapes";
import type {WritingContextFile} from "./sdk-contracts/writing-context";
import {PREPARE_WRITING_SUBMISSION, LOOKUP_WRITING_PREPARATION} from "./operation-specs.ts";
import {decodeManuscript, textParam} from "./rows.ts";
import {workspaceFs, materializeWorkspaceInstructions, layerOf, wireSnapshots, LayerError, type Layer, type TrustState} from "./preparation-instructions.ts";
import {
  buildManuscriptGrant, canonicalJson, expandManuscriptGroup, grantOtherManuscriptResource,
  materializeCurrentOwnFile, materializeRequestedFiles, resolveOwnMentions, type Fence,
} from "./prepare-writing-resources.ts";

const SESSIONS = "core.agent-sessions";
const invalid = (message: string): BackendFailure => new BackendFailure("invalid_input", message);
const unbound = (message: string): BackendFailure => new BackendFailure("unbound", message);
function isRecord(value: unknown): value is {readonly [key: string]: JsonValue} {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function object(value: JsonValue | undefined, message: string): {readonly [key: string]: JsonValue} {
  if (!isRecord(value)) throw invalid(message);
  return value;
}
function string(record: {readonly [key: string]: JsonValue}, field: string, message: string): string {
  const value = record[field];
  if (typeof value !== "string") throw invalid(message);
  return value;
}
function list(record: {readonly [key: string]: JsonValue}, field: string, message: string): readonly JsonValue[] {
  const value = record[field];
  if (!Array.isArray(value)) throw invalid(message);
  return value;
}

/** The classes of a records failure, as the host's SQL operations report them. */
const CLASSES = ["invalid", "conflict", "corrupt", "unavailable"] as const;
type Class = (typeof CLASSES)[number];
const isClass = (code: string): code is Class => (CLASSES as readonly string[]).includes(code);
/** A failure of the records, with the phase of the step and a cause the host names. */
const failed = (kind: Class, phase: string, cause: string, fence: Fence | null): BackendFailure =>
  new BackendFailure(kind, "提交准备的记录未能结算。", {code: `${kind}`, phase, safeCause: cause,
    ...(fence === null ? {} : {epoch: fence.epoch, sqlFence: fence.sqlFence})});
/** The steps of a preparation, as the host's own preparation named them: the materialization —
 * the manuscript's files, the workspace instruction layers and the selections of other kinds —
 * and the record Core settles. The application reads a failed preparation as rejected — one
 * that left nothing behind — only by the materialization's phase with a class and a cause it
 * documents for it, or by the scope's; by any other name it is an outcome the application
 * cannot confirm. */
const RECORD = "workspace-prepare", MATERIALIZATION = "workspace-prepare-materialize";
/** The names this preparation gives a refusal of its record's content where Core's participant
 * reports names of its own. The class stays. */
const RECORD_REFUSALS: ReadonlyMap<string, string> = new Map([
  ["submission_input_invalid", "workspace_input_invalid"], ["submission_context_invalid", "workspace_input_invalid"], ["submission_mentions_invalid", "workspace_input_invalid"],
  ["submission_empty", "workspace_context_invalid"], ["submission_mentions_conflict", "workspace_input_changed"], ["submission_conflict", "workspace_input_changed"],
]);
/** A failure Core reported about the record, as this preparation's own failure. Its class
 * stays. One Core placed at a step of its own — the record's SQL (`RECORD-record`), the
 * compaction check (`RECORD-materialize`) — is already in these names. One at the record's
 * step is the materialization's refusal or the grants' failure: the phase of that step and,
 * where this preparation has its own word for it, its cause. A preparation of one of the
 * queue's families is not restated: Core states such a refusal for the family itself. */
function recordFailure(cause: BackendFailure, queue: boolean): BackendFailure {
  const details = cause.details;
  if (queue || !isRecord(details) || details.phase !== RECORD) return cause;
  const named = RECORD_REFUSALS.get(String(details.safeCause));
  const phase = details.safeCause === "submission_grants_unavailable" ? RECORD + "-grants" : MATERIALIZATION;
  return new BackendFailure(cause.code, cause.message, {...details, phase, ...(named === undefined ? {} : {safeCause: named})});
}

/** What Core states when it asks for the preparation of a request. */
interface Preparation {
  readonly conversationId: string;
  readonly requestId: string;
  readonly receipt: {readonly kind: string; readonly version: number; readonly fingerprint: string};
  readonly expectedEpoch: string | null;
  /** The user layer of the configuration directory as Core freezes it — its origin and its
   * instruction patch — or null when the directory has none. */
  readonly userLayer: Layer | null;
  readonly request: {
    readonly text: string;
    readonly manuscript: string;
    readonly userInput: readonly JsonValue[];
    readonly files: readonly WritingContextFile[];
    readonly resources: readonly JsonValue[];
    readonly retrieval: {readonly traceId: string; readonly query: string} | null;
    readonly sessionConfig: JsonValue | null;
    readonly turnConfig: JsonValue | null;
  };
  readonly host: JsonValue | undefined;
  /** The revision of the conversation a manual compaction is prepared against, as Core
   * states it; a preparation of one of the queue's families states none. */
  readonly compaction: {readonly expectedRevision: string | null} | undefined;
  /** The queue's part of a preparation of one of the queue's families, as Core states it:
   * the input it claims, the revisions it expects and Core's frozen command of the request.
   * `expectedRevision` is named only by a queued compaction. */
  readonly queue: {readonly inputId: string; readonly expectedQueueRevision: string; readonly command: string;
    readonly expectedRevision?: string; readonly previousRequestId?: string | null} | undefined;
}
/** A revision as Core states it: the decimal text of the integer SQLite keeps. */
function revision(record: {readonly [key: string]: JsonValue}, field: string, message: string): string {
  const value = string(record, field, message);
  if (!/^(?:0|[1-9][0-9]*)$/u.test(value)) throw invalid(message);
  return value;
}
function preparation(payload: JsonValue): Preparation {
  const stated = object(payload, "提交准备请求无效。");
  const conversationId = string(stated, "conversationId", "会话标识无效。"), requestId = string(stated, "requestId", "提交标识无效。");
  const receipt = object(stated.receipt, "准备标识无效。");
  const kind = string(receipt, "kind", "准备种类无效。"), fingerprint = string(receipt, "fingerprint", "准备指纹无效。");
  if (typeof receipt.version !== "number" || !Number.isInteger(receipt.version) || receipt.version <= 0 || !/^[0-9a-f]{64}$/u.test(fingerprint)) throw invalid("准备标识无效。");
  const request = object(stated.request, "写作提交请求无效。");
  if (string(request, "conversationId", "会话标识无效。") !== conversationId || string(request, "requestId", "提交标识无效。") !== requestId) throw invalid("提交准备请求不一致。");
  const context = object(request.context, "写作上下文无效。");
  const files: WritingContextFile[] = list(context, "files", "写作文件清单无效。").map(file => {
    const entry = object(file, "写作文件清单无效。");
    const bufferRaw = entry.buffer;
    let buffer: WritingContextFile["buffer"] = null;
    if (bufferRaw !== undefined && bufferRaw !== null) {
      const b = object(bufferRaw, "写作缓冲区无效。");
      buffer = {text: string(b, "text", "写作缓冲区无效。"), revision: string(b, "revision", "写作缓冲区无效。")};
    }
    const selectionRaw = entry.selection;
    let selection: WritingContextFile["selection"] = null;
    if (selectionRaw !== undefined && selectionRaw !== null) {
      const s = object(selectionRaw, "写作选区无效。");
      if ((typeof s.startUtf16 !== "number" && typeof s.startUtf16 !== "string") || (typeof s.endUtf16 !== "number" && typeof s.endUtf16 !== "string")) throw invalid("写作选区无效。");
      selection = {startUtf16: BigInt(s.startUtf16), endUtf16: BigInt(s.endUtf16)};
    }
    return {relativePath: string(entry, "relativePath", "稿件路径无效"), expectedDiskSha256: string(entry, "expectedDiskSha256", "文件摘要无效"), buffer, selection};
  });
  const retrievalRaw = request.retrieval;
  const retrieval = retrievalRaw === undefined || retrievalRaw === null ? null : {
    traceId: string(object(retrievalRaw, "检索选择无效。"), "traceId", "检索标识无效。"),
    query: string(object(retrievalRaw, "检索选择无效。"), "query", "检索问题无效。"),
  };
  return {
    conversationId, requestId,
    receipt: {kind, version: receipt.version, fingerprint},
    expectedEpoch: stated.expectedEpoch == null ? null : string(stated, "expectedEpoch", "纪元标识无效。"),
    request: {
      text: string(request, "text", "提交文本无效。"),
      manuscript: typeof context.resourceId === "string" ? context.resourceId : string(context, "manuscriptId", "稿件标识无效"),
      sessionConfig: request.sessionConfig === undefined || request.sessionConfig === null ? null : object(request.sessionConfig, "会话配置无效。") as JsonValue,
      turnConfig: request.turnConfig === undefined || request.turnConfig === null ? null : object(request.turnConfig, "回合配置无效。") as JsonValue,
      userInput: list(request, "userInput", "提交输入无效。"),
      files,
      resources: list(request, "resources", "上下文选择无效。"),
      retrieval,
    },
    host: stated.host,
    userLayer: stated.userLayer === undefined || stated.userLayer === null ? null : layerOf(stated.userLayer, () => {throw invalid("用户配置层无效。");}),
    compaction: stated.compactRevision === undefined || stated.compactRevision === null ? undefined : {expectedRevision: revision(stated, "compactRevision", "压缩期望修订无效。")},
    // The queue's part: stated by the input it claims; a command Core did not state names none.
    queue: stated.inputId === undefined ? undefined : {
      inputId: string(stated, "inputId", "队列输入项标识无效。"),
      expectedQueueRevision: revision(stated, "expectedQueueRevision", "队列期望修订无效。"),
      command: string(stated, "queueCommand", "队列命令无效。"),
      ...(stated.expectedRevision === undefined ? {} : {expectedRevision: revision(stated, "expectedRevision", "压缩期望修订无效。"),
        previousRequestId: stated.previousRequestId === undefined || stated.previousRequestId === null ? null : string(stated, "previousRequestId", "先前的提交标识无效。")}),
    },
  };
}

/** Asks Core's participant. A failure Core reported about the records keeps its class and
 * diagnostics; a conversation that is gone, or not this package's to read, is out of scope. */
async function ask<T>(context: OperationContext, action: string, payload: JsonValue, phase: string, fence: Fence | null): Promise<T> {
  try {return await context.callParticipant(SESSIONS, action, payload) as T;}
  catch (cause) {
    if (cause instanceof BackendFailure) {
      if (isClass(cause.code) || cause.code === "invalid_input") throw cause;
      if (cause.code === "not_found" || cause.code === "plugin_participant_scope_denied") throw unbound("会话未绑定这篇稿件。");
    }
    throw failed("unavailable", phase, "workspace_preparation_unavailable", fence);
  }
}
/** The scope of the session's resource: the manuscript exists and, for a session or for work
 * already admitted, is active — the same judgment the scope check gives. */
async function scope(context: OperationContext, p: Preparation, phase: string, fence: Fence | null, admitted: boolean): Promise<void> {
  try {
    const rows = await context.read("project-get", [textParam(p.request.manuscript)]);
    if (rows.length > 1) throw failed("corrupt", phase, "sql_registration_failed", fence);
    if (rows.length === 0) throw unbound("稿件不存在。");
    const manuscript = decodeManuscript(rows[0]!, p.request.manuscript);
    if (admitted && manuscript.status !== "active") throw unbound("稿件已归档。");
  } catch (cause) {
    throw cause instanceof BackendFailure && (cause.code === "unbound" || isClass(cause.code)) ? cause : failed("unavailable", phase, "workspace_preparation_unavailable", fence);
  }
}
/** Core's own answer about the request, in the phase of the step that asks. */
const lookup = (context: OperationContext, p: Preparation, phase: string, records: boolean): Promise<Settled> => ask(context, "lookupPreparation", {
  operationId: p.requestId, family: p.receipt.kind, version: p.receipt.version, fingerprint: p.receipt.fingerprint,
  conversationId: p.conversationId, requestId: p.requestId, expectedEpoch: p.expectedEpoch, text: p.request.text, userInput: p.request.userInput, phase, records,
}, phase, null);
/** What Core settled for a request, with what it holds when asked (`record`, a submission;
 * `orphaned`, an image manifest without one). */
interface Settled extends Fence {readonly receipt: boolean; readonly record?: boolean; readonly orphaned?: boolean}
/** A saved submission as Core states it to this package. */
interface Saved {readonly turnId: string; readonly sources: readonly {readonly kind: string; readonly resourceId: string; readonly sourceId: string; readonly anchor: JsonValue | null}[]; readonly images: readonly JsonValue[]}
const REPLAYED = {replayed: true} as const, PREPARED = {replayed: false} as const;

/** The manuscript sources name it in their anchors; retrieval traces bind to it once; other sources must be supplemental. */
function sourcesInScope(saved: Saved, manuscript: string): boolean {
  if (saved.sources.length === 0 && saved.images.length === 0) return false;
  let retrievalTrace: string | null = null;
  return saved.sources.every(source => {
    const anchor = source.anchor;
    if (!isRecord(anchor)) return false;
    if (anchor.supplementalContext === true) return true;
    if (source.kind === "manuscript") return anchor.manuscriptId === manuscript;
    if (source.kind === "retrieval") {
      if (typeof anchor.traceId !== "string" || anchor.manuscriptId !== manuscript || source.sourceId !== `retrieval:${anchor.traceId}` || retrievalTrace !== null) return false;
      retrievalTrace = anchor.traceId;
      return true;
    }
    return false;
  });
}
/** A settled submission is checked against the manuscript and supplemental-source rules. */
async function verifySettled(context: OperationContext, p: Preparation, settled: Settled, phase: string): Promise<void> {
  const corrupt = (cause: string) => failed("corrupt", phase, cause, settled);
  const saved = await ask<Saved | null>(context, "readSubmission", {conversationId: p.conversationId, requestId: p.requestId}, phase, settled);
  if (saved === null || typeof saved.turnId !== "string" || !Array.isArray(saved.sources) || !Array.isArray(saved.images)) throw corrupt("workspace_prepare_record_missing");
  if (!sourcesInScope(saved, p.request.manuscript)) throw corrupt("workspace_prepare_result_invalid");
}

/** The selections of the request outside this package's own kind, materialized by the
 * shared engine in one participant call when present. */
async function materializeOtherBatch(context: OperationContext, p: Preparation, batch: readonly JsonValue[], phase: string, fence: Fence | null): Promise<ContextText[]> {
  if (batch.length === 0) return [];
  try {return (await ask<{sources: ContextText[]}>(context, "materializeContext", {resourceId: p.request.manuscript, resources: [...batch], phase}, phase, fence)).sources;}
  catch (cause) {
    if (cause instanceof BackendFailure && cause.code === "invalid") throw failed("invalid", phase, "workspace_context_invalid", fence);
    throw cause;
  }
}

/** The workspace instruction layers, configuration and skills of the manuscript, as the
 * layering classifies the workspace: unauthorized, or read through the file primitives. */
async function workspaceParts(context: OperationContext, p: Preparation, workspacePaths: readonly string[], phase: string, fence: Fence | null):
    Promise<{readonly instructions: readonly JsonValue[]; readonly instructionConfigs: readonly JsonValue[]; readonly skills: readonly JsonValue[]; readonly skillInstructions: readonly JsonValue[]}> {
  const answer = await ask<{readonly trust: TrustState | null}>(context, "readInstructionTrust", {resourceId: p.request.manuscript, phase}, phase, fence);
  const overrides: [{max_bytes: bigint | null; fallback_filenames: readonly string[] | null} | null, {max_bytes: bigint | null; fallback_filenames: readonly string[] | null} | null] = [
    configPatchOf(p.request.sessionConfig), configPatchOf(p.request.turnConfig)];
  if (answer.trust === null || answer.trust.granted !== true) {
    if (overrides.some(patch => patch !== null)) throw failed("conflict", phase, "workspace_instructions_unauthorized", fence);
    return {instructions: [], instructionConfigs: [], skills: [], skillInstructions: []};
  }
  const fs = workspaceFs(context, p.request.manuscript);
  const rootIdentity = await fs.identity("source").catch(() => {throw failed("unavailable", phase, "workspace_instructions_unavailable", fence);});
  try {
    return await materializeWorkspaceInstructions(fs, rootIdentity, answer.trust,
      {userLayer: p.userLayer},
      workspacePaths.map(relativePath => ({resourceId: relativePath})),
      p.request.text, overrides, p.request.manuscript) as unknown as {instructions: readonly JsonValue[]; instructionConfigs: readonly JsonValue[]; skills: readonly JsonValue[]; skillInstructions: readonly JsonValue[]};
  } catch (cause) {
    if (cause instanceof LayerError) throw new BackendFailure(cause.kind, "提交准备的记录未能结算。", {code: cause.kind, phase: MATERIALIZATION, safeCause: cause.cause_});
    throw cause;
  }
}
/** The session or turn configuration patch of the request, as the record's parts name it. */
function configPatchOf(value: JsonValue | undefined): {max_bytes: bigint | null; fallback_filenames: readonly string[] | null} | null {
  if (value === null || value === undefined) return null;
  const patch = object(value, "提交的配置覆盖无效。");
  const maxBytes = patch.max_bytes;
  const filenames = patch.fallback_filenames;
  return {
    max_bytes: maxBytes === null || maxBytes === undefined ? null : typeof maxBytes === "string" ? BigInt(maxBytes) : BigInt(maxBytes as number),
    fallback_filenames: Array.isArray(filenames) ? filenames.filter((name): name is string => typeof name === "string") : null,
  };
}

/** Merges `extra` sources into `files` following `writing-submission/preparation.mts` semantics. */
function mergeSources(files: readonly ContextText[], extra: readonly ContextText[], manuscriptId: string, selectedProject: boolean): ContextText[] {
  const sources = [...files.map(source => ({...source}))];
  for (const source of extra) {
    let anchor: {[key: string]: WireJsonValue};
    try {
      const decoded = decodeJsonValue(Buffer.from(source.anchor ?? ""));
      anchor = isJsonObject(decoded) ? {...decoded} : {};
    } catch {anchor = {};}
    const owner = anchor.contextOwner;
    const ownedByManuscript = selectedProject && isJsonObject(owner) && owner.kind === "manuscript" && owner.resourceId === manuscriptId;
    anchor.supplementalContext = !ownedByManuscript;
    const marked = {...source, anchor: Buffer.from(encodeJsonValue(anchor)).toString()} as ContextText;
    const index = sources.findIndex(existing => existing.sourceId === marked.sourceId);
    if (index < 0) {sources.push(marked); continue;}
    if (selectedProject) {
      const existing = sources[index]!;
      const decoded = decodeJsonValue(Buffer.from(existing.anchor ?? ""));
      if (!isJsonObject(decoded)) throw new Error("上下文来源无效。");
      const preserved = {...decoded};
      for (const key of ["contextAccess", "contextOwner", "supplementalContext"]) preserved[key] = anchor[key] ?? null;
      sources[index] = {...existing, anchor: Buffer.from(encodeJsonValue(preserved)).toString()} as ContextText;
    }
  }
  return sources;
}
/** The identity of the assembled context, as the host computed it for its records. */
const contextIdentity = (sources: readonly ContextText[]): string =>
  "sha256:" + createHash("sha256").update(Buffer.from(canonicalJson(sources), "utf8")).digest("hex");
/** Prepares the submission: the sources are the manuscript's files and the selections of
 * other kinds; Core stores the record with its grants — in the same step admitting a
 * preparation of one of the queue's families before the record and booking the queue's
 * records after it, under the identity of the receipt it is settled under — and then the
 * receipt of the request. */
async function materialize(context: OperationContext, p: Preparation, host: JsonValue, fence: Fence): Promise<{readonly epoch: string; readonly sqlFence: string}> {
  const phase = RECORD;
  if (p.request.resources.length > 32) throw failed("invalid", MATERIALIZATION, "workspace_input_invalid", fence);
  const selectedRaw = p.request.resources.find(resource => isRecord(resource) && resource.kind === "manuscript" && resource.resourceId === p.request.manuscript);
  const selectedProject = selectedRaw === undefined ? null : await expandManuscriptGroup(context, selectedRaw, MATERIALIZATION, fence, failed);
  const files = selectedProject === null
    ? p.request.files
    : p.request.files.filter(file => selectedProject.parts.some(part => part.selected && part.resource.path === file.relativePath));
  const workspacePaths = selectedProject === null
    ? files.map(file => file.relativePath)
    : [...new Set([...files.map(file => file.relativePath), ...selectedProject.parts.filter(part => part.selected).map(part => part.resource.path)])];
  const parts = await workspaceParts(context, p, workspacePaths, MATERIALIZATION, fence);
  const requestedSources = await materializeRequestedFiles(context, p.request.manuscript, files, MATERIALIZATION, fence, failed);
  // Materialize resources in order, batching consecutive external resources for `materializeContext`.
  const extra: ContextText[] = [];
  let pendingExternal: JsonValue[] = [];
  const flushExternal = async () => {
    if (pendingExternal.length === 0) return;
    extra.push(...await materializeOtherBatch(context, p, pendingExternal, MATERIALIZATION, fence));
    pendingExternal = [];
  };
  for (const resource of p.request.resources) {
    if (!isRecord(resource)) throw invalid("上下文选择无效。");
    if (resource.kind === "manuscript" && resource.resourceId === p.request.manuscript) {
      await flushExternal();
      const expanded = resource === selectedRaw && selectedProject !== null ? selectedProject : await expandManuscriptGroup(context, resource, MATERIALIZATION, fence, failed);
      for (const part of expanded.parts.filter(item => item.selected)) {
        const pieces = await materializeCurrentOwnFile(context, p.request.manuscript, part.resource.path);
        if (pieces === null) continue;
        for (const piece of pieces) {
          let anchor: {[key: string]: WireJsonValue};
          try {const d = decodeJsonValue(Buffer.from(piece.anchor ?? "")); anchor = isJsonObject(d) ? {...d} : {};} catch {anchor = {};}
          anchor.contextAccess = part.access;
          anchor.contextOwner = {kind: "manuscript", resourceId: p.request.manuscript};
          extra.push({...piece, anchor: Buffer.from(encodeJsonValue(anchor)).toString()} as ContextText);
        }
      }
    } else if (resource.kind === "manuscriptFile" && resource.resourceId === p.request.manuscript) {
      await flushExternal();
      if (typeof resource.path !== "string") throw failed("invalid", MATERIALIZATION, "workspace_input_invalid", fence);
      const pieces = await materializeCurrentOwnFile(context, p.request.manuscript, resource.path);
      if (pieces !== null) extra.push(...pieces);
    } else if (resource.kind === "manuscript" || resource.kind === "manuscriptFile") {
      await flushExternal();
      extra.push(...await grantOtherManuscriptResource(context, resource, MATERIALIZATION, fence, failed));
    } else {
      pendingExternal.push(resource);
    }
  }
  await flushExternal();
  const sources = mergeSources(requestedSources, extra, p.request.manuscript, selectedProject !== null);
  if (selectedProject !== null && selectedProject.group.newMemberAccess !== null) {
    const labelRows = await context.read("project-context-label", [textParam(p.request.manuscript)]);
    const title = labelRows.length > 0 && labelRows[0]![0]?.kind === "text" ? labelRows[0]![0].value : p.request.manuscript;
    const compactEncoded = decodeJsonValue(Buffer.from(canonicalJson(selectedProject.compact), "utf8"));
    sources.push(buildManuscriptGrant(selectedProject.compact, title, {
      supplementalContext: false,
      contextOwner: {kind: "manuscript", resourceId: p.request.manuscript},
      contextScope: compactEncoded,
    }) as unknown as ContextText);
  }
  let resolvedUserInput: JsonValue[] | undefined;
  const ownMentions = resolveOwnMentions(p.request.userInput, sources);
  if (ownMentions.hasRemainingContextMentions) {
    const resolved = await ask<{readonly userInput: JsonValue[]}>(context, "resolveMentions", {
      conversationId: p.conversationId, resourceId: p.request.manuscript, userInput: ownMentions.userInput, context: sources as unknown as JsonValue, phase: MATERIALIZATION,
    }, MATERIALIZATION, fence);
    resolvedUserInput = resolved.userInput;
  } else if (ownMentions.userInput.some((item, index) => item !== p.request.userInput[index])) {
    resolvedUserInput = ownMentions.userInput;
  }
  if (p.request.retrieval !== null) {
    try {
      const consumed = await ask<{readonly source: ContextText}>(context, "consumeRetrieval", {
        conversationId: p.conversationId, resourceId: p.request.manuscript, anchorKey: "manuscriptId",
        traceId: p.request.retrieval.traceId, query: p.request.retrieval.query, phase: MATERIALIZATION,
      }, MATERIALIZATION, fence);
      sources.push(consumed.source);
    } catch (cause) {
      if (cause instanceof BackendFailure) {
        const mapped = cause.code === "conflict" ? "workspace_input_changed" : cause.code === "invalid" ? "workspace_input_invalid" : undefined;
        if (mapped !== undefined && isRecord(cause.details)) {
          throw new BackendFailure(cause.code, cause.message, {...cause.details, phase: MATERIALIZATION, safeCause: mapped});
        }
      }
      throw cause;
    }
  }
  if (sources.length === 0) throw failed("invalid", MATERIALIZATION, "workspace_context_invalid", fence);
  const record = {
    conversationId: p.conversationId, requestId: p.requestId, host, ...(resolvedUserInput === undefined ? {} : {userInput: resolvedUserInput}),
    context: sources, images: [],
    identity: {scope: "writing", resourceId: p.request.manuscript, revision: contextIdentity(sources)}, phase,
    ...(p.queue === undefined ? (p.compaction === undefined ? {} : {compaction: p.compaction})
      : {family: p.receipt.kind, version: p.receipt.version, fingerprint: p.receipt.fingerprint,
        queue: {inputId: p.queue.inputId, expectedQueueRevision: p.queue.expectedQueueRevision, command: p.queue.command,
          ...(p.queue.expectedRevision === undefined ? {} : {expectedRevision: p.queue.expectedRevision, previousRequestId: p.queue.previousRequestId ?? null})}}),
    instructions: parts.instructions, instructionConfigs: wireSnapshots(parts.instructionConfigs as unknown as readonly {environment_id: string; layers: readonly Layer[]}[]) as unknown as JsonValue,
    skills: parts.skills, skillInstructions: parts.skillInstructions,
  };
  let saved: {readonly turnId?: JsonValue} | null;
  try {saved = await ask<{readonly turnId?: JsonValue} | null>(context, "insertSubmission", record, phase, fence);}
  catch (cause) {throw cause instanceof BackendFailure ? recordFailure(cause, p.queue !== undefined) : cause;}
  if (saved === null || typeof saved.turnId !== "string") throw failed("unavailable", phase, "workspace_preparation_unavailable", fence);
  const receipt = await ask<Fence>(context, "recordReceipt", {operationId: p.requestId, family: p.receipt.kind, version: p.receipt.version, fingerprint: p.receipt.fingerprint, phase}, phase, fence);
  return {epoch: receipt.epoch, sqlFence: receipt.sqlFence};
}

export function createWritingSubmissionPreparationHandlers(): Readonly<Record<string, OperationHandler>> {
  return {
    /** Whether the submission of a request is prepared: the epoch and fence of the
     * transaction with `receipt` false when nothing is settled. A settled record is
     * verified as a replay verified it. The operation only reads. */
    async [LOOKUP_WRITING_PREPARATION](context) {
      const p = preparation(context.payload);
      const settled = await lookup(context, p, "workspace-prepare-status", false);
      if (settled.receipt !== true) return {epoch: settled.epoch, sqlFence: settled.sqlFence, receipt: false};
      await verifySettled(context, p, settled, "workspace-prepare");
      return {epoch: settled.epoch, sqlFence: settled.sqlFence, receipt: true};
    },
    /** Prepares the submission of a request in this transaction, or finds it prepared, and
     * answers the epoch and fence of the receipt that settles it. The manuscript is within
     * the scope of the work, as the scope check judges; the sources are this package's and
     * the shared engine's; the record carries the host's facts beside the parts this
     * package materialized, and the stated purpose: the revision of a manual compaction, or
     * the queue's part of a preparation of one of the queue's families. */
    async [PREPARE_WRITING_SUBMISSION](context) {
      const p = preparation(context.payload), phase = RECORD;
      const host = p.host;
      if (host === undefined) throw invalid("提交的宿主部分无效。");
      // The conversation is bound to the manuscript and the manuscript is usable, as the scope check judged.
      await scope(context, p, phase, null, true);
      const settled = await lookup(context, p, "workspace-prepare-replay", true);
      if (settled.receipt === true) {
        await verifySettled(context, p, settled, phase);
        return {epoch: settled.epoch, sqlFence: settled.sqlFence, receipt: true, ...REPLAYED};
      }
      // Core's records may hold a submission without its receipt, or images without a
      // submission: none is a prepared request, and none may be built over.
      if (settled.record === true || settled.orphaned === true) throw failed("corrupt", phase, "workspace_prepare_orphaned_data", settled);
      return {...await materialize(context, p, host, settled), receipt: true, ...PREPARED};
    },
  };
}
