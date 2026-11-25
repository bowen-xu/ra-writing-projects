import {createHash} from "node:crypto";
import type {PublicationDecision, PublicationProof, SourceStat} from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/writing-bibliography.js";

// Keep this byte layout in lockstep with the original Rust proof producer.
// The SQL strings are the four reviewed queries, without their source-file
// trailing newline (Rust calls trim_end_matches('\n') before hashing).
const PROOF_SQL = [
  "select relative_path,original_content,support_content from manuscript_bibliography_files where manuscript_id=?1 order by relative_path",
  "select id,citation_key,original_key,original_bibtex,imported_draft_json,bibtex_entry,literature_item_id,library_snapshot_json from manuscript_bibliography_entries where manuscript_id=?1 order by id",
  "select relative_path,entry_id from manuscript_bibliography_members where manuscript_id=?1 order by relative_path,entry_id",
  "select source_item_id,citation_key,bibtex_entry,state from citation_bindings where manuscript_id=?1 order by source_item_id",
] as const;

function bytes(value: string): Buffer { return Buffer.from(value, "utf8"); }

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

/** The host-side half of the bibliography source proof handshake. */
export function bibliographyProofDecision(input: PublicationProof): PublicationDecision {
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
    return {kind: "rejected", reason: {kind: "invalidPath"}};
  }
  for (const stat of input.stats.values) updateStat(hash, stat);
  return {kind: "proof", fingerprint: Array.from(hash.digest()) as never};
}
