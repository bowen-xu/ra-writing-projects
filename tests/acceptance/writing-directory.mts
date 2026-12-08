/** Real .rax, packaged backend and Core directory entry. Synthetic
 * projects/conversation only; no provider, model, compiler or desktop is started. */
import assert from 'node:assert/strict';
import {randomUUID, createHash} from 'node:crypto';
import {cp, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {callOp, openProfile, type Profile, type Runtime} from './writing-backend-harness.mts';
import {stage} from '../../../../ra-workbench/services/core/src/runtime-plugins/management/install.mts';
import {RuntimePluginCatalog} from '../../../../ra-workbench/services/core/src/runtime-plugins/index.mts';
import {PluginBackend} from '../../../../ra-workbench/services/core/src/plugin-data/backend.mts';
import {PluginDataError} from '../../../../ra-workbench/services/core/src/plugin-data/errors.mts';
import {CatalogCommandError} from '../../../../ra-workbench/services/core/src/agent/catalog-commands.mts';
import {SqliteConversationCatalog} from '../../../../ra-workbench/services/core/src/agent/repository/catalog.mts';
import {createConversation} from '../../../../ra-workbench/services/core/src/agent/repository/journal.mts';
import {AgentSessionService} from '../../../../ra-workbench/services/core/src/agent/service.mts';
import {readDirectory, setDirectory} from '../../../../ra-workbench/services/core/src/agent/context-session/workspace.mts';

const archive = path.resolve(process.argv[2] ?? 'dist/plugins/writing_projects/0.1.0.rax');
assert.equal(path.extname(archive), '.rax');
const root = await mkdtemp(path.join(tmpdir(), 'ra-writing-directory-'));
const packagesDir = path.join(root, 'packages');
await mkdir(packagesDir);
const staged = await stage(archive, path.join(root, 'import'));
let profile: Profile;
try {
  const manifest = staged.package_.manifest;
  assert.ok(manifest !== null && typeof manifest === 'object' && 'id' in manifest);
  assert.equal(manifest.id, 'writing_projects');
  await cp(staged.snapshot.directory, path.join(packagesDir, 'writing_projects'), {recursive: true});
  profile = {root, packagesDir, packageKey: staged.package_.packageKey,
    installed: [{pluginId: 'writing_projects', packageKey: staged.package_.packageKey}]};
} finally {await staged[Symbol.asyncDispose]();}
const discovery = new RuntimePluginCatalog(packagesDir).withNativeWritingPreview(true);
try {assert.equal((await discovery.discover()).packages[0]?.packageKey, profile.packageKey);}
finally {await discovery[Symbol.asyncDispose]();}

type Event = {kind: string; inTransaction?: boolean};
const events: Event[] = [], observations: {name: string; events: Event[]}[] = [];
let backend: PluginBackend | undefined, starts = 0, killOnSwap = false;
const originalStart = PluginBackend.start;
PluginBackend.start = async (...args) => {
  const opened = await originalStart(...args), send = opened.send.bind(opened);
  backend = opened; starts++;
  opened.send = async (message, signal) => {
    if (message.type === 'operation' && message.operation === 'list_context_manuscripts') events.push({kind: 'question'});
    return send(message, signal);
  };
  return opened;
};
let runtime: Runtime | undefined, sessions: AgentSessionService | undefined, restoreSql: (() => void) | undefined;
const conversation = randomUUID();
const save = (name: string) => {observations.push({name, events: structuredClone(events)}); events.length = 0;};
async function observeSql(opened: Runtime): Promise<() => void> {
  const declaration = await opened.dataService.declaration(opened.packageKey), resource = declaration?.statements.get('project-list');
  assert.ok(resource, 'the real package declares its directory SQL');
  const sql = resource.sql(), guard = await opened.store.connection(), db = guard.raw;
  const prepare = db.prepare.bind(db), exec = db.exec.bind(db), run = db.run.bind(db);
  db.prepare = async (query, options) => {
    if (query === sql) events.push({kind: 'catalog-read', inTransaction: db.inTransaction});
    return prepare(query, options);
  };
  db.exec = async query => {
    if (/^(?:begin|commit|rollback)\b/iu.test(query)) events.push({kind: query.toLowerCase()});
    return exec(query);
  };
  db.run = async (query, ...args) => {
    const result = await run(query, ...args);
    if (query.startsWith('insert into agent_conversation_bindings')) {
      events.push({kind: 'binding-swap'});
      if (killOnSwap) {
        killOnSwap = false; assert.ok(backend);
        backend.end(); events.push({kind: 'owned-backend-ended'});
      }
    }
    return result;
  };
  await guard.close();
  return () => {db.prepare = prepare; db.exec = exec; db.run = run;};
}
async function close(): Promise<void> {
  await sessions?.shutdown(); sessions = undefined;
  restoreSql?.(); restoreSql = undefined;
  if (runtime !== undefined) {
    // Assert physical SQL/log close separately: the shared harness also performs
    // best-effort cleanup, which alone would not prove this close completed.
    await runtime.dataService.shutdown();
    await runtime.store.sharedAgentConnection().close();
    await runtime.close(); runtime = undefined;
  }
}
const catalogError = (kind: CatalogCommandError['kind']) => (cause: unknown) => cause instanceof CatalogCommandError && cause.kind === kind;
function doubleRead(): void {
  assert.equal(events.filter(event => event.kind === 'question').length, 2);
  assert.deepEqual(events.filter(event => event.kind === 'catalog-read').map(event => event.inTransaction), [true, true]);
  const reads = events.flatMap((event, index) => event.kind === 'catalog-read' ? [index] : []), swap = events.findIndex(event => event.kind === 'binding-swap');
  assert.ok(reads[0]! < events.findIndex(event => event.kind === 'begin immediate'));
  assert.ok(reads[0]! < swap && swap < reads[1]!);
  assert.equal(events.at(-1)?.kind, 'commit');
}
try {
  runtime = await openProfile(profile, {compose: true});
  assert.deepEqual(runtime.reports, []);
  assert.equal(typeof runtime.store.contextSourceProviders()?.withQuestionScope, 'function');
  const create = async (title: string): Promise<string> => {
    const reply = await callOp(runtime!.context, runtime!.packageKey, 'create_runtime_manuscript', {draft: {title, rootPath: 'main.tex'}}, randomUUID());
    assert.equal(reply.ok, true, reply.ok ? '' : JSON.stringify(reply.error));
    assert.ok(reply.ok && reply.value !== null && typeof reply.value === 'object' && 'id' in reply.value);
    const id = reply.value.id; assert.ok(typeof id === 'string'); return id;
  };
  const first = await create('Directory first'), second = await create('Directory second');
  for (const [id, title] of [[first, 'Directory first'], [second, 'Directory second']] as const) {
    const reply = await callOp(runtime.context, runtime.packageKey, 'list_context_manuscripts', {question: 'title', id});
    assert.deepEqual(reply, {ok: true, value: {manuscripts: [{id, title}]}});
  }
  save('direct-payload-both-manuscripts');
  const guard = await runtime.store.connection();
  try {await createConversation(guard.raw, conversation, 'Directory acceptance');}
  finally {await guard.close();}
  sessions = await AgentSessionService.fromAppStore(runtime.store);
  let catalog = SqliteConversationCatalog.fromAppStore(runtime.store);
  restoreSql = await observeSql(runtime); events.length = 0;
  const change = (expected: string | null, next: string | null) => setDirectory(runtime!.store, catalog, sessions!,
    {conversationId: conversation, expectedDirectoryId: expected, directoryId: next});
  assert.equal((await change(null, first))?.title, 'Directory first');
  doubleRead(); save('success-both-real-questions');
  await assert.rejects(change(null, second), catalogError('Conflict'));
  assert.equal(events.filter(event => event.kind === 'question').length, 1);
  assert.equal(events.some(event => event.kind === 'binding-swap'), false);
  assert.equal(events.at(-1)?.kind, 'rollback'); save('stale-binding-conflict');
  await assert.rejects(change(first, randomUUID()), catalogError('NotFound'));
  assert.equal(events.filter(event => event.kind === 'question').length, 1);
  assert.equal(events.some(event => event.kind === 'begin immediate'), false); save('missing-target-first-question');
  killOnSwap = true;
  await assert.rejects(change(first, second), cause => cause instanceof PluginDataError && cause.code === 'plugin_backend_exited');
  assert.equal(events.filter(event => event.kind === 'question').length, 2);
  assert.equal(events.filter(event => event.kind === 'catalog-read').length, 1);
  assert.ok(events.some(event => event.kind === 'owned-backend-ended'));
  assert.equal(events.at(-1)?.kind, 'rollback'); save('actual-owned-backend-failure-before-second-response');
  await catalog.read(conversation, {kind: 'manuscript', resourceId: first});
  assert.equal((await change(first, second))?.title, 'Directory second');
  doubleRead(); save('explicit-retry-new-backend');
  assert.ok(starts >= 2);
  await close();

  runtime = await openProfile(profile, {compose: true});
  assert.equal(runtime.packageKey, profile.packageKey);
  assert.deepEqual(runtime.reports, []);
  sessions = await AgentSessionService.fromAppStore(runtime.store);
  catalog = SqliteConversationCatalog.fromAppStore(runtime.store);
  restoreSql = await observeSql(runtime); events.length = 0;
  assert.equal((await readDirectory(runtime.store, conversation))?.manuscriptId, second);
  assert.equal((await readDirectory(runtime.store, conversation))?.title, 'Directory second'); save('cold-reopen-saved-binding');
  assert.equal((await change(second, first))?.title, 'Directory first');
  doubleRead(); save('cold-reopen-change-both-questions');
  await close();
  const result = {status: 'passed', archive, archiveSha256: createHash('sha256').update(await readFile(archive)).digest('hex'),
    packageKey: profile.packageKey, backendStarts: starts, observations,
    syntheticData: true, realRaxStaging: true, realPackageBackend: true, physicalSqlLogClose: true,
    coldReopen: 'new Core/AppStore/SQL worker/backend in the same acceptance process',
    modelsOrDesktop: false};
  if (process.argv[3] !== undefined) await writeFile(path.resolve(process.argv[3]), JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify(result));
} finally {
  PluginBackend.start = originalStart;
  await close();
  await rm(root, {recursive: true, force: true});
}
