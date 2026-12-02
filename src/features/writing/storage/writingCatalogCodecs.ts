import type {
  NotePageCatalogQuery,
  WritingNoteCatalogPage,
  WritingNoteCatalogPreparation,
  WritingNoteCatalogPreparationOptions,
} from "@research-assistant/data/notes";
import {NotesGatewayError} from "@research-assistant/workbench-sdk/note-catalog-storage";

function invalid(message: string): never {
  throw new NotesGatewayError("storage_error", message);
}

export function decodeWritingNoteCatalogPage(value: unknown, limit = 20): WritingNoteCatalogPage {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid("writing_note_catalog_response_invalid：写作笔记目录返回了无效分页，请保留当前编辑后重试。");
  const page = value as Record<string, unknown>;
  const revision = page.revision, pendingCount = page.pendingCount, errorCount = page.errorCount;
  if (!Array.isArray(page.items) || !Number.isSafeInteger(revision) || !Number.isSafeInteger(pendingCount)
    || !Number.isSafeInteger(errorCount) || !Array.isArray(page.issues)
    || page.items.length > limit || (errorCount as number) < 0 || (pendingCount as number) < 0 || (revision as number) < 0)
    invalid("writing_note_catalog_response_invalid：写作笔记目录返回了无效分页，请保留当前编辑后重试。");
  return page as unknown as WritingNoteCatalogPage;
}

export function decodeWritingNoteCatalogPreparation(value: unknown): WritingNoteCatalogPreparation {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid("writing_note_catalog_preparation_invalid：写作笔记目录准备回执无效。");
  const result = value as Record<string, unknown>;
  if (![result.processedCount, result.pendingCount, result.errorCount].every(count => Number.isSafeInteger(count) && (count as number) >= 0))
    invalid("writing_note_catalog_preparation_invalid：写作笔记目录准备回执无效。");
  return result as unknown as WritingNoteCatalogPreparation;
}

export type {NotePageCatalogQuery, WritingNoteCatalogPreparationOptions};
