import {createHash} from "node:crypto";
import type {BibliographyStatus, ManuscriptFile} from "@research-assistant/workbench-backend-sdk/writing-project";
import {validateRelativePath} from "@research-assistant/workbench-backend-sdk/resource-path";
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/plugin-backend";
import {isRecord} from "./rows.ts";
import {bibliographyError} from "./writing-error.ts";

/** The publication half of the bibliography decisions: what the managed
 * `.bib` files contain, whether a stored proof of the sources still holds, and
 * how an unregistered manuscript joins the managed bibliography. Each
 * function is one original `bibliographyPublication` input; a rejection is
 * thrown as the original writing error. */

export interface SourceStat {
  readonly path: string;
  readonly dev: bigint;
  readonly ino: bigint;
  readonly len: bigint;
  readonly mtime: bigint;
  readonly mtimeNsec: bigint;
  readonly ctime: bigint;
  readonly ctimeNsec: bigint;
}

export type SourceStats =
  | {readonly kind: "unqueried"}
  | {readonly kind: "missing"}
  | {readonly kind: "ready"; readonly values: readonly SourceStat[]};

export interface PublicationProof {
  readonly root: string;
  readonly files: readonly ManuscriptFile[];
  /** The four reviewed proof queries, as text-or-null rows. */
  readonly rows: readonly (readonly (readonly (string | null)[])[])[];
  readonly stats: SourceStats;
}

export type ProofDecision =
  | {readonly kind: "needStats"; readonly paths: readonly string[]}
  /** `null` when a source file the proof needs is missing. */
  | {readonly kind: "proof"; readonly fingerprint: readonly number[] | null};

// Keep this byte layout in lockstep with the original Rust proof producer.
// The SQL strings are the four reviewed queries, without their source-file
// trailing newline (Rust calls trim_end_matches('\n') before hashing).
const PROOF_SQL = [
  "select relative_path,original_content,support_content from manuscript_bibliography_files where manuscript_id=?1 order by relative_path",
  "select id,citation_key,original_key,original_bibtex,imported_draft_json,bibtex_entry,literature_item_id,library_snapshot_json from manuscript_bibliography_entries where manuscript_id=?1 order by id",
  "select relative_path,entry_id from manuscript_bibliography_members where manuscript_id=?1 order by relative_path,entry_id",
  "select source_item_id,citation_key,bibtex_entry,state from citation_bindings where manuscript_id=?1 order by source_item_id",
] as const;

function bytes(value: string): Buffer {
  return Buffer.from(value, "utf8");
}

function u64(value: bigint): Buffer {
  const output = Buffer.allocUnsafe(8);
  output.writeBigUInt64LE(value);
  return output;
}

function i64(value: bigint): Buffer {
  const output = Buffer.allocUnsafe(8);
  output.writeBigInt64LE(value);
  return output;
}

function sourcePaths(input: PublicationProof): readonly string[] {
  return [...new Set([input.root, ...input.files.filter(file => file.kind === "tex").map(file => file.relativePath)])]
    .sort((left, right) => Buffer.compare(bytes(left), bytes(right)));
}

function updateText(hash: ReturnType<typeof createHash>, value: string): void {
  hash.update(u64(BigInt(bytes(value).byteLength)));
  hash.update(bytes(value));
}

function updateStat(hash: ReturnType<typeof createHash>, stat: SourceStat): void {
  updateText(hash, stat.path);
  hash.update(u64(stat.dev));
  hash.update(u64(stat.ino));
  hash.update(u64(stat.len));
  hash.update(i64(stat.mtime));
  hash.update(i64(stat.mtimeNsec));
  hash.update(i64(stat.ctime));
  hash.update(i64(stat.ctimeNsec));
}

/** The fingerprint of the sources a publication was computed from: the rows
 * and files, then the identity of the TeX sources and the root. */
export function bibliographyProofDecision(input: PublicationProof): ProofDecision {
  const hash = createHash("sha256");
  for (const [sql, rows] of PROOF_SQL.map((sql, index) => [sql, input.rows[index]!] as const)) {
    hash.update(bytes(sql));
    for (const row of rows) {
      hash.update(Buffer.from([2]));
      for (const value of row) {
        if (value === null) hash.update(Buffer.from([0]));
        else {
          hash.update(Buffer.from([1]));
          updateText(hash, value);
        }
      }
    }
  }
  updateText(hash, input.root);
  for (const file of input.files.filter(file => file.kind === "tex")) {
    updateText(hash, file.relativePath);
    hash.update(bytes(file.sha256));
  }
  const paths = sourcePaths(input);
  if (input.stats.kind === "unqueried") return {kind: "needStats", paths};
  if (input.stats.kind === "missing") return {kind: "proof", fingerprint: null};
  if (input.stats.values.length !== paths.length || input.stats.values.some((stat, index) => stat.path !== paths[index])) {
    throw bibliographyError({kind: "invalidPath"});
  }
  for (const stat of input.stats.values) updateStat(hash, stat);
  return {kind: "proof", fingerprint: Array.from(hash.digest())};
}

export type RegenerationPlan =
  | {readonly kind: "unchanged"}
  | {readonly kind: "conflict"; readonly expected: string | null}
  | {readonly kind: "register"};

/** A manuscript joins the managed bibliography when it has bindings or
 * supplemental entries, or when a physical `references.bib` exists. */
export function bibliographyRegenerationDecision(input: {
  readonly target: string;
  readonly previous: BibliographyStatus;
  readonly bindingsEmpty: boolean;
  readonly supplementalEmpty: boolean;
  readonly original: readonly [string, string] | null;
  readonly force: boolean;
}): RegenerationPlan {
  const expected = input.previous.relativePath === input.target ? input.previous.contentHash : null;
  const unchanged = input.bindingsEmpty && input.supplementalEmpty && input.original === null;
  // A missing physical references.bib is represented by null. Optional
  // chaining would turn it into undefined and falsely report a fresh
  // manuscript as a hand-edited conflict when the expected hash is null.
  const actual = input.original === null ? null : input.original[1];
  return unchanged ? {kind: "unchanged"} : !input.force && actual !== expected ? {kind: "conflict", expected} : {kind: "register"};
}

export type LegacyRecoveryPlan =
  | {readonly kind: "needIsFile"; readonly path: string}
  | {readonly kind: "needReferenceRead"; readonly path: string}
  | {readonly kind: "needExists"; readonly path: string}
  | {readonly kind: "ready"; readonly force: boolean; readonly userPath: string | null};

/** A manuscript that is not yet registered keeps its own `references.bib`
 * as a user file: the first free `local.bib` or `bibliography-backup-N.txt`
 * receives it before the managed file takes the default path. */
export function legacyRecoveryDecision(input: {
  readonly registered: boolean;
  readonly referenceIsFile: boolean | null;
  readonly referenceRead: boolean;
  readonly probes: readonly (readonly [string, boolean])[];
}): LegacyRecoveryPlan {
  if (input.registered) return {kind: "ready", force: false, userPath: null};
  if (input.referenceIsFile === null) return {kind: "needIsFile", path: "references.bib"};
  if (!input.referenceIsFile) return {kind: "ready", force: true, userPath: null};
  if (!input.referenceRead) return {kind: "needReferenceRead", path: "references.bib"};
  const first = input.probes[0];
  if (first === undefined) return {kind: "needExists", path: "bibliography-backup.txt"};
  if (first[0] !== "bibliography-backup.txt") throw bibliographyError({kind: "invalidPath"});
  if (!first[1]) return {kind: "ready", force: true, userPath: "local.bib"};
  for (let index = 1; index < input.probes.length; index += 1) {
    const expected = `bibliography-backup-${index + 1}.txt`;
    const probe = input.probes[index]!;
    if (probe[0] !== expected) throw bibliographyError({kind: "invalidPath"});
    if (!probe[1]) return {kind: "ready", force: true, userPath: expected};
  }
  return {kind: "needExists", path: `bibliography-backup-${input.probes.length + 1}.txt`};
}

export function verifyDecision(expected: string, actualSha256: string | null): boolean {
  return actualSha256 === (expected || null);
}

/** The files whose citations count: every TeX file and the root. */
export function sourcePathsDecision(files: readonly ManuscriptFile[], rootPath: string): readonly string[] {
  return [...new Set([...files.filter(file => file.kind === "tex").map(file => file.relativePath), rootPath])];
}

/** Where the managed bibliography goes: the default path when a source
 * declares it, else the first declared path, else the first declared path
 * that is registered. */
export function targetDecision(declared: readonly string[], registered: readonly string[]): {readonly declared: readonly string[]; readonly target: string} {
  const unique = [...new Set(declared.length === 0 ? ["references.bib"] : declared)].sort();
  const target = unique.includes("references.bib") ? "references.bib" : registered.find(path => unique.includes(path)) ?? unique[0]!;
  return {declared: unique, target};
}

/** The `.bib` paths a TeX source declares through `\bibliography` or
 * `\addbibresource`, added to the paths declared so far. */
export function declarationsDecision(source: string, declared: readonly string[]): readonly string[] {
  const values = new Set(declared);
  const uncommented = source.split(/\r?\n/u).map(line => line.replace(/(^|\s)%.*$/u, "$1")).join("\n");
  for (const match of uncommented.matchAll(/\\(?:bibliography|addbibresource)(?:\s*\[[^\]]*\])?\s*\{([^{}]+)\}/gu)) {
    for (const raw of match[1]!.split(",")) {
      const name = raw.trim();
      const path = name.toLowerCase().endsWith(".bib") ? name : `${name}.bib`;
      try {
        validateRelativePath(path);
      } catch {
        throw bibliographyError({kind: "invalidPath"});
      }
      values.add(path);
    }
  }
  return [...values].sort();
}

export interface SupplementalEntry {
  readonly bibtexEntry: string;
  readonly memberPaths: readonly string[];
}

/** Entries of `.bib` files no source declares are published into the target
 * together with the support text of their files. */
export function supplementalDecision(
  declaredPaths: readonly string[],
  registered: readonly string[],
  entries: readonly SupplementalEntry[],
): {readonly entries: readonly string[]; readonly supportPaths: readonly string[]} {
  const declared = new Set(declaredPaths);
  const supplemental: string[] = [];
  const sourcePaths = new Set<string>();
  for (const row of entries) {
    if (row.memberPaths.every(path => !declared.has(path))) {
      supplemental.push(row.bibtexEntry);
      for (const path of row.memberPaths) sourcePaths.add(path);
    }
  }
  return {entries: supplemental, supportPaths: registered.filter(path => sourcePaths.has(path))};
}

export type RetentionDecision =
  | {readonly kind: "needSources"}
  | {readonly kind: "retained"; readonly keys: readonly string[]};

/** The citation keys the TeX sources still use, and with `preserveImported`
 * every imported key. `\nocite{*}` retains all known keys. */
export function retentionDecision(input: {
  readonly sources: readonly string[] | null;
  readonly automatic: readonly (readonly [string, string])[];
  readonly imported: readonly (readonly [string, string])[];
  readonly preserveImported: boolean;
}): RetentionDecision {
  if (input.preserveImported && input.automatic.length === 0) return {kind: "retained", keys: []};
  if (input.sources === null) return {kind: "needSources"};
  const known = [...input.imported, ...input.automatic];
  const knownKeys = new Set(known.map(row => row[0]));
  const retained = new Set(input.preserveImported ? input.imported.map(row => row[0]) : []);
  for (const source of input.sources) {
    if (/\\(?:[A-Za-z]*cite[A-Za-z]*|nocite)\*?\s*(?:\[[^\]]*\]\s*)*\{([^}]*)\}/gu.test(source)) {
      const matches = source.matchAll(/\{([^{}]*)\}/gu);
      for (const match of matches) {
        for (const key of match[1]!.split(",").map(value => value.trim()).filter(Boolean)) {
          if (key === "*") return {kind: "retained", keys: known.map(row => row[0]).sort()};
          if (knownKeys.has(key)) retained.add(key);
        }
      }
    }
  }
  return {kind: "retained", keys: [...retained].sort()};
}

export type FileComparison =
  | {readonly kind: "current"}
  | {readonly kind: "conflict"}
  | {readonly kind: "write"; readonly expected: string | null};

/** A projection file is current when it already holds the target content,
 * in conflict when it differs from the hash that was recorded for it, and
 * writable otherwise. */
export function compareDecision(previous: string, targetSha256: string, actualSha256: string | null): FileComparison {
  if (actualSha256 === targetSha256) return {kind: "current"};
  return actualSha256 !== (previous || null) ? {kind: "conflict"} : {kind: "write", expected: previous || null};
}

export interface AutomaticProjection {
  readonly importedKeys: readonly string[];
  readonly retainedKeys: readonly string[];
  readonly bindings: readonly {readonly citationKey: string; readonly bibtexEntry: string}[];
}

export interface PublicationFile {
  readonly path: string;
  readonly target: string;
  readonly support: string;
  readonly entries: readonly string[];
  readonly supplementalEntries: readonly string[];
  readonly supplementalSupport: string;
  readonly automatic: AutomaticProjection | null;
}

export type ContentDecision =
  | {readonly kind: "needAutomatic"}
  | {readonly kind: "content"; readonly content: string; readonly sha256: string};

/** The line the manager writes at the top of every file it maintains. */
export const MANAGED_HEADER = "% Managed by Research Assistant. Edit entries in the bibliography manager.";

/** Support text without the manager's own header. A file that was adopted
 * again, as a duplicated manuscript's is, keeps that line as its support; the
 * published file carries it once. */
function withoutHeader(support: string): string {
  return support.split("\n").filter(line => line.trim() !== MANAGED_HEADER).join("\n");
}

/** The content of one projection file. The target also carries the
 * supplemental entries and the automatic entries its sources still cite. */
export function contentDecision(file: PublicationFile): ContentDecision {
  let entries = [...file.entries];
  let support = file.support;
  if (file.path === file.target) {
    if (file.automatic === null) return {kind: "needAutomatic"};
    const imported = new Set(file.automatic.importedKeys);
    const retained = new Set(file.automatic.retainedKeys);
    entries = entries.concat(
      file.supplementalEntries,
      file.automatic.bindings.filter(binding => !imported.has(binding.citationKey) && retained.has(binding.citationKey)).map(binding => binding.bibtexEntry),
    );
    support = `${file.support}\n${file.supplementalSupport}`;
  }
  const content = `${MANAGED_HEADER}\n${withoutHeader(support).trim()}\n${entries.join("\n\n")}\n`;
  return {kind: "content", content, sha256: createHash("sha256").update(content).digest("hex")};
}

/** The metadata template an imported entry keeps: its original BibTeX. */
export function metadataTemplate(metadata: JsonValue): string | null {
  if (!isRecord(metadata)) return null;
  return typeof metadata.rawBibtex === "string" ? metadata.rawBibtex : null;
}
