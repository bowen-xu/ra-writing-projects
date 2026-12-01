import assert from 'node:assert/strict';
import {createServer, type AddressInfo} from 'node:net';
import {access, mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';
import {startElectronDevelopment, type DevelopmentEvent} from '../../../../ra-workbench/scripts/electron-development.mts';
import {createReleaseServer} from '../../../../ra-workbench/scripts/serve-release.mts';
import {migrateThrough} from '../../../../ra-workbench/tests/integration/data-migration-original-fixture.mts';
import {backfillMigrationChecksums} from '../../../../ra-workbench/services/core/src/storage/integrity.mts';
import {openNoteProjectionRuntime} from '../../../../ra-workbench/services/core/src/notes/catalog/node-runtime.mts';

/** The production settings page installs built packages from the market folder,
 * then from the release service, and starts them after a cold reopen. */
const root = path.resolve(import.meta.dirname, '../../../..'), workbench = path.join(root, 'ra-workbench'), dist = path.join(root, 'dist'), market = path.join(dist, 'plugins');
const sqlite3 = createRequire(path.join(workbench, 'package.json'))('@appthreat/sqlite3').default;
for (const id of ['knowledge-map', 'literature_library', 'note_manager', 'writing_projects']) await access(path.join(market, id)).catch(() => assert.fail('Run pnpm plugins:build first.'));

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {server.once('error', reject); server.listen(0, '127.0.0.1', resolve);});
  const {port} = server.address() as AddressInfo;
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return port;
}
async function start(profile: string): Promise<Awaited<ReturnType<typeof startElectronDevelopment>>> {
  const events: DevelopmentEvent[] = [];
  const owner = await startElectronDevelopment({root: workbench, profile, port: await freePort(), verify: true, onEvent: event => events.push(event)});
  const deadline = performance.now() + 90_000;
  while (!events.some(event => event.kind === 'ready') && performance.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
  if (!events.some(event => event.kind === 'ready')) {await owner.close(); assert.fail('Electron did not become ready: ' + JSON.stringify(events));}
  return owner;
}
interface Outcome {
  readonly source: {readonly kind: string; readonly location: string}; readonly market: readonly string[]; readonly installed: readonly string[]; readonly errors: readonly string[];
  readonly notices: readonly string[]; readonly navigation: readonly string[];
}
const row = (rows: readonly string[], name: string): string => rows.find(text => text.startsWith(name)) ?? assert.fail(name + ' is missing from ' + JSON.stringify(rows));

await mkdir(path.join(workbench, '.tmp'), {recursive: true});
const profile = await mkdtemp(path.join(workbench, '.tmp/plugin-market-')), service = createReleaseServer(dist);
let active: Awaited<ReturnType<typeof startElectronDevelopment>> | undefined;
try {
  const data = path.join(profile, 'data');
  await mkdir(data, {recursive: true}); await mkdir(path.join(profile, 'plugins'), {recursive: true});
  const sql = await sqlite3.open(path.join(data, 'research-assistant.sqlite3')), projection = await openNoteProjectionRuntime();
  try {
    await migrateThrough(sql, 218, projection); await backfillMigrationChecksums(sql);
    await sql.run('update docling_settings set enabled=0 where id=1');
  } finally {projection.close(); await sql.close();}
  await writeFile(path.join(profile, 'core-initialization.json'), JSON.stringify({identifier: 'com.bowenxu.research-assistant.dev', version: '0.8.0', isDebugBuild: false,
    usesDevelopmentData: true, paths: {data, configuration: path.join(profile, 'configuration'), cache: path.join(profile, 'cache'), home: path.join(profile, 'home'), resources: workbench, development: profile}}));

  process.env.RESEARCH_ASSISTANT_PLUGIN_MARKET_DIRECTORY = market;
  active = await start(profile);
  const first = await active.verify('plugin-market', undefined, {install: ['literature_library', 'knowledge-map'], enable: true}) as Outcome;
  assert.deepEqual(first.source, {kind: 'directory', location: market}); assert.deepEqual(first.errors, []); assert.equal(first.market.length, 4);
  for (const name of ['文献管理', '知识地图']) {assert.match(row(first.market, name), /已安装/u); assert.match(row(first.installed, name), /待重启生效/u);}
  for (const name of ['笔记管理', '写作管理']) assert.match(row(first.market, name), /未安装/u);
  assert.equal(first.navigation.includes('知识地图'), false, 'the market is not loaded without installation');
  await active.close(); active = undefined;
  await new Promise(resolve => setTimeout(resolve, 500));

  await new Promise<void>((resolve, reject) => {service.once('error', reject); service.listen(0, '127.0.0.1', resolve);});
  const url = `http://127.0.0.1:${(service.address() as AddressInfo).port}/plugins/`;
  delete process.env.RESEARCH_ASSISTANT_PLUGIN_MARKET_DIRECTORY; process.env.RESEARCH_ASSISTANT_PLUGIN_MARKET_URL = url;
  active = await start(profile);
  const second = await active.verify('plugin-market', undefined, {install: ['note_manager', 'writing_projects'], enable: true}) as Outcome;
  assert.deepEqual(second.source, {kind: 'service', location: url}); assert.deepEqual(second.errors, []);
  for (const name of ['文献管理', '知识地图']) assert.match(row(second.installed, name), /运行中/u);
  assert.ok(second.navigation.includes('知识地图'), JSON.stringify(second.navigation));
  for (const name of ['笔记管理', '写作管理']) assert.match(row(second.installed, name), /待重启生效/u);
  await active.close(); active = undefined;
  await new Promise(resolve => setTimeout(resolve, 500));

  active = await start(profile);
  const third = await active.verify('plugin-market', undefined, {}) as Outcome;
  assert.equal(third.installed.length, 4);
  for (const text of third.installed) assert.match(text, /运行中/u);
  console.log(JSON.stringify({status: 'passed', directory: first, service: second, reopened: third}, null, 1));
  await active.close(); active = undefined;
} finally {
  // A failed close must not replace the original failure.
  await active?.close().catch(cause => {console.error(cause); process.exitCode = 1;});
  service.close(); service.closeAllConnections();
  await rm(profile, {recursive: true, force: true});
}
