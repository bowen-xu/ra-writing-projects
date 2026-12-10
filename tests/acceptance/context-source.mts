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
import {attempt as metadataAttempt, Cache as MetadataCache} from '../../../../ra-workbench/services/core/src/agent/context-session/resource-tools/metadata-runtime.mts';
import {ContextSourceProviders} from '../../../../ra-workbench/services/core/src/agent/context-session/source-providers.mts';
import {searchResources} from '../../../../ra-workbench/services/core/src/agent/context-session/index.mts';
import {insertIn} from '../../../../ra-workbench/services/core/src/agent/repository/submissions.mts';
import {openNoteProjectionRuntime} from '../../../../ra-workbench/services/core/src/notes/catalog/node-runtime.mts';
import {AppStore} from '../../../../ra-workbench/services/core/src/storage/app-store.mts';
import {AppStorePorts} from '../../../../ra-workbench/services/core/src/storage/ports.mts';
import {RuntimeEvents} from '../../../../ra-workbench/services/core/src/runtime-events.mts';
import {source as writingFixture} from '../../../../ra-workbench/services/core/tests/original/writing-resources/test-sources.mts';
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
              context: await grants(db, [{kind: 'manuscriptFile', resourceId: manuscriptId, path: 'main.tex'}], store.workspaceResourceSource()),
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

        const observeGuard = await store.connection(), raw = observeGuard.raw, originalGet = raw.get.bind(raw), rawGet = raw.get;
        const observed: string[] = [];
        raw.get = async <T,>(sql: string, ...parameters: unknown[]) => {observed.push(sql); return originalGet<T>(sql, ...parameters);};
        await observeGuard.close();
        try {
          const read = answer(await tools.authorizeAndExecute(call('research_read_source', {sourceId})));
          assert.equal(read.isError, false, JSON.stringify(read.value));
          assert.equal((read.value.text as string).includes(CHANGED.trim()), true, String(read.value.text));
          const found = answer(await tools.authorizeAndExecute(call('research_search_sources', {query: 'changed behind'})));
          assert.equal(found.isError, false, JSON.stringify(found.value));
          assert.equal(found.value.total, 1);
          assert.ok(!observed.some(sql => sql.includes('f.relative_path as label')), 'content tool queried Core label SQL');
        } finally {raw.get = rawGet;}

        assert.ok(providers);
        const groupProvider = providers.provider('manuscript');
        const fileProvider = providers.provider('manuscriptFile');
        assert.ok(groupProvider && fileProvider);
        const groupGuard = await store.connection();
        let groupContext, metadataContext;
        try {
          const paperId = randomUUID();
          await groupGuard.raw.run("insert into bibliographic_items(id,item_type,title,created_at,updated_at) values(?1,'journalArticle','Metadata fixture',?2,?2)", [paperId, new Date().toISOString()]);
          groupContext = await grants(groupGuard.raw, [{kind: 'manuscript', resourceId: manuscriptId, parts: [], newMemberAccess: 'readOnly', groupAccess: 'readOnly'}], writingFixture());
          metadataContext = await grants(groupGuard.raw, [{kind: 'paperMetadata', resourceId: paperId}], writingFixture());
        } finally {await groupGuard.close();}
        const groupRecord = {...record, input: {...record.input, context: groupContext}};
        const groupStore = store.withContextSourceProviders(providers);
        groupStore.workspaceResourceSource = () => writingFixture();
        const groupTools = new ResourceTools(groupStore, groupRecord, null);
        const groupList = await groupTools.evaluate(call('research_list_sources', {})) as {sources: {sourceId: string; name: string}[]};
        const groupSource = groupList.sources.find(source => source.name === 'main.tex')?.sourceId;
        assert.ok(groupSource);
        await assert.rejects(groupTools.evaluate(call('research_read_source', {sourceId: groupSource})),
          cause => typeof cause === 'object' && cause !== null && 'kind' in cause && cause.kind === 'SourceUnavailable');
        let inventoryQuestions = 0;
        let afterRead = false;
        let race: 'none' | 'removed' | 'added' | 'canceled' = 'none';
        let metadataAbort: AbortController | undefined;
        const observedProviders = ContextSourceProviders.new([{pluginId: fileProvider.pluginId, packageKey: fileProvider.packageKey, contextSources: [groupProvider, fileProvider]}], async input => {
          if (input.question !== undefined) {
            const questionName = (input.question as {question: 'inventory' | 'label' | 'memberOwner'}).question;
            if (questionName !== 'inventory') return providers.question(input.resource.kind, questionName, input.question, input.signal);
            inventoryQuestions += 1;
            if (race === 'canceled' && inventoryQuestions === 2) metadataAbort!.abort();
            const result = await providers.question(input.resource.kind, 'inventory', input.question, input.signal) as {kind: string; resourceId: string; members: {id: string; label: string}[]};
            if (race === 'removed' && afterRead) return {...result, members: result.members.filter(member => member.id !== 'main.tex')};
            if (race === 'added' && !afterRead) return {...result, members: result.members.filter(member => member.id !== 'chapters/second.tex')};
            return result;
          }
          const result = await providers.read(input.resource, input.signal);
          afterRead = true;
          return result;
        }).providers;
        assert.ok(observedProviders);
        const observedStore = store.withContextSourceProviders(observedProviders);
        observedStore.workspaceResourceSource = () => writingFixture();
        const observedTools = new ResourceTools(observedStore, groupRecord, null);
        const groupRead = await observedTools.runtimeSourceRead(call('research_read_source', {sourceId: groupSource}));
        assert.ok(groupRead);
        assert.equal(answer(groupRead).isError, false);
        assert.equal(inventoryQuestions, 2);
        race = 'removed'; afterRead = false; inventoryQuestions = 0;
        const removedRead = await observedTools.runtimeSourceRead(call('research_read_source', {sourceId: groupSource}));
        assert.ok(removedRead);
        assert.equal(answer(removedRead).isError, true);
        assert.equal(JSON.stringify(answer(removedRead).value).includes(CHANGED.trim()), false);
        assert.equal(inventoryQuestions, 2);
        race = 'added'; afterRead = false; inventoryQuestions = 0;
        const addedSearch = await observedTools.runtimeSourceRead(call('research_search_sources', {query: 'changed behind'}));
        assert.ok(addedSearch);
        assert.equal(answer(addedSearch).isError, true);
        assert.equal(inventoryQuestions, 2);

        const metadataRecord = {...groupRecord, input: {...groupRecord.input, context: [...groupContext, ...metadataContext]}};
        const metadataCall = call('research_search_sources', {query: 'changed behind'});
        race = 'none'; afterRead = false; inventoryQuestions = 0;
        const cache = new MetadataCache();
        const [, firstMetadata] = await metadataAttempt(observedStore, metadataRecord, metadataCall, null, cache);
        assert.ok(firstMetadata.ok && firstMetadata.step.kind === 'Resources');
        assert.equal(inventoryQuestions, 2);
        afterRead = false;
        const [, retriedMetadata] = await metadataAttempt(observedStore, metadataRecord, metadataCall, null, cache);
        assert.ok(retriedMetadata.ok && retriedMetadata.step.kind === 'Resources');
        assert.equal(inventoryQuestions, 4);
        race = 'added'; afterRead = false; inventoryQuestions = 0;
        const [, changedMetadata] = await metadataAttempt(observedStore, metadataRecord, metadataCall, null, new MetadataCache());
        assert.equal(changedMetadata.ok, false);
        assert.equal(inventoryQuestions, 2);
        race = 'canceled'; afterRead = false; inventoryQuestions = 0;
        metadataAbort = new AbortController();
        await assert.rejects(metadataAttempt(observedStore, metadataRecord, metadataCall, null, new MetadataCache(), metadataAbort.signal),
          cause => typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'Canceled');
        assert.equal(inventoryQuestions, 2);
        race = 'none'; afterRead = false; inventoryQuestions = 0;
        observedStore.paperMetadataSource = () => null;
        observedStore.nativeNoteTrace = () => null;
        const missingMetadataHost = await new ResourceTools(observedStore, metadataRecord, null).runtimeMetadataRead(metadataCall);
        assert.ok(missingMetadataHost?.is_error);
        assert.equal(inventoryQuestions, 3);

        const provided = providers.provider('manuscriptFile');
        assert.ok(provided);
        let contentRead!: () => void, releaseRead!: () => void;
        const readArrived = new Promise<void>(resolve => {contentRead = resolve;});
        const readGate = new Promise<void>(resolve => {releaseRead = resolve;});
        let labelQuestions = 0, beforePublish = 0;
        const delayed = ContextSourceProviders.new([{pluginId: provided.pluginId, packageKey: provided.packageKey, contextSources: [provided]}], async input => {
          if (input.question !== undefined) {labelQuestions += 1; return providers.question(input.resource.kind, 'label', input.question, input.signal);}
          const source = await providers.read(input.resource, input.signal);
          beforePublish = labelQuestions; contentRead(); await readGate;
          return source;
        }).providers;
        assert.ok(delayed);
        const pendingRead = new ResourceTools(store.withContextSourceProviders(delayed), record, null).authorizeAndExecute(call('research_read_source', {sourceId}));
        await readArrived;
        const deadline = setTimeout(releaseRead, 5000);
        try {
          await app.pluginData.run({packageKey: key, capability: CAPABILITY, operation: 'archive_runtime_manuscript', payload: {manuscriptId}, requestId: 'req-archive-during-read'});
          releaseRead();
          const blocked = answer(await pendingRead);
          assert.equal(blocked.isError, true);
          assert.equal(blocked.value.error, 'selected source unavailable or changed');
          assert.ok(labelQuestions > beforePublish, 'final authorization did not refresh the label');
          assert.equal(JSON.stringify(blocked.value).includes(CHANGED.trim()), false);
        } finally {
          clearTimeout(deadline);
          releaseRead();
          await app.pluginData.run({packageKey: key, capability: CAPABILITY, operation: 'restore_runtime_manuscript', payload: {manuscriptId}, requestId: 'req-restore-after-read'});
        }

        let labelEntered!: () => void;
        const labelArrived = new Promise<void>(resolve => {labelEntered = resolve;});
        const cancelLabels = ContextSourceProviders.new([{pluginId: provided.pluginId, packageKey: provided.packageKey, contextSources: [provided]}], async input => {
          assert.ok(input.question !== undefined && input.signal);
          labelEntered();
          await new Promise<void>((_resolve, reject) => input.signal!.addEventListener('abort', () => reject(input.signal!.reason), {once: true}));
        }).providers;
        assert.ok(cancelLabels);
        const abort = new AbortController();
        const canceledRead = new ResourceTools(store.withContextSourceProviders(cancelLabels), record, null).authorizeAndExecute(call('research_read_source', {sourceId}), abort.signal);
        await labelArrived;
        abort.abort();
        await assert.rejects(canceledRead, cause => typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'Canceled');

        const finalAbort = new AbortController();
        const finalTools = new ResourceTools(store, record, null);
        const evaluateWith = finalTools.evaluateWith.bind(finalTools);
        finalTools.evaluateWith = async (...args) => {
          const result = await evaluateWith(...args);
          finalAbort.abort();
          return result;
        };
        await assert.rejects(finalTools.runtimeSourceRead(call('research_read_source', {sourceId}), finalAbort.signal),
          cause => typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'Canceled');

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
