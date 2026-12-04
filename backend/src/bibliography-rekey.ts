import {createHash, randomUUID} from "node:crypto";
import {BackendFailure} from "@research-assistant/workbench-backend-sdk/plugin-backend";
import {
  rekeyCanonicalDecision,
  rekeyCheckpointDecision,
  rekeyMappingDecision,
  rekeySourceDecision,
  temporaryOwnersDecision,
} from "./bibliography-decisions.ts";
import {listEntries} from "./bibliography-publication.ts";
import {regenerate} from "./bibliography-recovery.ts";
import type {Assignment, CitationKeyMigration, CitationKeyWrite} from "./bibliography-types.ts";
import type {BibliographyRuntime} from "./bibliography-runtime.ts";
import {listCheckpoints, readCheckpoint} from "./checkpoints.ts";
import {indexFile} from "./manuscript-files.ts";
import {rowText, textParam} from "./rows.ts";
import {WritingError, rekeyRejection} from "./writing-error.ts";

/** A citation-key migration. The mapping is checked against the listed
 * entries; every TeX source and document checkpoint that cites a moved key
 * is rewritten; the bindings and entries take the new keys. The sources are
 * written before the operation returns, so the SQL that names the new keys
 * commits only after the files hold them. */

const TABLES = [
  ["project-bibliography-rekey-bindings-records", "project-bibliography-rekey-bindings-temporary", "project-bibliography-rekey-bindings-update"],
  ["project-bibliography-rekey-entries-records", "project-bibliography-rekey-entries-temporary", "project-bibliography-rekey-entries-update"],
] as const;

/** A checkpoint that fails validation is the project rejection it always was. */
async function checkpointOf(runtime: BibliographyRuntime, relativePath: string) {
  try {
    return await readCheckpoint(runtime.context, runtime.manuscriptId, relativePath);
  } catch (cause) {
    if (!(cause instanceof BackendFailure)) throw cause;
    const reasons: Readonly<Record<string, "invalidCheckpoint" | "fileTooLarge" | "invalidPath">> = {
      invalid_checkpoint: "invalidCheckpoint", file_too_large: "fileTooLarge", invalid_input: "invalidPath",
    };
    const reason = reasons[cause.code];
    if (reason === undefined) throw cause;
    throw rekeyRejection({kind: "project", cause: reason});
  }
}

async function plan(runtime: BibliographyRuntime, assignments: readonly Assignment[], mapping: Readonly<Record<string, string>>): Promise<readonly CitationKeyWrite[]> {
  const {context, manuscriptId} = runtime;
  const writes: CitationKeyWrite[] = [];
  for (const file of (await runtime.fileList()).filter(file => file.kind === "tex")) {
    const {content: text, sha256: actual} = await runtime.files.read(file.relativePath);
    if (actual !== file.sha256) throw new WritingError("FileConflict");
    const next = rekeySourceDecision(text, mapping);
    const record = await checkpointOf(runtime, file.relativePath);
    const checkpoint = rekeyCheckpointDecision({
      manuscriptId, relativePath: file.relativePath, text, actualSha256: actual, next, mapping,
      record: record === null ? null : {version: record.parsed.version, wire: record.parsed.wire},
    });
    if (checkpoint !== null) {
      await context.write("project-bibliography-rekey-checkpoint-update", [textParam(manuscriptId), textParam(file.relativePath), textParam(JSON.stringify(checkpoint))]);
    }
    if (text !== next) {
      await runtime.files.save(file.relativePath, next, actual);
      await indexFile(context, manuscriptId, file.relativePath, file.kind, next, createHash("sha256").update(next).digest("hex"));
      writes.push({path: file.relativePath, previous: actual, content: next});
    }
  }
  for (const [recordsName, temporary, update] of TABLES) {
    const records = (await context.read(recordsName, [textParam(manuscriptId)]))
      .map(row => [rowText(row, 0, "rekey record"), rowText(row, 1, "rekey record"), rowText(row, 2, "rekey record")] as const);
    // A key that moves is freed first, so two entries may swap keys.
    for (const owner of temporaryOwnersDecision(records.map(([owner, key]) => [owner, key]), mapping)) {
      await context.write(temporary, [textParam(manuscriptId), textParam(owner), textParam(`migration:${randomUUID()}`)]);
    }
    for (const [owner, key, source] of records) {
      const canonical = rekeyCanonicalDecision(key, source, mapping);
      await context.write(update, [textParam(manuscriptId), textParam(owner), textParam(canonical.key), textParam(canonical.text)]);
    }
  }
  for (const assignment of assignments) {
    await context.write("project-bibliography-rekey-base", [textParam(manuscriptId), textParam(assignment.referenceId), textParam(assignment.baseKey)]);
  }
  return writes;
}

export async function migrate(runtime: BibliographyRuntime, assignments: readonly Assignment[]): Promise<CitationKeyMigration> {
  const mapping = rekeyMappingDecision(assignments, await listEntries(runtime, true));
  const writes = await plan(runtime, assignments, mapping);
  await regenerate(runtime, false);
  return {
    assignments,
    files: writes.map(write => ({relativePath: write.path, sha256: createHash("sha256").update(write.content).digest("hex"), content: write.content})),
    checkpoints: [...await listCheckpoints(runtime.context, runtime.manuscriptId)],
  };
}
