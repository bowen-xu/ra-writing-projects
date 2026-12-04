// End-to-end acceptance test for writing_projects' formatVersion 3 PluginBackend
// executing its 14 pure-SQL operations through Core's dispatchPluginOperation
// and PluginDataService WITHOUT PluginNativeOperationService registered.
import assert from 'node:assert/strict';
import {cp, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import type {CommandContext} from '../../../../ra-workbench/services/core/src/app/command-context.mts';
import {NodeApplicationHandle} from '../../../../ra-workbench/services/core/src/runtime/app-handle.mts';
import {RuntimeEvents} from '../../../../ra-workbench/services/core/src/runtime-events.mts';
import {AppStore} from '../../../../ra-workbench/services/core/src/storage/app-store.mts';
import {AppStorePorts} from '../../../../ra-workbench/services/core/src/storage/ports.mts';
import {sources} from '../../../../ra-workbench/services/core/src/app/core-sources.mts';
import {RuntimePluginCatalog} from '../../../../ra-workbench/services/core/src/runtime-plugins/index.mts';
import {PluginDataService} from '../../../../ra-workbench/services/core/src/plugin-data/service.mts';
import {dispatchPluginOperation} from '../../../../ra-workbench/services/core/src/runtime-plugins/host-operations/index.mts';
import {openNoteProjectionRuntime} from '../../../../ra-workbench/services/core/src/notes/catalog/node-runtime.mts';
import {WRITING_BACKEND_OPERATIONS, WRITING_PROJECT_FILES_CAPABILITY} from '../../backend/src/operation-specs.ts';

const writingRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const uuid = (digit: string) => `${digit.repeat(8)}-0000-4000-8000-${digit.repeat(12)}`;
const projectId = uuid('1');
const manuscriptId = uuid('2');
const otherManuscriptId = uuid('3');
const sourceItemId = uuid('4');
const runOldId = uuid('5');
const runTimedOutId = uuid('6');
const runPdfId = uuid('7');
const at = '2026-12-01T00:00:00.000Z';

function buildCommandContext(root: string, catalog: RuntimePluginCatalog, dataService: PluginDataService): CommandContext {
  const unavailable = (): never => {throw new Error('TEST_UNEXPECTED_PHYSICAL_PORT');};
  const application = new NodeApplicationHandle({
    identifier: 'com.bowenxu.research-assistant',
    version: '0.8.0',
    isDebugBuild: false,
    usesDevelopmentData: false,
    paths: {
      data: path.join(root, 'data'),
      configuration: path.join(root, 'configuration'),
      cache: path.join(root, 'cache'),
      home: root,
      resources: path.join(root, 'resources'),
      development: root,
    },
    runtimeEvents: new RuntimeEvents(() => undefined),
  });
  application.manage('RuntimePluginCatalog', catalog);
  application.manage('PluginDataService', dataService);
  // Intentionally do NOT register PluginNativeOperationService so every call
  // MUST execute inside writing_projects' own PluginBackend via PluginDataService.
  return {
    application,
    webview: {
      resources: {entries: () => new Map<number, object>().entries(), add: unavailable, get: unavailable, take: unavailable},
      windowResources: {entries: () => new Map<number, object>().entries(), add: unavailable, get: unavailable, take: unavailable},
    } as unknown as CommandContext['webview'],
    attachments: {revealItemsInDirectory: unavailable},
    updates: {check: unavailable, emit: unavailable, restart: unavailable},
    dictionary: {get: unavailable},
    download: {downloadDirectory: unavailable},
    noteExport: {assetResolver: unavailable},
    compile: {agentCompileSynctex: unavailable},
    confirmQuit: unavailable,
  };
}

async function callOp(
  context: CommandContext,
  packageKey: string,
  operation: string,
  payload: Readonly<Record<string, unknown>> = {},
  requestId?: string,
) {
  const reply = await dispatchPluginOperation(
    context,
    `wire-${operation}-${requestId ?? 'read'}`,
    Buffer.from(JSON.stringify({
      packageKey,
      capability: WRITING_PROJECT_FILES_CAPABILITY,
      operation,
      payload,
      ...(requestId === undefined ? {} : {requestId}),
    })),
  );
  if (reply.ok) {
    assert.equal(reply.result.kind, 'json');
    return {ok: true as const, value: JSON.parse(Buffer.from(reply.result.bytes).toString('utf8')) as unknown};
  }
  if (reply.error.kind === 'declared') {
    return {ok: false as const, error: JSON.parse(Buffer.from(reply.error.bytes).toString('utf8')) as Record<string, unknown>};
  }
  throw new Error(`Unexpected runtime error for ${operation}: ${JSON.stringify(reply.error)}`);
}

async function installBuiltWritingPlugin(packagesDir: string): Promise<void> {
  const pointer = JSON.parse(await readFile(path.join(writingRoot, 'artifacts/plugin/latest.json'), 'utf8')) as {package: string};
  const builtPackage = path.resolve(writingRoot, 'artifacts/plugin', pointer.package);
  const manifest = JSON.parse(await readFile(path.join(builtPackage, 'manifest.json'), 'utf8')) as {
    formatVersion: number;
    backend?: {protocolVersion: number; entry: string};
    native?: {operations?: readonly string[]};
    data?: {operations?: readonly {name: string}[]};
  };
  assert.equal(manifest.formatVersion, 3);
  assert.deepEqual(manifest.backend, {protocolVersion: 1, entry: 'backend/main.mjs'});
  const declaredOps = new Set((manifest.data?.operations ?? []).map(item => item.name));
  for (const op of WRITING_BACKEND_OPERATIONS) {
    assert.equal(declaredOps.has(op.name), true, `missing data.operations entry: ${op.name}`);
    assert.equal((manifest.native?.operations ?? []).includes(op.name), false, `operation still in native.operations: ${op.name}`);
  }
  await cp(builtPackage, path.join(packagesDir, 'writing_projects'), {recursive: true});
}

async function seedFixtureData(store: AppStore): Promise<void> {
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

const root = await mkdtemp(path.join('/tmp', 'ra-writing-backend-'));
const projection = await openNoteProjectionRuntime();
const dataDir = path.join(root, 'data');
const packagesDir = path.join(root, 'packages');
await mkdir(dataDir, {recursive: true});
await mkdir(packagesDir, {recursive: true});
await installBuiltWritingPlugin(packagesDir);

async function openRuntime() {
  const catalog = new RuntimePluginCatalog(packagesDir).withNativeWritingPreview(true);
  const listing = await catalog.discover();
  const writingPkg = listing.packages.find(item => item.manifest.id === 'writing_projects');
  assert.ok(writingPkg, `writing_projects package discovered: ${JSON.stringify(listing, (_k, v) => typeof v === 'bigint' ? v.toString() : v)}`);
  const dataService = new PluginDataService(catalog);
  const writingData = await dataService.declaration(writingPkg.packageKey);
  assert.ok(writingData, 'writing_projects plugin data declaration loaded');
  const store = await AppStore.openWithPaths(
    {dataDirectory: dataDir, agentConfigurationDirectory: path.join(root, 'configuration')},
    AppStorePorts.withEvents(new RuntimeEvents(() => {}), {...sources(), noteProjectionRuntime: projection, pluginData: [writingData]}),
  );
  dataService.attach(store);
  const schema = store.pluginSchema('writing_projects');
  assert.equal(schema?.kind, 'ready', schema?.kind === 'refused' ? `${schema.error.code}: ${JSON.stringify(schema.error.details)}` : 'ready');
  const context = buildCommandContext(root, catalog, dataService);
  return {catalog, dataService, store, context, packageKey: writingPkg.packageKey};
}

try {
  // Phase 1: open, seed, and execute all 14 operations via writing_projects PluginBackend.
  {
    const {dataService, store, context, packageKey} = await openRuntime();
    try {
      for (const op of WRITING_BACKEND_OPERATIONS) {
        assert.equal(await dataService.serves(packageKey, WRITING_PROJECT_FILES_CAPABILITY, op.name), true, `serves(${op.name})`);
      }
      await seedFixtureData(store);

      // 1-2. list & get manuscripts
      const list = await callOp(context, packageKey, 'list_runtime_manuscripts');
      assert.equal(list.ok, true);
      assert.deepEqual((list.value as {id: string}[]).map(item => item.id), [manuscriptId, otherManuscriptId]);

      const got = await callOp(context, packageKey, 'get_runtime_manuscript', {manuscriptId: ` ${manuscriptId} `});
      assert.equal(got.ok, true);
      assert.equal((got.value as {title: string}).title, 'Active Paper');

      const missing = await callOp(context, packageKey, 'get_runtime_manuscript', {manuscriptId: 'nonexistent'});
      assert.equal(missing.ok, false);
      assert.equal(missing.error.code, 'not_found');

      // 3-4. archive & restore + write requestId enforcement & idempotent replay
      const noReqId = await callOp(context, packageKey, 'archive_runtime_manuscript', {manuscriptId});
      assert.equal(noReqId.ok, false);
      assert.equal(noReqId.error.code, 'plugin_operation_request_id_required');

      const archived = await callOp(context, packageKey, 'archive_runtime_manuscript', {manuscriptId}, 'req-archive-1');
      assert.equal(archived.ok, true, archived.ok ? '' : JSON.stringify(archived.error));
      assert.equal((archived.value as {status: string}).status, 'archived');

      const replayed = await callOp(context, packageKey, 'archive_runtime_manuscript', {manuscriptId}, 'req-archive-1');
      assert.equal(replayed.ok, true);
      assert.deepEqual(replayed.value, archived.value);

      const conflict = await callOp(context, packageKey, 'archive_runtime_manuscript', {manuscriptId: otherManuscriptId}, 'req-archive-1');
      assert.equal(conflict.ok, false);
      assert.equal(conflict.error.code, 'plugin_operation_request_reused');

      const restored = await callOp(context, packageKey, 'restore_runtime_manuscript', {manuscriptId}, 'req-restore-1');
      assert.equal(restored.ok, true);
      assert.equal((restored.value as {status: string}).status, 'active');

      // 5-6. get & save writing session
      const session0 = await callOp(context, packageKey, 'get_runtime_writing_session', {manuscriptId});
      assert.equal(session0.ok, true);
      assert.equal(session0.value, null);

      const badSession = await callOp(context, packageKey, 'save_runtime_writing_session', {
        draft: {manuscriptId, openPaths: ['../bad.tex'], activePath: null, cursorState: {}, layoutState: {}},
      }, 'req-session-bad');
      assert.equal(badSession.ok, false);
      assert.equal(badSession.error.code, 'invalid_input');

      const savedSession = await callOp(context, packageKey, 'save_runtime_writing_session', {
        draft: {manuscriptId, openPaths: ['main.tex', 'sections/a.tex'], activePath: 'main.tex', cursorState: {line: 9}, layoutState: {split: true}},
      }, 'req-session-1');
      assert.equal(savedSession.ok, true);
      assert.equal(savedSession.value, null);

      const session1 = await callOp(context, packageKey, 'get_runtime_writing_session', {manuscriptId});
      assert.equal(session1.ok, true);
      assert.equal((session1.value as {activePath: string}).activePath, 'main.tex');
      assert.deepEqual((session1.value as {openPaths: string[]}).openPaths, ['main.tex', 'sections/a.tex']);

      // 7-9. recovery drafts list, save, clear
      const draftSha = 'f'.repeat(64);
      const savedDraft = await callOp(context, packageKey, 'save_runtime_manuscript_recovery_draft', {
        draft: {manuscriptId, relativePath: 'main.tex', baseSha256: draftSha, content: '\\section{Draft}'},
      }, 'req-draft-1');
      assert.equal(savedDraft.ok, true);
      assert.equal((savedDraft.value as {content: string}).content, '\\section{Draft}');

      const savedSecondDraft = await callOp(context, packageKey, 'save_runtime_manuscript_recovery_draft', {
        draft: {manuscriptId, relativePath: 'notes.tex', baseSha256: draftSha, content: 'keep me'},
      }, 'req-draft-2');
      assert.equal(savedSecondDraft.ok, true);

      const drafts1 = await callOp(context, packageKey, 'list_runtime_manuscript_recovery_drafts', {manuscriptId});
      assert.equal(drafts1.ok, true);
      assert.equal((drafts1.value as unknown[]).length, 2);

      const cleared = await callOp(context, packageKey, 'clear_runtime_manuscript_recovery_draft', {manuscriptId, relativePath: 'main.tex'}, 'req-draft-clear-1');
      assert.equal(cleared.ok, true);
      assert.equal(cleared.value, null);

      const drafts2 = await callOp(context, packageKey, 'list_runtime_manuscript_recovery_drafts', {manuscriptId});
      assert.equal(drafts2.ok, true);
      assert.deepEqual((drafts2.value as {relativePath: string}[]).map(item => item.relativePath), ['notes.tex']);

      // 10-11. citation bindings & bibliography status
      const bindings = await callOp(context, packageKey, 'list_runtime_manuscript_citation_bindings', {manuscriptId});
      assert.equal(bindings.ok, true);
      assert.equal((bindings.value as {citationKey: string}[])[0]?.citationKey, 'smith2026');
      assert.equal((bindings.value as {literatureItemId: string}[])[0]?.literatureItemId, sourceItemId);

      const bibPresent = await callOp(context, packageKey, 'get_runtime_manuscript_bibliography_status', {manuscriptId});
      assert.equal(bibPresent.ok, true);
      assert.equal((bibPresent.value as {contentHash: string}).contentHash, 'c'.repeat(64));

      const bibDefault = await callOp(context, packageKey, 'get_runtime_manuscript_bibliography_status', {manuscriptId: otherManuscriptId});
      assert.equal(bibDefault.ok, true);
      assert.deepEqual(bibDefault.value, {relativePath: 'references.bib', contentHash: null, generatedAt: null, status: 'ready', warnings: []});

      // 12-14. compile run queries (including timed_out -> timedOut & latest PDF)
      const latestRun = await callOp(context, packageKey, 'get_latest_runtime_manuscript_compile_run', {manuscriptId});
      assert.equal(latestRun.ok, true);
      assert.equal((latestRun.value as {id: string}).id, runTimedOutId);
      assert.equal((latestRun.value as {status: string}).status, 'timedOut');
      assert.equal((latestRun.value as {diagnostics: {line: number}[]}).diagnostics[0]?.line, 42);

      const byId = await callOp(context, packageKey, 'get_runtime_manuscript_compile_run', {runId: runTimedOutId});
      assert.equal(byId.ok, true);
      assert.deepEqual(byId.value, latestRun.value);

      const missingRun = await callOp(context, packageKey, 'get_runtime_manuscript_compile_run', {runId: 'missing-run'});
      assert.equal(missingRun.ok, false);
      assert.equal(missingRun.error.code, 'compile_run_not_found');

      const latestPdf = await callOp(context, packageKey, 'get_latest_pdf_runtime_manuscript_compile_run', {manuscriptId});
      assert.equal(latestPdf.ok, true);
      assert.equal((latestPdf.value as {id: string}).id, runPdfId);
      assert.equal((latestPdf.value as {artifacts: {byteSize: number}[]}).artifacts[0]?.byteSize, 20);

      const noPdf = await callOp(context, packageKey, 'get_latest_pdf_runtime_manuscript_compile_run', {manuscriptId: otherManuscriptId});
      assert.equal(noPdf.ok, true);
      assert.equal(noPdf.value, null);

      // 15. list_runtime_manuscript_files
      const files = await callOp(context, packageKey, 'list_runtime_manuscript_files', {manuscriptId});
      assert.equal(files.ok, true, files.ok ? '' : JSON.stringify(files.error));
      assert.equal((files.value as {relativePath: string; sizeBytes: number}[])[0]?.relativePath, 'main.tex');
      assert.equal((files.value as {sizeBytes: number}[])[0]?.sizeBytes, 128);

      // 16-17. save & list writing document checkpoints (+ CAS conflict + idempotent no-op)
      const baseCheckpoint = {
        schemaVersion: 1,
        manuscriptId,
        relativePath: 'main.tex',
        version: 1,
        content: '\\section{Intro}',
        reviewBaseline: '\\section{Intro}',
        savedSha256: 'a'.repeat(64),
        savedVersion: 1,
        operations: [],
        saveIntent: null,
        editorReceipt: null,
      };
      const savedCp = await callOp(context, packageKey, 'save_runtime_writing_document_checkpoint', {
        write: {checkpoint: baseCheckpoint, expectedRevision: null},
      }, 'req-cp-1');
      assert.equal(savedCp.ok, true, savedCp.ok ? '' : JSON.stringify(savedCp.error));
      assert.equal((savedCp.value as {revision: number}).revision, 1);

      const cpConflict = await callOp(context, packageKey, 'save_runtime_writing_document_checkpoint', {
        write: {checkpoint: {...baseCheckpoint, version: 2, content: 'stale'}, expectedRevision: 99},
      }, 'req-cp-conflict');
      assert.equal(cpConflict.ok, false);
      assert.equal(cpConflict.error.code, 'checkpoint_conflict');

      const cpList = await callOp(context, packageKey, 'list_runtime_writing_document_checkpoints', {manuscriptId});
      assert.equal(cpList.ok, true, cpList.ok ? '' : JSON.stringify(cpList.error));
      assert.equal((cpList.value as {revision: number}[])[0]?.revision, 1);

      // 18. detect_runtime_latex_toolchain (via core.process.probeTools)
      const toolchain = await callOp(context, packageKey, 'detect_runtime_latex_toolchain');
      assert.equal(toolchain.ok, true, toolchain.ok ? '' : JSON.stringify(toolchain.error));
      assert.equal((toolchain.value as {tools: {name: string}[]}).tools.length, 8);
      assert.equal(typeof (toolchain.value as {available: boolean}).available, 'boolean');

      // 19. read_runtime_manuscript_compile_pdf (via core.content-objects.readBytes)
      const pdfRead = await callOp(context, packageKey, 'read_runtime_manuscript_compile_pdf', {runId: runPdfId});
      assert.equal(pdfRead.ok, true, pdfRead.ok ? '' : JSON.stringify(pdfRead.error));
      assert.equal(Buffer.from(pdfRead.value as number[]).toString('utf8'), '%PDF-1.7\n%synthetic\n');

      // 20. cancel_runtime_manuscript_compile
      const cancelled = await callOp(context, packageKey, 'cancel_runtime_manuscript_compile', {runId: uuid('a')}, 'req-cancel-1');
      assert.equal(cancelled.ok, true, cancelled.ok ? '' : JSON.stringify(cancelled.error));
      await store.query(async db => {
        const row = await db.get<{cancellation_requested: number | bigint}>('select cancellation_requested from manuscript_compile_runs where id = ?1', uuid('a'));
        assert.equal(Number(row?.cancellation_requested), 1);
      });

      // 21-33. Batch 3: project create/update/delete, files CRUD, directories CRUD, compile-current
      const created = await callOp(context, packageKey, 'create_runtime_manuscript', {
        draft: {projectId: null, title: 'Fresh Workspace Paper', rootPath: null},
      }, 'req-create-ms-1');
      assert.equal(created.ok, true, created.ok ? '' : JSON.stringify(created.error));
      const newMsId = (created.value as {id: string; projectId: string; rootPath: string}).id;
      assert.equal((created.value as {projectId: string}).projectId, '__standalone_writing__');
      assert.equal((created.value as {rootPath: string}).rootPath, 'main.tex');

      const missingParent = await callOp(context, packageKey, 'create_runtime_manuscript', {
        draft: {projectId: 'no-such-project', title: 'Bad', rootPath: null},
      }, 'req-create-ms-missing');
      assert.equal(missingParent.ok, false);
      assert.equal(missingParent.error.code, 'not_found');

      const readMain = await callOp(context, packageKey, 'read_runtime_manuscript_file', {manuscriptId: newMsId, relativePath: 'main.tex'});
      assert.equal(readMain.ok, true, readMain.ok ? '' : JSON.stringify(readMain.error));
      assert.equal((readMain.value as {content: string}).content.includes('Fresh Workspace Paper'), true);
      const mainSha = (readMain.value as {sha256: string}).sha256;

      // save file (CAS success + conflict + managed .bib refusal)
      const savedMain = await callOp(context, packageKey, 'save_runtime_manuscript_file', {
        request: {manuscriptId: newMsId, relativePath: 'main.tex', content: '\\documentclass{article}\n\\begin{document}Hi\\end{document}\n', expectedSha256: mainSha},
      }, 'req-save-main-1');
      assert.equal(savedMain.ok, true, savedMain.ok ? '' : JSON.stringify(savedMain.error));
      const savedMainSha = (savedMain.value as {sha256: string}).sha256;

      const staleSave = await callOp(context, packageKey, 'save_runtime_manuscript_file', {
        request: {manuscriptId: newMsId, relativePath: 'main.tex', content: 'stale', expectedSha256: mainSha},
      }, 'req-save-main-stale');
      assert.equal(staleSave.ok, false);
      assert.equal(staleSave.error.code, 'file_conflict');

      const bibRefused = await callOp(context, packageKey, 'save_runtime_manuscript_file', {
        request: {manuscriptId: newMsId, relativePath: 'references.bib', content: '@article{a}', expectedSha256: null},
      }, 'req-save-bib');
      assert.equal(bibRefused.ok, false);
      assert.equal(bibRefused.error.code, 'managed_bibliography');

      // create file + duplicate conflict + .ranote indexing via core.notes.analyzeDocument
      const createdSub = await callOp(context, packageKey, 'create_runtime_manuscript_file', {
        manuscriptId: newMsId, relativePath: 'chapters/intro.tex', content: '\\section{Intro}\n',
      }, 'req-create-file-1');
      assert.equal(createdSub.ok, true, createdSub.ok ? '' : JSON.stringify(createdSub.error));

      const dupSub = await callOp(context, packageKey, 'create_runtime_manuscript_file', {
        manuscriptId: newMsId, relativePath: 'chapters/intro.tex', content: 'dup',
      }, 'req-create-file-dup');
      assert.equal(dupSub.ok, false);
      assert.equal(dupSub.error.code, 'file_conflict');

      const createdNote = await callOp(context, packageKey, 'create_runtime_manuscript_file', {
        manuscriptId: newMsId,
        relativePath: 'outline.ranote',
        content: JSON.stringify({schemaVersion: 1, noteId: 'wn-1', blocks: [{id: 'b1', type: 'paragraph', props: {}, content: {kind: 'inline', items: [{type: 'text', text: 'Writing Outline', styles: []}]}, children: []}]}),
      }, 'req-create-ranote');
      assert.equal(createdNote.ok, true, createdNote.ok ? '' : JSON.stringify(createdNote.error));
      await store.query(async db => {
        const row = await db.get<{state: string; note_id: string; error_cause: string | null}>(
          'select state, note_id, error_cause from writing_note_catalog where manuscript_id = ?1 and relative_path = ?2',
          newMsId, 'outline.ranote',
        );
        assert.equal(row?.state, 'ready', `error_cause=${row?.error_cause}`);
        assert.equal(row?.note_id, 'wn-1');
      });

      // directories: list, create, rename (cascades files & session), delete
      const dirs0 = await callOp(context, packageKey, 'list_runtime_manuscript_directories', {manuscriptId: newMsId});
      assert.equal(dirs0.ok, true, dirs0.ok ? '' : JSON.stringify(dirs0.error));
      assert.deepEqual(dirs0.value, [{relativePath: 'chapters'}]);

      const mkDir = await callOp(context, packageKey, 'create_runtime_manuscript_directory', {manuscriptId: newMsId, relativePath: 'figures'}, 'req-mkdir-1');
      assert.equal(mkDir.ok, true, mkDir.ok ? '' : JSON.stringify(mkDir.error));
      assert.deepEqual(mkDir.value, {relativePath: 'figures'});

      await callOp(context, packageKey, 'save_runtime_writing_session', {
        draft: {manuscriptId: newMsId, openPaths: ['chapters/intro.tex'], activePath: 'chapters/intro.tex', cursorState: {'chapters/intro.tex': {line: 1}}, layoutState: {}},
      }, 'req-ms-sess-1');

      const renDir = await callOp(context, packageKey, 'rename_runtime_manuscript_directory', {
        manuscriptId: newMsId, fromPath: 'chapters', toPath: 'sections',
      }, 'req-rendir-1');
      assert.equal(renDir.ok, true, renDir.ok ? '' : JSON.stringify(renDir.error));

      const sessAfterDir = await callOp(context, packageKey, 'get_runtime_writing_session', {manuscriptId: newMsId});
      assert.equal(sessAfterDir.ok, true);
      assert.equal((sessAfterDir.value as {activePath: string}).activePath, 'sections/intro.tex');

      const delDir = await callOp(context, packageKey, 'delete_runtime_manuscript_directory', {manuscriptId: newMsId, relativePath: 'figures'}, 'req-deldir-1');
      assert.equal(delDir.ok, true, delDir.ok ? '' : JSON.stringify(delDir.error));

      // rename file & update manuscript & delete file (root refused)
      const renFile = await callOp(context, packageKey, 'rename_runtime_manuscript_file', {
        manuscriptId: newMsId, fromPath: 'sections/intro.tex', toPath: 'sections/background.tex',
      }, 'req-renfile-1');
      assert.equal(renFile.ok, true, renFile.ok ? '' : JSON.stringify(renFile.error));

      const updatedMs = await callOp(context, packageKey, 'update_runtime_manuscript', {
        request: {manuscriptId: newMsId, title: 'Renamed Workspace Paper', rootPath: 'sections/background.tex'},
      }, 'req-upd-ms-1');
      assert.equal(updatedMs.ok, true, updatedMs.ok ? '' : JSON.stringify(updatedMs.error));
      assert.equal((updatedMs.value as {title: string; rootPath: string}).title, 'Renamed Workspace Paper');
      assert.equal((updatedMs.value as {rootPath: string}).rootPath, 'sections/background.tex');

      const delRootRefused = await callOp(context, packageKey, 'delete_runtime_manuscript_file', {
        manuscriptId: newMsId, relativePath: 'sections/background.tex',
      }, 'req-del-root');
      assert.equal(delRootRefused.ok, false);
      assert.equal(delRootRefused.error.code, 'invalid_input');

      const delFileOk = await callOp(context, packageKey, 'delete_runtime_manuscript_file', {
        manuscriptId: newMsId, relativePath: 'main.tex',
      }, 'req-del-main');
      assert.equal(delFileOk.ok, true, delFileOk.ok ? '' : JSON.stringify(delFileOk.error));

      // is_runtime_manuscript_compile_current (matches sourceManifestHash excluding .ranote)
      const {createHash} = await import('node:crypto');
      const expectedManifestHash = createHash('sha256')
        .update('sections/background.tex').update(Buffer.from([0]))
        .update('\\section{Intro}\n').update(Buffer.from([0]))
        .digest('hex');
      const currentRunId = uuid('b');
      await store.query(async db => {
        await db.run(
          "insert into manuscript_compile_runs(id,manuscript_id,engine,root_path,status,input_hash,created_at) values(?1,?2,'pdflatex','sections/background.tex','succeeded',?3,?4)",
          [currentRunId, newMsId, expectedManifestHash, at],
        );
      });
      const isCur1 = await callOp(context, packageKey, 'is_runtime_manuscript_compile_current', {runId: currentRunId});
      assert.equal(isCur1.ok, true, isCur1.ok ? '' : JSON.stringify(isCur1.error));
      assert.equal(isCur1.value, true);

      // Edit tex file -> compile run becomes stale!
      await callOp(context, packageKey, 'save_runtime_manuscript_file', {
        request: {manuscriptId: newMsId, relativePath: 'sections/background.tex', content: '\\section{Changed}\n', expectedSha256: null},
      }, 'req-save-bg');
      const isCur2 = await callOp(context, packageKey, 'is_runtime_manuscript_compile_current', {runId: currentRunId});
      assert.equal(isCur2.ok, true);
      assert.equal(isCur2.value, false);

      // delete_runtime_manuscript (refused while active -> archive -> succeeds and removes files)
      const createdTemp = await callOp(context, packageKey, 'create_runtime_manuscript', {
        draft: {projectId, title: 'Disposable Manuscript', rootPath: null},
      }, 'req-create-disp');
      assert.equal(createdTemp.ok, true);
      const dispId = (createdTemp.value as {id: string}).id;

      const delActive = await callOp(context, packageKey, 'delete_runtime_manuscript', {manuscriptId: dispId}, 'req-del-active');
      assert.equal(delActive.ok, false);
      assert.equal(delActive.error.code, 'invalid_input');

      await callOp(context, packageKey, 'archive_runtime_manuscript', {manuscriptId: dispId}, 'req-arch-disp');
      const delOk = await callOp(context, packageKey, 'delete_runtime_manuscript', {manuscriptId: dispId}, 'req-del-disp');
      assert.equal(delOk.ok, true, delOk.ok ? '' : JSON.stringify(delOk.error));
      const readDeleted = await callOp(context, packageKey, 'get_runtime_manuscript', {manuscriptId: dispId});
      assert.equal(readDeleted.ok, false);
      assert.equal(readDeleted.error.code, 'not_found');

      // 34-35. import & read writing-note asset
      const assetBytes = [137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4];
      const importedAsset = await callOp(context, packageKey, 'import_runtime_writing_note_asset', {
        manuscriptId: newMsId, displayName: 'fig.png', mimeType: 'image/png', bytes: assetBytes,
      }, 'req-asset-1');
      assert.equal(importedAsset.ok, true, importedAsset.ok ? '' : JSON.stringify(importedAsset.error));
      const assetId = (importedAsset.value as {assetId: string; displayName: string}).assetId;
      assert.equal((importedAsset.value as {displayName: string}).displayName, `${assetId}.png`);

      const readAsset = await callOp(context, packageKey, 'read_runtime_writing_note_asset', {manuscriptId: newMsId, assetId});
      assert.equal(readAsset.ok, true, readAsset.ok ? '' : JSON.stringify(readAsset.error));
      assert.deepEqual(readAsset.value, assetBytes);

      // 36-38. REAL LaTeX compile + PDF readback + forward & inverse SyncTeX via core.process + core.workspace-files + core.content-objects!
      const texPaper = await callOp(context, packageKey, 'create_runtime_manuscript', {
        draft: {projectId, title: 'Live Compile Paper', rootPath: null},
      }, 'req-create-tex');
      assert.equal(texPaper.ok, true);
      const texMsId = (texPaper.value as {id: string}).id;
      await callOp(context, packageKey, 'save_runtime_manuscript_file', {
        request: {
          manuscriptId: texMsId,
          relativePath: 'main.tex',
          content: '\\documentclass{article}\n\\begin{document}\nHello PluginBackend LaTeX Compile and SyncTeX!\n\\end{document}\n',
          expectedSha256: null,
        },
      }, 'req-save-tex');

      const badEngine = await callOp(context, packageKey, 'start_runtime_manuscript_compile', {
        manuscriptId: texMsId, engine: 'badengine',
      }, 'req-compile-bad-engine');
      assert.equal(badEngine.ok, false);
      assert.equal(badEngine.error.code, 'invalid_input');

      const hasPdflatex = (toolchain.value as {supportedEngines: string[]}).supportedEngines.includes('pdflatex');
      if (hasPdflatex) {
        const compiled = await callOp(context, packageKey, 'start_runtime_manuscript_compile', {
          manuscriptId: texMsId, engine: 'pdflatex', options: {stopOnFirstError: true, draft: false, fromScratch: false},
        }, 'req-compile-real-1');
        assert.equal(compiled.ok, true, compiled.ok ? '' : JSON.stringify(compiled.error));
        const runVal = compiled.value as {id: string; status: string; artifacts: {kind: string; byteSize: number}[]};
        assert.equal(runVal.status, 'succeeded', JSON.stringify(compiled.value));
        assert.equal(runVal.artifacts.some(a => a.kind === 'pdf' && a.byteSize > 100), true);
        assert.equal(runVal.artifacts.some(a => a.kind === 'synctex'), true);

        const compiledPdf = await callOp(context, packageKey, 'read_runtime_manuscript_compile_pdf', {runId: runVal.id});
        assert.equal(compiledPdf.ok, true, compiledPdf.ok ? '' : JSON.stringify(compiledPdf.error));
        assert.equal(Buffer.from(compiledPdf.value as number[]).subarray(0, 5).toString('utf8'), '%PDF-');

        const compiledCur = await callOp(context, packageKey, 'is_runtime_manuscript_compile_current', {runId: runVal.id});
        assert.equal(compiledCur.ok, true);
        assert.equal(compiledCur.value, true);

        const forward = await callOp(context, packageKey, 'forward_runtime_manuscript_synctex', {
          runId: runVal.id, relativePath: 'main.tex', line: 3, column: 1,
        });
        assert.equal(forward.ok, true, forward.ok ? '' : JSON.stringify(forward.error));
        const fwdLoc = (forward.value as {page: number; x: number; y: number}[])[0];
        assert.ok(fwdLoc && fwdLoc.page === 1, JSON.stringify(forward.value));

        const inverse = await callOp(context, packageKey, 'inverse_runtime_manuscript_synctex', {
          runId: runVal.id, page: fwdLoc.page, x: fwdLoc.x, y: fwdLoc.y,
        });
        assert.equal(inverse.ok, true, inverse.ok ? '' : JSON.stringify(inverse.error));
        assert.equal((inverse.value as {relativePath: string; line: number}[])[0]?.relativePath, 'main.tex');
      }

      // 39-43. export asset, export PDF, export source directory, prepare & query writing note catalog
      const exportDir = path.join(root, 'exports');
      await mkdir(exportDir, {recursive: true});
      const expAsset = await callOp(context, packageKey, 'export_runtime_writing_note_asset', {
        manuscriptId: newMsId, assetId, destinationPath: path.join(exportDir, 'fig-out.png'),
      });
      assert.equal(expAsset.ok, true, expAsset.ok ? '' : JSON.stringify(expAsset.error));
      assert.deepEqual(Array.from(await readFile((expAsset.value as {destinationPath: string}).destinationPath)), assetBytes);

      const expPdf = await callOp(context, packageKey, 'export_runtime_manuscript_pdf', {
        manuscriptId, destinationPath: path.join(exportDir, 'paper.pdf'), renameOnConflict: true,
      });
      assert.equal(expPdf.ok, true, expPdf.ok ? '' : JSON.stringify(expPdf.error));
      assert.equal((await readFile((expPdf.value as {destinationPath: string}).destinationPath, 'utf8')).startsWith('%PDF-'), true);

      const expManagedRefused = await callOp(context, packageKey, 'export_runtime_manuscript_pdf', {
        manuscriptId, destinationPath: path.join(dataDir, 'escaped.pdf'), renameOnConflict: true,
      });
      assert.equal(expManagedRefused.ok, false);
      assert.equal(expManagedRefused.error.code, 'unsafe_path');

      const expSrc = await callOp(context, packageKey, 'export_runtime_manuscript_source', {
        manuscriptId: newMsId, destinationPath: path.join(exportDir, 'src-copy'), renameOnConflict: true,
      });
      assert.equal(expSrc.ok, true, expSrc.ok ? '' : JSON.stringify(expSrc.error));
      assert.ok((expSrc.value as {fileCount: number}).fileCount >= 2);

      // Prepare & query writing note catalog (outline.ranote created earlier on newMsId)
      await store.query(db => db.run("update writing_note_catalog set state = 'pending' where manuscript_id = ?1 and relative_path = 'outline.ranote'", [newMsId]));
      const prepCat = await callOp(context, packageKey, 'prepare_runtime_writing_note_catalog', {retryErrors: false, scope: 'active'}, 'req-prep-cat-1');
      assert.equal(prepCat.ok, true, prepCat.ok ? '' : JSON.stringify(prepCat.error));
      assert.equal((prepCat.value as {processedCount: number; pendingCount: number}).processedCount, 1);
      assert.equal((prepCat.value as {pendingCount: number}).pendingCount, 0);

      const queriedCat = await callOp(context, packageKey, 'query_runtime_writing_note_catalog', {
        query: {category: 'all', view: 'recent', search: 'outline', limit: 20, cursor: null, sort: {field: 'updatedAt', direction: 'descending'}},
      });
      assert.equal(queriedCat.ok, true, queriedCat.ok ? '' : JSON.stringify(queriedCat.error));
      assert.equal((queriedCat.value as {items: {target: {path: string}}[]}).items.some(item => item.target.path === 'outline.ranote'), true);
      void savedMainSha;
    } finally {
      await dataService.shutdown();
      await store.sharedAgentConnection().close();
    }
  }

  // Phase 2: cold reopen verifies persistence and receipt replay without native service.
  {
    const {dataService, store, context, packageKey} = await openRuntime();
    try {
      const session = await callOp(context, packageKey, 'get_runtime_writing_session', {manuscriptId});
      assert.equal(session.ok, true);
      assert.equal((session.value as {activePath: string}).activePath, 'main.tex');

      const drafts = await callOp(context, packageKey, 'list_runtime_manuscript_recovery_drafts', {manuscriptId});
      assert.equal(drafts.ok, true);
      assert.deepEqual((drafts.value as {relativePath: string}[]).map(item => item.relativePath), ['notes.tex']);

      const replayAfterReopen = await callOp(context, packageKey, 'restore_runtime_manuscript', {manuscriptId}, 'req-restore-1');
      assert.equal(replayAfterReopen.ok, true);
      assert.equal((replayAfterReopen.value as {status: string}).status, 'active');
    } finally {
      await dataService.shutdown();
      await store.sharedAgentConnection().close();
    }
  }

  console.log(JSON.stringify({
    status: 'passed',
    operationsVerified: WRITING_BACKEND_OPERATIONS.length,
    nativeServiceRegistered: false,
    coldReopenVerified: true,
  }));
} finally {
  await projection.close();
  await rm(root, {recursive: true, force: true});
}
