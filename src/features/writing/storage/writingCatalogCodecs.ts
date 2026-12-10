import type {NoteIndexItem, NoteIndexPage} from "@research-assistant/core/notes";
import type {NotePageCatalogQuery} from "@research-assistant/data/notes";
import {NotesGatewayError} from "@research-assistant/workbench-sdk/note-catalog-storage";

export interface WritingNoteCatalogIssue {readonly manuscriptId: string; readonly path: string; readonly cause: string}
export interface WritingNoteCatalogPage extends NoteIndexPage {
  readonly revision: number;
  readonly pendingCount: number;
  readonly errorCount: number;
  readonly issues: readonly WritingNoteCatalogIssue[];
}
export interface WritingNoteCatalogPreparation {readonly processedCount: number; readonly pendingCount: number; readonly errorCount: number}
export interface WritingNoteCatalogPreparationOptions {
  readonly retryErrors?: boolean;
  readonly scope?: "active" | "archived" | "live";
}
export interface WritingNoteCatalogGateway {
  prepareWritingNoteCatalog(options?: WritingNoteCatalogPreparationOptions): Promise<WritingNoteCatalogPreparation>;
  queryWritingNoteCatalog(query: NotePageCatalogQuery): Promise<WritingNoteCatalogPage>;
}

function validWritingPath(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 1024 && !/[\\\u0000]/u.test(value)
    && !/^[a-z]:/iu.test(value) && value.split("/").every(part => part !== "" && part !== "." && part !== ".."
      && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/iu.test(part) && !/[ .]$/u.test(part)) && /\.ranote$/iu.test(value);
}

function decodeWritingCatalogItems(values: readonly unknown[], fail: () => never): readonly NoteIndexItem[] {
  const object = (entry: unknown): Record<string, unknown> => entry !== null && typeof entry === "object" && !Array.isArray(entry) ? entry as Record<string, unknown> : fail();
  const text = (entry: unknown) => typeof entry === "string" && entry.length > 0;
  const ids = new Set<string>();
  const allowed = new Set(["id","title","snippet","category","owner","sourceLabel","updatedAt","status","isFavorite","favoritePosition","target"]);
  for (const entry of values) {
    const item = object(entry), target = object(item.target), owner = object(item.owner);
    if (Object.keys(item).some(key => !allowed.has(key)) || !text(item.id) || ids.has(item.id as string) || !text(item.title)
      || typeof item.snippet !== "string" || item.snippet.length > 480 || !text(item.updatedAt) || !Number.isFinite(Date.parse(item.updatedAt as string))
      || !["active","archived","trashed"].includes(String(item.status)) || typeof item.isFavorite !== "boolean"
      || item.sourceLabel !== undefined && typeof item.sourceLabel !== "string"
      || Object.keys(target).some(key => !["kind","manuscriptId","path"].includes(key)) || target.kind !== "writing" || !text(target.manuscriptId)
      || !validWritingPath(target.path) || item.category !== "dependent" || item.isFavorite || item.favoritePosition !== undefined
      || item.status === "trashed" || Object.keys(owner).some(key => !["kind","id","label"].includes(key))
      || owner.kind !== "manuscript" || owner.id !== target.manuscriptId || typeof owner.label !== "string") fail();
    let identity: unknown;
    try {identity = JSON.parse((item.id as string).slice("writing:".length));} catch {return fail();}
    if (!Array.isArray(identity) || identity.length !== 2 || identity[0] !== target.manuscriptId || !text(identity[1]) || (identity[1] as string).length > 128
      || item.id !== `writing:${JSON.stringify(identity)}`) fail();
    ids.add(item.id as string);
  }
  return values as readonly NoteIndexItem[];
}

export function decodeWritingNoteCatalogPage(value: unknown, limit = 20): WritingNoteCatalogPage {
  const fail = (): never => {throw new NotesGatewayError("storage_error", "writing_note_catalog_response_invalid：写作笔记目录返回了无效分页，请保留当前编辑后重试。");};
  if (!value || typeof value !== "object" || Array.isArray(value)) return fail();
  const page = value as Record<string, unknown>;
  const count = (v: unknown) => Number.isSafeInteger(v) && (v as number) >= 0;
  if (Object.keys(page).some(key => !["items","revision","nextCursor","pendingCount","errorCount","issues"].includes(key))
    || !count(page.revision) || !count(page.pendingCount) || !count(page.errorCount) || !Array.isArray(page.items)
    || !Number.isInteger(limit) || limit < 1 || limit > 200 || page.items.length > limit || !Array.isArray(page.issues)
    || page.issues.length > Math.min(5,page.errorCount as number) || (page.errorCount as number) > 0 && !page.issues.length
    || page.nextCursor !== undefined && (typeof page.nextCursor !== "string" || !page.nextCursor || page.nextCursor.length > 8192)) return fail();
  const seen = new Set<string>();
  for (const raw of page.issues) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return fail();
    const issue = raw as Record<string, unknown>;
    if (Object.keys(issue).some(key => !["manuscriptId","path","cause"].includes(key)) || typeof issue.manuscriptId !== "string" || !issue.manuscriptId
      || typeof issue.path !== "string" || !issue.path || typeof issue.cause !== "string" || !issue.cause) return fail();
    const key = JSON.stringify([issue.manuscriptId,issue.path]); if (seen.has(key)) return fail(); seen.add(key);
  }
  return {items: decodeWritingCatalogItems(page.items, fail), revision: page.revision as number,
    pendingCount: page.pendingCount as number, errorCount: page.errorCount as number, issues: page.issues as readonly WritingNoteCatalogIssue[],
    ...(page.nextCursor === undefined ? {} : {nextCursor: page.nextCursor as string})};
}

export function decodeWritingNoteCatalogPreparation(value: unknown): WritingNoteCatalogPreparation {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new NotesGatewayError("storage_error","writing_note_catalog_preparation_invalid：写作笔记目录准备回执无效。");
  const result = value as Record<string,unknown>;
  if (Object.keys(result).some(key => !["processedCount","pendingCount","errorCount"].includes(key))
    || ![result.processedCount,result.pendingCount,result.errorCount].every(count => Number.isSafeInteger(count) && (count as number) >= 0) || (result.processedCount as number) > 8)
    throw new NotesGatewayError("storage_error","writing_note_catalog_preparation_invalid：写作笔记目录准备回执无效。");
  return result as unknown as WritingNoteCatalogPreparation;
}

export type {NotePageCatalogQuery};
