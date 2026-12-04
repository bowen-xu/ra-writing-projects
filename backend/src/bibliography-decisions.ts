import {createHash} from "node:crypto";
import {isDeepStrictEqual} from "node:util";
import {parseBibtex} from "@research-assistant/core";
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/plugin-backend";
import type {CitationBinding, ManuscriptFile} from "@research-assistant/workbench-backend-sdk/writing-project";
import {
  type ImportedEntry,
  type ImportedFile,
  bibliographyKey,
  libraryBibtex,
  parseImportedFiles,
  rawBibtexEntries,
  rewriteBibtexKey,
  rewriteBibtexReferences,
} from "./bibliography-bibtex.ts";
import {type CitationCandidate, type CitationSearchHit, type LibraryOption, type ProjectBibliographyEntry, type Assignment, type ImportedRecord} from "./bibliography-types.ts";
import {metadataTemplate} from "./bibliography-publication-decision.ts";
import {isRecord} from "./rows.ts";
import {WritingError, bibliographyError, mutationRejection, rekeyRejection} from "./writing-error.ts";

/** The entry half of the bibliography decisions, as the writing host made
 * them: which `.bib` files to adopt and how each entry becomes canonical, the
 * citation search and edits, and the citation-key mapping of a migration. A
 * rejection is thrown as the original writing error. */

export type FileSelection = "skip" | "needGeneratedHash" | "read";
export type PublicationChoice = "needProof" | "publish" | "verify";

export function publicationChoiceDecision(always: boolean, proofCurrent: boolean | null): PublicationChoice {
  return always ? "publish" : proofCurrent === null ? "needProof" : proofCurrent ? "verify" : "publish";
}

/** A `.bib` file is adopted unless the manager already knows it. The default
 * `references.bib` is skipped while it still holds the generated content. */
export function selectFileDecision(
  file: ManuscriptFile,
  known: boolean,
  generated: {readonly kind: "unqueried"} | {readonly kind: "ready"; readonly value: string | null},
): FileSelection {
  if (!file.relativePath.trim().toLowerCase().endsWith(".bib") || known) return "skip";
  if (file.relativePath === "references.bib") {
    return generated.kind === "unqueried" ? "needGeneratedHash" : generated.value === file.sha256 ? "skip" : "read";
  }
  return "read";
}

/** An entry whose key has to change is adopted only by a project import, which
 * also rewrites the sources that cite it. */
export function validateEntryDecision(
  entry: ImportedEntry,
  path: string,
  originals: readonly (readonly [string, string])[] | null,
  files: readonly ManuscriptFile[],
): void {
  if (originals === null || originals.some(([pathValue]) => pathValue === path) || entry.key === entry.originalKey || !files.some(file => file.kind === "tex")) return;
  throw bibliographyError({kind: "bibliographyImport", cause: `引用键 ${entry.originalKey} 需要迁移；原文件已保留，请通过项目导入统一规范化`});
}

function adoptionToken(value: unknown): string {
  return typeof value === "string" ? [...value].filter(char => /[\p{L}\p{N}]/u.test(char)).join("").toLowerCase() : "";
}

function firstAuthor(value: JsonValue | undefined): string {
  const creators = isRecord(value) ? value.creators : undefined;
  return Array.isArray(creators) && creators.length > 0 ? adoptionToken(isRecord(creators[0]) ? creators[0].familyName : undefined) : "";
}

/** One library item for an imported entry: by DOI, or by title, year and
 * first author. Two or more matches count as none. */
export function matchLibraryDecision(normalizedDoi: string, draft: JsonValue, exactDoi: boolean, candidates: readonly JsonValue[]): LibraryOption {
  const title = adoptionToken(isRecord(draft) ? draft.title : undefined);
  const year = isRecord(draft) ? draft.issuedYear : undefined;
  const matches = candidates.filter(candidate => {
    const item = isRecord(candidate) ? candidate : null;
    return exactDoi || (
      (normalizedDoi === "" || typeof item?.doi !== "string" || item.doi === "")
      && adoptionToken(item?.title) === title
      && item?.issuedYear === year
      && firstAuthor(draft) !== "" && firstAuthor(item) === firstAuthor(draft)
    );
  });
  return matches.length === 1 ? {some: matches[0]!} : null;
}

/** A binding's entry with the key it is pinned to. */
export function normalizeBindingDecision(entry: string, key: string): string {
  try {
    if (!bibliographyKey(key) || rawBibtexEntries(entry).length !== 1) throw new Error("invalid BibTeX entry");
    return rewriteBibtexKey(entry.trim(), key);
  } catch {
    throw new WritingError("InvalidBibtexEntry");
  }
}

export function fromLibraryDecision(template: string | null, key: string, item: JsonValue): string {
  if (template === null) throw new WritingError("InvalidBibtexEntry");
  try {
    return libraryBibtex(template, key, item);
  } catch {
    throw new WritingError("InvalidBibtexEntry");
  }
}

/** The entry that is stored and published: the normalized import, or the
 * library item rendered through the entry's original BibTeX. */
export function canonicalEntryDecision(entry: ImportedEntry, library: LibraryOption): string {
  if (library === null) return entry.normalized;
  try {
    return libraryBibtex(metadataTemplate(entry.metadata) ?? entry.normalized, entry.key, library.some);
  } catch {
    throw new WritingError("InvalidBibtexEntry");
  }
}

export function parseDecision(
  physicalFiles: readonly (readonly [string, string])[],
  originals: readonly (readonly [string, string])[] | null,
  occupied: readonly string[],
): readonly ImportedFile[] {
  try {
    return parseImportedFiles(physicalFiles, originals, occupied, originals !== null);
  } catch (cause) {
    throw bibliographyError({kind: "bibliographyImport", cause: cause instanceof Error ? cause.message : String(cause)});
  }
}

export function prepareSearchDecision(scope: string, libraryAvailable: boolean): boolean {
  if (scope !== "project" && scope !== "library") throw mutationRejection({kind: "invalidManuscript"});
  if (!libraryAvailable) throw mutationRejection({kind: "literatureUnavailable"});
  return scope === "project";
}

export function projectSearchDecision(hits: readonly CitationSearchHit[]): readonly CitationCandidate[] {
  return hits.map(hit => ({
    ...hit,
    warnings: [hit.firstAuthor.trim() === "" ? "缺少作者" : null, hit.issuedYear === null ? "缺少年份" : null, hit.title.trim() === "" ? "缺少标题" : null]
      .filter((value): value is string => value !== null),
  }));
}

export function validateDraftDecision(draft: JsonValue): void {
  if (!(isRecord(draft) && typeof draft.title === "string" && draft.title.trim() !== "")) {
    throw mutationRejection({kind: "bibliography", cause: {kind: "invalidBibtexEntry"}});
  }
}

/** Linking a binding-sized entry re-points its binding; any other entry
 * records the library item. A binding cannot be linked to itself. */
export function selectLinkDecision(entryId: string, itemId: string): string | null {
  const source = entryId.startsWith("binding:") ? entryId.slice("binding:".length) : null;
  if (source !== null && source !== itemId) throw mutationRejection({kind: "citationSourceNotFound"});
  return source;
}

export function mutationValidKey(value: string): boolean {
  return value.length <= 128 && /^[A-Za-z][A-Za-z0-9_:+.-]*$/u.test(value);
}

/** The key a new binding takes: its pinned key, else the requested one, else
 * the first imported one, else `reference`; a serial suffix while occupied. */
export function bindKeyDecision(requested: string | null, imported: string | null, pinned: string | null, occupied: readonly string[]): string {
  const requestedKey = requested !== null && mutationValidKey(requested) ? requested.toLowerCase() : null;
  const importedKey = imported !== null && mutationValidKey(imported) ? imported.toLowerCase() : null;
  const taken = new Set(occupied.map(value => value.toLowerCase()));
  let key = (pinned ?? requestedKey ?? importedKey ?? "reference").toLowerCase();
  if (taken.has(key)) {
    for (let suffix = 2; ; suffix += 1) {
      const candidate = `${key.slice(0, Math.max(1, 128 - String(suffix).length))}${suffix}`;
      if (!taken.has(candidate)) {
        key = candidate;
        break;
      }
    }
  }
  return key;
}

/** The imported keys to remove: those no source cites. */
export function removeKeysDecision(keys: readonly string[], used: readonly string[]): readonly string[] {
  const cited = new Set(used);
  return keys.filter(key => !cited.has(key));
}

const EDITED_FIELDS = ["itemType", "title", "abstractText", "issuedYear", "containerTitle", "conferenceName", "proceedingsTitle", "place", "volume", "issue", "pages", "doi", "url", "language", "creators"] as const;

/** The entry an edit applies to and the fields the draft changes. */
export function selectUpdateDecision(
  entryId: string,
  entries: readonly ProjectBibliographyEntry[],
  draft: JsonValue,
  libraryAvailable: boolean,
): {readonly selected: JsonValue; readonly patch: Readonly<Record<string, JsonValue>>} {
  const selected = entries.find(entry => entry.id === entryId);
  if (selected === undefined) throw mutationRejection({kind: "bibliography", cause: {kind: "invalidBibtexEntry"}});
  if (selected.libraryItemId !== null && !libraryAvailable) throw mutationRejection({kind: "literatureUnavailable"});
  const patch: Record<string, JsonValue> = {};
  for (const field of EDITED_FIELDS) {
    const after = isRecord(draft) ? draft[field] ?? null : null;
    const before = isRecord(selected.current) ? selected.current[field] ?? null : null;
    if (!isDeepStrictEqual(after, before)) patch[field] = after;
  }
  return {selected: selected.current, patch};
}

/** The edited entry text. A linked entry changes through the library; the
 * stored text must still be the one the editor saw. The stored entry is the
 * template: the draft's own `rawBibtex` is the whole text its reader parsed,
 * which in the split runtime appended the other entries' fields to the
 * edited one. */
export function updateDecision(
  key: string,
  current: string,
  linked: string | null,
  expected: string,
  selected: JsonValue,
  patch: Readonly<Record<string, JsonValue>>,
): string {
  if (linked !== null) throw mutationRejection({kind: "managedBibliography", cause: "文献库条目请在对照中更新"});
  if (current !== expected) throw mutationRejection({kind: "fileConflict"});
  try {
    return libraryBibtex(current, key, {...(isRecord(selected) ? selected : {}), ...patch});
  } catch {
    throw mutationRejection({kind: "bibliography", cause: {kind: "invalidBibtexEntry"}});
  }
}

function rekeySource(source: string, mapping: Readonly<Record<string, string>>): string {
  return source.replace(
    /(\\(?:[A-Za-z]*cite[A-Za-z]*|nocite)\*?\s*(?:\[[^\]]*\]\s*)*\{)([^}]*)(\})/gu,
    (_all, prefix: string, keys: string, suffix: string) => `${prefix}${keys.split(",").map(key => mapping[key.trim()] ?? key.trim()).join(",")}${suffix}`,
  );
}

/** The old-to-new key mapping of a migration. Every assignment names a known
 * entry that still carries the key it moves away from. */
export function rekeyMappingDecision(assignments: readonly Assignment[], entries: readonly ProjectBibliographyEntry[]): Readonly<Record<string, string>> {
  const identities = new Set<string>();
  const keys = new Set<string>();
  const mapping: Record<string, string> = {};
  for (const assignment of assignments) {
    if (!mutationValidKey(assignment.to) || !mutationValidKey(assignment.baseKey) || identities.has(assignment.referenceId) || keys.has(assignment.to)) {
      throw rekeyRejection({kind: "bibliography", cause: {kind: "invalidBibtexEntry"}});
    }
    identities.add(assignment.referenceId);
    keys.add(assignment.to);
    const entry = entries.find(row => row.id === assignment.referenceId);
    if (entry === undefined) throw rekeyRejection({kind: "citationSourceNotFound"});
    if (entry.citationKey === assignment.to) continue;
    if (entry.citationKey !== assignment.from) throw rekeyRejection({kind: "project", cause: "checkpointConflict"});
    mapping[assignment.from] = assignment.to;
  }
  for (const entry of entries) {
    if (!identities.has(entry.id) && keys.has(entry.citationKey)) throw rekeyRejection({kind: "bibliography", cause: {kind: "invalidBibtexEntry"}});
  }
  return mapping;
}

export function rekeySourceDecision(source: string, mapping: Readonly<Record<string, string>>): string {
  return rekeySource(source, mapping);
}

/** The bindings and entries whose key moves; they hold a temporary key while
 * the unique constraint would otherwise reject the swap. */
export function temporaryOwnersDecision(keys: readonly (readonly [string, string])[], mapping: Readonly<Record<string, string>>): readonly string[] {
  return keys.filter(([, key]) => mapping[key] !== undefined).map(([owner]) => owner);
}

/** The new key of a binding or entry and its text. The entry's own key moves
 * with it, and so do the keys it names in its cross-reference fields: the
 * split runtime only rewrote cite commands here and relied on the library to
 * render the new key afterwards, which left a manuscript without the
 * literature plugin with an entry under its old key. The browser
 * implementation of the same operation rewrites the entry key. */
export function rekeyCanonicalDecision(key: string, source: string, mapping: Readonly<Record<string, string>>): {readonly key: string; readonly text: string} {
  const next = mapping[key] ?? key;
  return {key: next, text: rewriteBibtexKey(rewriteBibtexReferences(rekeySource(source, mapping), mapping), next)};
}

/** The document checkpoint that follows a rewritten source. A checkpoint with
 * a pending save, or one that no longer describes the file, is a conflict. */
export function rekeyCheckpointDecision(input: {
  readonly manuscriptId: string;
  readonly relativePath: string;
  readonly text: string;
  readonly actualSha256: string;
  readonly next: string;
  readonly mapping: Readonly<Record<string, string>>;
  readonly record: {readonly version: bigint; readonly wire: Readonly<Record<string, JsonValue>>} | null;
}): Readonly<Record<string, JsonValue>> | null {
  const record = input.record;
  if (record === null) return null;
  const checkpoint = record.wire;
  if (checkpoint.manuscriptId !== input.manuscriptId || checkpoint.relativePath !== input.relativePath) {
    throw rekeyRejection({kind: "project", cause: "invalidCheckpoint"});
  }
  const intent = checkpoint.saveIntent;
  if ((intent !== undefined && intent !== null) || checkpoint.savedSha256 !== input.actualSha256 || checkpoint.content !== input.text) {
    throw rekeyRejection({kind: "project", cause: "checkpointConflict"});
  }
  const nextContent = rekeySource(input.next, input.mapping);
  const nextBaseline = rekeySource(String(checkpoint.reviewBaseline ?? ""), input.mapping);
  const changed = nextContent !== checkpoint.content || nextBaseline !== checkpoint.reviewBaseline;
  if (!changed) return null;
  const version = record.version + 1n;
  return {
    ...checkpoint,
    version: Number(version),
    savedVersion: Number(version),
    content: nextContent,
    reviewBaseline: nextBaseline,
    savedSha256: createHash("sha256").update(nextContent).digest("hex"),
  };
}

export interface PreparedImported {
  readonly manuscriptId: string;
  readonly record: ImportedRecord;
  readonly current: JsonValue | null;
}

/** Each imported entry with the draft its current text parses to. */
export function prepareImportedDecision(manuscriptId: string, rows: readonly ImportedRecord[], support: string): readonly PreparedImported[] {
  try {
    const parsed = parseBibtex(`${support}\n${rows.map(row => row.bibtexEntry).join("\n")}`);
    const byKey = new Map(parsed.map(draft => [draft.bibtexKey, draft]));
    return rows.map(row => ({
      manuscriptId,
      record: row,
      current: byKey.has(row.citationKey) ? {...byKey.get(row.citationKey)!, bibtexKey: row.citationKey} as unknown as JsonValue : null,
    }));
  } catch (cause) {
    throw bibliographyError({kind: "bibliographyImport", cause: cause instanceof Error ? cause.message : String(cause)});
  }
}

export function finishImportedDecision(
  manuscriptId: string,
  entry: PreparedImported,
  imported: JsonValue,
  paths: readonly string[],
  baseKey: string | null,
  libraryItem: LibraryOption,
): ProjectBibliographyEntry {
  if (entry.current === null) throw new WritingError("InvalidBibtexEntry");
  const record = entry.record;
  return {
    id: record.id, manuscriptId, citationKey: record.citationKey, baseKey, originalKey: record.originalKey, originalBibtex: record.originalBibtex,
    bibtexEntry: record.bibtexEntry, imported, current: entry.current, libraryItemId: record.libraryItemId, libraryItem, paths,
  };
}

export interface PreparedAutomatic {
  readonly manuscriptId: string;
  readonly referenceId: string;
  readonly binding: CitationBinding;
  readonly metadata: JsonValue;
  readonly readLibrary: boolean;
}

/** The entry a citation binding contributes. A binding whose key an imported
 * entry already uses contributes none. */
export function prepareAutomaticDecision(manuscriptId: string, binding: CitationBinding, occupiedKeys: readonly string[]): PreparedAutomatic | null {
  if (occupiedKeys.includes(binding.citationKey)) return null;
  try {
    const draft = parseBibtex(binding.bibtexEntry)[0];
    if (draft === undefined) throw new Error("invalid BibTeX entry");
    return {
      manuscriptId,
      referenceId: `binding:${binding.literatureItemId}`,
      binding,
      metadata: {...draft, bibtexKey: binding.citationKey, rawBibtex: binding.bibtexEntry} as unknown as JsonValue,
      readLibrary: binding.state === "active",
    };
  } catch {
    throw new WritingError("InvalidBibtexEntry");
  }
}

export function finishAutomaticDecision(entry: PreparedAutomatic, baseKey: string | null, libraryItem: LibraryOption): ProjectBibliographyEntry {
  return {
    id: entry.referenceId,
    manuscriptId: entry.manuscriptId,
    citationKey: entry.binding.citationKey,
    baseKey,
    originalKey: entry.binding.citationKey,
    originalBibtex: entry.binding.bibtexEntry,
    bibtexEntry: entry.binding.bibtexEntry,
    imported: entry.metadata,
    current: entry.metadata,
    libraryItemId: entry.binding.literatureItemId,
    libraryItem,
    paths: ["references.bib"],
  };
}
