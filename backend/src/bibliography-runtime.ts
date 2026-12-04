import {
  BackendFailure,
  type DataValue,
  type JsonValue,
  type OperationContext,
} from "@research-assistant/workbench-backend-sdk/plugin-backend";
import type {BibliographyStatus, CitationBinding, Manuscript, ManuscriptFile} from "@research-assistant/workbench-backend-sdk/writing-project";
import {type CitationSearchHit, type LibraryOption} from "./bibliography-types.ts";
import {matchLibraryDecision} from "./bibliography-decisions.ts";
import {decodeBibliographyStatus, decodeCitationBinding, decodeManuscript, isRecord, optionalTextParam, rowText, textParam} from "./rows.ts";
import {ManuscriptFiles} from "./manuscript-files.ts";
import {WritingError} from "./writing-error.ts";

/** What one bibliography operation works with: the manuscript's rows, its
 * files, and the literature catalog through the plugin that serves it. The
 * original split runtime reached these through a decision exchange with the
 * writing host and a library binding; here they are direct reads. */

export const LITERATURE_CAPABILITY = "literature.bibliography";
const SOURCE_EXISTS = "read_runtime_bibliography_source_exists";
const PLUGIN_OPERATIONS = "core.plugin-operations";

/** A library request failed the way the original reported a literature
 * package failure: `data` as an unavailable data source, `item` as an
 * unfinished bibliography import. */
type LibraryFailure = "data" | "item";

export class BibliographyRuntime {
  readonly files: ManuscriptFiles;
  private available: boolean | null = null;

  /** `journaled: false` suits a manuscript whose whole directory is still
   * the operation's own, so a failed one removes it instead of restoring. */
  constructor(
    readonly context: OperationContext,
    readonly manuscriptId: string,
    options: {readonly journaled?: boolean} = {},
  ) {
    this.files = new ManuscriptFiles(context, manuscriptId, options.journaled !== false);
  }

  /** The first column of every row as text. */
  async strings(name: string, args: readonly DataValue[] = []): Promise<readonly string[]> {
    return (await this.context.read(name, args)).map(row => rowText(row, 0, name));
  }

  /** The manuscript row; a missing manuscript is the original rejection. */
  async manuscript(): Promise<Manuscript> {
    const rows = await this.context.read("project-get", [textParam(this.manuscriptId)]);
    const row = rows[0];
    if (row === undefined) throw new WritingError("ManuscriptNotFound");
    if (rows.length > 1) throw new BackendFailure("storage_error", "稿件记录存在重复主标识。");
    return decodeManuscript(row, this.manuscriptId);
  }

  /** The manuscript's indexed files. */
  async fileList(): Promise<readonly ManuscriptFile[]> {
    const rows = await this.context.read("project-files", [textParam(this.manuscriptId)]);
    return rows.map(row => {
      if (row.length !== 6) throw new BackendFailure("storage_error", "稿件文件行列数无效。");
      const id = rowText(row, 0, "file");
      if (id !== this.manuscriptId) throw new BackendFailure("storage_error", "稿件文件属于另一稿件。");
      const size = row[3];
      if (size?.kind !== "integer") throw new BackendFailure("storage_error", "稿件文件行大小无效。");
      return {
        manuscriptId: id, relativePath: rowText(row, 1, "file"), kind: rowText(row, 2, "file"), sizeBytes: size.value,
        sha256: rowText(row, 4, "file"), modifiedAt: rowText(row, 5, "file"),
      };
    });
  }

  bindings(): Promise<readonly CitationBinding[]> {
    return this.context.read("project-citation-bindings", [textParam(this.manuscriptId)])
      .then(rows => rows.map(row => decodeCitationBinding(row, this.manuscriptId) as unknown as CitationBinding));
  }

  async binding(source: string): Promise<CitationBinding | null> {
    const rows = await this.context.read("project-bibliography-binding", [textParam(this.manuscriptId), textParam(source)]);
    const row = rows[0];
    if (row === undefined) return null;
    return {
      manuscriptId: rowText(row, 0, "binding"), literatureItemId: rowText(row, 1, "binding"), citationKey: rowText(row, 2, "binding"),
      bibtexEntry: rowText(row, 3, "binding"), state: rowText(row, 4, "binding"), pinnedAt: rowText(row, 5, "binding"), updatedAt: rowText(row, 6, "binding"),
    };
  }

  /** The recorded status of the managed bibliography. */
  async statusIn(): Promise<BibliographyStatus> {
    await this.manuscript();
    return decodeBibliographyStatus(await this.context.read("project-bibliography-status", [textParam(this.manuscriptId)])) as unknown as BibliographyStatus;
  }

  async recordStatus(path: string, hash: string | null, status: string): Promise<void> {
    await this.context.write("project-bibliography-record-status", [
      textParam(this.manuscriptId), optionalTextParam(hash), textParam(status), textParam(path),
    ]);
  }

  /** Whether an enabled plugin serves the literature catalog's bibliography reads. */
  async libraryAvailable(): Promise<boolean> {
    if (this.available === null) {
      const probe = await this.context.callParticipant(PLUGIN_OPERATIONS, "probeRead", {capability: LITERATURE_CAPABILITY, operation: SOURCE_EXISTS});
      this.available = isRecord(probe) && probe.available === true;
    }
    return this.available;
  }

  private async libraryRead(operation: string, payload: Readonly<Record<string, JsonValue>>, failure: LibraryFailure, absent?: string): Promise<JsonValue> {
    if (!(await this.libraryAvailable())) throw new WritingError("LiteratureUnavailable");
    try {
      return await this.context.callParticipant(PLUGIN_OPERATIONS, "invokeRead", {capability: LITERATURE_CAPABILITY, operation, payload});
    } catch (cause) {
      if (!(cause instanceof BackendFailure)) throw cause;
      if (absent !== undefined && cause.code === absent) return null;
      if (cause.code === "capability_unavailable") throw new WritingError("LiteratureUnavailable");
      throw failure === "item"
        ? new WritingError("BibliographyImport", `文献数据库操作失败：${cause.message}`)
        : new WritingError("Storage", cause);
    }
  }

  /** A catalog item as JSON; an unknown item is the original import failure. */
  async libraryItem(id: string): Promise<JsonValue> {
    const item = await this.libraryRead("read_runtime_bibliography_item", {id}, "item", "not_found");
    if (item === null) throw new WritingError("BibliographyImport", "找不到文献或附件");
    return item;
  }

  async importedKey(id: string): Promise<string | null> {
    const key = await this.libraryRead("read_runtime_bibliography_imported_key", {id}, "data");
    if (key !== null && typeof key !== "string") throw new WritingError("Storage", new Error("文献库导入键返回格式无效。"));
    return key;
  }

  /** Whether the item is still an active source in the catalog. */
  async activeLibrarySource(id: string): Promise<boolean> {
    if (!(await this.libraryAvailable())) return false;
    return await this.libraryRead(SOURCE_EXISTS, {id}, "data") === true;
  }

  /** The catalog items that may be the library item of an imported entry. */
  async libraryCandidates(doi: string, title: string): Promise<{readonly ids: readonly string[]; readonly exactDoi: boolean}> {
    const plan = await this.libraryRead("read_runtime_bibliography_candidates", {doi, title}, "data");
    if (!isRecord(plan) || !Array.isArray(plan.ids) || plan.ids.some(id => typeof id !== "string") || typeof plan.exactDoi !== "boolean") {
      throw new WritingError("Storage", new Error("文献库候选返回格式无效。"));
    }
    return {ids: plan.ids as readonly string[], exactDoi: plan.exactDoi};
  }

  async librarySearch(keys: string, projectOnly: boolean, project: string, query: string): Promise<readonly CitationSearchHit[]> {
    const hits = await this.libraryRead("search_runtime_bibliography_citations", {keys, projectOnly, project, query}, "data");
    if (!Array.isArray(hits) || hits.some(hit => !isRecord(hit) || typeof hit.literatureItemId !== "string")) {
      throw new WritingError("Storage", new Error("文献库引用检索返回格式无效。"));
    }
    return hits as unknown as readonly CitationSearchHit[];
  }

  /** The one library item an imported entry stands for, if there is exactly one. */
  async matchLibrary(draft: JsonValue): Promise<LibraryOption> {
    const value = isRecord(draft) ? draft : null;
    const rawDoi = typeof value?.doi === "string" ? value.doi : "";
    const title = typeof value?.title === "string" ? value.title : "";
    const {ids, exactDoi} = await this.libraryCandidates(rawDoi, title);
    const candidates: JsonValue[] = [];
    for (const id of ids) candidates.push(await this.libraryItem(id));
    return matchLibraryDecision(rawDoi.trim(), draft, exactDoi, candidates);
  }

  /** The stored snapshot of an imported entry's library item. */
  async librarySnapshot(entryId: string): Promise<LibraryOption> {
    const rows = await this.context.read("project-bibliography-entry-library-snapshot", [textParam(entryId)]);
    const row = rows[0];
    if (row === undefined) throw new WritingError("Database", new Error("书目条目快照读取无结果。"));
    const json = row.length === 1 && row[0]?.kind === "null" ? null : rowText(row, 0, "library snapshot");
    if (json === null) return null;
    try {
      return {some: JSON.parse(json) as JsonValue};
    } catch (cause) {
      throw new WritingError("Json", cause);
    }
  }
}
