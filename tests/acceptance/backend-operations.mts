// End-to-end acceptance test for writing_projects' formatVersion 3 PluginBackend
// executing its 14 pure-SQL operations through Core's dispatchPluginOperation
// and PluginDataService WITHOUT PluginNativeOperationService registered.
import assert from 'node:assert/strict';
import {cp, mkdir, mkdtemp, readFile, rm} from 'node:fs/promises';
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
import {WRITING_BACKEND_OPERATIONS, WRITING_PROJECT_FILES_CAPABILITY} from '../../backend/src/statements.ts';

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
    await db.run("insert into citation_bindings(manuscript_id,literature_item_id,source_item_id,citation_key,bibtex_entry,state,pinned_at,updated_at) values(?1,?2,?2,'smith2026','@article{smith2026}','active',?3,?3)", [manuscriptId, sourceItemId, at]);
    await db.run("insert into managed_bibliographies(manuscript_id,relative_path,content_hash,generated_at,status) values(?1,'references.bib',?2,?3,'ready')", [manuscriptId, 'c'.repeat(64), at]);
    await db.run("insert into manuscript_compile_runs(id,manuscript_id,engine,root_path,status,raw_output,exit_code,started_at,finished_at,created_at) values(?1,?2,'pdflatex','main.tex','succeeded','ok',0,?3,?3,'2026-12-01T00:00:01.000Z')", [runOldId, manuscriptId, at]);
    await db.run("insert into manuscript_compile_runs(id,manuscript_id,engine,root_path,status,raw_output,exit_code,started_at,finished_at,created_at) values(?1,?2,'xelatex','main.tex','succeeded','pdf-ok',0,?3,?3,'2026-12-01T00:00:02.000Z')", [runPdfId, manuscriptId, at]);
    await db.run("insert into content_objects(sha256,relative_path,mime_type,byte_size,created_at) values(?1,'objects/dd/pdf.bin','application/pdf',4096,?2)", ['d'.repeat(64), at]);
    await db.run("insert into manuscript_compile_artifacts(id,run_id,artifact_kind,content_sha256,cache_relative_path,byte_size) values(?1,?2,'pdf',?3,null,4096)", [uuid('8'), runPdfId, 'd'.repeat(64)]);
    await db.run("insert into manuscript_compile_runs(id,manuscript_id,engine,root_path,status,raw_output,exit_code,started_at,finished_at,created_at) values(?1,?2,'lualatex','main.tex','timed_out','timeout log',124,?3,?3,'2026-12-01T00:00:03.000Z')", [runTimedOutId, manuscriptId, at]);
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
      assert.equal((latestPdf.value as {artifacts: {byteSize: number}[]}).artifacts[0]?.byteSize, 4096);

      const noPdf = await callOp(context, packageKey, 'get_latest_pdf_runtime_manuscript_compile_run', {manuscriptId: otherManuscriptId});
      assert.equal(noPdf.ok, true);
      assert.equal(noPdf.value, null);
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
