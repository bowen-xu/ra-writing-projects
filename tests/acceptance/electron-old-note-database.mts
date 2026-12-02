import assert from 'node:assert/strict';
import {createServer} from 'node:net';
import {cp, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';
import {startElectronDevelopment, type DevelopmentEvent} from '../../../../ra-workbench/scripts/electron-development.mts';
import {migrateThrough} from '../../../../ra-workbench/tests/integration/data-migration-original-fixture.mts';
import {backfillMigrationChecksums} from '../../../../ra-workbench/services/core/src/storage/integrity.mts';
import {seed} from '../../../../ra-workbench/services/core/src/notes/hbs.mts';
import {openNoteProjectionRuntime} from '../../../../ra-workbench/services/core/src/notes/catalog/node-runtime.mts';

const root = path.resolve(import.meta.dirname, '../../../..');
const workbench = path.join(root, 'ra-workbench');
const noteRoot = path.join(root, 'plugins/ra-note-manager');
const sqlite3 = createRequire(path.join(workbench, 'package.json'))('@appthreat/sqlite3').default;
const migrationVersion = 218;
const pageId = '00000000-0000-4000-8000-000000000218';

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
const profile = await mkdtemp(path.join(workbench, '.tmp/stages-4-7-electron-old-note-'));
let active: Awaited<ReturnType<typeof startElectronDevelopment>> | undefined;
try {
  const data = path.join(profile, 'data'), pluginDirectory = path.join(profile, 'plugins');
  await mkdir(data, {recursive: true}); await mkdir(pluginDirectory, {recursive: true});
  const databasePath = path.join(data, 'research-assistant.sqlite3');
  const sql = await sqlite3.open(databasePath), projection = await openNoteProjectionRuntime();
  try {
    await migrateThrough(sql, migrationVersion, projection);
    await backfillMigrationChecksums(sql);
    const document = {schemaVersion: 1n, pageId, blocks: [{id: 'legacy-block', type: 'paragraph', props: {},
      content: {kind: 'inline', items: [{type: 'text', text: 'Legacy v218 body', styles: []}]}, children: []}]};
    await seed(sql, pageId, document);
    await sql.run('update docling_settings set enabled=0 where id=1');
  } finally {projection.close(); await sql.close();}

  const latest = JSON.parse(await readFile(path.join(noteRoot, 'artifacts/plugin/latest.json'), 'utf8')) as {package: string};
  await cp(path.join(noteRoot, 'artifacts/plugin', latest.package), path.join(pluginDirectory, 'note_manager'), {recursive: true});
  const initialization = {identifier: 'com.bowenxu.research-assistant.dev', version: '0.8.0', isDebugBuild: false,
    usesDevelopmentData: true, paths: {data, configuration: path.join(profile, 'configuration'), cache: path.join(profile, 'cache'),
      home: path.join(profile, 'home'), resources: workbench, development: profile}};
  await writeFile(path.join(profile, 'core-initialization.json'), JSON.stringify(initialization));

  const firstEvents: DevelopmentEvent[] = [];
  active = await startElectronDevelopment({root: workbench, profile, port: await freePort(), verify: true, onEvent: event => firstEvents.push(event)});
  await waitReady(firstEvents);
  const first = await active.verify('read-note', pageId) as {pageId: string; title: string};
  assert.deepEqual(first, {pageId, title: 'HBS 结构笔记（合成数据）'});
  await active.close(); active = undefined;

  const secondEvents: DevelopmentEvent[] = [];
  active = await startElectronDevelopment({root: workbench, profile, port: await freePort(), verify: true, onEvent: event => secondEvents.push(event)});
  await waitReady(secondEvents);
  const second = await active.verify('read-note', pageId) as {pageId: string; title: string};
  assert.deepEqual(second, first);
  await active.close(); active = undefined;
  await new Promise(resolve => setTimeout(resolve, 500));
  const reopened = await sqlite3.open(databasePath);
  try {
    const version = await reopened.get('select max(version) as version from schema_migrations') as {version?: number | bigint} | undefined;
    const body = await reopened.get('select content_json from note_blocks where page_id=?1 and id=?2', [pageId, 'legacy-block']) as {content_json?: string} | undefined;
    const baseline = await reopened.get('select baseline_json from hbs_note_baselines where page_id=?1', [pageId]) as {baseline_json?: string} | undefined;
    assert.equal(Number(version?.version), 236);
    assert.match(body?.content_json ?? '', /Legacy v218 body/u);
    assert.match(baseline?.baseline_json ?? '', /Legacy v218 body/u);
  } finally {await reopened.close();}
  console.log(JSON.stringify({status: 'passed', migrationFrom: migrationVersion, migratedTo: 236, pageId, first, second, coldReopen: true, hbsRestored: true}));
} finally {
  if (active !== undefined) await active.close().catch(() => undefined);
  await rm(profile, {recursive: true, force: true});
}
