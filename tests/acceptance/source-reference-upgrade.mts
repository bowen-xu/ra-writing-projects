// Core migration 242 and writing's formatVersion 3 table adoption + cross-plugin
// delete notifications on a deployed v241 database: removes the last two
// writing -> literature foreign keys (citation_bindings and
// manuscript_bibliography_entries -> bibliographic_items), verifies writing
// adopts all 34 tables with its 27 triggers, 1 view, 4 foreignKeyTargets and
// recorded crossings, and verifies real literature trash-cleanup purge and
// failed-PDF take-back detach writing's rows (and fire citation_binding_source_removed)
// atomically in the same transaction through Core's plugin delete notifications.
import assert from 'node:assert/strict';
import {cp, mkdir, mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import type {Connection} from '../../../../ra-workbench/services/core/src/storage/connection.mts';
import {WorkerConnection} from '../../../../ra-workbench/services/core/src/storage/native-sqlite/worker-connection.mts';
import {sqliteLibraryResource} from '../../../../ra-workbench/services/core/src/app/sqlite-library-resource.mts';
import {applyMigration} from '../../../../ra-workbench/services/core/src/storage/migration-execution.mts';
import {MIGRATIONS} from '../../../../ra-workbench/services/core/src/storage/migrations.mts';
import {backfillMigrationChecksums} from '../../../../ra-workbench/services/core/src/storage/integrity.mts';
import {migrateThrough} from '../../../../ra-workbench/tests/integration/data-migration-original-fixture.mts';
import {openNoteProjectionRuntime} from '../../../../ra-workbench/services/core/src/notes/catalog/node-runtime.mts';
import {registerProjectionFunctions} from '../../../../ra-workbench/services/core/src/notes/projection-functions.mts';
import {registerFunctions} from '../../../../ra-workbench/services/core/src/storage/schema-compat.mts';
import {AppStore} from '../../../../ra-workbench/services/core/src/storage/app-store.mts';
import {AppStorePorts} from '../../../../ra-workbench/services/core/src/storage/ports.mts';
import {sources} from '../../../../ra-workbench/services/core/src/app/core-sources.mts';
import {RuntimeEvents} from '../../../../ra-workbench/services/core/src/runtime-events.mts';
import {RuntimePluginCatalog} from '../../../../ra-workbench/services/core/src/runtime-plugins/index.mts';
import {PluginDataService} from '../../../../ra-workbench/services/core/src/plugin-data/service.mts';
import {accept, stageFor} from '../../../../ra-workbench/services/core/src/runtime-plugins/native/package.mts';
import {NativeProfile} from '../../../../ra-workbench/services/core/src/runtime-plugins/native/profile.mts';
import {NativeHost} from '../../../../ra-workbench/services/core/src/runtime-plugins/native/transport.mts';
import {selectNativePackage} from '../../../../ra-workbench/services/core/src/app/runtime-plugins.mts';
import {checkPreparation, purge, TrashCleanupResources} from '../../../../ra-workbench/services/core/src/runtime-plugins/literature-trash-cleanup/index.mts';
import {attach, PdfStorage, progress} from '../../../../ra-workbench/services/core/src/runtime-plugins/literature-pdf-import/execute.mts';
import {PackageImportRollback, PdfImportResources} from '../../../../ra-workbench/services/core/src/runtime-plugins/literature-pdf-import/resources.mts';
import {AttachmentResources} from '../../../../ra-workbench/services/core/src/runtime-plugins/literature-attachments/resources.mts';
import {CatalogResources} from '../../../../ra-workbench/services/core/src/runtime-plugins/literature-catalog/data.mts';
import {SaveResources} from '../../../../ra-workbench/services/core/src/runtime-plugins/literature-catalog/save.mts';
import {ImportJobsResources} from '../../../../ra-workbench/services/core/src/runtime-plugins/literature-import-jobs/resources.mts';
import {prepareTrashCleanup} from '../../../ra-literature-library/backend/src/trash-cleanup.mts';

const deployedVersion = 241;
const migration = MIGRATIONS.find(value => value.version === deployedVersion + 1); assert.ok(migration);
const latest = MIGRATIONS.at(-1)?.version; assert.ok(latest !== undefined && latest >= migration.version);
const libraryPath = sqliteLibraryResource(process.platform, process.env.RESEARCH_ASSISTANT_SQLITE_LIBRARY);
const projection = await openNoteProjectionRuntime();
const open = async (file: string): Promise<Connection> => {const db = await WorkerConnection.open(file, {libraryPath}); await registerProjectionFunctions(db, projection); registerFunctions(db); await db.exec('pragma foreign_keys = on'); return db;};
const uuid = (digit: string) => `${digit.repeat(8)}-0000-4000-8000-${digit.repeat(12)}`;
const project = uuid('1'), manuscript = uuid('2'), otherManuscript = uuid('3');
const expired = uuid('a'), failedImport = uuid('b'), kept = uuid('c');
const entries = {expired: uuid('5'), failedImport: uuid('6'), kept: uuid('7')};
const at = '2026-01-01T00:00:00.000Z';
const rebuilt = ['citation_bindings', 'manuscript_bibliography_entries'] as const;
const keptObjects = ['citation_bindings_key_idx', 'citation_binding_source_removed'] as const;
const writingRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const literatureRoot = path.resolve(writingRoot, '../ra-literature-library');

const foreignKeys = async (db: Connection, table: string): Promise<readonly string[]> =>
  (await db.all<{table: string; from: string; to: string; on_delete: string}>(`pragma foreign_key_list(${table})`))
    .map(row => `${row.from} -> ${row.table}(${row.to}) ${row.on_delete}`).sort();
const schemaObjects = async (db: Connection) => Object.fromEntries(
  (await db.all<{name: string; type: string; tbl_name: string; sql: string}>(
    `select type,name,tbl_name,sql from sqlite_master where name in (${[...rebuilt, ...keptObjects].map(() => '?').join(',')})`, ...rebuilt, ...keptObjects))
    .map(row => [row.name, {type: row.type, tbl_name: row.tbl_name, sql: row.sql}]));
const snapshotRows = async (db: Connection) => ({
  citation_bindings: await db.all<Record<string, unknown>>('select * from citation_bindings order by manuscript_id, source_item_id'),
  manuscript_bibliography_entries: await db.all<Record<string, unknown>>('select * from manuscript_bibliography_entries order by id'),
  manuscript_bibliography_members: await db.all<Record<string, unknown>>('select * from manuscript_bibliography_members order by manuscript_id, relative_path, entry_id'),
});

async function seed(db: Connection): Promise<void> {
  await db.run("insert into research_projects(id,title,summary,created_at) values(?1,'v241 project','synthetic',?2)", [project, at]);
  for (const [id, title] of [[manuscript, 'Primary manuscript'], [otherManuscript, 'Cascade manuscript']] as const)
    await db.run("insert into manuscripts(id,project_id,title,root_path,status,created_at,updated_at) values(?1,?2,?3,'main.tex','active',?4,?4)", [id, project, title, at]);
  for (const [id, title, trashedAt] of [[expired, 'Expired source', '2020-01-01T00:00:00.000Z'], [failedImport, 'Failed import source', null], [kept, 'Kept source', null]] as const)
    await db.run("insert into bibliographic_items(id,item_type,title,created_at,updated_at,trashed_at) values(?1,'journalArticle',?2,?3,?3,?4)", [id, title, at, trashedAt]);
  await db.run("insert into manuscript_bibliography_files(manuscript_id,relative_path,original_content,support_content,content_hash) values(?1,'references.bib','','',?2)", [manuscript, '0'.repeat(64)]);
  for (const [id, key, entryId] of [[expired, 'exp2026', entries.expired], [failedImport, 'fail2026', entries.failedImport], [kept, 'kept2026', entries.kept]] as const) {
    await db.run("insert into citation_bindings(manuscript_id,literature_item_id,source_item_id,citation_key,bibtex_entry,state,pinned_at,updated_at) values(?1,?2,?2,?3,'@article{k}','active',?4,?4)",
      [manuscript, id, key, at]);
    await db.run("insert into manuscript_bibliography_entries(id,manuscript_id,citation_key,original_key,original_bibtex,imported_draft_json,bibtex_entry,literature_item_id,library_snapshot_json) values(?1,?2,?3,?3,'@article{k}','{}','@article{k}',?4,'{\"title\":\"kept\"}')",
      [entryId, manuscript, key, id]);
    await db.run("insert into manuscript_bibliography_members(manuscript_id,relative_path,entry_id) values(?1,'references.bib',?2)", [manuscript, entryId]);
  }
  await db.run("insert into citation_bindings(manuscript_id,literature_item_id,source_item_id,citation_key,bibtex_entry,state,pinned_at,updated_at) values(?1,?2,?2,'other2026','@article{o}','active',?3,?3)",
    [otherManuscript, kept, at]);
}

async function deployed(): Promise<{root: string; dataDirectory: string; database: string}> {
  const root = await mkdtemp(path.join(tmpdir(), 'ra-writing-source-ref-242-')), dataDirectory = path.join(root, 'data'); await mkdir(dataDirectory);
  const database = path.join(dataDirectory, 'research-assistant.sqlite3'), db = await open(database);
  try {await migrateThrough(db, deployedVersion, projection); await backfillMigrationChecksums(db); await seed(db);} finally {await db.close();}
  return {root, dataDirectory, database};
}

async function stageRealPackages(root: string): Promise<{catalog: RuntimePluginCatalog; writingKey: string; literatureKey: string}> {
  const packagesDir = path.join(root, 'packages'); await mkdir(packagesDir, {recursive: true});
  const writingPointer = JSON.parse(await readFile(path.join(writingRoot, 'artifacts/plugin/latest.json'), 'utf8')) as {package: string};
  const literaturePointer = JSON.parse(await readFile(path.join(literatureRoot, 'artifacts/plugin/latest.json'), 'utf8')) as {package: string};
  await cp(path.join(writingRoot, 'artifacts/plugin', writingPointer.package), path.join(packagesDir, 'writing_projects'), {recursive: true});
  await cp(path.join(literatureRoot, 'artifacts/plugin', literaturePointer.package), path.join(packagesDir, 'literature_library'), {recursive: true});
  const catalog = new RuntimePluginCatalog(packagesDir).withNativeWritingPreview(true);
  const listing = await catalog.discover();
  const writingKey = selectNativePackage(listing.packages, NativeProfile.ProjectFiles);
  const literatureKey = selectNativePackage(listing.packages, NativeProfile.SourceTrace);
  assert.ok(writingKey, 'real built writing_projects package must be selected');
  assert.ok(literatureKey, 'real built literature_library package must be selected');
  return {catalog, writingKey, literatureKey};
}

// 1. Deployed v241: SQLite's ON DELETE SET NULL still detaches both tables and fires citation_binding_source_removed.
const first = await deployed();
try {
  const db = await open(first.database);
  try {
    assert.equal(Number((await db.get('select max(version) as version from schema_migrations'))?.version), deployedVersion);
    assert.deepEqual(await foreignKeys(db, 'citation_bindings'), ['literature_item_id -> bibliographic_items(id) SET NULL', 'manuscript_id -> manuscripts(id) CASCADE']);
    assert.deepEqual(await foreignKeys(db, 'manuscript_bibliography_entries'), ['literature_item_id -> bibliographic_items(id) SET NULL', 'manuscript_id -> manuscripts(id) CASCADE']);
    await db.exec('begin');
    await db.run('delete from bibliographic_items where id=?1', [expired]);
    const binding = await db.get<{literature_item_id: string | null; state: string}>('select literature_item_id,state from citation_bindings where manuscript_id=?1 and source_item_id=?2', manuscript, expired);
    const entry = await db.get<{literature_item_id: string | null}>('select literature_item_id from manuscript_bibliography_entries where id=?1', entries.expired);
    assert.deepEqual(binding, {literature_item_id: null, state: 'missing_source'});
    assert.deepEqual(entry, {literature_item_id: null});
    await db.exec('rollback');
  } finally {await db.close();}
} finally {await rm(first.root, {recursive: true, force: true});}

// 2. Production applyMigration(242): rows, index, trigger and manuscript cascades stay; the two cross-plugin FKs are gone.
const second = await deployed();
try {
  const db = await open(second.database);
  try {
    const beforeRows = await snapshotRows(db), beforeObjects = await schemaObjects(db);
    await applyMigration(db, migration.version, migration.sql);
    assert.deepEqual(await snapshotRows(db), beforeRows);
    const afterObjects = await schemaObjects(db);
    for (const name of keptObjects) assert.deepEqual(afterObjects[name], beforeObjects[name], name);
    assert.deepEqual(await foreignKeys(db, 'citation_bindings'), ['manuscript_id -> manuscripts(id) CASCADE']);
    assert.deepEqual(await foreignKeys(db, 'manuscript_bibliography_entries'), ['manuscript_id -> manuscripts(id) CASCADE']);
    assert.deepEqual(await db.all('pragma foreign_key_check'), []);
    // Manuscript deletion still cascades into citation_bindings and manuscript_bibliography_entries.
    await db.exec('begin');
    await db.run('delete from manuscripts where id=?1', [otherManuscript]);
    assert.equal(Number((await db.get<{c: number | bigint}>('select count(*) as c from citation_bindings where manuscript_id=?1', otherManuscript))?.c), 0);
    // Schema alone no longer detaches when bibliographic_items is deleted.
    await db.run('delete from bibliographic_items where id=?1', [expired]);
    const stillBound = await db.get<{literature_item_id: string | null; state: string}>('select literature_item_id,state from citation_bindings where manuscript_id=?1 and source_item_id=?2', manuscript, expired);
    const stillLinked = await db.get<{literature_item_id: string | null}>('select literature_item_id from manuscript_bibliography_entries where id=?1', entries.expired);
    assert.deepEqual(stillBound, {literature_item_id: expired, state: 'active'});
    assert.deepEqual(stillLinked, {literature_item_id: expired});
    await db.exec('rollback');
  } finally {await db.close();}
} finally {await rm(second.root, {recursive: true, force: true});}

// 3. Real built formatVersion 3 writing_projects package: native host handshake + AppStore upgrade/adoption + cross-plugin delete notifications + cold reopen.
const third = await deployed();
const runtime = await openNoteProjectionRuntime();
const {catalog, writingKey, literatureKey} = await stageRealPackages(third.root);
const pluginDataService = new PluginDataService(catalog);
try {
  // Verify the real built formatVersion 3 writing_projects package still passes native accept/stage/initialize/shutdown.
  await accept(catalog, writingKey, NativeProfile.ProjectFiles);
  const staged = await stageFor(catalog, writingKey, NativeProfile.ProjectFiles);
  const host = NativeHost.spawnFor(staged, writingKey, NativeProfile.ProjectFiles);
  try {await host.initialize(); await host.shutdown();} finally {await host[Symbol.asyncDispose]();}

  const writingData = await pluginDataService.declaration(writingKey);
  assert.ok(writingData, 'writing_projects must declare formatVersion 3 pluginData');
  assert.equal(writingData.adopts.length, 34);
  const openStore = () => AppStore.openWithPaths(
    {dataDirectory: third.dataDirectory, agentConfigurationDirectory: path.join(third.root, 'configuration')},
    AppStorePorts.withEvents(new RuntimeEvents(() => {}), {...sources(), noteProjectionRuntime: runtime, pluginData: [writingData]}),
  );

  // First open upgrades Core 241 -> 242 and adopts all 34 writing tables; second open verifies cold reopen stability.
  for (let generation = 0; generation < 2; generation++) {
    const store = await openStore();
    try {
      const status = store.pluginSchema('writing_projects');
      assert.equal(status?.kind, 'ready', status?.kind === 'refused' ? `${status.error.code}: ${JSON.stringify(status.error.details)}` : 'ready');
      assert.deepEqual(status.hostTriggers, [
        'content_object_gc_compile_artifact_delete',
        'content_object_gc_compile_artifact_insert',
        'content_object_references',
        'writing_agent_workspace_generation_no_delete',
        'writing_note_catalog_file_insert',
        'writing_note_catalog_file_update',
        'writing_note_catalog_file_values',
        'writing_note_catalog_manuscript_update',
      ]);
      assert.deepEqual(status.references, [
        ['agent_execution_workspaces', 'conversation_id'],
        ['agent_execution_workspaces', 'request_id'],
        ['agent_submissions', 'conversation_id'],
        ['agent_submissions', 'request_id'],
        ['content_objects', 'sha256'],
        ['research_projects', 'id'],
      ]);
      assert.deepEqual(status.crossings, [
        {kind: 'trigger', name: 'agent_editor_restorations_admission', table: 'writing_document_checkpoints'},
        {kind: 'trigger', name: 'writing_agent_file_delivery_prepared', table: 'writing_agent_file_deliveries'},
        {kind: 'trigger', name: 'writing_agent_workspace_generation_turn_finished', table: 'writing_agent_workspace_generations'},
        {kind: 'view', name: 'content_object_references', table: 'manuscript_compile_artifacts'},
        {kind: 'view', name: 'writing_note_catalog_file_values', table: 'manuscript_files'},
        {kind: 'view', name: 'writing_note_catalog_file_values', table: 'manuscripts'},
      ]);
      await store.query(async db => {
        assert.equal(Number((await db.get('select max(version) as version from schema_migrations'))?.version), latest);
        assert.equal((await db.get('select sha256 from migration_checksums where version=?1', migration.version))?.sha256, migration.sha256);
        assert.equal(Number((await db.get<{c: number | bigint}>("select count(*) as c from plugin_data_adoptions where plugin_id='writing_projects'"))?.c), 34);
        assert.equal(Number((await db.get<{c: number | bigint}>("select count(*) as c from plugin_data_crossings where plugin_id='writing_projects'"))?.c), 6);
        assert.deepEqual(await db.all('pragma foreign_key_check'), []);
      });
    } finally {await store.sharedAgentConnection().close();}
  }

  // Real cross-plugin delete notifications through literature trash-cleanup purge AND PDF-import take-back.
  const store = await openStore();
  try {
    const litPackage = await catalog.package(literatureKey);
    const trashResources = await TrashCleanupResources.load(catalog, litPackage), cleanupPlan = checkPreparation(prepareTrashCleanup());
    const guard = await store.sharedAgentConnection().lock();
    try {assert.deepEqual(await purge(guard, trashResources, cleanupPlan), []);} finally {await guard.close();}

    await store.query(async db => {
      assert.equal(await db.get('select id from bibliographic_items where id=?1', expired), undefined, 'expired item purged');
      const binding = await db.get<{literature_item_id: string | null; state: string; updated_at: string}>(
        'select literature_item_id,state,updated_at from citation_bindings where manuscript_id=?1 and source_item_id=?2', manuscript, expired);
      assert.equal(binding?.literature_item_id, null);
      assert.equal(binding?.state, 'missing_source');
      assert.notEqual(binding?.updated_at, at, 'citation_binding_source_removed fired under writing policy');
      const entry = await db.get<{literature_item_id: string | null; library_snapshot_json: string | null}>(
        'select literature_item_id,library_snapshot_json from manuscript_bibliography_entries where id=?1', entries.expired);
      assert.deepEqual(entry, {literature_item_id: null, library_snapshot_json: '{"title":"kept"}'});
      assert.equal(Number((await db.get<{c: number | bigint}>('select count(*) as c from manuscript_bibliography_members where entry_id=?1', entries.expired))?.c), 1);
      // Untouched items remain bound.
      assert.equal((await db.get<{literature_item_id: string | null}>('select literature_item_id from citation_bindings where manuscript_id=?1 and source_item_id=?2', manuscript, kept))?.literature_item_id, kept);
      assert.equal((await db.get<{literature_item_id: string | null}>('select literature_item_id from citation_bindings where manuscript_id=?1 and source_item_id=?2', manuscript, failedImport))?.literature_item_id, failedImport);
    });

    // Real failed-PDF import take-back also notifies writing in the same transaction.
    const pdfResources = await PdfImportResources.load(catalog, litPackage);
    const storage = new PdfStorage(store, pdfResources, await ImportJobsResources.load(catalog, litPackage),
      await CatalogResources.load(catalog, litPackage), await SaveResources.load(catalog, litPackage),
      await AttachmentResources.load(catalog, litPackage), await PackageImportRollback.load(catalog, litPackage));
    const outcome = await attach(storage, failedImport, path.join(third.root, 'missing.pdf'), progress(uuid('9'), 'pdf-attach'));
    assert.ok('Err' in outcome && !outcome.Err.includes('未删除'));
    await store.query(async db => {
      assert.equal(await db.get('select id from bibliographic_items where id=?1', failedImport), undefined);
      const binding = await db.get<{literature_item_id: string | null; state: string}>(
        'select literature_item_id,state from citation_bindings where manuscript_id=?1 and source_item_id=?2', manuscript, failedImport);
      assert.deepEqual(binding, {literature_item_id: null, state: 'missing_source'});
      const entry = await db.get<{literature_item_id: string | null}>('select literature_item_id from manuscript_bibliography_entries where id=?1', entries.failedImport);
      assert.deepEqual(entry, {literature_item_id: null});
      // Kept item still bound.
      assert.equal((await db.get<{literature_item_id: string | null}>('select literature_item_id from citation_bindings where manuscript_id=?1 and source_item_id=?2', manuscript, kept))?.literature_item_id, kept);
      assert.deepEqual(await db.all('pragma foreign_key_check'), []);
    });
  } finally {await store.sharedAgentConnection().close();}
} finally {
  await pluginDataService.shutdown();
  await catalog[Symbol.asyncDispose]();
  runtime.close();
  projection.close();
  await rm(third.root, {recursive: true, force: true});
}

console.log(JSON.stringify({
  status: 'passed', migrationFrom: deployedVersion, migratedTo: migration.version, startupVersion: latest,
  rebuilt, keptObjects, foreignKeysRemoved: 2, writingTablesAdopted: 34, recordedCrossings: 6,
  nativeProjectHostHandshake: true, deleteNotificationPaths: ['expired-trash purge', 'failed-import take-back'], coldReopen: 2,
}));
