import type {BibliographyStatus, CitationBinding} from "@research-assistant/workbench-backend-sdk/writing-project";
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/plugin-backend";
import {adopt} from "./bibliography-adoption.ts";
import {
  bindKeyDecision,
  fromLibraryDecision,
  normalizeBindingDecision,
  prepareSearchDecision,
  projectSearchDecision,
  removeKeysDecision,
  selectLinkDecision,
  selectUpdateDecision,
  updateDecision,
  validateDraftDecision,
} from "./bibliography-decisions.ts";
import {linkImported} from "./bibliography-entries.ts";
import {listEntries, publish, retainedWithImports} from "./bibliography-publication.ts";
import {regenerate} from "./bibliography-recovery.ts";
import type {CitationCandidate} from "./bibliography-types.ts";
import type {BibliographyRuntime} from "./bibliography-runtime.ts";
import {rowOptionalText, rowText, textParam} from "./rows.ts";
import {WritingError} from "./writing-error.ts";

/** The operations that change or query citations: synchronizing and binding
 * citation sources, editing and linking entries, removing unused imports,
 * and searching the catalog for candidates. */

export interface BibliographyEntryInput {
  readonly literatureItemId: string;
  readonly requestedKey: string | null;
  readonly bibtexEntry: string;
}

/** Keeps the bound entries of the given sources at their current text. */
export async function sync(runtime: BibliographyRuntime, inputs: readonly BibliographyEntryInput[]): Promise<BibliographyStatus> {
  await runtime.manuscript();
  for (const input of inputs) {
    const binding = await runtime.binding(input.literatureItemId);
    if (binding === null || !(await runtime.activeLibrarySource(input.literatureItemId))) continue;
    const canonical = normalizeBindingDecision(input.bibtexEntry, binding.citationKey);
    await runtime.context.write("project-bibliography-update-binding", [textParam(runtime.manuscriptId), textParam(input.literatureItemId), textParam(canonical)]);
  }
  return await regenerate(runtime, false);
}

/** Binds a citation source to the manuscript. An existing binding keeps its
 * key; a new one takes the first free key of its own, requested or imported. */
export async function bind(runtime: BibliographyRuntime, input: BibliographyEntryInput): Promise<CitationBinding> {
  const {context, manuscriptId} = runtime;
  await adopt(runtime);
  await publish(runtime);
  await runtime.manuscript();
  if (!(await runtime.activeLibrarySource(input.literatureItemId))) throw new WritingError("CitationSourceNotFound");
  const existing = await runtime.binding(input.literatureItemId);
  if (existing !== null) {
    const canonical = normalizeBindingDecision(input.bibtexEntry, existing.citationKey);
    await context.write("project-bibliography-update-binding", [textParam(manuscriptId), textParam(input.literatureItemId), textParam(canonical)]);
    return {...existing, bibtexEntry: canonical};
  }
  const imported = await runtime.importedKey(input.literatureItemId);
  const [pinned, bound, occupied] = await Promise.all([
    runtime.strings("project-bibliography-pinned-key", [textParam(manuscriptId), textParam(input.literatureItemId)]),
    runtime.strings("project-bibliography-adoption-bound-keys", [textParam(runtime.manuscriptId)]),
    runtime.strings("project-bibliography-keys", [textParam(runtime.manuscriptId)]),
  ]);
  const key = bindKeyDecision(input.requestedKey, imported, pinned[0] ?? null, [...bound, ...occupied]);
  const canonical = normalizeBindingDecision(input.bibtexEntry, key);
  await context.write("project-bibliography-bind-insert", [textParam(manuscriptId), textParam(input.literatureItemId), textParam(key), textParam(canonical)]);
  const binding = await runtime.binding(input.literatureItemId);
  if (binding === null) throw new WritingError("CitationSourceNotFound");
  await regenerate(runtime, false);
  return binding;
}

/** Replaces the text of one imported entry with the edited draft. */
export async function update(runtime: BibliographyRuntime, entryId: string, expected: string, draft: JsonValue): Promise<void> {
  validateDraftDecision(draft);
  const listed = await listEntries(runtime, true);
  const choice = selectUpdateDecision(entryId, listed, draft, await runtime.libraryAvailable());
  const row = (await runtime.context.read("project-bibliography-edit-row", [textParam(runtime.manuscriptId), textParam(entryId)]))[0];
  if (row === undefined) throw new WritingError("Database", new Error("Query returned no rows"));
  const text = updateDecision(rowText(row, 0, "edit row"), rowText(row, 1, "edit row"), rowOptionalText(row, 2, "edit row"), expected, choice.selected, choice.patch);
  await runtime.context.write("project-bibliography-edit", [textParam(runtime.manuscriptId), textParam(entryId), textParam(text)]);
  await publish(runtime);
}

/** Links an entry to a library item. A binding-sized entry re-points its
 * binding; an imported entry takes the item's current text and snapshot. */
export async function link(runtime: BibliographyRuntime, entryId: string, itemId: string): Promise<void> {
  const source = selectLinkDecision(entryId, itemId);
  if (source === null) {
    await linkImported(runtime, entryId, itemId);
    await publish(runtime);
    return;
  }
  const binding = await runtime.binding(source);
  if (binding === null) throw new WritingError("CitationSourceNotFound");
  const item = await runtime.libraryItem(itemId);
  const canonical = fromLibraryDecision(binding.bibtexEntry, binding.citationKey, item);
  await runtime.context.write("project-bibliography-update-binding", [textParam(runtime.manuscriptId), textParam(itemId), textParam(canonical)]);
  await regenerate(runtime, false);
}

/** Removes the imported entries no source cites. */
export async function removeUnused(runtime: BibliographyRuntime): Promise<number> {
  await adopt(runtime);
  await publish(runtime);
  await publish(runtime);
  const [used, keys] = await Promise.all([retainedWithImports(runtime, false), runtime.strings("project-bibliography-keys", [textParam(runtime.manuscriptId)])]);
  let removed = 0;
  for (const key of removeKeysDecision(keys, used)) {
    removed += Number(await runtime.context.write("project-bibliography-remove-key", [textParam(runtime.manuscriptId), textParam(key)]));
  }
  await publish(runtime);
  return removed;
}

/** The catalog items that may be cited, by the keys this manuscript knows. */
export async function search(runtime: BibliographyRuntime, query: string, scope: string): Promise<readonly CitationCandidate[]> {
  const projectOnly = prepareSearchDecision(scope, await runtime.libraryAvailable());
  const manuscript = await runtime.manuscript();
  const keys = (await runtime.context.read("project-citation-search-keys", [textParam(runtime.manuscriptId)])).map(row => ({
    literature_item_id: rowText(row, 0, "citation search key"),
    bound_key: rowOptionalText(row, 1, "citation search key"),
    first_imported_key: rowOptionalText(row, 2, "citation search key"),
    imported_keys_search_text: rowText(row, 3, "citation search key"),
  }));
  return projectSearchDecision(await runtime.librarySearch(JSON.stringify(keys), projectOnly, manuscript.projectId, query));
}
