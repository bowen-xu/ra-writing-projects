import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createServer} from 'node:net';
import {cp, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';
import {startElectronDevelopment, type DevelopmentEvent} from '../../../../ra-workbench/scripts/electron-development.mts';
import {migrateThrough} from '../../../../ra-workbench/tests/integration/data-migration-original-fixture.mts';
import {backfillMigrationChecksums} from '../../../../ra-workbench/services/core/src/storage/integrity.mts';
import {openNoteProjectionRuntime} from '../../../../ra-workbench/services/core/src/notes/catalog/node-runtime.mts';
import {verifyWritingRecordsRead} from './electron-verification-helpers.mts';

const root = path.resolve(import.meta.dirname, '../../../..');
const workbench = path.join(root, 'ra-workbench');
const writingRoot = path.join(root, 'plugins/ra-writing-projects');
const sqlite3 = createRequire(path.join(workbench, 'package.json'))('@appthreat/sqlite3').default;
const migrationVersion = 218;
const projectId = 'legacy-writing-project-218';
const manuscriptId = '00000000-0000-4000-8000-000000000219';
const assetId = '00000000-0000-4000-8000-000000000220';
const source = 'Legacy v218 manuscript source.\n';
const recovery = 'Synthetic recovered manuscript source.';
const asset = Buffer.from([1, 2, 3, 4]);
const sourceHash = createHash('sha256').update(source).digest('hex');
const assetHash = createHash('sha256').update(asset).digest('hex');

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
const profile = await mkdtemp(path.join(workbench, '.tmp/stages-4-7-electron-old-writing-'));
let active: Awaited<ReturnType<typeof startElectronDevelopment>> | undefined;
try {
  const data = path.join(profile, 'data'), pluginDirectory = path.join(profile, 'plugins');
  await mkdir(data, {recursive: true}); await mkdir(pluginDirectory, {recursive: true});
  const databasePath = path.join(data, 'research-assistant.sqlite3');
  const sql = await sqlite3.open(databasePath), projection = await openNoteProjectionRuntime();
  try {
    await migrateThrough(sql, migrationVersion, projection);
    await backfillMigrationChecksums(sql);
    await sql.run("insert into research_projects(id,title,summary,created_at) values(?1,'Legacy v218 writing project','Synthetic legacy project','2026')", projectId);
    await sql.run("insert into manuscripts(id,project_id,title,root_path,status,created_at,updated_at) values(?1,?2,'Legacy v218 manuscript','main.tex','active','2026','2026')", manuscriptId, projectId);
    await sql.run("insert into manuscript_files(manuscript_id,relative_path,file_kind,byte_size,sha256,modified_at) values(?1,'main.tex','tex',?2,?3,'2026'),(?1,?4,'other',?5,?6,'2026')",
      manuscriptId, Buffer.byteLength(source), sourceHash, `.ranote-assets/${assetId}`, asset.length, assetHash);
    await sql.run("insert into writing_sessions(manuscript_id,open_paths_json,active_path,cursor_state_json,layout_state_json,updated_at) values(?1,'[\"main.tex\"]','main.tex','{\"line\":1,\"column\":0}','{\"split\":\"single\"}','2026')", manuscriptId);
    await sql.run("insert into manuscript_recovery_drafts(manuscript_id,relative_path,base_sha256,content,updated_at) values(?1,'main.tex',?2,?3,'2026')", manuscriptId, sourceHash, recovery);
    await sql.run('update docling_settings set enabled=0 where id=1');
  } finally {projection.close(); await sql.close();}

  const sourceRoot = path.join(data, 'manuscripts', manuscriptId, 'source');
  await mkdir(path.join(sourceRoot, '.ranote-assets'), {recursive: true});
  await writeFile(path.join(sourceRoot, 'main.tex'), source);
  await writeFile(path.join(sourceRoot, '.ranote-assets', assetId), asset);

  const latest = JSON.parse(await readFile(path.join(writingRoot, 'artifacts/plugin/latest.json'), 'utf8')) as {package: string};
  const packageDirectory = path.join(writingRoot, 'artifacts/plugin', latest.package);
  const packageKey = path.basename(path.dirname(packageDirectory));
  assert.match(packageKey, /^[a-f0-9]{64}$/u);
  await cp(packageDirectory, path.join(pluginDirectory, 'writing_projects'), {recursive: true});
  const initialization = {identifier: 'com.bowenxu.research-assistant.dev', version: '0.8.0', isDebugBuild: false,
    usesDevelopmentData: true, paths: {data, configuration: path.join(profile, 'configuration'), cache: path.join(profile, 'cache'),
      home: path.join(profile, 'home'), resources: workbench, development: profile}};
  await writeFile(path.join(profile, 'core-initialization.json'), JSON.stringify(initialization));

  const firstEvents: DevelopmentEvent[] = [];
  active = await startElectronDevelopment({root: workbench, profile, port: await freePort(), verify: true, onEvent: event => firstEvents.push(event)});
  await waitReady(firstEvents);
  const first = await verifyWritingRecordsRead(active, {packageKey, manuscriptId, assetId, deleteAfter: false});
  assert.equal(first.manuscriptId, manuscriptId); assert.equal(first.requestedPackageKey, packageKey);
  assert.equal(first.sessionRestored, true); assert.equal(first.assetRestored, true); assert.equal(first.recoveryRestored, true); assert.equal(first.assetBytes, 4);
  await active.close(); active = undefined;

  const secondEvents: DevelopmentEvent[] = [];
  active = await startElectronDevelopment({root: workbench, profile, port: await freePort(), verify: true, onEvent: event => secondEvents.push(event)});
  await waitReady(secondEvents);
  const second = await verifyWritingRecordsRead(active, {packageKey, manuscriptId, assetId, deleteAfter: false});
  assert.deepEqual(second, first);
  await active.close(); active = undefined;
  await new Promise(resolve => setTimeout(resolve, 500));

  const reopened = await sqlite3.open(databasePath);
  try {
    const version = await reopened.get('select max(version) as version from schema_migrations') as {version?: number | bigint} | undefined;
    const manuscript = await reopened.get('select title,root_path,status from manuscripts where id=?1', manuscriptId);
    const session = await reopened.get('select open_paths_json,active_path from writing_sessions where manuscript_id=?1', manuscriptId);
    const draft = await reopened.get('select content,base_sha256 from manuscript_recovery_drafts where manuscript_id=?1 and relative_path=\'main.tex\'', manuscriptId);
    const files = await reopened.all('select relative_path,byte_size,sha256 from manuscript_files where manuscript_id=?1 order by relative_path', manuscriptId);
    assert.equal(Number(version?.version), 243);
    assert.deepEqual(manuscript, {title: 'Legacy v218 manuscript', root_path: 'main.tex', status: 'active'});
    assert.deepEqual(session, {open_paths_json: '["main.tex"]', active_path: 'main.tex'});
    assert.deepEqual(draft, {content: recovery, base_sha256: sourceHash});
    assert.equal(files.length, 2);
    assert.ok(files.some((row: {relative_path?: string; byte_size?: number | bigint; sha256?: string}) => row.relative_path === 'main.tex' && Number(row.byte_size) === Buffer.byteLength(source) && row.sha256 === sourceHash));
    assert.ok(files.some((row: {relative_path?: string; byte_size?: number | bigint; sha256?: string}) => row.relative_path === `.ranote-assets/${assetId}` && Number(row.byte_size) === asset.length && row.sha256 === assetHash));
  } finally {await reopened.close();}
  console.log(JSON.stringify({status: 'passed', migrationFrom: migrationVersion, migratedTo: 243, manuscriptId, first, second, coldReopen: true, legacyWritingRecordsRestored: true}));
} finally {
  if (active !== undefined) await active.close().catch(() => undefined);
  await rm(profile, {recursive: true, force: true});
}
