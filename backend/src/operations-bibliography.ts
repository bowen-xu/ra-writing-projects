import {BackendFailure, type JsonValue, type OperationContext, type OperationHandler} from "@research-assistant/workbench-backend-sdk/plugin-backend";
import {bind, link, removeUnused, search, sync, update, type BibliographyEntryInput} from "./bibliography-mutation.ts";
import {listEntries} from "./bibliography-publication.ts";
import {restore} from "./bibliography-recovery.ts";
import {migrate} from "./bibliography-rekey.ts";
import {BibliographyRuntime} from "./bibliography-runtime.ts";
import type {Assignment} from "./bibliography-types.ts";
import {decodeBibliographyStatus, isRecord, requireObject, requireOptionalString, requireString, rowText, textParam} from "./rows.ts";
import {WritingError} from "./writing-error.ts";

/** The bibliography operations. Reading the entries is a write operation,
 * as it always was: it adopts, publishes or verifies first. Every write
 * operation settles what an earlier one left behind, and one that fails
 * reports the original writing error after its files are put back. */

const invalid = (message: string): BackendFailure => new BackendFailure("invalid_input", message);
const reported = (cause: unknown): unknown => cause instanceof WritingError ? cause.failure() : cause;

function manuscriptIdOf(record: Readonly<Record<string, JsonValue>>): string {
  return requireString(record, "manuscriptId", "稿件标识无效").trim();
}

function entryInputOf(value: JsonValue | undefined, message: string): BibliographyEntryInput {
  if (!isRecord(value)) throw invalid(message);
  return {
    literatureItemId: requireString(value, "literatureItemId", message),
    requestedKey: requireOptionalString(value, "requestedKey", message),
    bibtexEntry: requireString(value, "bibtexEntry", message),
  };
}

function entriesOf(value: JsonValue | undefined, message: string): readonly BibliographyEntryInput[] {
  if (!Array.isArray(value)) throw invalid(message);
  return value.map((item, index) => entryInputOf(item, `${message}（第 ${index + 1} 项）`));
}

function assignmentsOf(value: JsonValue | undefined, message: string): readonly Assignment[] {
  if (!Array.isArray(value)) throw invalid(message);
  return value.map((item, index) => {
    const at = `${message}（第 ${index + 1} 项）`;
    if (!isRecord(item)) throw invalid(at);
    return {
      referenceId: requireString(item, "referenceId", at),
      baseKey: requireString(item, "baseKey", at),
      from: requireString(item, "from", at),
      to: requireString(item, "to", at),
    };
  });
}

async function writeOperation<T>(context: OperationContext, manuscriptId: string, body: (runtime: BibliographyRuntime) => Promise<T>): Promise<T> {
  const runtime = new BibliographyRuntime(context, manuscriptId);
  try {
    await runtime.files.recover();
    const value = await body(runtime);
    if (runtime.files.touched) await runtime.files.markApplied();
    return value;
  } catch (cause) {
    await runtime.files.compensate().catch(() => undefined);
    throw reported(cause);
  }
}

export function createWritingBibliographyHandlers(): Readonly<Record<string, OperationHandler>> {
  return {
    async list_runtime_manuscript_bibliography_entries(context) {
      const record = requireObject(context.payload, "书目读取请求无效。");
      const includeUnusedAutomatic = record.includeUnusedAutomatic === true;
      const listed = await writeOperation(context, manuscriptIdOf(record), runtime => listEntries(runtime, includeUnusedAutomatic));
      return listed as unknown as JsonValue;
    },

    async get_runtime_manuscript_bibliography_status(context) {
      const record = requireObject(context.payload, "参考文献状态请求无效。");
      const runtime = new BibliographyRuntime(context, manuscriptIdOf(record));
      try {
        await runtime.manuscript();
        const rows = await context.read("project-bibliography-status", [textParam(runtime.manuscriptId)]);
        const status = decodeBibliographyStatus(rows);
        if (rows.length === 0 || status.status !== "ready") return status;
        // A projection file that no longer has its recorded hash was changed
        // outside the manager. The conflict is derived here because the
        // operation that meets it rolls back together with its status row.
        for (const row of await context.read("project-bibliography-projection-hashes", [textParam(runtime.manuscriptId)])) {
          if (await runtime.files.hashOf(rowText(row, 0, "projection hash")) !== rowText(row, 1, "projection hash")) {
            return {...status, status: "conflict"};
          }
        }
        return status;
      } catch (cause) {
        throw reported(cause);
      }
    },

    async sync_runtime_manuscript_bibliography(context) {
      const record = requireObject(context.payload, "书目同步请求无效。");
      const entries = entriesOf(record.entries, "引用来源条目无效。");
      const status = await writeOperation(context, manuscriptIdOf(record), runtime => sync(runtime, entries));
      return {...status};
    },

    async rekey_runtime_manuscript_citations(context) {
      const record = requireObject(context.payload, "引用键迁移请求无效。");
      const assignments = assignmentsOf(record.assignments, "引用键迁移分配无效。");
      return await writeOperation(context, manuscriptIdOf(record), runtime => migrate(runtime, assignments)) as unknown as JsonValue;
    },

    async bind_runtime_manuscript_citation(context) {
      const record = requireObject(context.payload, "引用绑定请求无效。");
      const entry = entryInputOf(record.entry, "引用来源条目无效。");
      const binding = await writeOperation(context, manuscriptIdOf(record), runtime => bind(runtime, entry));
      return {...binding};
    },

    async search_runtime_manuscript_citations(context) {
      const record = requireObject(context.payload, "引用候选检索请求无效。");
      const query = requireString(record, "query", "检索词无效");
      const scope = requireString(record, "scope", "检索范围无效");
      const runtime = new BibliographyRuntime(context, manuscriptIdOf(record));
      try {
        return await search(runtime, query, scope) as unknown as JsonValue;
      } catch (cause) {
        throw reported(cause);
      }
    },

    async update_runtime_manuscript_bibliography_entry(context) {
      const record = requireObject(context.payload, "书目编辑请求无效。");
      const entryId = requireString(record, "entryId", "书目条目标识无效");
      const expected = requireString(record, "expectedBibtex", "书目条目文本无效");
      const draft = record.draft;
      if (draft === undefined) throw invalid("书目编辑草稿无效。");
      await writeOperation(context, manuscriptIdOf(record), runtime => update(runtime, entryId, expected, draft));
      return null;
    },

    async link_runtime_manuscript_bibliography_entry(context) {
      const record = requireObject(context.payload, "书目关联请求无效。");
      const entryId = requireString(record, "entryId", "书目条目标识无效");
      const literatureItemId = requireString(record, "literatureItemId", "文献标识无效");
      await writeOperation(context, manuscriptIdOf(record), runtime => link(runtime, entryId, literatureItemId));
      return null;
    },

    async remove_unused_runtime_imported_bibliography_entries(context) {
      const record = requireObject(context.payload, "书目清理请求无效。");
      return await writeOperation(context, manuscriptIdOf(record), runtime => removeUnused(runtime));
    },

    async restore_runtime_manuscript_bibliography(context) {
      const record = requireObject(context.payload, "书目恢复请求无效。");
      const status = await writeOperation(context, manuscriptIdOf(record), runtime => restore(runtime));
      return {...status};
    },
  };
}
