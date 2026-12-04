import {randomUUID} from "node:crypto";
import type {BibliographyStatus} from "@research-assistant/workbench-backend-sdk/writing-project";
import {adopt} from "./bibliography-adoption.ts";
import {fromLibraryDecision} from "./bibliography-decisions.ts";
import {entries, linkImported, libraryItemId} from "./bibliography-entries.ts";
import {bibliographyRegenerationDecision, legacyRecoveryDecision} from "./bibliography-publication-decision.ts";
import {publish, publicationContext} from "./bibliography-publication.ts";
import type {BibliographyRuntime} from "./bibliography-runtime.ts";
import {indexFile} from "./manuscript-files.ts";
import {rowText, textParam} from "./rows.ts";
import {WritingError, bibliographyMismatch} from "./writing-error.ts";

/** Regeneration and restore. A manuscript joins the managed bibliography when
 * it has citations or a physical `references.bib`; from then on its status
 * row reports the managed file. Restore keeps a copy of every file the user
 * changed, then regenerates. */

async function registered(runtime: BibliographyRuntime, path: string): Promise<boolean> {
  const row = (await runtime.context.read("project-bibliography-adoption-registered", [textParam(runtime.manuscriptId), textParam(path)]))[0];
  const flag = row?.[0];
  if (row === undefined || row.length !== 1 || flag?.kind !== "integer") throw new WritingError("Database", new Error("Query returned no rows"));
  return flag.value !== 0n;
}

/** Brings the whole managed bibliography up to date and returns its status.
 * With `force`, a `references.bib` that differs from the recorded one is
 * taken over instead of reported as a conflict. */
export async function regenerate(runtime: BibliographyRuntime, force: boolean): Promise<BibliographyStatus> {
  await adopt(runtime);
  await publish(runtime);
  if (await runtime.libraryAvailable()) {
    for (const entry of await entries(runtime)) {
      if (entry.libraryItem === null) continue;
      const source = libraryItemId(entry.libraryItem);
      if (source === null) throw new WritingError("CitationSourceNotFound");
      if (entry.id.startsWith("binding:")) {
        const text = fromLibraryDecision(entry.bibtexEntry, entry.citationKey, entry.libraryItem.some);
        await runtime.context.write("project-bibliography-update-binding", [textParam(runtime.manuscriptId), textParam(source), textParam(text)]);
      } else {
        await linkImported(runtime, entry.id, source);
        await publish(runtime);
      }
    }
  }
  const context = await publicationContext(runtime);
  if (await registered(runtime, context.target)) return await runtime.statusIn();
  const [bindings, previous] = await Promise.all([runtime.bindings(), runtime.statusIn()]);
  const original = await runtime.files.present(context.target) ? await runtime.files.read(context.target) : null;
  const plan = bibliographyRegenerationDecision({
    target: context.target, previous, bindingsEmpty: bindings.length === 0, supplementalEmpty: context.entries.length === 0,
    original: original === null ? null : [original.content, original.sha256], force,
  });
  if (plan.kind === "unchanged") return previous;
  // The status row that recorded a conflict is rolled back with this
  // operation; the status read derives it from the file hashes instead.
  if (plan.kind === "conflict") throw new WritingError("BibliographyConflict");
  await runtime.context.write("project-bibliography-register-first", [
    textParam(runtime.manuscriptId), textParam(context.target), textParam(original?.content ?? ""), textParam(original?.sha256 ?? ""),
  ]);
  await publish(runtime);
  return await runtime.statusIn();
}

/** Restores the generated bibliography. Every projection file the user
 * changed is kept as a backup beside it first. A manuscript that is not yet
 * registered keeps its own `references.bib` as a user file. */
export async function restore(runtime: BibliographyRuntime): Promise<BibliographyStatus> {
  const {context, manuscriptId} = runtime;
  const files = (await context.read("project-bibliography-projection-hashes", [textParam(manuscriptId)]))
    .map(row => [rowText(row, 0, "projection hash"), rowText(row, 1, "projection hash")] as const);
  for (const [path, previous] of files) {
    const edited = await runtime.files.read(path);
    if (edited.sha256 === previous) continue;
    const backup = `${path}.backup-${randomUUID()}.txt`;
    const hash = await runtime.files.save(backup, edited.content, null);
    await indexFile(context, manuscriptId, backup, "other", edited.content, hash);
    await context.write("project-bibliography-projection-record", [textParam(manuscriptId), textParam(path), textParam(edited.sha256)]);
  }
  await publish(runtime);
  const status = await runtime.statusIn();
  const isRegistered = await registered(runtime, status.relativePath);
  let referenceIsFile: boolean | null = null;
  let reference: {readonly path: string; readonly content: string} | null = null;
  const probes: (readonly [string, boolean])[] = [];
  for (;;) {
    const plan = legacyRecoveryDecision({registered: isRegistered, referenceIsFile, referenceRead: reference !== null, probes});
    if (plan.kind === "needIsFile") {
      referenceIsFile = await runtime.files.isFile(plan.path);
    } else if (plan.kind === "needReferenceRead") {
      reference = {path: plan.path, ...(await runtime.files.read(plan.path))};
    } else if (plan.kind === "needExists") {
      probes.push([plan.path, await runtime.files.present(plan.path)]);
    } else {
      if (plan.userPath !== null) {
        if (reference === null) throw bibliographyMismatch();
        const hash = await runtime.files.save(plan.userPath, reference.content, null);
        await runtime.files.remove(reference.path);
        await context.write("project-file-delete", [textParam(manuscriptId), textParam(reference.path)]);
        await indexFile(context, manuscriptId, plan.userPath, "other", reference.content, hash);
      }
      return await regenerate(runtime, plan.force);
    }
  }
}
