// The writing package's context source for Agent sessions, end to end. First the
// operation itself through Core by the real backend over a real manuscript: the
// file's current content as a context states it, and the refusals; then the resource
// search's question, the files of the active manuscripts that match a query. Then as
// the application composes it: the package's declaration builds Core's table of context
// source providers, a session's read and search tools reach the file through it, and
// the resource search asks it for the files. Data is synthetic and lives under `/tmp`.
import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {attachPluginData, configure, DIRECTORY_VARIABLE, type RuntimePluginPlatform} from '../../../../ra-workbench/services/core/src/app/runtime-plugins.mts';
import {sources} from '../../../../ra-workbench/services/core/src/app/core-sources.mts';
import {grants} from '../../../../ra-workbench/services/core/src/agent/context-session/resource-grants.mts';
import {ResourceTools} from '../../../../ra-workbench/services/core/src/agent/context-session/resource-tools.mts';
import {searchResources} from '../../../../ra-workbench/services/core/src/agent/context-session/index.mts';
import {insertIn} from '../../../../ra-workbench/services/core/src/agent/repository/submissions.mts';
import {openNoteProjectionRuntime} from '../../../../ra-workbench/services/core/src/notes/catalog/node-runtime.mts';
import {AppStore} from '../../../../ra-workbench/services/core/src/storage/app-store.mts';
import {AppStorePorts} from '../../../../ra-workbench/services/core/src/storage/ports.mts';
import {RuntimeEvents} from '../../../../ra-workbench/services/core/src/runtime-events.mts';
import {callOp, createProfile, openProfile, type OpReply} from './writing-backend-harness.mts';

const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const ok = (reply: OpReply): unknown => {
  assert.equal(reply.ok, true, reply.ok ? '' : JSON.stringify(reply.error));
  return reply.value;
};
const refused = (reply: OpReply, code: string) => {
  assert.equal(reply.ok, false);
  if (reply.ok) assert.fail('the read must be refused');
  assert.equal(reply.error.code, code);
};
const BODY = '\\documentclass{article}\nZephyr rises over the ridge.\n';
const CHANGED = 'changed behind the package\n';
const CAPABILITY = 'writing.project-files';
const profile = await createProfile();

try {
  // 1. The operation through the real backend.
  let manuscriptId = '';
  {
    const runtime = await openProfile(profile);
    const {context, packageKey, dataService} = runtime;
    try {
      assert.equal(await dataService.serves(packageKey, CAPABILITY, 'read_context_source'), true);
      manuscriptId = (ok(await callOp(context, packageKey, 'create_runtime_manuscript', {draft: {title: 'Context Source', rootPath: 'main.tex'}}, 'req-create-1')) as {id: string}).id;
      ok(await callOp(context, packageKey, 'save_runtime_manuscript_file', {request: {manuscriptId, relativePath: 'main.tex', content: BODY}}, 'req-save-1'));
      const request = {request: {kind: 'manuscriptFile', resourceId: manuscriptId, path: 'main.tex'}};
      const source = (text: string) => ({
        sourceId: `writing:${sha(`${manuscriptId}/main.tex`)}`, kind: 'manuscript', resourceId: 'main.tex', revision: `sha256:${sha(text)}`,
        anchor: JSON.stringify({manuscriptId, diskSha256: sha(text), bufferRevision: null, startUtf16: null, endUtf16: null}), text,
      });

      // The file as it is on disk, with the identity and revision of every Agent context before.
      assert.deepEqual(ok(await callOp(context, packageKey, 'read_context_source', request)), source(BODY));

      // Changed outside the package, the file no longer matches its registered digest.
      await writeFile(path.join(profile.root, 'data', 'manuscripts', manuscriptId, 'source', 'main.tex'), CHANGED);
      refused(await callOp(context, packageKey, 'read_context_source', request), 'conflict');

      // Saved through the package, the new content is what a context reads.
      ok(await callOp(context, packageKey, 'save_runtime_manuscript_file', {request: {manuscriptId, relativePath: 'main.tex', content: CHANGED}}, 'req-save-2'));
      assert.deepEqual(ok(await callOp(context, packageKey, 'read_context_source', request)), source(CHANGED));

      // The resource search's question (plan 6.5): the text files of the active manuscripts that match
      // a query in the manuscript's title or the file's path, without regard to case, by path — as the
      // search always listed them. The query is the statement's one bound parameter.
      assert.equal(await dataService.serves(packageKey, CAPABILITY, 'search_context_manuscript_files'), true);
      ok(await callOp(context, packageKey, 'save_runtime_manuscript_file', {request: {manuscriptId, relativePath: 'chapters/second.tex', content: BODY}}, 'req-save-3'));
      const question = (query: string) => ({request: {question: 'search', kind: 'manuscriptFile', query}});
      const candidate = (path_: string) => ({resource: {kind: 'manuscriptFile', resourceId: manuscriptId, path: path_}, label: `Context Source · ${path_}`});
      assert.deepEqual(ok(await callOp(context, packageKey, 'search_context_manuscript_files', question('context source'))), {candidates: [candidate('chapters/second.tex'), candidate('main.tex')]});
      assert.deepEqual(ok(await callOp(context, packageKey, 'search_context_manuscript_files', question('SECOND.TEX'))), {candidates: [candidate('chapters/second.tex')]});
      assert.deepEqual(ok(await callOp(context, packageKey, 'search_context_manuscript_files', question('%'))), {candidates: []});
      // Another kind's question is not this package's to answer.
      refused(await callOp(context, packageKey, 'search_context_manuscript_files', {request: {question: 'search', kind: 'paper', query: 'source'}}), 'unavailable');

      // A manuscript that is not active has no current file to read, and none the search lists.
      ok(await callOp(context, packageKey, 'archive_runtime_manuscript', {manuscriptId}, 'req-archive-1'));
      refused(await callOp(context, packageKey, 'read_context_source', request), 'unavailable');
      assert.deepEqual(ok(await callOp(context, packageKey, 'search_context_manuscript_files', question('context source'))), {candidates: []});
    } finally {
      await runtime.close();
    }
  }

  // 2. As the application composes it, over the same profile: a cold reopen.
  {
    const prior = process.env[DIRECTORY_VARIABLE]; process.env[DIRECTORY_VARIABLE] = profile.packagesDir;
    const reports: string[] = [];
    // The scheme handler is registered here and never asked anything in this run.
    const platform = {protocol: {handle() {}}, resourceDirectory: async () => path.join(profile.root, 'resources'),
      appDataDirectory: async () => path.join(profile.root, 'data'), resolveAsset: async () => null, configuredHeaders: undefined,
      report(message: string) {reports.push(message);}} as unknown as RuntimePluginPlatform;
    const app = configure(platform), projection = await openNoteProjectionRuntime();
    try {
      const attached = await attachPluginData(app, {...sources(), noteProjectionRuntime: projection});
      const store = await AppStore.openWithPaths({dataDirectory: path.join(profile.root, 'data'), agentConfigurationDirectory: path.join(profile.root, 'configuration')},
        AppStorePorts.withEvents(new RuntimeEvents(() => {}), attached));
      try {
        app.pluginData.attach(store);
        assert.deepEqual(reports, []);
        const providers = store.contextSourceProviders();
        assert.deepEqual(providers?.provider('manuscriptFile') === null ? null : [providers?.provider('manuscriptFile')?.pluginId, providers?.provider('manuscriptFile')?.operation,
          providers?.provider('manuscriptFile')?.search], ['writing_projects', 'read_context_source', 'search_context_manuscript_files']);
        // The whole-manuscript directory question leaves whole manuscripts to Core's own read of their files.
        assert.deepEqual(providers?.provider('manuscript') === null ? null : [providers?.provider('manuscript')?.pluginId, providers?.provider('manuscript')?.operation,
          providers?.provider('manuscript')?.directory], ['writing_projects', undefined, 'list_context_manuscripts']);
        const key = (await app.catalog.discover()).packages.find(package_ => (package_.manifest as {id: string}).id === 'writing_projects')!.packageKey;
        await app.pluginData.run({packageKey: key, capability: CAPABILITY, operation: 'restore_runtime_manuscript', payload: {manuscriptId}, requestId: 'req-restore-1'});

        // A saved session whose context names the file. On its own a file is a grant:
        // its body is left to the tools, which is what the provider is asked for.
        const conversation = randomUUID();
        const guard = await store.connection();
        let record;
        try {
          const db = guard.raw;
          await db.exec('begin immediate');
          try {
            await db.run("insert into agent_conversations(id,title) values (?1,'Context source')", [conversation]);
            record = await insertIn(db, conversation, randomUUID(), {remoteCompactionV2: null, text: 'Explain the sources', userInput: [], skillInstructions: [],
              model: {providerId: 'deepseek', modelId: 'deepseek-v4-pro', revision: null}, reasoningEffort: null, serviceTier: null,
              context: await grants(db, [{kind: 'manuscriptFile', resourceId: manuscriptId, path: 'main.tex'}], store.writingResourceSource()),
              instructions: [], instructionConfigs: [], skills: []});
            await db.exec('commit');
          } catch (cause) {await db.exec('rollback'); throw cause;}
        } finally {await guard.close();}
        assert.ok(record !== undefined);

        type Call = Parameters<ResourceTools['evaluate']>[0];
        const call = (name: string, args: unknown): Call => ({namespace: null, callId: 'call-1', name, arguments: args}) as unknown as Call;
        const answer = (output: {readonly content: string; readonly is_error: boolean}) => ({isError: output.is_error, value: JSON.parse(output.content) as Record<string, unknown>});
        const tools = new ResourceTools(store, record, null);
        const listed = await tools.evaluate(call('research_list_sources', {})) as {sources: {sourceId: string; name: string}[]};
        const sourceId = listed.sources.find(source => source.name === 'main.tex')?.sourceId;
        assert.ok(sourceId !== undefined, 'the context lists the file');

        // The read tool states the file as the package reads it now.
        const read = answer(await tools.authorizeAndExecute(call('research_read_source', {sourceId})));
        assert.equal(read.isError, false, JSON.stringify(read.value));
        assert.equal((read.value.text as string).includes(CHANGED.trim()), true, String(read.value.text));
        // The search tool reads the same way.
        const found = answer(await tools.authorizeAndExecute(call('research_search_sources', {query: 'changed behind'})));
        assert.equal(found.isError, false, JSON.stringify(found.value));
        assert.equal(found.value.total, 1);

        // The resource search asks the package for the files: the candidates the operation gives, and nothing of Core's own.
        const candidate = (path_: string) => ({resource: {kind: 'manuscriptFile', resourceId: manuscriptId, path: path_}, label: `Context Source · ${path_}`});
        assert.deepEqual(await searchResources(store, 'context source'), [candidate('chapters/second.tex'), candidate('main.tex')]);
        assert.deepEqual(await searchResources(store, 'SECOND.TEX'), [candidate('chapters/second.tex')]);
        assert.deepEqual(await searchResources(store, 'nothing here'), []);
        // Without the provider Core's own rows answer the same, as they always did.
        assert.deepEqual(await searchResources(store.withContextSourceProviders(undefined), 'context source'), [candidate('chapters/second.tex'), candidate('main.tex')]);

        // Changed behind its registered digest: an error result for the model that names
        // the package's own refusal. The tools offer the file as before; only the package knows.
        await writeFile(path.join(profile.root, 'data', 'manuscripts', manuscriptId, 'source', 'main.tex'), 'changed again behind the package\n');
        const conflict = answer(await tools.authorizeAndExecute(call('research_read_source', {sourceId})));
        assert.deepEqual([conflict.isError, conflict.value.error, conflict.value.message, (conflict.value.source as {code: string; pluginId: string}).code,
          (conflict.value.source as {pluginId: string}).pluginId, (conflict.value.source as {details: unknown}).details],
          [true, 'context_source_unavailable', '来源文件在读取时已改变；请重新列出来源后再读取。', 'conflict', 'writing_projects', {path: 'main.tex'}]);
        assert.equal(typeof conflict.value.requestId, 'string');
      } finally {
        await app.pluginData.shutdown();
        await store.sharedAgentConnection().close();
      }
    } finally {
      await app.literatureTrace.shutdown(); await app.nativePreview.shutdown(); await app.catalog[Symbol.asyncDispose](); projection.close();
      if (prior === undefined) delete process.env[DIRECTORY_VARIABLE]; else process.env[DIRECTORY_VARIABLE] = prior;
    }
  }
  console.info(JSON.stringify({status: 'passed', operations: ['read_context_source', 'search_context_manuscript_files'], operationCases: 11, sessionCases: 4, searchCases: 4,
    realPackage: true, realBackend: true, syntheticData: true}));
} finally {
  await rm(profile.root, {recursive: true, force: true});
}
