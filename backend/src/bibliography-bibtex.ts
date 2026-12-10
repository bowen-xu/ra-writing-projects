import {createHash} from "node:crypto";
import {exportLiterature, parseBibtex} from "../../src/domain/bibliography/citation.ts";
import type {LiteratureDraft} from "../../src/domain/bibliography/literature.ts";
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/plugin-backend";
import {isRecord} from "./rows.ts";

/** BibTeX text handling of the bibliography workflows, as the writing host
 * decided it: entry spans, key rewriting, imported-file parsing and the
 * canonical entry built from a library item. Parsing and export stay with the
 * public `@research-assistant/core` citation module. */

export const BIBTEX_KEY = /^[A-Za-z][A-Za-z0-9_:+.-]{0,127}$/u;

export function bibliographyKey(value: string): boolean {
  return BIBTEX_KEY.test(value);
}

/** The brace- or parenthesis-delimited entry that starts at `start`. */
function entrySpan(source: string, start: number): {readonly end: number; readonly key: string} | null {
  const open = source.indexOf("{", start);
  const paren = source.indexOf("(", start);
  const delimiter = open < 0 ? paren : paren < 0 ? open : Math.min(open, paren);
  if (delimiter < 0) return null;
  const close = source[delimiter] === "{" ? "}" : ")";
  let depth = 0;
  let quote = false;
  for (let index = delimiter; index < source.length; index += 1) {
    const char = source[index]!;
    if (char === '"' && source[index - 1] !== "\\") quote = !quote;
    if (quote) continue;
    if (char === source[delimiter]) depth += 1;
    else if (char === close) {
      depth -= 1;
      if (depth === 0) {
        const body = source.slice(delimiter + 1, index);
        const comma = body.indexOf(",");
        const key = comma < 0 ? body.trim() : body.slice(0, comma).trim();
        return key.length === 0 ? null : {end: index + 1, key};
      }
    }
  }
  return null;
}

export interface RawBibtexEntry {
  readonly raw: string;
  readonly key: string;
  readonly start: number;
  readonly end: number;
}

/** Every entry the parser accepts, with its span in the source. Malformed
 * entries are skipped; the caller reports what is left. */
export function rawBibtexEntries(source: string): readonly RawBibtexEntry[] {
  const entries: RawBibtexEntry[] = [];
  for (let cursor = 0; cursor < source.length;) {
    const at = source.indexOf("@", cursor);
    if (at < 0) break;
    const name = source.slice(at + 1).match(/^[A-Za-z]+/u)?.[0] ?? "";
    if (name.length === 0) {
      cursor = at + 1;
      continue;
    }
    const span = entrySpan(source, at + 1 + name.length);
    if (span === null) {
      cursor = at + 1;
      continue;
    }
    const raw = source.slice(at, span.end);
    try {
      if (parseBibtex(raw).length > 0 && name.toLowerCase() !== "string" && name.toLowerCase() !== "preamble" && name.toLowerCase() !== "comment") {
        entries.push({raw, key: span.key, start: at, end: span.end});
      }
    } catch {
      // Malformed source is reported by the caller.
    }
    cursor = span.end;
  }
  return entries;
}

export function rewriteBibtexKey(raw: string, key: string): string {
  return raw.replace(/^(\s*@\w+\s*[({]\s*)[^,}\s]+/u, `$1${key}`);
}

/** Every `\cite`-like command and `\nocite` key list of a TeX source. */
const CITATION_KEYS = /(\\(?:[A-Za-z]*cite[A-Za-z]*|nocite)\*?(?:\s*\[[^\]]*\]\s*)*\{)([^{}]*)(\})/gu;

/** Rewrites the keys of every `\cite`-like command and `\nocite`. */
export function rewriteCitationKeys(text: string, mapping: Readonly<Record<string, string>>): string {
  return text.replace(
    CITATION_KEYS,
    (_all, prefix: string, keys: string, suffix: string) => `${prefix}${keys.split(",").map(key => mapping[key.trim()] ?? key.trim()).join(",")}${suffix}`,
  );
}

/** Whether a TeX source cites one of the keys. They are compared by name:
 * the spacing inside a key list is not a change. */
export function citesAnyKey(source: string, keys: Iterable<string>): boolean {
  const wanted = new Set(keys);
  for (const match of source.matchAll(CITATION_KEYS)) {
    for (const key of (match[2] ?? "").split(",")) if (wanted.has(key.trim())) return true;
  }
  return false;
}

/** Rewrites the keys an entry names in its cross-reference fields. */
export function rewriteBibtexReferences(raw: string, mapping: Readonly<Record<string, string>>): string {
  return raw.replace(
    /(\b(?:crossref|xref|xdata|related|entryset)\s*=\s*["{]?)([^"},\s]+(?:\s*,\s*[^"}]+)*)(["}]?)/giu,
    (_all, prefix: string, value: string, suffix: string) => `${prefix}${value.split(",").map(part => mapping[part.trim()] ?? part.trim()).join(",")}${suffix}`,
  );
}

/** The fields the literature renderer emits itself. */
const RENDERED_FIELDS = new Set(["title", "abstract", "author", "editor", "translator", "year", "date", "journaltitle", "journal", "eventtitle", "booktitle", "address", "volume", "number", "pages", "doi", "url", "language"]);

/** The fields of one entry that the renderer does not know, with their text.
 * They are read at the entry's top level, so a value may hold braces. */
export function customBibtexFields(entry: string): readonly {readonly name: string; readonly value: string}[] {
  const open = entry.search(/[({]/u);
  if (open < 0) return [];
  const fields: {name: string; value: string}[] = [];
  let depth = 0;
  let quoted = false;
  let start = open + 1;
  const take = (end: number): void => {
    const field = entry.slice(start, end).trim().match(/^([A-Za-z][A-Za-z0-9_-]*)\s*=\s*([\s\S]+)$/u);
    if (field !== null) fields.push({name: field[1]!, value: field[2]!.trim()});
    start = end + 1;
  };
  for (let index = open; index < entry.length; index += 1) {
    const char = entry[index]!;
    if (char === '"' && entry[index - 1] !== "\\") quoted = !quoted;
    if (quoted) continue;
    if (char === "{" || char === "(") depth += 1;
    else if (char === "}" || char === ")") {
      depth -= 1;
      if (depth === 0) {
        take(index);
        break;
      }
    } else if (char === "," && depth === 1) take(index);
  }
  return fields.filter(field => !RENDERED_FIELDS.has(field.name.toLowerCase()));
}

/** A valid key keeps its spelling (lower-cased when asked); any other key
 * becomes `reference` plus a digest, with a serial suffix while occupied. */
export function normalizedBibtexKey(raw: string, lower: boolean, occupied: Set<string>): string {
  const base = bibliographyKey(raw) ? (lower ? raw.toLowerCase() : raw) : `reference${createHash("sha256").update(raw).digest("hex").slice(0, 12)}`;
  let key = base;
  for (let suffix = 2; occupied.has(lower ? key.toLowerCase() : key); suffix += 1) {
    const serial = String(suffix);
    key = `${base.slice(0, Math.max(1, 128 - serial.length))}${serial}`;
  }
  occupied.add(lower ? key.toLowerCase() : key);
  return key;
}

export interface ImportedEntry {
  readonly key: string;
  readonly originalKey: string;
  readonly original: string;
  readonly normalized: string;
  readonly metadata: JsonValue;
}

export interface ImportedFile {
  readonly path: string;
  readonly original: string;
  readonly support: string;
  readonly entries: readonly ImportedEntry[];
}

/** Parses the physical `.bib` files. Keys that are valid and free survive;
  * the others are normalized. An import supplies the original text of files
  * it rewrote, so keys are read from the original there. */
export function parseImportedFiles(
  physicalFiles: readonly (readonly [string, string])[],
  originals: readonly (readonly [string, string])[] | null,
  occupiedInput: readonly string[],
  lowerKeys: boolean,
): readonly ImportedFile[] {
  const occupied = new Set(occupiedInput.map(value => lowerKeys ? value.toLowerCase() : value));
  const parseSources = physicalFiles.map(([pathValue, text]) => [pathValue, originals?.find(([candidate]) => candidate === pathValue)?.[1] ?? text] as const);
  const all = parseSources.flatMap(([, text]) => rawBibtexEntries(text).map(entry => ({...entry, parsed: parseBibtex(entry.raw)[0]})));
  if (all.some(entry => entry.parsed === undefined) || all.length === 0 && parseSources.some(([, text]) => /@/u.test(text))) {
    throw new Error("BibTeX parser returned no entry");
  }
  const seenOriginal = new Set<string>();
  for (const entry of all) {
    if (seenOriginal.has(entry.key)) throw new Error(`duplicate BibTeX key: ${entry.key}`);
    seenOriginal.add(entry.key);
  }
  const reserved = new Set(occupied);
  const mapping = new Map<string, string>();
  for (const entry of all) {
    if (bibliographyKey(entry.key)) {
      const key = lowerKeys ? entry.key.toLowerCase() : entry.key;
      if (!reserved.has(key)) {
        mapping.set(entry.key, key);
        reserved.add(key);
      }
    }
  }
  for (const entry of all) {
    if (!mapping.has(entry.key)) mapping.set(entry.key, normalizedBibtexKey(entry.key, lowerKeys, reserved));
  }
  return parseSources.map(([pathValue, text]) => {
    const entries = rawBibtexEntries(text);
    let support = text;
    for (const entry of [...entries].reverse()) support = `${support.slice(0, entry.start)}${support.slice(entry.end)}`;
    return {
      path: pathValue,
      original: text,
      support,
      entries: entries.map(entry => {
        const draft = parseBibtex(entry.raw)[0];
        if (draft === undefined) throw new Error(`BibTeX parser returned no entry: ${entry.key}`);
        const key = mapping.get(entry.key)!;
        let normalized = rewriteBibtexKey(entry.raw, key);
        normalized = rewriteBibtexReferences(normalized, Object.fromEntries(mapping));
        const metadata = {...draft, bibtexKey: key, rawBibtex: normalized} as unknown as JsonValue;
        return {key, originalKey: entry.key, original: entry.raw, normalized, metadata};
      }),
    };
  });
}

/** The canonical entry for a library item: the entry template supplies the
 * fields and custom fields, the item their current values. */
export function libraryBibtex(template: string, key: string, item: JsonValue): string {
  const parsed = parseBibtex(template)[0];
  if (parsed === undefined || !bibliographyKey(key)) throw new Error("invalid BibTeX entry");
  const source = isRecord(item) ? item : {};
  const merged: Record<string, unknown> = {...parsed, ...source, bibtexKey: key, rawBibtex: template};
  for (const field of ["title", "abstractText", "containerTitle", "conferenceName", "proceedingsTitle", "place", "volume", "issue", "pages", "doi", "url", "language"]) {
    if (typeof merged[field] !== "string") merged[field] = "";
  }
  if (source.issuedYear === null) delete merged.issuedYear;
  else if (typeof merged.issuedYear !== "number") merged.issuedYear = parsed.issuedYear;
  if (typeof merged.itemType !== "string") merged.itemType = parsed.itemType;
  const creators = Array.isArray(source.creators) ? source.creators : parsed.creators;
  merged.creators = creators ?? [];
  const draft = merged as unknown as LiteratureDraft;
  let result = exportLiterature([draft], "bibtex").trim();
  const custom = customBibtexFields(template);
  // The renderer closes its last field with a comma; it is not repeated.
  if (custom.length > 0) result = `${result.replace(/,?\s*\}\s*$/u, "")},${custom.map(field => `${field.name}=${field.value}`).join(",")}}`;
  return result;
}
