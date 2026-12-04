/** The rows the writing backend acceptance starts from: a project with
 * two manuscripts, an indexed source, a citation binding, a recorded
 * bibliography status and compile runs with diagnostics and a PDF artifact. */
import {mkdir, writeFile} from 'node:fs/promises';
import path from 'node:path';
import type {AppStore} from '../../../../ra-workbench/services/core/src/storage/app-store.mts';
import {at, uuid} from './writing-backend-harness.mts';

export const projectId = uuid('1');
export const manuscriptId = uuid('2');
export const otherManuscriptId = uuid('3');
export const sourceItemId = uuid('4');
export const runOldId = uuid('5');
export const runTimedOutId = uuid('6');
export const runPdfId = uuid('7');

export async function seedFixtureData(store: AppStore): Promise<void> {
  const guard = await store.connection();
  try {
    const db = guard.raw;
    await db.run("insert into research_projects(id,title,summary,created_at) values(?1,'Writing Backend Test','synthetic',?2)", [projectId, at]);
    await db.run("insert into manuscripts(id,project_id,title,root_path,status,created_at,updated_at) values(?1,?2,'Active Paper','main.tex','active',?3,'2026-12-02T00:00:00.000Z')", [manuscriptId, projectId, at]);
    await db.run("insert into manuscripts(id,project_id,title,root_path,status,created_at,updated_at) values(?1,?2,'Second Paper','paper.tex','archived',?3,'2026-12-03T00:00:00.000Z')", [otherManuscriptId, projectId, at]);
    await db.run("insert into manuscript_files(manuscript_id,relative_path,file_kind,byte_size,sha256,modified_at) values(?1,'main.tex','tex',128,?2,?3)", [manuscriptId, 'a'.repeat(64), at]);
    await db.run("insert into citation_bindings(manuscript_id,literature_item_id,source_item_id,citation_key,bibtex_entry,state,pinned_at,updated_at) values(?1,?2,?2,'smith2026','@article{smith2026}','active',?3,?3)", [manuscriptId, sourceItemId, at]);
    await db.run("insert into managed_bibliographies(manuscript_id,relative_path,content_hash,generated_at,status) values(?1,'references.bib',?2,?3,'ready')", [manuscriptId, 'c'.repeat(64), at]);
    await db.run("insert into manuscript_compile_runs(id,manuscript_id,engine,root_path,status,raw_output,exit_code,started_at,finished_at,created_at) values(?1,?2,'pdflatex','main.tex','succeeded','ok',0,?3,?3,'2026-12-01T00:00:01.000Z')", [runOldId, manuscriptId, at]);
    await db.run("insert into manuscript_compile_runs(id,manuscript_id,engine,root_path,status,raw_output,exit_code,started_at,finished_at,created_at) values(?1,?2,'xelatex','main.tex','succeeded','pdf-ok',0,?3,?3,'2026-12-01T00:00:02.000Z')", [runPdfId, manuscriptId, at]);
    const pdfBytes = Buffer.from('%PDF-1.7\n%synthetic\n');
    const pdfRel = `dd/${'d'.repeat(64)}`;
    await mkdir(path.join(store.contentDirectory(), 'dd'), {recursive: true});
    await writeFile(path.join(store.contentDirectory(), pdfRel), pdfBytes);
    await db.run("insert into content_objects(sha256,relative_path,mime_type,byte_size,created_at) values(?1,?2,'application/pdf',?3,?4)", ['d'.repeat(64), pdfRel, pdfBytes.byteLength, at]);
    await db.run("insert into manuscript_compile_artifacts(id,run_id,artifact_kind,content_sha256,cache_relative_path,byte_size) values(?1,?2,'pdf',?3,null,?4)", [uuid('8'), runPdfId, 'd'.repeat(64), pdfBytes.byteLength]);
    await db.run("insert into manuscript_compile_runs(id,manuscript_id,engine,root_path,status,raw_output,exit_code,started_at,finished_at,created_at) values(?1,?2,'lualatex','main.tex','timed_out','timeout log',124,?3,?3,'2026-12-01T00:00:03.000Z')", [runTimedOutId, manuscriptId, at]);
    await db.run("insert into manuscript_compile_runs(id,manuscript_id,engine,root_path,status,created_at) values(?1,?2,'pdflatex','main.tex','running','2026-12-01T00:00:00.000Z')", [uuid('a'), manuscriptId]);
    await db.run("insert into manuscript_compile_diagnostics(id,run_id,severity,message,relative_path,line,column_number,position) values(?1,?2,'error','Timed out','main.tex',42,7,0)", [uuid('9'), runTimedOutId]);
  } finally {
    await guard.close();
  }
}
