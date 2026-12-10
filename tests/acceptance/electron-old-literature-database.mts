import assert from 'node:assert/strict';
import {createServer} from 'node:net';
import {cp, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';
import {startElectronDevelopment, type DevelopmentEvent} from '../../../../ra-workbench/scripts/electron-development.mts';
import {migrateThrough} from '../../../../ra-workbench/tests/integration/data-migration-original-fixture.mts';
import {backfillMigrationChecksums} from '../../../../ra-workbench/services/core/src/storage/integrity.mts';
import {openNoteProjectionRuntime} from '../../../../ra-workbench/services/core/src/notes/catalog/node-runtime.mts';
import {verifyLiteratureCatalogCheck, verifyLiteratureCatalogRead} from './electron-verification-helpers.mts';

const root = path.resolve(import.meta.dirname, '../../../..');
const workbench = path.join(root, 'ra-workbench');
const literatureRoot = path.join(root, 'plugins/ra-literature-library');
const sqlite3 = createRequire(path.join(workbench, 'package.json'))('@appthreat/sqlite3').default;
const migrationVersion = 218;
const itemId = '00000000-0000-4000-8000-000000000218';
const itemTitle = 'Synthetic Electron Literature';

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {server.once('error', reject); server.listen(0, '127.0.0.1', resolve);});
  const address = server.address(); assert.ok(address !== null && typeof address !== 'string');
  const port = address.port;
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return port;
}

async function waitReady(events: readonly DevelopmentEvent[]): Promise<void> {
  const deadline = performance.now() + 90_000;
  while (!events.some(event => event.kind === 'ready') && performance.now() < deadline)
    await new Promise(resolve => setTimeout(resolve, 50));
  assert.ok(events.some(event => event.kind === 'ready'), `Electron did not become ready: ${JSON.stringify(events)}`);
}

await mkdir(path.join(workbench, '.tmp'), {recursive: true});
const profile = await mkdtemp(path.join(workbench, '.tmp/stages-4-7-electron-old-literature-'));
let active: Awaited<ReturnType<typeof startElectronDevelopment>> | undefined;
try {
  const data = path.join(profile, 'data'), pluginDirectory = path.join(profile, 'plugins');
  await mkdir(data, {recursive: true}); await mkdir(pluginDirectory, {recursive: true});
  const databasePath = path.join(data, 'research-assistant.sqlite3');
  const sql = await sqlite3.open(databasePath), projection = await openNoteProjectionRuntime();
  try {
    await migrateThrough(sql, migrationVersion, projection);
    await backfillMigrationChecksums(sql);
    await sql.run(`insert into bibliographic_items
      (id,item_type,title,abstract_text,issued_year,container_title,created_at,updated_at)
      values(?1,'journalArticle',?2,'Legacy v218 abstract',2026,'Legacy Journal','2026','2026')`, itemId, itemTitle);
    await sql.run(`insert into identifiers(id,item_id,kind,normalized_value,display_value)
      values('legacy-v218-doi',?1,'doi','10.1000/legacy-v218','10.1000/legacy-v218')`, itemId);
    await sql.run('insert into literature_search(item_id,title,full_text) values(?1,?2,?3)', itemId, itemTitle, 'Legacy v218 abstract');
    await sql.run('update docling_settings set enabled=0 where id=1');
  } finally {projection.close(); await sql.close();}

  const latest = JSON.parse(await readFile(path.join(literatureRoot, 'artifacts/plugin/latest.json'), 'utf8')) as {package: string};
  await cp(path.join(literatureRoot, 'artifacts/plugin', latest.package), path.join(pluginDirectory, 'literature_library'), {recursive: true});
  const initialization = {identifier: 'com.bowenxu.research-assistant.dev', version: '0.8.0', isDebugBuild: false,
    usesDevelopmentData: true, paths: {data, configuration: path.join(profile, 'configuration'), cache: path.join(profile, 'cache'),
      home: path.join(profile, 'home'), resources: workbench, development: profile}};
  await writeFile(path.join(profile, 'core-initialization.json'), JSON.stringify(initialization));

  const firstEvents: DevelopmentEvent[] = [];
  active = await startElectronDevelopment({root: workbench, profile, port: await freePort(), verify: true, onEvent: event => firstEvents.push(event)});
  await waitReady(firstEvents);
  const catalog = await verifyLiteratureCatalogCheck(active);
  assert.match(catalog.packageKey, /^[a-f0-9]{64}$/u);
  const first = await verifyLiteratureCatalogRead(active, {packageKey: catalog.packageKey, itemId, expectedTitle: itemTitle});
  assert.deepEqual(first, {packageKey: catalog.packageKey, itemId, title: itemTitle});
  await active.close(); active = undefined;

  const secondEvents: DevelopmentEvent[] = [];
  active = await startElectronDevelopment({root: workbench, profile, port: await freePort(), verify: true, onEvent: event => secondEvents.push(event)});
  await waitReady(secondEvents);
  const second = await verifyLiteratureCatalogRead(active, {packageKey: catalog.packageKey, itemId, expectedTitle: itemTitle});
  assert.deepEqual(second, first);
  await active.close(); active = undefined;
  await new Promise(resolve => setTimeout(resolve, 500));

  const reopened = await sqlite3.open(databasePath);
  try {
    const version = await reopened.get('select max(version) as version from schema_migrations') as {version?: number | bigint} | undefined;
    const row = await reopened.get(`select b.title,b.abstract_text,i.normalized_value as doi
      from bibliographic_items b join identifiers i on i.item_id=b.id and i.kind='doi' where b.id=?1`, itemId) as {title?: string; abstract_text?: string; doi?: string} | undefined;
    assert.equal(Number(version?.version), 236);
    assert.deepEqual(row, {title: itemTitle, abstract_text: 'Legacy v218 abstract', doi: '10.1000/legacy-v218'});
  } finally {await reopened.close();}
  console.log(JSON.stringify({status: 'passed', migrationFrom: migrationVersion, migratedTo: 236, itemId, first, second, coldReopen: true, legacyFieldsRestored: true}));
} finally {
  if (active !== undefined) await active.close().catch(() => undefined);
  await rm(profile, {recursive: true, force: true});
}
