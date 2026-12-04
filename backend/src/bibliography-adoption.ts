import {randomUUID} from "node:crypto";
import {isDeepStrictEqual} from "node:util";
import {BackendFailure, type JsonValue} from "@research-assistant/workbench-backend-sdk/plugin-backend";
import type {Manuscript, ManuscriptFile} from "@research-assistant/workbench-backend-sdk/writing-project";
import {
  canonicalEntryDecision,
  parseDecision,
  selectFileDecision,
  validateEntryDecision,
} from "./bibliography-decisions.ts";
import type {ImportedFile} from "./bibliography-bibtex.ts";
import type {BibliographyRuntime} from "./bibliography-runtime.ts";
import {isRecord, optionalTextParam, textParam} from "./rows.ts";
import {WritingError, bibliographyMismatch} from "./writing-error.ts";

/** Adoption: the `.bib` files of a manuscript become managed bibliography
 * entries. Each file is read once, parsed, and stored with its original
 * text, its support text and one entry per parsed key. A file is adopted
 * only once; entries whose key has to change are refused unless a project
 * import supplies the original text. */

interface Snapshot {
  readonly manuscript: Manuscript;
  readonly files: readonly ManuscriptFile[];
  readonly known: readonly string[];
  readonly occupied: readonly string[];
}

/** Reads that cannot agree on one state are taken again this many times. */
const RECAPTURE_LIMIT = 3;

async function snapshot(runtime: BibliographyRuntime, manuscript: Manuscript): Promise<Snapshot> {
  const [known, bound, occupied, files] = await Promise.all([
    runtime.strings("project-bibliography-adoption-known", [textParam(runtime.manuscriptId)]),
    runtime.strings("project-bibliography-adoption-bound-keys", [textParam(runtime.manuscriptId)]),
    runtime.strings("project-bibliography-adoption-occupied", [textParam(runtime.manuscriptId)]),
    runtime.fileList(),
  ]);
  return {manuscript, files, known, occupied: [...bound, ...occupied]};
}

/** Stores the parsed files. A file whose content changed since it was read
 * is a conflict; nothing of the file is stored then. */
async function insert(runtime: BibliographyRuntime, parsed: readonly ImportedFile[], originals: readonly (readonly [string, string])[] | null, files: readonly ManuscriptFile[], hashes: ReadonlyMap<string, string>): Promise<void> {
  const {context, manuscriptId} = runtime;
  for (const file of parsed) {
    const registered = (await context.read("project-bibliography-adoption-registered", [textParam(manuscriptId), textParam(file.path)]))[0];
    const flag = registered?.[0];
    if (registered === undefined || registered.length !== 1 || flag?.kind !== "integer") throw new WritingError("Database", new Error("Query returned no rows"));
    if (flag.value !== 0n) continue;
    const hash = (await runtime.files.read(file.path)).sha256;
    if (hashes.get(file.path) !== hash) throw new WritingError("FileConflict");
    await context.write("project-bibliography-adoption-insert-file", [
      textParam(manuscriptId), textParam(file.path), textParam(file.original), textParam(file.support), textParam(hash),
    ]);
    for (const entry of file.entries) {
      validateEntryDecision(entry, file.path, originals, files);
      const item = await runtime.libraryAvailable() ? await runtime.matchLibrary(entry.metadata) : null;
      const canonical = canonicalEntryDecision(entry, item);
      const entryId = randomUUID();
      const libraryId = item !== null && isRecord(item.some) && typeof item.some.id === "string" ? item.some.id : null;
      await context.write("project-bibliography-adoption-insert-entry", [
        textParam(entryId), textParam(manuscriptId), textParam(entry.key), textParam(entry.originalKey), textParam(entry.original),
        textParam(JSON.stringify(entry.metadata)), textParam(canonical), optionalTextParam(libraryId), optionalTextParam(item === null ? null : JSON.stringify(item.some as JsonValue)),
      ]);
      await context.write("project-bibliography-adoption-insert-member", [textParam(manuscriptId), textParam(file.path), textParam(entryId)]);
    }
  }
}

export async function adopt(runtime: BibliographyRuntime): Promise<void> {
  await adoptWithOriginals(runtime, null);
}

export async function adoptWithOriginals(runtime: BibliographyRuntime, originals: readonly (readonly [string, string])[] | null): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    const captured = await snapshot(runtime, await runtime.manuscript());
    const physical: (readonly [string, string])[] = [];
    const hashes = new Map<string, string>();
    for (const file of captured.files) {
      const known = captured.known.includes(file.relativePath);
      let selection = selectFileDecision(file, known, {kind: "unqueried"});
      if (selection === "needGeneratedHash") {
        selection = selectFileDecision(file, known, {kind: "ready", value: (await runtime.statusIn()).contentHash});
      }
      if (selection === "skip") continue;
      if (selection !== "read") throw bibliographyMismatch();
      const {content, sha256} = await runtime.files.read(file.relativePath);
      hashes.set(file.relativePath, sha256);
      physical.push([file.relativePath, content]);
    }
    if (physical.length === 0) return;
    const parsed = parseDecision(physical, originals, captured.occupied);
    // The rows and the file list are read again: everything below stores what
    // was parsed, so it must still describe the manuscript.
    const current = await snapshot(runtime, await runtime.manuscript());
    if (!isDeepStrictEqual(current, captured)) {
      if (attempt >= RECAPTURE_LIMIT) throw new BackendFailure("storage_error", "书目接纳期间稿件文件持续变化。");
      continue;
    }
    await insert(runtime, parsed, originals, captured.files, hashes);
    return;
  }
}
