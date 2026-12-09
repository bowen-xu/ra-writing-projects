import {
  BackendFailure,
  type JsonValue,
  type OperationContext,
  type OperationHandler,
} from "@research-assistant/workbench-backend-sdk/plugin-backend";
import {validateRelativePath} from "@research-assistant/workbench-backend-sdk/resource-path";
import {createWritingBibliographyHandlers} from "./operations-bibliography.ts";
import {createWritingCatalogAndExportHandlers} from "./operations-catalog-export.ts";
import {createWritingCompileHandlers} from "./operations-compile.ts";
import {createWritingContextSourceHandler} from "./context-source.ts";
import {createWritingDirectoryHandlers} from "./operations-directories.ts";
import {createWritingExtraHandlers} from "./operations-extra.ts";
import {createWritingGitHandlers} from "./operations-git.ts";
import {createWritingScopeCheckHandler} from "./session-kind.ts";
import {createWritingSubmissionPreparationHandlers} from "./prepare-writing-submission.ts";
import {createWritingTransferHandlers} from "./operations-transfer.ts";
import {createWritingWorkspaceHandlers} from "./operations-workspace.ts";
import {
  compileRunNotFound,
  decodeCitationBinding,
  decodeCompileRun,
  decodeManuscript,
  decodeRecoveryDraft,
  decodeSession,
  integerParam,
  invalidManuscript,
  invalidPath,
  manuscriptNotFound,
  optionalTextParam,
  requireJsonField,
  requireObject,
  requireOptionalString,
  requireString,
  requireStringArray,
  rowText,
  textParam,
} from "./rows.ts";

const MAX_DRAFT_BYTES = 8 * 1024 * 1024;
const DRAFT_RETENTION_PER_MANUSCRIPT = 20n;
const DRAFT_RETENTION_TOTAL = 200n;

function assertRelativePath(value: string): void {
  try {
    validateRelativePath(value);
  } catch {
    throw invalidPath();
  }
}

async function requireManuscriptRow(context: OperationContext, manuscriptId: string): Promise<readonly (readonly unknown[])[]> {
  const rows = await context.read("project-get", [textParam(manuscriptId)]);
  if (rows.length === 0) throw manuscriptNotFound();
  if (rows.length > 1) throw new BackendFailure("storage_error", "稿件记录存在重复主标识。");
  return rows;
}

async function loadCompileRun(context: OperationContext, runId: string): Promise<JsonValue> {
  const rows = await context.read("project-compile-get", [textParam(runId)]);
  const runRow = rows[0];
  if (runRow === undefined) throw compileRunNotFound();
  const diagnostics = await context.read("project-compile-diagnostics", [textParam(runId)]);
  const artifacts = await context.read("project-compile-artifacts", [textParam(runId)]);
  return decodeCompileRun(runRow, diagnostics, artifacts);
}

export function createWritingBackendHandlers(): Readonly<Record<string, OperationHandler>> {
  return {
    ...createWritingBibliographyHandlers(),
    ...createWritingCatalogAndExportHandlers(),
    ...createWritingCompileHandlers(),
    ...createWritingContextSourceHandler(),
    ...createWritingDirectoryHandlers(),
    ...createWritingExtraHandlers(),
    ...createWritingGitHandlers(),
    ...createWritingScopeCheckHandler(),
    ...createWritingSubmissionPreparationHandlers(),
    ...createWritingTransferHandlers(),
    ...createWritingWorkspaceHandlers(),
    async list_runtime_manuscripts(context) {
      requireObject(context.payload, "稿件列表请求无效。");
      const rows = await context.read("project-list");
      return rows.map(row => decodeManuscript(row));
    },

    /** The context directory's questions (plan 6.5): active manuscripts'
     * identities and titles, whole list or by id. Core asks this instead of
     * reading the manuscript tables. */
    async list_context_manuscripts(context) {
      const payload = requireObject(context.payload, "目录问询请求无效。");
      const record = requireObject(Object.hasOwn(payload, "request") ? payload.request : payload, "目录问询请求无效。");
      const active = (await context.read("project-list"))
        .map(row => decodeManuscript(row))
        .filter(manuscript => manuscript.status === "active");
      if (record.question === "title") {
        const id = requireString(record, "id", "稿件标识无效").trim();
        const found = active.filter(manuscript => manuscript.id === id).slice(0, 1)
          .map(manuscript => ({id: manuscript.id, title: manuscript.title}));
        return {manuscripts: found};
      }
      return {manuscripts: active.map(manuscript => ({id: manuscript.id, title: manuscript.title}))};
    },

    async get_runtime_manuscript(context) {
      const record = requireObject(context.payload, "稿件读取请求无效。");
      const manuscriptId = requireString(record, "manuscriptId", "稿件标识无效").trim();
      const rows = await context.read("project-get", [textParam(manuscriptId)]);
      const row = rows[0];
      if (row === undefined) throw manuscriptNotFound();
      if (rows.length > 1) throw new BackendFailure("storage_error", "稿件记录存在重复主标识。");
      return decodeManuscript(row, manuscriptId);
    },

    async archive_runtime_manuscript(context) {
      const record = requireObject(context.payload, "归档稿件请求无效。");
      const manuscriptId = requireString(record, "manuscriptId", "稿件标识无效").trim();
      const changed = await context.write("project-archive", [textParam(manuscriptId)]);
      if (changed === 0n) throw manuscriptNotFound();
      const rows = await context.read("project-get", [textParam(manuscriptId)]);
      const row = rows[0];
      if (row === undefined || rows.length > 1) throw new BackendFailure("storage_error", "归档后的稿件读回失败。");
      return decodeManuscript(row, manuscriptId);
    },

    async restore_runtime_manuscript(context) {
      const record = requireObject(context.payload, "恢复稿件请求无效。");
      const manuscriptId = requireString(record, "manuscriptId", "稿件标识无效").trim();
      const changed = await context.write("project-restore", [textParam(manuscriptId)]);
      if (changed === 0n) throw manuscriptNotFound();
      const rows = await context.read("project-get", [textParam(manuscriptId)]);
      const row = rows[0];
      if (row === undefined || rows.length > 1) throw new BackendFailure("storage_error", "恢复后的稿件读回失败。");
      return decodeManuscript(row, manuscriptId);
    },

    async get_runtime_writing_session(context) {
      const record = requireObject(context.payload, "写作会话读取请求无效。");
      const manuscriptId = requireString(record, "manuscriptId", "稿件标识无效").trim();
      await requireManuscriptRow(context, manuscriptId);
      const rows = await context.read("project-session", [textParam(manuscriptId)]);
      if (rows.length > 1) throw new BackendFailure("storage_error", "写作会话存在重复记录。");
      const row = rows[0];
      return row === undefined ? null : decodeSession(row, manuscriptId);
    },

    async save_runtime_writing_session(context) {
      const record = requireObject(context.payload, "写作会话保存请求无效。");
      const draft = requireObject(record.draft, "写作会话草稿无效。");
      const manuscriptId = requireString(draft, "manuscriptId", "稿件标识无效");
      const openPaths = requireStringArray(draft, "openPaths", "写作会话打开路径无效。");
      const activePath = requireOptionalString(draft, "activePath", "写作会话当前路径无效。");
      const cursorState = requireJsonField(draft, "cursorState", "写作会话光标状态无效。");
      const layoutState = requireJsonField(draft, "layoutState", "写作会话布局状态无效。");
      for (const value of openPaths) assertRelativePath(value);
      if (activePath !== null) assertRelativePath(activePath);
      await context.write("project-session-upsert", [
        textParam(manuscriptId),
        textParam(JSON.stringify(openPaths)),
        optionalTextParam(activePath),
        textParam(JSON.stringify(cursorState)),
        textParam(JSON.stringify(layoutState)),
      ]);
      return null;
    },

    async list_runtime_manuscript_recovery_drafts(context) {
      const record = requireObject(context.payload, "恢复草稿列表请求无效。");
      const manuscriptId = requireString(record, "manuscriptId", "稿件标识无效").trim();
      await requireManuscriptRow(context, manuscriptId);
      const rows = await context.read("project-drafts", [textParam(manuscriptId)]);
      return rows.map(row => decodeRecoveryDraft(row, manuscriptId));
    },

    async save_runtime_manuscript_recovery_draft(context) {
      const record = requireObject(context.payload, "恢复草稿保存请求无效。");
      const draft = requireObject(record.draft, "恢复草稿内容无效。");
      const manuscriptId = requireString(draft, "manuscriptId", "稿件标识无效").trim();
      const relativePath = requireString(draft, "relativePath", "稿件路径无效");
      const baseSha256 = requireString(draft, "baseSha256", "稿件信息无效");
      const content = requireString(draft, "content", "稿件信息无效");
      await requireManuscriptRow(context, manuscriptId);
      assertRelativePath(relativePath);
      if (baseSha256.length !== 64 || Buffer.byteLength(content, "utf8") > MAX_DRAFT_BYTES) {
        throw invalidManuscript();
      }
      await context.write("project-draft-upsert", [
        textParam(manuscriptId),
        textParam(relativePath),
        textParam(baseSha256),
        textParam(content),
      ]);
      await context.write("project-draft-expire");
      await context.write("project-draft-prune-manuscript", [
        textParam(manuscriptId),
        integerParam(DRAFT_RETENTION_PER_MANUSCRIPT),
      ]);
      await context.write("project-draft-prune-global", [integerParam(DRAFT_RETENTION_TOTAL)]);
      const rows = await context.read("project-draft-get", [textParam(manuscriptId), textParam(relativePath)]);
      const row = rows[0];
      if (row === undefined || rows.length > 1) throw new BackendFailure("storage_error", "恢复草稿保存后读回失败。");
      const saved = decodeRecoveryDraft(row, manuscriptId);
      if (saved.relativePath !== relativePath) throw new BackendFailure("storage_error", "恢复草稿路径读回不一致。");
      return saved;
    },

    async clear_runtime_manuscript_recovery_draft(context) {
      const record = requireObject(context.payload, "恢复草稿清除请求无效。");
      const manuscriptId = requireString(record, "manuscriptId", "稿件标识无效").trim();
      const relativePath = requireString(record, "relativePath", "稿件路径无效").trim();
      assertRelativePath(relativePath);
      await context.write("project-draft-delete", [textParam(manuscriptId), textParam(relativePath)]);
      return null;
    },

    async list_runtime_manuscript_citation_bindings(context) {
      const record = requireObject(context.payload, "引用绑定列表请求无效。");
      const manuscriptId = requireString(record, "manuscriptId", "稿件标识无效").trim();
      await requireManuscriptRow(context, manuscriptId);
      const rows = await context.read("project-citation-bindings", [textParam(manuscriptId)]);
      return rows.map(row => decodeCitationBinding(row, manuscriptId));
    },

    async get_runtime_manuscript_compile_run(context) {
      const record = requireObject(context.payload, "编译记录读取请求无效。");
      const runId = requireString(record, "runId", "编译任务标识无效。").trim();
      return loadCompileRun(context, runId);
    },

    async get_latest_runtime_manuscript_compile_run(context) {
      const record = requireObject(context.payload, "最新编译记录请求无效。");
      const manuscriptId = requireString(record, "manuscriptId", "稿件标识无效").trim();
      const rows = await context.read("project-compile-latest", [textParam(manuscriptId)]);
      const first = rows[0];
      if (first === undefined) return null;
      return loadCompileRun(context, rowText(first, 0, "compile latest"));
    },

    async get_latest_pdf_runtime_manuscript_compile_run(context) {
      const record = requireObject(context.payload, "最新 PDF 编译记录请求无效。");
      const manuscriptId = requireString(record, "manuscriptId", "稿件标识无效").trim();
      const rows = await context.read("project-compile-latest-pdf", [textParam(manuscriptId)]);
      const first = rows[0];
      if (first === undefined) return null;
      return loadCompileRun(context, rowText(first, 0, "compile latest pdf"));
    },
  };
}
