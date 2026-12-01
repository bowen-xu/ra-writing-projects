import assert from 'node:assert/strict';
import {createServer} from 'node:net';
import {cp, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';
import {startElectronDevelopment, type DevelopmentEvent} from '../../../../ra-workbench/scripts/electron-development.mts';
import {migrateThrough} from '../../../../ra-workbench/tests/integration/data-migration-original-fixture.mts';
import {backfillMigrationChecksums} from '../../../../ra-workbench/services/core/src/storage/integrity.mts';
import {openNoteProjectionRuntime} from '../../../../ra-workbench/services/core/src/notes/catalog/node-runtime.mts';

/** Literature and the knowledge map share one Electron Core through the same
 * capability transport. Maps start from a migrated database and a cold reopen. */
const root = path.resolve(import.meta.dirname, '../../../..'), workbench = path.join(root, 'ra-workbench');
const sqlite3 = createRequire(path.join(workbench, 'package.json'))('@appthreat/sqlite3').default;
const migrationVersion = 218, title = 'Synthetic Electron Knowledge Map';

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {server.once('error', reject); server.listen(0, '127.0.0.1', resolve);});
  const address = server.address(); assert.ok(address !== null && typeof address !== 'string');
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return address.port;
}
async function start(profile: string): Promise<Awaited<ReturnType<typeof startElectronDevelopment>>> {
  const events: DevelopmentEvent[] = [];
  const owner = await startElectronDevelopment({root: workbench, profile, port: await freePort(), verify: true, onEvent: event => events.push(event)});
  const deadline = performance.now() + 90_000;
  while (!events.some(event => event.kind === 'ready') && performance.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
  if (!events.some(event => event.kind === 'ready')) {await owner.close(); assert.fail(`Electron did not become ready: ${JSON.stringify(events)}`);}
  return owner;
}
interface Outcome {
  readonly papers: boolean; readonly denied: Readonly<Record<string, string>>; readonly conflict?: string; readonly visible: boolean;
  readonly maps: readonly {readonly id: string; readonly title: string; readonly revision: number; readonly references: number}[]; readonly browserKeys: readonly string[];
  /** Diagnostics of the production view. */
  readonly view: unknown;
}
const denied = {foreignCapability: 'plugin_capability_unavailable', foreignOperation: 'plugin_operation_unavailable',
  coreCommand: 'plugin_operation_unavailable', forgedIdentity: 'plugin_transport_payload_invalid'};
const maps = [{id: 'map-electron', title, revision: 1, references: 1}];

await mkdir(path.join(workbench, '.tmp'), {recursive: true});
const profile = await mkdtemp(path.join(workbench, '.tmp/plugin-transport-'));
let active: Awaited<ReturnType<typeof startElectronDevelopment>> | undefined;
try {
  const data = path.join(profile, 'data'), plugins = path.join(profile, 'plugins'), databasePath = path.join(data, 'research-assistant.sqlite3');
  await mkdir(data, {recursive: true}); await mkdir(plugins, {recursive: true});
  const sql = await sqlite3.open(databasePath), projection = await openNoteProjectionRuntime();
  try {
    await migrateThrough(sql, migrationVersion, projection); await backfillMigrationChecksums(sql);
    await sql.run('update docling_settings set enabled=0 where id=1');
  } finally {projection.close(); await sql.close();}
  const literature = path.join(root, 'plugins/ra-literature-library/artifacts/plugin');
  const latest = JSON.parse(await readFile(path.join(literature, 'latest.json'), 'utf8')) as {package: string};
  await cp(path.join(literature, latest.package), path.join(plugins, 'literature_library'), {recursive: true});
  await cp(path.join(root, 'plugins/ra-knowledge-map/build'), path.join(plugins, 'knowledge-map'), {recursive: true});
  await writeFile(path.join(profile, 'core-initialization.json'), JSON.stringify({identifier: 'com.bowenxu.research-assistant.dev', version: '0.8.0', isDebugBuild: false,
    usesDevelopmentData: true, paths: {data, configuration: path.join(profile, 'configuration'), cache: path.join(profile, 'cache'), home: path.join(profile, 'home'), resources: workbench, development: profile}}));

  active = await start(profile);
  const first = await active.verify('plugin-transport', undefined, {phase: 'write', title}) as Outcome;
  assert.equal(first.papers, true); assert.deepEqual(first.denied, denied); assert.equal(first.conflict, 'knowledge_map_revision_conflict');
  assert.deepEqual(first.maps, maps); assert.deepEqual(first.browserKeys, []);
  await active.close(); active = undefined;
  await new Promise(resolve => setTimeout(resolve, 500));

  active = await start(profile);
  const reopened = await active.verify('plugin-transport', undefined, {phase: 'reopen', title}) as Outcome;
  assert.equal(reopened.papers, true); assert.deepEqual(reopened.denied, denied); assert.deepEqual(reopened.maps, maps);
  assert.equal(reopened.visible, true, 'the production view shows the map stored in Core: ' + JSON.stringify(reopened.view)); assert.deepEqual(reopened.browserKeys, []);
  await active.close(); active = undefined;

  const database = await sqlite3.open(databasePath, {mode: sqlite3.OPEN_READONLY});
  try {
    const version = await database.get('select max(version) as version from schema_migrations'); assert.equal(Number(version?.version), 235);
    assert.deepEqual(await database.all('pragma foreign_key_check'), []);
    assert.equal(Number((await database.get('select count(*) as count from knowledge_map_references'))?.count), 1);
  } finally {await database.close();}
  console.log(JSON.stringify({status: 'passed', migrationFrom: migrationVersion, migratedTo: 235, plugins: ['literature_library', 'knowledge-map'],
    denied, versionConflict: first.conflict, replay: true, coldReopen: true, productionView: true, browserStorageWritten: false}));
} finally {
  await active?.close();
  await rm(profile, {recursive: true, force: true});
}
