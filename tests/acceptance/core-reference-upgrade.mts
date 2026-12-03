// Core migration 238 on a deployed v237 writing database whose Agent rows still
// refer to its manuscripts: the three foreign keys are removed in place, the
// rows, indexes and triggers stay as they were, and the Agent owners keep the
// two former rules when such a record is deleted. Runs on Node with the same
// Core source, SQLite library and store startup as the application.
import assert from 'node:assert/strict';
import {access} from 'node:fs/promises';
import {mkdir, mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import type {TestContext} from 'node:test';
import type {Connection} from '../../../../ra-workbench/services/core/src/storage/connection.mts';
import {WorkerConnection} from '../../../../ra-workbench/services/core/src/storage/native-sqlite/worker-connection.mts';
import {NativeSqliteError} from '../../../../ra-workbench/services/core/src/storage/native-sqlite/types.mts';
import {sqliteLibraryResource} from '../../../../ra-workbench/services/core/src/app/sqlite-library-resource.mts';
import {applyMigration} from '../../../../ra-workbench/services/core/src/storage/migration-execution.mts';
import {MIGRATIONS} from '../../../../ra-workbench/services/core/src/storage/migrations.mts';
import {backfillMigrationChecksums} from '../../../../ra-workbench/services/core/src/storage/integrity.mts';
import {migrateThrough} from '../../../../ra-workbench/tests/integration/data-migration-original-fixture.mts';
import {openNoteProjectionRuntime} from '../../../../ra-workbench/services/core/src/notes/catalog/node-runtime.mts';
import {AppStore} from '../../../../ra-workbench/services/core/src/storage/app-store.mts';
import {AppStorePorts} from '../../../../ra-workbench/services/core/src/storage/ports.mts';
import {sources} from '../../../../ra-workbench/services/core/src/app/core-sources.mts';
import {RuntimeEvents} from '../../../../ra-workbench/services/core/src/runtime-events.mts';
import {coreReferenceKeepers} from '../../../../ra-workbench/services/core/src/agent/repository/record-references.mts';
import {deleteProject} from '../../../../ra-workbench/services/core/src/runtime-plugins/project-files/files/deletion.mts';
import {NativeHostError} from '../../../../ra-workbench/services/core/src/runtime-plugins/native/diagnostics.mts';
import type {OutcomeState} from '../../../../ra-workbench/services/core/src/runtime-plugins/project-files/files/checkpoints.mts';
import {fixture as fileFixture, key} from '../../../../ra-workbench/services/core/tests/contracts/writing-file-mutations-fixture.mts';

const deployedVersion = 237;
const migration = MIGRATIONS.find(value => value.version === deployedVersion + 1); assert.ok(migration);
/** What the application's startup brings a deployed database to, migration 238 included. */
const latest = MIGRATIONS.at(-1)?.version; assert.ok(latest !== undefined && latest >= migration.version);
const libraryPath = sqliteLibraryResource(process.platform, process.env.RESEARCH_ASSISTANT_SQLITE_LIBRARY);
/** A cold connection of the application's worker; the application enables foreign keys at startup. */
const open = async (file: string): Promise<Connection> => {const db = await WorkerConnection.open(file, {libraryPath}); await db.exec('pragma foreign_keys = on'); return db;};
const uuid = (digit: string) => `${digit.repeat(8)}-0000-4000-8000-${digit.repeat(12)}`;
const referenced = uuid('1'), unreferred = uuid('2'), workspaced = uuid('3');
const conversation = uuid('a'), turn = uuid('b'), snapshot = uuid('c'), lease = uuid('d'), changeSet = uuid('e'), application = uuid('f');
const projectId = 'legacy-writing-project-237';
const rebuilt = ['agent_change_sets', 'agent_git_workspaces', 'agent_manuscript_instruction_trust'];
const kept = ['agent_change_sets_history_idx', 'agent_change_sets_immutable', 'agent_change_set_baseline_immutable',
  'agent_change_sets_submission_insert', 'agent_change_sets_submission_delete', 'agent_git_workspaces_manuscript_idx'];
const tables = [...rebuilt, 'agent_proposal_applications'];
const at = '2026-01-01T00:00:00.000Z';

async function seed(db: Connection, root: string): Promise<void> {
  await db.run("insert into research_projects(id,title,summary,created_at) values(?1,'Legacy v237 writing project','Synthetic legacy project',?2)", [projectId, at]);
  for (const [id, title] of [[referenced, 'Referenced by Agent rows'], [unreferred, 'Not referred by Agent rows'], [workspaced, 'Only a Git workspace']] as const)
    await db.run("insert into manuscripts(id,project_id,title,root_path,status,created_at,updated_at) values(?1,?2,?3,'main.tex','archived',?4,?4)", [id, projectId, title, at]);
  await db.run("insert into agent_conversations(id,title) values(?1,'Legacy v237 Agent conversation')", [conversation]);
  await db.run("insert into agent_submissions(conversation_id,request_id,turn_id,context_snapshot_id,schema_version,input_json) values(?1,'request-237',?2,?3,1,'{}')", [conversation, turn, snapshot]);
  await db.run("insert into agent_change_sets(id,conversation_id,request_id,turn_id,context_snapshot_id,manuscript_id,lease_id,manifest_hash,inventory_hash,schema_version,baseline_json) values(?1,?2,'request-237',?3,?4,?5,?6,?7,?8,1,'{\"kept\":true}')",
    [changeSet, conversation, turn, snapshot, referenced, lease, '0'.repeat(64), '1'.repeat(64)]);
  await db.run("insert into agent_proposal_applications(id,change_set_id,direction,status) values(?1,?2,'apply','prepared')", [application, changeSet]);
  for (const [id, owner, name] of [[uuid('9'), referenced, 'worktree-a'], [uuid('8'), workspaced, 'worktree-b']] as const) {
    const worktree = path.join(root, name); await mkdir(worktree);
    await db.run("insert into agent_git_workspaces(id,manuscript_id,repository_root,worktree_path,revision,state) values(?1,?2,?3,?4,'legacy-revision','released')", [id, owner, root, worktree]);
  }
  await db.run("insert into agent_manuscript_instruction_trust(manuscript_id,revision,granted,canonical_path,device,inode) values(?1,1,1,?2,'1','2'),(?3,3,0,?4,'1','3')", [referenced, root, unreferred, root]);
}
/** Every row of the tables in question; `order by 1` orders each by its leading key. */
type Rows = Readonly<Record<string, readonly Record<string, unknown>[]>>;
const rows = async (db: Connection): Promise<Rows> =>
  Object.fromEntries(await Promise.all(tables.map(async table => [table, await db.all<Record<string, unknown>>(`select * from ${table} order by 1`)])));
const of = (current: Rows, table: string) => {const found = current[table]; assert.ok(found, table); return found;};
/** The instruction-trust rows except the one of a record. */
const trustWithout = (current: Rows, id: string) => of(current, 'agent_manuscript_instruction_trust').filter(row => row.manuscript_id !== id);
const objects = async (db: Connection): Promise<Readonly<Record<string, {type: string; tbl_name: string; sql: string}>>> =>
  Object.fromEntries((await db.all<{name: string; type: string; tbl_name: string; sql: string}>(
    `select type,name,tbl_name,sql from sqlite_master where name in (${[...rebuilt, ...kept].map(() => '?').join(',')})`, ...rebuilt, ...kept)).map(row => [row.name, {type: row.type, tbl_name: row.tbl_name, sql: row.sql}]));
const foreignKeys = async (db: Connection, table: string): Promise<readonly string[]> =>
  (await db.all<{table: string; from: string; to: string; on_delete: string}>(`pragma foreign_key_list(${table})`)).map(row => `${row.from} -> ${row.table}(${row.to}) ${row.on_delete}`);
const refused = (errno: number, message?: string) => (cause: unknown) => cause instanceof NativeSqliteError && cause.errno === errno
  && (message === undefined || cause.triggerMessage === message);

/** A v237 database built with the production migrations 1–237 and synthetic writing and Agent rows. */
async function deployed(): Promise<{root: string; dataDirectory: string; database: string}> {
  const root = await mkdtemp(path.join(tmpdir(), 'ra-writing-reference-upgrade-')), dataDirectory = path.join(root, 'data'); await mkdir(dataDirectory);
  const database = path.join(dataDirectory, 'research-assistant.sqlite3'), projection = await openNoteProjectionRuntime(), db = await open(database);
  try {await migrateThrough(db, deployedVersion, projection); await backfillMigrationChecksums(db); await seed(db, root);} finally {await db.close(); projection.close();}
  return {root, dataDirectory, database};
}

// 1. The deployed database: the schema itself still refuses to delete a referred manuscript.
const first = await deployed();
{
  const db = await open(first.database);
  try {
    assert.equal(Number((await db.get('select max(version) as version from schema_migrations'))?.version), deployedVersion);
    const before = await rows(db);
    assert.equal(Object.keys(await objects(db)).length, rebuilt.length + kept.length);
    for (const table of rebuilt) assert.deepEqual(await foreignKeys(db, table), [`manuscript_id -> manuscripts(id) ${table === 'agent_manuscript_instruction_trust' ? 'CASCADE' : 'RESTRICT'}`], table);
    await assert.rejects(db.transaction(async tx => {await tx.run('delete from manuscripts where id=?1', [referenced]);}), refused(1811));
    await assert.rejects(db.transaction(async tx => {await tx.run('delete from manuscripts where id=?1', [workspaced]);}), refused(1811));
    assert.deepEqual(await rows(db), before);
    await db.transaction(async tx => {await tx.run('delete from manuscripts where id=?1', [unreferred]);});
    assert.deepEqual(of(await rows(db), 'agent_manuscript_instruction_trust'), trustWithout(before, unreferred));
  } finally {await db.close();}
}
await rm(first.root, {recursive: true, force: true});

// 2. The migration alone, applied by the production runner to a cold connection.
const second = await deployed(), before = await (async () => {const db = await open(second.database); try {return {rows: await rows(db), schema: await objects(db)};} finally {await db.close();}})();
{
  const db = await open(second.database);
  try {
    await applyMigration(db, migration.version, migration.sql);
    // The application declares the fixed reasons its owned triggers raise; only then does a refusal name its trigger.
    await db.declareErrorMessages?.(['immutable change set', 'immutable proposal baseline', 'missing proposal submission']);
    assert.deepEqual(await rows(db), before.rows);
    const after = await objects(db);
    assert.deepEqual(Object.keys(after).sort(), Object.keys(before.schema).sort());
    for (const [name, object] of Object.entries(after)) {
      const prior = before.schema[name]; assert.ok(prior);
      if (rebuilt.includes(name)) {
        assert.equal(object.type, 'table'); assert.equal(object.tbl_name, name);
        assert.equal(object.sql, prior.sql.replace(' references manuscripts(id) on delete restrict', '').replace(' references manuscripts(id) on delete cascade', ''), name);
      } else assert.deepEqual(object, prior, name);
    }
    for (const table of rebuilt) assert.deepEqual(await foreignKeys(db, table), [], table);
    assert.deepEqual(await db.all('pragma foreign_key_check'), []);
    assert.ok((await foreignKeys(db, 'agent_change_set_files')).includes('change_set_id -> agent_change_sets(id) CASCADE'));
    assert.ok((await foreignKeys(db, 'agent_proposal_applications')).includes('change_set_id -> agent_change_sets(id) RESTRICT'));
    assert.equal(Number((await db.get('select version from schema_migrations where version=?1', migration.version))?.version), migration.version);
    assert.equal((await db.get('select sha256 from migration_checksums where version=?1', migration.version))?.sha256, migration.sha256);
    assert.equal(Number((await db.get('select count(*) as count from sqlite_temp_master'))?.count), 0);
    // The rebuilt table still enforces its children's keys and keeps its own triggers and index.
    await assert.rejects(db.transaction(async tx => {await tx.run('delete from agent_change_sets where id=?1', [changeSet]);}), refused(1811));
    await assert.rejects(db.run("update agent_change_sets set lease_id='changed' where id=?1", [changeSet]), refused(1811, 'immutable change set'));
    await assert.rejects(db.run("update agent_change_sets set baseline_json='{}' where id=?1", [changeSet]), refused(1811, 'immutable proposal baseline'));
    await assert.rejects(db.run("insert into agent_change_sets(id,conversation_id,request_id,turn_id,context_snapshot_id,manuscript_id,lease_id,manifest_hash,inventory_hash,schema_version) select id,conversation_id,'request-without-submission',turn_id,context_snapshot_id,manuscript_id,lease_id,manifest_hash,inventory_hash,schema_version from agent_change_sets where id=?1", [changeSet]), refused(1811, 'missing proposal submission'));
    await db.run("update agent_change_sets set status='rejected' where id=?1", [changeSet]);
    assert.equal((await db.get('select status from agent_change_sets where id=?1', [changeSet]))?.status, 'rejected');
    assert.match(String((await db.all('explain query plan select id from agent_change_sets where conversation_id=?1 and manuscript_id=?2 order by created_at desc, id desc', conversation, referenced)).map(row => Object.values(row).join(' ')).join('\n')), /agent_change_sets_history_idx/u);
    assert.match(String((await db.all('explain query plan select id from agent_git_workspaces where manuscript_id=?1 order by created_at desc, id desc', referenced)).map(row => Object.values(row).join(' ')).join('\n')), /agent_git_workspaces_manuscript_idx/u);
    // The schema no longer knows about the manuscript; only the owners' explicit steps keep the rule.
    await db.exec('BEGIN'); await db.run('delete from manuscripts where id=?1', [referenced]); await db.exec('ROLLBACK');
    assert.equal(Number((await db.get('select count(*) as count from manuscripts'))?.count), 3);
    const reasons = async (id: string) => {const found: string[] = []; for (const keeper of coreReferenceKeepers) if (await keeper.refersTo(db, id)) found.push(keeper.reason); return found;};
    assert.deepEqual(await reasons(referenced), ['Agent 变更集', 'Git 工作区']);
    assert.deepEqual(await reasons(workspaced), ['Git 工作区']);
    assert.deepEqual(await reasons(unreferred), []);
    await db.transaction(async tx => {
      for (const keeper of coreReferenceKeepers) assert.equal(await keeper.refersTo(tx, unreferred), false);
      await tx.run('delete from manuscripts where id=?1', [unreferred]);
      for (const keeper of coreReferenceKeepers) await keeper.removeFor(tx, unreferred);
    });
    assert.deepEqual(of(await rows(db), 'agent_manuscript_instruction_trust'), trustWithout(before.rows, unreferred));
    assert.equal(of(await rows(db), 'agent_git_workspaces').length, 2);
    assert.deepEqual(await db.all('pragma foreign_key_check'), []);
  } finally {await db.close();}
}

// 3. The application's own startup on the upgraded database, and on a deployed one it upgrades itself;
//    each is then opened cold again: nothing is applied twice and nothing drifts.
const third = await deployed(), thirdBefore = await (async () => {const db = await open(third.database); try {return await rows(db);} finally {await db.close();}})();
const runtime = await openNoteProjectionRuntime();
const expected = (manuscripts: number, trust: readonly unknown[]) => ({manuscripts, trust});
try {
  for (const [database, state] of [[second, expected(2, trustWithout(before.rows, unreferred))],
    [third, expected(3, of(thirdBefore, 'agent_manuscript_instruction_trust'))]] as const) {
    let reopened: Rows | undefined;
    for (let generation = 0; generation < 2; generation++) {
      const store = await AppStore.openWithPaths({dataDirectory: database.dataDirectory, agentConfigurationDirectory: path.join(database.root, 'configuration')},
        AppStorePorts.withEvents(new RuntimeEvents(() => {}), {...sources(), noteProjectionRuntime: runtime}));
      try {
        await store.query(async sql => {
          assert.equal(Number((await sql.get('select max(version) as version from schema_migrations'))?.version), latest);
          assert.equal((await sql.get('select sha256 from migration_checksums where version=?1', migration.version))?.sha256, migration.sha256);
          for (const table of rebuilt) assert.deepEqual((await sql.all(`pragma foreign_key_list(${table})`)), [], table);
          assert.deepEqual(await sql.all('pragma foreign_key_check'), []);
          const current = await rows(sql);
          if (reopened === undefined) {
            assert.equal(of(current, 'agent_change_sets').length, 1); assert.equal(of(current, 'agent_proposal_applications').length, 1); assert.equal(of(current, 'agent_git_workspaces').length, 2);
            assert.deepEqual(of(current, 'agent_manuscript_instruction_trust'), state.trust);
            assert.equal(Number((await sql.get('select count(*) as count from manuscripts'))?.count), state.manuscripts);
          } else assert.deepEqual(current, reopened);
          reopened = current;
        });
      } finally {await store.sharedAgentConnection().close();}
    }
  }
} finally {runtime.close(); await rm(second.root, {recursive: true, force: true}); await rm(third.root, {recursive: true, force: true});}

// 4. The deletion operation with the real owners: it refuses before removing anything, and its dependents go with the record.
{
  const cleanups: (() => unknown | Promise<unknown>)[] = [];
  const context = {after(action: () => unknown) {cleanups.push(action);}} as unknown as TestContext;
  const outcome = (): OutcomeState => ({value: {status: 'notStarted'}});
  const keeperTables = 'create table agent_change_sets(id text primary key,manuscript_id text not null);create table agent_git_workspaces(id text primary key,manuscript_id text not null);create table agent_manuscript_instruction_trust(manuscript_id text primary key,revision integer not null)';
  async function record(owner: 'change set' | 'Git workspace' | 'none') {
    const f = await fileFixture(context); await f.archived(); await f.db.exec(keeperTables);
    await f.db.run('insert into agent_manuscript_instruction_trust values(?1,1)', [f.id]); f.keepers.push(...coreReferenceKeepers);
    if (owner === 'change set') await f.db.run("insert into agent_change_sets values('change-set',?1)", [f.id]);
    if (owner === 'Git workspace') await f.db.run("insert into agent_git_workspaces values('workspace',?1)", [f.id]);
    return f;
  }
  try {
    for (const [owner, message] of [['change set', '稿件仍有 Agent 变更集，不能删除；未清除任何文件。'], ['Git workspace', '稿件仍有 Git 工作区，不能删除；未清除任何文件。']] as const) {
      const f = await record(owner), saved = outcome();
      await assert.rejects(deleteProject(f.makeOperation({kind: 'List'}), f.manager, f.deletion, saved), (cause: unknown) => {
        assert.ok(cause instanceof NativeHostError); assert.equal(cause.code, 'storage_error'); assert.equal(cause.message, message);
        assert.equal(cause.packageKey, key); assert.equal(cause.requestId, 'request-2'); return true;});
      await access(f.root); await access(f.cacheRoot); assert.equal((await f.db.all('select * from manuscripts')).length, 1);
      assert.equal((await f.db.get('select count(*) as count from agent_manuscript_instruction_trust'))?.count, 1);
      assert.equal(saved.value.status, 'notStarted'); assert.equal(f.db.inTransaction, false); assert.equal(f.blocked, false);
    }
    const f = await record('none'), saved = outcome();
    assert.deepEqual(await deleteProject(f.makeOperation({kind: 'List'}), f.manager, f.deletion, saved), {kind: 'Deleted'});
    assert.deepEqual(await f.db.all('select * from manuscripts'), []); assert.deepEqual(await f.db.all('select * from agent_manuscript_instruction_trust'), []);
    assert.deepEqual(saved.value, {status: 'committed', itemId: f.id}); assert.equal(f.held, 0);
  } finally {for (const cleanup of cleanups.reverse()) await cleanup();}
}
console.log(JSON.stringify({status: 'passed', migrationFrom: deployedVersion, migratedTo: migration.version, startupVersion: latest, rebuilt, kept,
  rowsPreserved: tables, triggersIndexesAndChildrenKept: true, startupUpgradesItself: true, coldReopen: 2, ownersRefuseBeforeRemoval: ['Agent 变更集', 'Git 工作区'], dependentsFollow: ['Agent 指令信任']}));
