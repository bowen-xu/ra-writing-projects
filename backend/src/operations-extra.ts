import {isDeepStrictEqual} from "node:util";
import {
  BackendFailure,
  type DataValue,
  type JsonValue,
  type OperationContext,
  type OperationHandler,
} from "@research-assistant/workbench-backend-sdk/plugin-backend";
import {
  MAX_CHECKPOINT_VERSION,
  listCheckpoints,
  optU64,
  parseAndValidateCheckpoint,
  readCheckpoint,
} from "./checkpoints.ts";
import {
  compileRunNotFound,
  integerParam,
  manuscriptNotFound,
  requireObject,
  requireString,
  rowOptionalText,
  rowSafeNumber,
  rowText,
  textParam,
} from "./rows.ts";

const LATEX_TOOL_NAMES = ["latexmk", "pdflatex", "xelatex", "lualatex", "bibtex", "biber", "synctex", "kpsewhich"] as const;

type JsonObject = {readonly [key: string]: JsonValue};

function isObject(value: JsonValue | undefined): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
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
      return [...await listCheckpoints(context, manuscriptId)];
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
        const cur = current.parsed;
        if (isDeepStrictEqual(cur.wire, next.wire)) {
          return {revision: Number(current.revision), checkpoint: cur.wire};
        }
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
      try {
        const opened = await context.callParticipant("core.content-objects", "openBinaryResult", {
          sha256,
          requirePrefixBase64: Buffer.from("%PDF-").toString("base64"),
        });
        if (isObject(opened) && typeof opened.__coreBinaryResultToken === "string") {
          return opened;
        }
      } catch (cause) {
        const code = cause !== null && typeof cause === "object" && "code" in cause ? String(cause.code) : "";
        if (code === "invalid_file_format") {
          throw new BackendFailure("compile_process_error", "编译产物不是有效 PDF");
        }
        if (code !== "plugin_participant_action_unavailable") throw cause;
      }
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
