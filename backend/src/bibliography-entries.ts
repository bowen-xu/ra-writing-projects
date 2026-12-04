import type {JsonValue} from "@research-assistant/workbench-backend-sdk/plugin-backend";
import {
  finishAutomaticDecision,
  finishImportedDecision,
  fromLibraryDecision,
  prepareAutomaticDecision,
  prepareImportedDecision,
} from "./bibliography-decisions.ts";
import {metadataTemplate} from "./bibliography-publication-decision.ts";
import type {LibraryOption, ProjectBibliographyEntry} from "./bibliography-types.ts";
import type {BibliographyRuntime} from "./bibliography-runtime.ts";
import {isRecord, rowOptionalText, rowText, textParam} from "./rows.ts";
import {WritingError} from "./writing-error.ts";

/** The bibliography entries of a manuscript: one per imported key and one per
 * citation binding, each with the library item it stands for. Imported
 * entries are read from the stored rows; a binding contributes an entry only
 * while no imported entry uses its key. */

/** The library item of a source: the catalog item when the catalog is
 * served, else the snapshot stored with the imported entry. */
async function libraryItemOf(runtime: BibliographyRuntime, source: string, entryId: string | null): Promise<LibraryOption> {
  if (await runtime.libraryAvailable()) return {some: await runtime.libraryItem(source)};
  if (entryId === null) return null;
  return await runtime.librarySnapshot(entryId);
}

export async function entries(runtime: BibliographyRuntime): Promise<readonly ProjectBibliographyEntry[]> {
  const {context, manuscriptId} = runtime;
  const rows = (await context.read("project-bibliography-entry-rows", [textParam(manuscriptId)])).map(row => ({
    id: rowText(row, 0, "entry"), citationKey: rowText(row, 1, "entry"), originalKey: rowText(row, 2, "entry"), originalBibtex: rowText(row, 3, "entry"),
    bibtexEntry: rowText(row, 4, "entry"), importedJson: rowText(row, 5, "entry"), libraryItemId: rowOptionalText(row, 6, "entry"),
  }));
  const support = (await runtime.strings("project-bibliography-entry-support", [textParam(runtime.manuscriptId)])).join("\n");
  const result: ProjectBibliographyEntry[] = [];
  for (const entry of prepareImportedDecision(manuscriptId, rows, support)) {
    const record = entry.record;
    const [paths, bases] = await Promise.all([
      runtime.strings("project-bibliography-entry-members", [textParam(manuscriptId), textParam(record.id)]),
      runtime.strings("project-bibliography-entry-base", [textParam(manuscriptId), textParam(record.id)]),
    ]);
    const libraryItem = record.libraryItemId === null ? null : await libraryItemOf(runtime, record.libraryItemId, record.id);
    let imported: JsonValue;
    try {
      imported = JSON.parse(record.importedJson) as JsonValue;
    } catch (cause) {
      throw new WritingError("Json", cause);
    }
    result.push(finishImportedDecision(manuscriptId, entry, imported, paths, bases[0] ?? null, libraryItem));
  }
  for (const binding of await runtime.bindings()) {
    const automatic = prepareAutomaticDecision(manuscriptId, binding, result.map(entry => entry.citationKey));
    if (automatic === null) continue;
    const bases = await runtime.strings("project-bibliography-entry-base", [textParam(manuscriptId), textParam(automatic.referenceId)]);
    const libraryItem = automatic.readLibrary ? await libraryItemOf(runtime, binding.literatureItemId, null) : null;
    result.push(finishAutomaticDecision(automatic, bases[0] ?? null, libraryItem));
  }
  return result;
}

/** Links an imported entry to its library item: the entry keeps its key and
 * takes the item's current text and snapshot. */
export async function linkImported(runtime: BibliographyRuntime, entryId: string, itemId: string): Promise<void> {
  const {context, manuscriptId} = runtime;
  const item = await runtime.libraryItem(itemId);
  const row = (await context.read("project-bibliography-linked-entry", [textParam(manuscriptId), textParam(entryId)]))[0];
  if (row === undefined) throw new WritingError("Database", new Error("Query returned no rows"));
  let metadata: JsonValue;
  try {
    metadata = JSON.parse(rowText(row, 1, "linked entry")) as JsonValue;
  } catch (cause) {
    throw new WritingError("Json", cause);
  }
  const canonical = fromLibraryDecision(metadataTemplate(metadata), rowText(row, 0, "linked entry"), item);
  await context.write("project-bibliography-link-entry", [
    textParam(manuscriptId), textParam(entryId), textParam(itemId), textParam(JSON.stringify(item)), textParam(canonical),
  ]);
}

/** The id of the catalog item an entry's library item names. */
export function libraryItemId(libraryItem: LibraryOption): string | null {
  return libraryItem !== null && isRecord(libraryItem.some) && typeof libraryItem.some.id === "string" ? libraryItem.some.id : null;
}
