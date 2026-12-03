import {createHash} from "node:crypto";
import {isDeepStrictEqual} from "node:util";
import {
  BackendFailure,
  type DataValue,
  type JsonValue,
  type OperationContext,
  type OperationHandler,
} from "@research-assistant/workbench-backend-sdk/plugin-backend";
import {validateRelativePath} from "@research-assistant/workbench-backend-sdk/resource-path";
import {
  compileRunNotFound,
  integerParam,
  invalidPath,
  manuscriptNotFound,
  requireObject,
  requireString,
  rowOptionalText,
  rowSafeNumber,
  rowText,
  textParam,
} from "./rows.ts";

const MAX_CHECKPOINT_VERSION = 9_007_199_254_740_991n;
const MAX_CHECKPOINT_BYTES = 8 * 1024 * 1024;
const LATEX_TOOL_NAMES = ["latexmk", "pdflatex", "xelatex", "lualatex", "bibtex", "biber", "synctex", "kpsewhich"] as const;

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

function optU64(record: JsonObject, key: string): bigint | null {
  const v = record[key];
  if (v === undefined || v === null) return null;
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0) {
    throw new BackendFailure("invalid_checkpoint", "文档检查点版本字段无效。");
  }
  return BigInt(v);
}

interface ParsedCheckpoint {
  readonly manuscriptId: string;
  readonly relativePath: string;
  readonly version: bigint;
  readonly savedVersion: bigint;
  readonly content: string;
  readonly reviewBaseline: string;
  readonly operations: readonly {readonly operationId: string; readonly conversationId: string; readonly requestId: string; readonly resultSha256: string}[];
  readonly editorReceipt: {readonly operationId: string; readonly sessionId: string; readonly revision: string; readonly text: string; readonly stateVersion: bigint | null} | null;
  readonly wire: JsonObject;
}

function parseAndValidateCheckpoint(raw: JsonValue | undefined): ParsedCheckpoint {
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

async function readCheckpoint(
  context: OperationContext,
  manuscriptId: string,
  relativePath: string,
): Promise<{readonly revision: bigint; readonly parsed: ParsedCheckpoint} | null> {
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

async function ensureManuscriptExists(context: OperationContext, manuscriptId: string): Promise<void> {
  const rows = await context.read("project-get", [textParam(manuscriptId)]);
  if (rows.length === 0) throw manuscriptNotFound();
}

export function createWritingExtraHandlers(): Readonly<Record<string, OperationHandler>> {
  return {
    async list_runtime_manuscript_files(context) {
      const record = requireObject(context.payload, "稿件文件列表请求无效。");
      const manuscriptId = requireString(record, "manuscriptId", "稿件标识无效").trim();
      await ensureManuscriptExists(context, manuscriptId);
      const rows = await context.read("project-files", [textParam(manuscriptId)]);
      return rows.map((row: readonly DataValue[]) => {
        const id = rowText(row, 0, "file");
        if (id !== manuscriptId) throw new BackendFailure("storage_error", "稿件文件行主标识不匹配。");
        const sizeBytes = rowSafeNumber(row, 3, "file");
        return {
          manuscriptId: id,
          relativePath: rowText(row, 1, "file"),
          kind: rowText(row, 2, "file"),
          sizeBytes: Number(sizeBytes),
          sha256: rowText(row, 4, "file"),
          modifiedAt: rowText(row, 5, "file"),
        };
      });
    },

    async list_runtime_writing_document_checkpoints(context) {
      const record = requireObject(context.payload, "写作检查点列表请求无效。");
      const manuscriptId = requireString(record, "manuscriptId", "稿件标识无效").trim();
      await ensureManuscriptExists(context, manuscriptId);
      const pathRows = await context.read("project-checkpoint-paths", [textParam(manuscriptId)]);
      const results: JsonValue[] = [];
      for (const row of pathRows) {
        const relativePath = rowText(row, 0, "checkpoint-path");
        const entry = await readCheckpoint(context, manuscriptId, relativePath);
        if (entry === null) throw new BackendFailure("checkpoint_conflict", "写作检查点读取期间发生变化。");
        results.push({revision: Number(entry.revision), checkpoint: entry.parsed.wire});
      }
      return results;
    },

    async save_runtime_writing_document_checkpoint(context) {
      const record = requireObject(context.payload, "写作检查点保存请求无效。");
      const writeObj = requireObject(record.write, "写作检查点参数无效。");
      const next = parseAndValidateCheckpoint(writeObj.checkpoint);
      const expectedRevision = optU64(writeObj, "expectedRevision");
      if (expectedRevision !== null && (expectedRevision === 0n || expectedRevision > MAX_CHECKPOINT_VERSION)) {
        throw new BackendFailure("invalid_checkpoint", "检查点预期版本无效。");
      }
      await ensureManuscriptExists(context, next.manuscriptId);
      const current = await readCheckpoint(context, next.manuscriptId, next.relativePath);
      if (current !== null) {
        if (isDeepStrictEqual(current.parsed.wire, next.wire)) {
          return {revision: Number(current.revision), checkpoint: current.parsed.wire};
        }
        const cur = current.parsed;
        const prefix = next.operations.length >= cur.operations.length
          && cur.operations.every((op, idx) => isDeepStrictEqual(op, next.operations[idx]));
        const receiptAdvances = cur.editorReceipt === null
          || isDeepStrictEqual(cur.editorReceipt, next.editorReceipt)
          || (next.editorReceipt !== null && next.operations.slice(cur.operations.length).some(op => op.operationId === next.editorReceipt?.operationId));
        if (next.version < cur.version || next.savedVersion < cur.savedVersion || !prefix || !receiptAdvances
          || (next.version === cur.version && (next.content !== cur.content || next.reviewBaseline !== cur.reviewBaseline))) {
          throw new BackendFailure("checkpoint_conflict", "写作检查点冲突，请刷新后重试。");
        }
      }
      if ((current?.revision ?? null) !== expectedRevision) {
        throw new BackendFailure("checkpoint_conflict", "写作检查点版本冲突。");
      }
      const nextRevision = current === null ? 1n : current.revision + 1n;
      if (nextRevision > MAX_CHECKPOINT_VERSION) {
        throw new BackendFailure("checkpoint_conflict", "写作检查点版本超出上限。");
      }
      await context.write("project-checkpoint-upsert", [
        textParam(next.manuscriptId),
        textParam(next.relativePath),
        integerParam(nextRevision),
        textParam(JSON.stringify(next.wire)),
      ]);
      return {revision: Number(nextRevision), checkpoint: next.wire};
    },

    async detect_runtime_latex_toolchain(context) {
      requireObject(context.payload, "LaTeX 工具链探测请求无效。");
      const probed = await context.callParticipant("core.process", "probeTools", {
        names: [...LATEX_TOOL_NAMES],
        versionFlags: {latexmk: "-v"},
      });
      if (!isObject(probed) || !Array.isArray(probed.tools) || typeof probed.checkedAt !== "string") {
        throw new BackendFailure("storage_error", "工具探测返回格式无效。");
      }
      const tools = probed.tools as readonly {readonly name: string; readonly available: boolean; readonly path: string | null; readonly version: string | null}[];
      const available = (name: string) => tools.some(tool => tool.name === name && tool.available);
      const latexmk = available("latexmk");
      const supportedEngines = (["pdflatex", "xelatex", "lualatex"] as const).filter(name => latexmk && available(name));
      return {
        available: supportedEngines.length > 0,
        tools: probed.tools,
        supportedEngines,
        checkedAt: probed.checkedAt,
      };
    },

    async read_runtime_manuscript_compile_pdf(context) {
      const record = requireObject(context.payload, "编译 PDF 读取请求无效。");
      const runId = requireString(record, "runId", "编译运行标识无效").trim();
      const runs = await context.read("project-compile-get", [textParam(runId)]);
      const runRow = runs[0];
      if (runRow === undefined) throw compileRunNotFound();
      const status = rowText(runRow, 3, "compile-run");
      if (status !== "succeeded" && status !== "failed") throw compileRunNotFound();
      const artifacts = await context.read("project-compile-artifacts", [textParam(runId)]);
      const pdfArtifact = artifacts.find(row => rowText(row, 0, "compile-artifact") === "pdf");
      const sha256 = pdfArtifact === undefined ? null : rowOptionalText(pdfArtifact, 2, "compile-artifact");
      if (sha256 === null) throw compileRunNotFound();
      const read = await context.callParticipant("core.content-objects", "readBytes", {sha256});
      if (!isObject(read) || typeof read.bytesBase64 !== "string") {
        throw new BackendFailure("storage_error", "编译 PDF 内容对象读取无效。");
      }
      const bytes = Buffer.from(read.bytesBase64, "base64");
      if (!bytes.subarray(0, 5).equals(Buffer.from("%PDF-"))) {
        throw new BackendFailure("compile_process_error", "编译产物不是有效 PDF");
      }
      return Array.from(bytes);
    },

    async cancel_runtime_manuscript_compile(context) {
      const record = requireObject(context.payload, "取消编译请求无效。");
      const runId = requireString(record, "runId", "编译运行标识无效").trim();
      await context.write("project-compile-cancel", [textParam(runId)]);
      return null;
    },
  };
}
