import {createHash} from "node:crypto";
import {
  BackendFailure,
  type JsonValue,
  type OperationContext,
  type OperationHandler,
} from "@research-assistant/workbench-backend-sdk/plugin-backend";
import {writingNoteAssetPath} from "./sdk-contracts/resource-path";
import {
  compileRunNotFound,
  invalidPath,
  manuscriptNotFound,
  requireObject,
  requireOptionalString,
  requireString,
  rowOptionalText,
  rowSafeNumber,
  rowText,
  textParam,
} from "./rows.ts";

const NOTE_CATALOG_TEXT_VERSION = "writing-note-text/v1";
const NOTE_CATALOG_COLLATION_VERSION = "duckdb-wasm-1.32.0/icu-66.1/zh-CN/kn-primary/hex-bytes/v1";
const NOTE_CATALOG_TIME_VERSION = "rfc3339-utc-ms-floor-v1";

type JsonObject = {readonly [key: string]: JsonValue};

const MANUSCRIPT_ROOT = "manuscripts";
const DUPLICATE_NOTE_IDENTITY_CAUSE = "writing_note_identity_duplicate：同一写作项目中存在重复的笔记标识，请核对文件。";

function isObject(value: JsonValue | undefined): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function cmpBytes(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a), Buffer.from(b));
}

function writingNoteTitle(relativePath: string): string {
  const name = relativePath.slice(relativePath.lastIndexOf("/") + 1);
  return /\.ranote$/iu.test(name) ? name.slice(0, -7) : name;
}

async function ensureManuscript(context: OperationContext, manuscriptId: string): Promise<void> {
  const rows = await context.read("project-get", [textParam(manuscriptId)]);
  if (rows.length === 0) throw manuscriptNotFound();
}

export function createWritingCatalogAndExportHandlers(): Readonly<Record<string, OperationHandler>> {
  return {
    async export_runtime_writing_note_asset(context) {
      const record = requireObject(context.payload, "导出写作笔记附件请求无效。");
      const manuscriptId = requireString(record, "manuscriptId", "稿件标识无效").trim();
      const assetId = requireString(record, "assetId", "附件标识无效");
      const destinationPath = requireString(record, "destinationPath", "目标导出路径无效");
      await ensureManuscript(context, manuscriptId);
      let relative: string;
      try {relative = writingNoteAssetPath(assetId);} catch {throw invalidPath();}
      const res = await context.callParticipant("core.external-files", "exportWorkspaceFile", {
        adoptedRoot: MANUSCRIPT_ROOT,
        scope: manuscriptId,
        relativePath: `source/${relative}`,
        destinationPath,
        renameOnConflict: true,
      });
      if (!isObject(res) || typeof res.destinationPath !== "string") {
        throw new BackendFailure("storage_error", "附件导出返回格式无效。");
      }
      return {destinationPath: res.destinationPath};
    },

    async export_runtime_manuscript_pdf(context) {
      const record = requireObject(context.payload, "导出稿件 PDF 请求无效。");
      const manuscriptId = requireString(record, "manuscriptId", "稿件标识无效").trim();
      const destinationPath = requireString(record, "destinationPath", "目标导出路径无效");
      const renameOnConflict = record.renameOnConflict !== false;
      await ensureManuscript(context, manuscriptId);
      const latestRows = await context.read("project-compile-latest-pdf", [textParam(manuscriptId)]);
      const latest = latestRows[0];
      if (latest === undefined) throw compileRunNotFound();
      const runId = rowText(latest, 0, "compile-latest-pdf");
      const artifacts = await context.read("project-compile-artifacts", [textParam(runId)]);
      const pdfArtifact = artifacts.find(row => rowText(row, 0, "compile-artifact") === "pdf");
      const sha256 = pdfArtifact === undefined ? null : rowOptionalText(pdfArtifact, 2, "compile-artifact");
      if (sha256 === null) throw compileRunNotFound();
      const exported = await context.callParticipant("core.content-objects", "exportExternalFile", {
        sha256, destinationPath, renameOnConflict,
      });
      if (!isObject(exported) || typeof exported.destinationPath !== "string" || typeof exported.byteSize !== "number") {
        throw new BackendFailure("storage_error", "PDF 导出返回格式无效。");
      }
      return {destinationPath: exported.destinationPath, fileCount: 1, byteSize: exported.byteSize};
    },

    async export_runtime_manuscript_source(context) {
      const record = requireObject(context.payload, "导出稿件源码请求无效。");
      const manuscriptId = requireString(record, "manuscriptId", "稿件标识无效").trim();
      const destinationPath = requireString(record, "destinationPath", "目标导出路径无效");
      const renameOnConflict = record.renameOnConflict !== false;
      await ensureManuscript(context, manuscriptId);
      const exported = await context.callParticipant("core.external-files", "exportWorkspaceDirectory", {
        adoptedRoot: MANUSCRIPT_ROOT,
        scope: manuscriptId,
        subpath: "source",
        destinationPath,
        renameOnConflict,
      });
      if (!isObject(exported) || typeof exported.destinationPath !== "string" || typeof exported.fileCount !== "number" || typeof exported.byteSize !== "number") {
        throw new BackendFailure("storage_error", "源码目录导出返回格式无效。");
      }
      return {destinationPath: exported.destinationPath, fileCount: exported.fileCount, byteSize: exported.byteSize};
    },

    async prepare_runtime_writing_note_catalog(context) {
      const record = requireObject(context.payload, "写作笔记目录准备请求无效。");
      const retryErrors = record.retryErrors === true;
      const scope = requireOptionalString(record, "scope", "目录范围无效") ?? "all";
      if (!["all", "live", "active", "archived"].includes(scope)) {
        throw new BackendFailure("invalid_input", "写作笔记目录准备范围无效。");
      }
      const [s1, s2]: readonly [string, string] = scope === "active"
        ? ["active", "active"] : scope === "archived" ? ["archived", "archived"] : ["active", "archived"];
      if (retryErrors) {
        await context.write("project-note-prepare-retry", [textParam(s1), textParam(s2)]);
      }
      const pendingRows = await context.read("project-note-prepare-pending", [textParam(s1), textParam(s2)]);
      let processedCount = 0;
      for (const row of pendingRows) {
        const manuscriptId = rowText(row, 0, "prepare-pending");
        const relativePath = rowText(row, 1, "prepare-pending");
        const expectedHash = rowText(row, 2, "prepare-pending");
        processedCount += 1;
        let content: string;
        let actualHash: string;
        try {
          const read = await context.callParticipant("core.workspace-files", "readText", {
            adoptedRoot: MANUSCRIPT_ROOT, scope: manuscriptId, relativePath: `source/${relativePath}`,
          });
          if (!isObject(read) || typeof read.content !== "string" || typeof read.sha256 !== "string") {
            throw new Error("读取返回格式无效");
          }
          content = read.content;
          actualHash = read.sha256;
        } catch (cause) {
          await context.write("project-note-prepare-error", [
            textParam(manuscriptId), textParam(relativePath),
            textParam(`writing_note_catalog_read_failed：${cause instanceof Error ? cause.message : String(cause)}`),
          ]);
          continue;
        }
        if (actualHash !== expectedHash) {
          await context.write("project-note-prepare-external", [textParam(manuscriptId), textParam(relativePath)]);
          continue;
        }
        let errorCause: string | null = null;
        let ready: {readonly noteId: string; readonly text: string; readonly foldedText: string} | null = null;
        if (writingNoteTitle(relativePath).length === 0) {
          errorCause = "writing_note_title_invalid：写作笔记文件名为空。";
        } else {
          try {
            const parsed = JSON.parse(content) as {readonly schemaVersion?: unknown; readonly noteId?: unknown; readonly blocks?: unknown};
            if (parsed.schemaVersion !== 1) errorCause = "writing_note_version_invalid：不支持的写作笔记版本。";
            else if (typeof parsed.noteId !== "string" || parsed.noteId.length === 0 || [...parsed.noteId].length > 128) errorCause = "writing_note_identity_invalid：写作笔记标识为空或过长。";
            else if (!Array.isArray(parsed.blocks)) errorCause = "writing_note_blocks_invalid：写作笔记块结构无效。";
            else {
              const analyzed = await context.callParticipant("core.notes", "analyzeDocument", {
                document: {schemaVersion: 1, pageId: "projection", title: null, blocks: parsed.blocks as JsonValue},
              });
              if (isObject(analyzed) && analyzed.kind === "ready" && typeof analyzed.text === "string" && typeof analyzed.foldedText === "string") {
                ready = {noteId: parsed.noteId, text: analyzed.text, foldedText: analyzed.foldedText};
              } else {
                const reason = isObject(analyzed) && typeof analyzed.cause === "string" ? analyzed.cause : "写作笔记无效。";
                errorCause = `writing_note_blocks_invalid：${reason}`;
              }
            }
          } catch (cause) {
            errorCause = `writing_note_json_invalid：${cause instanceof Error ? cause.message : String(cause)}；原始文件已保留。`;
          }
        }
        if (ready !== null) {
          try {
            await context.write("project-note-ready", [textParam(manuscriptId), textParam(relativePath), textParam(ready.noteId)]);
            await context.write("project-note-body-upsert", [textParam(manuscriptId), textParam(relativePath), textParam(ready.text), textParam(ready.foldedText)]);
            continue;
          } catch (cause) {
            if (cause instanceof BackendFailure && cause.code === "plugin_data_constraint") errorCause = DUPLICATE_NOTE_IDENTITY_CAUSE;
            else throw cause;
          }
        }
        await context.write("project-note-error", [textParam(manuscriptId), textParam(relativePath), textParam(errorCause ?? "writing_note_blocks_invalid：写作笔记无效。")]);
        await context.write("project-note-body-delete", [textParam(manuscriptId), textParam(relativePath)]);
      }
      const countRows = await context.read("project-note-prepare-counts", [textParam(s1), textParam(s2)]);
      const cRow = countRows[0];
      return {
        processedCount,
        pendingCount: cRow === undefined ? 0 : rowSafeNumber(cRow, 0, "prepare-counts"),
        errorCount: cRow === undefined ? 0 : rowSafeNumber(cRow, 1, "prepare-counts"),
      };
    },

    async query_runtime_writing_note_catalog(context) {
      const record = requireObject(context.payload, "写作笔记目录查询请求无效。");
      const query = requireObject(record.query, "写作笔记查询参数无效。");
      const category = requireString(query, "category", "分类参数无效");
      const view = requireString(query, "view", "视图参数无效");
      const rawLimit = query.limit ?? 20;
      const limit = typeof rawLimit === "number" && Number.isSafeInteger(rawLimit) && rawLimit >= 1 && rawLimit <= 200 ? rawLimit : null;
      const cursorRaw = requireOptionalString(query, "cursor", "游标参数无效");
      const search = requireOptionalString(query, "search", "搜索词参数无效") ?? "";
      const sortObj = isObject(query.sort) ? query.sort : null;
      const sortField = sortObj !== null && typeof sortObj.field === "string" ? sortObj.field : "updatedAt";
      const sortDirection = sortObj !== null && typeof sortObj.direction === "string" ? sortObj.direction : "descending";
      if (!["all", "independent", "dependent"].includes(category)
        || !["recent", "favorites", "archive", "trash"].includes(view)
        || limit === null || (cursorRaw !== null && cursorRaw.length > 8192)) {
        throw new BackendFailure("invalid_input", "writing_note_catalog_query_invalid：写作笔记查询范围或分页无效。");
      }
      if (!["ascending", "descending"].includes(sortDirection)
        || !["title", "source", "category", "updatedAt"].includes(sortField)) {
        throw new BackendFailure("invalid_input", "writing_note_catalog_sort_invalid：排序字段或方向无效。");
      }

      const stateRows = await context.read("catalog-query-state-version");
      const stateRow = stateRows[0];
      if (stateRow === undefined) throw new BackendFailure("storage_error", "写作笔记查询状态缺失。");
      const projectionVersion = rowText(stateRow, 0, "catalog-state");
      const revision = rowSafeNumber(stateRow, 1, "catalog-state");
      const orderVers = await context.callParticipant("core.notes", "catalogOrderVersions", {});
      if (!isObject(orderVers) || projectionVersion !== NOTE_CATALOG_TEXT_VERSION
        || orderVers.collationVersion !== NOTE_CATALOG_COLLATION_VERSION
        || orderVers.timeVersion !== NOTE_CATALOG_TIME_VERSION) {
        throw new BackendFailure("index_failed", "writing_note_catalog_version：写作笔记查询投影版本不匹配。");
      }

      const terms = search.trim().split(/\s+/u).filter(Boolean).map(t => t.toLowerCase());
      const scopeHash = createHash("sha256").update(JSON.stringify([category, view, query.sort ?? null, terms])).digest("hex");
      let cursorId: string | null = null;
      if (cursorRaw !== null) {
        let parsed: {schema?: unknown; revision?: unknown; scope?: unknown; id?: unknown};
        try {parsed = JSON.parse(cursorRaw) as typeof parsed;} catch {
          throw new BackendFailure("invalid_input", "writing_note_catalog_cursor_invalid：写作笔记游标无效。");
        }
        const curRev = typeof parsed.revision === "number" && Number.isSafeInteger(parsed.revision) ? parsed.revision
          : typeof parsed.revision === "string" && /^\d+$/u.test(parsed.revision) ? Number(parsed.revision) : null;
        if (parsed.schema !== 1 || parsed.scope !== scopeHash || typeof parsed.id !== "string" || curRev === null) {
          throw new BackendFailure("invalid_input", "writing_note_catalog_cursor_scope：写作笔记游标不属于当前查询。");
        }
        if (curRev !== revision) {
          throw new BackendFailure("catalog_changed", "写作笔记目录已变化，请刷新后翻页。", {currentRevision: revision});
        }
        cursorId = parsed.id;
      }

      const includes = view !== "trash" && (terms.length > 0 || (category !== "independent" && view !== "favorites"));
      if (!includes) {
        return {items: [], revision, pendingCount: 0, errorCount: 0, issues: []};
      }
      const status = view === "archive" ? "archived" : "active";
      const tsRows = await context.read("catalog-query-timestamp-status", [textParam(status)]);
      if (tsRows[0] !== undefined) {
        throw new BackendFailure("index_failed", `writing_note_catalog_timestamp_invalid：写作笔记编辑时间无效（manuscriptId=${rowText(tsRows[0], 0, "ts")}，path=${rowText(tsRows[0], 1, "ts")}）。`);
      }

      const readyRows = await context.read("catalog-query-ready-all", [textParam(status)]);
      const matched = readyRows.map(row => ({
        id: rowText(row, 0, "ready"),
        title: rowText(row, 1, "ready"),
        sourceLabel: rowText(row, 2, "ready"),
        updatedAt: rowText(row, 3, "ready"),
        status: rowText(row, 4, "ready"),
        manuscriptId: rowText(row, 5, "ready"),
        relativePath: rowText(row, 6, "ready"),
        snippet: rowText(row, 7, "ready"),
        metadataText: rowText(row, 8, "ready"),
        foldedText: rowText(row, 9, "ready"),
        updatedMs: rowSafeNumber(row, 10, "ready"),
        titleKeyHex: rowText(row, 11, "ready"),
        sourceKeyHex: rowText(row, 12, "ready"),
      })).filter(item => terms.every(term => item.metadataText.includes(term) || item.foldedText.includes(term)));

      const dir = sortField === "category" ? 1 : sortDirection === "ascending" ? 1 : -1;
      matched.sort((a, b) => {
        let primary = 0;
        if (sortField === "title") primary = cmpBytes(a.titleKeyHex, b.titleKeyHex) * dir;
        else if (sortField === "source") primary = cmpBytes(a.sourceKeyHex, b.sourceKeyHex) * dir;
        else if (sortField === "updatedAt") primary = (a.updatedMs - b.updatedMs) * dir;
        return primary !== 0 ? primary : cmpBytes(a.id, b.id);
      });

      let startIdx = 0;
      if (cursorId !== null) {
        const idx = matched.findIndex(item => item.id === cursorId);
        if (idx < 0) throw new BackendFailure("invalid_input", "writing_note_catalog_cursor_missing：写作笔记游标对象不存在。");
        startIdx = idx + 1;
      }
      const slice = matched.slice(startIdx, startIdx + limit + 1);
      const hasMore = slice.length > limit;
      const pageItems = slice.slice(0, limit).map(item => ({
        id: item.id,
        title: item.title,
        snippet: item.snippet,
        category: "dependent",
        owner: {kind: "manuscript", id: item.manuscriptId, label: item.sourceLabel},
        updatedAt: item.updatedAt,
        status: item.status,
        isFavorite: false,
        target: {kind: "writing", manuscriptId: item.manuscriptId, path: item.relativePath},
      }));
      const nextCursor = hasMore && pageItems.length > 0
        ? JSON.stringify({schema: 1, revision, scope: scopeHash, id: pageItems[pageItems.length - 1]!.id})
        : null;

      const countRows = await context.read("catalog-query-counts-status", [textParam(status)]);
      let pendingCount = 0;
      let errorCount = 0;
      for (const row of countRows) {
        const state = rowText(row, 0, "counts");
        const cnt = rowSafeNumber(row, 1, "counts");
        if (state === "pending") pendingCount = cnt;
        else if (state === "error") errorCount = cnt;
      }
      const issueRows = await context.read("catalog-query-issues-status", [textParam(status)]);
      const issues = issueRows.slice(0, 5).map(row => ({
        manuscriptId: rowText(row, 0, "issues"),
        path: rowText(row, 1, "issues"),
        cause: rowText(row, 2, "issues"),
      }));
      return {
        items: pageItems,
        revision,
        ...(nextCursor === null ? {} : {nextCursor}),
        pendingCount,
        errorCount,
        issues,
      };
    },
  };
}
