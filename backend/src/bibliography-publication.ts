import {isDeepStrictEqual} from "node:util";
import type {BibliographyStatus} from "@research-assistant/workbench-backend-sdk/writing-project";
import {adopt} from "./bibliography-adoption.ts";
import {publicationChoiceDecision} from "./bibliography-decisions.ts";
import {entries} from "./bibliography-entries.ts";
import {
  bibliographyProofDecision,
  compareDecision,
  contentDecision,
  declarationsDecision,
  type PublicationFile,
  type PublicationProof,
  type RetentionDecision,
  type SourceStat,
  type SupplementalEntry,
  retentionDecision,
  sourcePathsDecision,
  supplementalDecision,
  targetDecision,
  verifyDecision,
} from "./bibliography-publication-decision.ts";
import type {ProjectBibliographyEntry} from "./bibliography-types.ts";
import type {BibliographyRuntime} from "./bibliography-runtime.ts";
import {indexFile} from "./manuscript-files.ts";
import {rowText, textParam} from "./rows.ts";
import {WritingError, bibliographyMismatch, fileError} from "./writing-error.ts";

export interface PublicationContext {
  readonly target: string;
  readonly entries: readonly string[];
  readonly support: string;
}

/** Publication: the managed `.bib` files are projections of the entries.
 * Every declared `.bib` file holds its own entries; the target also holds
 * the entries of undeclared files and the automatic entries its sources
 * still cite. A file is rewritten only while it holds the content that was
 * last recorded for it; anything else is a conflict the user resolves. */

const PROOF_QUERIES = [
  "project-bibliography-proof-files",
  "project-bibliography-proof-entries",
  "project-bibliography-proof-members",
  "project-bibliography-proof-bindings",
] as const;

/** The original process-local proof cache: no SQL, document reads or write grants. */
class PublicationProofCache {
  private stored: {readonly id: string; readonly fingerprint: readonly number[]}[] = [];

  contains(id: string, fingerprint: readonly number[]): boolean {
    return this.stored.some(entry => entry.id === id && isDeepStrictEqual(entry.fingerprint, fingerprint));
  }

  invalidate(id: string): void {
    this.stored = this.stored.filter(entry => entry.id !== id);
  }

  record(id: string, fingerprint: readonly number[]): void {
    this.stored = [...this.stored.filter(entry => entry.id !== id), {id, fingerprint}];
    while (this.stored.length > 64) this.stored.shift();
  }
}

const proofs = new PublicationProofCache();

/** Where the managed bibliography is published and what it adds. */
export async function publicationContext(runtime: BibliographyRuntime): Promise<PublicationContext> {
  const {context, manuscriptId} = runtime;
  const [registered, files, manuscript] = await Promise.all([runtime.strings("project-bibliography-registered", [textParam(runtime.manuscriptId)]), runtime.fileList(), runtime.manuscript()]);
  let declared: readonly string[] = [];
  for (const path of sourcePathsDecision(files, manuscript.rootPath)) {
    declared = declarationsDecision((await runtime.files.read(path)).content, declared);
  }
  const chosen = targetDecision(declared, registered);
  const supplemental: SupplementalEntry[] = [];
  for (const row of await context.read("project-bibliography-supplemental-entries", [textParam(manuscriptId)])) {
    const entryId = rowText(row, 0, "supplemental entry");
    supplemental.push({
      bibtexEntry: rowText(row, 1, "supplemental entry"),
      memberPaths: await runtime.strings("project-bibliography-supplemental-members", [textParam(manuscriptId), textParam(entryId)]),
    });
  }
  const projection = supplementalDecision(chosen.declared, registered, supplemental);
  const support: string[] = [];
  for (const path of projection.supportPaths) {
    const value = (await runtime.strings("project-bibliography-supplemental-support", [textParam(manuscriptId), textParam(path)]))[0];
    if (value === undefined) throw new WritingError("Database", new Error("Query returned no rows"));
    support.push(value);
  }
  return {target: chosen.target, entries: projection.entries, support: support.join("\n")};
}

/** The keys the TeX sources still cite. With `preserveImported`, every
 * imported key is kept as well. */
export async function retainedWithImports(runtime: BibliographyRuntime, preserveImported: boolean): Promise<readonly string[]> {
  const {context, manuscriptId} = runtime;
  const [manuscript, files, imported, automatic] = await Promise.all([
    runtime.manuscript(), runtime.fileList(),
    context.read("project-bibliography-retained-imports", [textParam(manuscriptId)]).then(rows => rows.map(row => [rowText(row, 0, "retained import"), rowText(row, 1, "retained import")] as const)),
    runtime.bindings().then(bindings => bindings.map(binding => [binding.citationKey, binding.bibtexEntry] as const)),
  ]);
  let decision: RetentionDecision = retentionDecision({sources: null, automatic, imported, preserveImported});
  if (decision.kind === "needSources") {
    const sources: string[] = [];
    for (const path of sourcePathsDecision(files, manuscript.rootPath)) {
      try {
        sources.push((await runtime.files.read(path)).content);
      } catch (cause) {
        throw fileError(cause);
      }
    }
    decision = retentionDecision({sources, automatic, imported, preserveImported});
  }
  if (decision.kind !== "retained") throw bibliographyMismatch();
  return decision.keys;
}

async function proofRows(runtime: BibliographyRuntime): Promise<PublicationProof["rows"]> {
  const captured: (readonly (readonly (string | null)[])[])[] = [];
  for (const name of PROOF_QUERIES) {
    captured.push((await runtime.context.read(name, [textParam(runtime.manuscriptId)])).map(row => row.map((value, index) => {
      if (value.kind === "null") return null;
      if (value.kind !== "text") throw new WritingError("Database", new Error(`Invalid column type at column ${index}`));
      return value.value;
    })));
  }
  const [files, entryRows, members, bindings] = captured;
  if (files === undefined || entryRows === undefined || members === undefined || bindings === undefined) throw new Error("four reviewed proof queries");
  return [files, entryRows, members, bindings];
}

/** `null` when a source file cannot be read: no proof can be computed then. */
async function sourceStats(runtime: BibliographyRuntime, paths: readonly string[]): Promise<readonly SourceStat[] | null> {
  const values: SourceStat[] = [];
  for (const path of paths) {
    try {
      values.push(await runtime.files.stat(path));
    } catch (cause) {
      if (!(cause instanceof WritingError)) throw cause;
      return null;
    }
  }
  return values;
}

/** The fingerprint of the sources a publication is computed from, or `null`
 * when a source file is missing or anything changes while it is computed. */
export async function fingerprint(runtime: BibliographyRuntime): Promise<readonly number[] | null> {
  if (process.platform === "win32") return null;
  const [manuscript, rows, files] = await Promise.all([runtime.manuscript(), proofRows(runtime), runtime.fileList()]);
  const input = {root: manuscript.rootPath, files, rows};
  const requested = bibliographyProofDecision({...input, stats: {kind: "unqueried"}});
  if (requested.kind !== "needStats") throw bibliographyMismatch();
  const stats = await sourceStats(runtime, requested.paths);
  const decision = bibliographyProofDecision(stats === null ? {...input, stats: {kind: "missing"}} : {...input, stats: {kind: "ready", values: stats}});
  if (decision.kind !== "proof") throw bibliographyMismatch();
  if (stats === null) return decision.fingerprint;
  if (!isDeepStrictEqual(await runtime.manuscript(), manuscript)) return null;
  if (!isDeepStrictEqual(await proofRows(runtime), rows)) return null;
  if (!isDeepStrictEqual(await runtime.fileList(), files)) return null;
  if (!isDeepStrictEqual(await sourceStats(runtime, requested.paths), stats)) return null;
  return decision.fingerprint;
}

/** The file's hash, or `null` while the file does not exist. */
async function presentContent(runtime: BibliographyRuntime, path: string): Promise<{readonly content: string; readonly sha256: string} | null> {
  return await runtime.files.present(path) ? await runtime.files.read(path) : null;
}

/** Rewrites every projection file whose content changed and records its hash. */
export async function publish(runtime: BibliographyRuntime): Promise<PublicationContext> {
  const {context, manuscriptId} = runtime;
  proofs.invalidate(manuscriptId);
  const before = await fingerprint(runtime);
  const retained = await retainedWithImports(runtime, true);
  const files = (await context.read("project-bibliography-projection-files", [textParam(manuscriptId)]))
    .map(row => [rowText(row, 0, "projection file"), rowText(row, 1, "projection file"), rowText(row, 2, "projection file")] as const);
  const projection = await publicationContext(runtime);
  for (const [path, support, previous] of files) {
    const ownEntries = await runtime.strings("project-bibliography-projection-entries", [textParam(manuscriptId), textParam(path)]);
    let file: PublicationFile = {
      path, target: projection.target, support, entries: ownEntries, supplementalEntries: projection.entries, supplementalSupport: projection.support, automatic: null,
    };
    let decision = contentDecision(file);
    if (decision.kind === "needAutomatic") {
      const [importedKeys, bindings] = await Promise.all([runtime.strings("project-bibliography-adoption-occupied", [textParam(runtime.manuscriptId)]), runtime.bindings()]);
      file = {...file, automatic: {importedKeys, retainedKeys: retained, bindings}};
      decision = contentDecision(file);
    }
    if (decision.kind !== "content") throw bibliographyMismatch();
    const compared = compareDecision(previous, decision.sha256, (await presentContent(runtime, path))?.sha256 ?? null);
    if (compared.kind === "conflict") throw new WritingError("BibliographyConflict");
    if (compared.kind === "write") await runtime.files.save(path, decision.content, compared.expected);
    await indexFile(context, manuscriptId, path, "bib", decision.content, decision.sha256);
    if (path === projection.target) await runtime.recordStatus(path, decision.sha256, "ready");
    await context.write("project-bibliography-projection-record", [textParam(manuscriptId), textParam(path), textParam(decision.sha256)]);
  }
  if (before !== null && isDeepStrictEqual(await fingerprint(runtime), before)) proofs.record(manuscriptId, before);
  return projection;
}

/** A publication whose proof still holds is only verified: every projection
 * file must still have its recorded hash. */
export async function verify(runtime: BibliographyRuntime): Promise<void> {
  const {context, manuscriptId} = runtime;
  const files = (await context.read("project-bibliography-projection-hashes", [textParam(manuscriptId)]))
    .map(row => [rowText(row, 0, "projection hash"), rowText(row, 1, "projection hash")] as const);
  for (const [path, expected] of files) {
    const status: BibliographyStatus = await runtime.statusIn();
    const content = await presentContent(runtime, path);
    if (!verifyDecision(expected, content === null ? null : content.sha256)) throw new WritingError("BibliographyConflict");
    if (content !== null) {
      await indexFile(context, manuscriptId, path, "bib", content.content, content.sha256);
      if (path === status.relativePath) await runtime.recordStatus(path, content.sha256, "ready");
    }
  }
}

/** The entries as an operation lists them. The bibliography is brought up to
 * date first: published when its proof no longer holds, else verified.
 * Automatic entries that no source cites are left out unless asked for. */
export async function listEntries(runtime: BibliographyRuntime, includeUnusedAutomatic: boolean): Promise<readonly ProjectBibliographyEntry[]> {
  await adopt(runtime);
  const proof = await fingerprint(runtime);
  if (publicationChoiceDecision(false, proof !== null && proofs.contains(runtime.manuscriptId, proof)) === "publish") await publish(runtime);
  else await verify(runtime);
  const listed = await entries(runtime);
  if (includeUnusedAutomatic) return listed;
  const retained = new Set(await retainedWithImports(runtime, true));
  return listed.filter(entry => !entry.id.startsWith("binding:") || retained.has(entry.citationKey));
}
