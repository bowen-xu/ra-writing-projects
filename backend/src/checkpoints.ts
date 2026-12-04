import {createHash} from "node:crypto";
import {
  BackendFailure,
  type JsonValue,
  type OperationContext,
} from "@research-assistant/workbench-backend-sdk/plugin-backend";
import {validateRelativePath} from "@research-assistant/workbench-backend-sdk/resource-path";
import {invalidPath, rowSafeNumber, rowText, textParam} from "./rows.ts";

/** Document checkpoints as the operations read and validate them. A
 * checkpoint records what an Agent operation wrote and what the editor has
 * accepted; its rules are the ones the writing host enforced. */

export const MAX_CHECKPOINT_VERSION = 9_007_199_254_740_991n;
const MAX_CHECKPOINT_BYTES = 8 * 1024 * 1024;

type JsonObject = {readonly [key: string]: JsonValue};

function isObject(value: JsonValue | undefined): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isIdentity(value: string): boolean {
  return value.length > 0 && [...value].length <= 128 && ![...value].some(ch => ch <= "\u001f");
}

function isSha256(value: string): boolean {
  return /^[0-9a-f]{64}$/u.test(value);
}

function reqU64(record: JsonObject, key: string): bigint {
  const v = record[key];
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0) {
    throw new BackendFailure("invalid_checkpoint", "文档检查点版本字段无效。");
  }
  return BigInt(v);
}

export function optU64(record: JsonObject, key: string): bigint | null {
  const v = record[key];
  if (v === undefined || v === null) return null;
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0) {
    throw new BackendFailure("invalid_checkpoint", "文档检查点版本字段无效。");
  }
  return BigInt(v);
}

export interface ParsedCheckpoint {
  readonly manuscriptId: string;
  readonly relativePath: string;
  readonly version: bigint;
  readonly savedVersion: bigint;
  readonly content: string;
  readonly reviewBaseline: string;
  readonly operations: readonly {readonly operationId: string; readonly conversationId: string; readonly requestId: string; readonly resultSha256: string}[];
  readonly editorReceipt: {readonly operationId: string; readonly sessionId: string; readonly revision: string; readonly text: string; readonly stateVersion: bigint | null} | null;
  readonly wire: Readonly<JsonObject>;
}

export function parseAndValidateCheckpoint(raw: JsonValue | undefined): ParsedCheckpoint {
  if (!isObject(raw)) throw new BackendFailure("invalid_checkpoint", "文档检查点格式无效。");
  const manuscriptId = typeof raw.manuscriptId === "string" ? raw.manuscriptId : "";
  const relativePath = typeof raw.relativePath === "string" ? raw.relativePath : "";
  try {validateRelativePath(relativePath);} catch {throw invalidPath();}
  const schemaVersion = raw.schemaVersion;
  const version = reqU64(raw, "version");
  const savedVersion = reqU64(raw, "savedVersion");
  const savedSha256 = typeof raw.savedSha256 === "string" ? raw.savedSha256 : "";
  const content = typeof raw.content === "string" ? raw.content : null;
  const reviewBaseline = typeof raw.reviewBaseline === "string" ? raw.reviewBaseline : null;
  if (!isIdentity(manuscriptId) || schemaVersion !== 1 || version > MAX_CHECKPOINT_VERSION
    || savedVersion > version || !isSha256(savedSha256) || content === null || reviewBaseline === null) {
    throw new BackendFailure("invalid_checkpoint", "文档检查点字段无效。");
  }
  if (Buffer.byteLength(content, "utf8") > MAX_CHECKPOINT_BYTES || Buffer.byteLength(reviewBaseline, "utf8") > MAX_CHECKPOINT_BYTES) {
    throw new BackendFailure("file_too_large", "文档检查点超过 8 MiB 限制。");
  }
  if (!Array.isArray(raw.operations)) throw new BackendFailure("invalid_checkpoint", "文档检查点操作记录无效。");
  const seen = new Set<string>();
  const operations = raw.operations.map(entry => {
    if (!isObject(entry)) throw new BackendFailure("invalid_checkpoint", "文档检查点操作条目无效。");
    const operationId = typeof entry.operationId === "string" ? entry.operationId : "";
    const conversationId = typeof entry.conversationId === "string" ? entry.conversationId : "";
    const requestId = typeof entry.requestId === "string" ? entry.requestId : "";
    const resultSha256 = typeof entry.resultSha256 === "string" ? entry.resultSha256 : "";
    if (!isIdentity(operationId) || !isIdentity(conversationId) || !isIdentity(requestId) || !isSha256(resultSha256) || seen.has(operationId)) {
      throw new BackendFailure("invalid_checkpoint", "文档检查点操作条目无效。");
    }
    seen.add(operationId);
    return {operationId, conversationId, requestId, resultSha256};
  });
  let editorReceipt: ParsedCheckpoint["editorReceipt"] = null;
  if (raw.editorReceipt !== undefined && raw.editorReceipt !== null) {
    if (!isObject(raw.editorReceipt)) throw new BackendFailure("invalid_checkpoint", "编辑器回执无效。");
    const operationId = typeof raw.editorReceipt.operationId === "string" ? raw.editorReceipt.operationId : "";
    const sessionId = typeof raw.editorReceipt.sessionId === "string" ? raw.editorReceipt.sessionId : "";
    const revision = typeof raw.editorReceipt.revision === "string" ? raw.editorReceipt.revision : "";
    const text = typeof raw.editorReceipt.text === "string" ? raw.editorReceipt.text : null;
    const stateVersion = optU64(raw.editorReceipt, "stateVersion");
    if (text === null || Buffer.byteLength(text, "utf8") > MAX_CHECKPOINT_BYTES
      || (stateVersion !== null && stateVersion > version) || !isIdentity(sessionId) || !isIdentity(revision)) {
      throw new BackendFailure("invalid_checkpoint", "编辑器回执无效。");
    }
    const digest = createHash("sha256").update(text).digest("hex");
    if (!operations.some(op => op.operationId === operationId && op.resultSha256 === digest)) {
      throw new BackendFailure("invalid_checkpoint", "编辑器回执与操作记录不匹配。");
    }
    editorReceipt = {operationId, sessionId, revision, text, stateVersion};
  }
  if (raw.saveIntent !== undefined && raw.saveIntent !== null) {
    if (!isObject(raw.saveIntent)) throw new BackendFailure("invalid_checkpoint", "保存意图无效。");
    const operationId = typeof raw.saveIntent.operationId === "string" ? raw.saveIntent.operationId : "";
    const intentVersion = reqU64(raw.saveIntent, "version");
    const expectedSha256 = typeof raw.saveIntent.expectedSha256 === "string" ? raw.saveIntent.expectedSha256 : "";
    const targetSha256 = typeof raw.saveIntent.targetSha256 === "string" ? raw.saveIntent.targetSha256 : "";
    if (!isIdentity(operationId) || intentVersion > version || intentVersion < savedVersion
      || !isSha256(expectedSha256) || !isSha256(targetSha256)) {
      throw new BackendFailure("invalid_checkpoint", "保存意图字段无效。");
    }
  }
  return {manuscriptId, relativePath, version, savedVersion, content, reviewBaseline, operations, editorReceipt, wire: raw};
}

export interface CheckpointRecord {
  readonly revision: bigint;
  readonly parsed: ParsedCheckpoint;
}

export async function readCheckpoint(context: OperationContext, manuscriptId: string, relativePath: string): Promise<CheckpointRecord | null> {
  const rows = await context.read("project-checkpoint-read", [textParam(manuscriptId), textParam(relativePath)]);
  const row = rows[0];
  if (row === undefined) return null;
  const revision = BigInt(rowSafeNumber(row, 0, "checkpoint"));
  const jsonText = rowText(row, 1, "checkpoint");
  let raw: JsonValue;
  try {raw = JSON.parse(jsonText) as JsonValue;} catch {
    throw new BackendFailure("storage_error", "文档检查点 JSON 损坏。");
  }
  const parsed = parseAndValidateCheckpoint(raw);
  if (parsed.manuscriptId !== manuscriptId || parsed.relativePath !== relativePath) {
    throw new BackendFailure("invalid_checkpoint", "文档检查点身份不匹配。");
  }
  return {revision, parsed};
}

/** Every checkpoint of a manuscript, as the gateway returns it. */
export async function listCheckpoints(context: OperationContext, manuscriptId: string): Promise<readonly {readonly revision: number; readonly checkpoint: JsonValue}[]> {
  const pathRows = await context.read("project-checkpoint-paths", [textParam(manuscriptId)]);
  const results: {revision: number; checkpoint: JsonValue}[] = [];
  for (const row of pathRows) {
    const entry = await readCheckpoint(context, manuscriptId, rowText(row, 0, "checkpoint-path"));
    if (entry === null) throw new BackendFailure("checkpoint_conflict", "写作检查点读取期间发生变化。");
    results.push({revision: Number(entry.revision), checkpoint: entry.parsed.wire});
  }
  return results;
}
