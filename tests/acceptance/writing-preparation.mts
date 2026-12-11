// The four purposes of a writing preparation over the built writing package: the ordinary
// submission, the manual compaction, the preview of a queued message and a queued
// compaction. Each is one transaction of the package that settles Core's records through the
// participant the package declares; Core then reads what was settled by its own replay. The
// test states what the application stores and reads, not who answers: the outcomes are the
// ones Core's own transaction gave before the preparation moved into the package (the
// original `prepare_contract`, `queue_preview`, `queued_compaction` and `compaction_commands`
// contracts). Recorded on 2026-12-06 after the move: the ordinary preparation and its
// refusals ran over the built package, the three other purposes did not — the package never
// read the purpose Core states and never settled the queue's bookkeeping — and the user
// layer of the configuration directory never reached the package. The preparation now
// states its purpose to the participant with the record — the queue admits the request
// before the record and books its records after it — and Core states the user layer beside
// the request; the fifth purpose checks that the package freezes it into the record.
// Real store, preparation and command entries; the built package; synthetic data under `/tmp`.
import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {mkdir, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {JsonCredentialStore} from '../../../../ra-workbench/services/core/src/ai/credential.mts';
import {AgentModelResolver} from '../../../../ra-workbench/services/core/src/agent/model.mts';
import * as compact from '../../../../ra-workbench/services/core/src/agent/compaction-commands/preparation.mts';
import * as trust from '../../../../ra-workbench/services/core/src/agent/instruction-trust-commands.mts';
import * as preview from '../../../../ra-workbench/services/core/src/agent/workspace-queue-preview.mts';
import * as queued from '../../../../ra-workbench/services/core/src/agent/workspace-queued-compaction.mts';
import * as submission from '../../../../ra-workbench/services/core/src/agent/workspace-submission.mts';
import * as writingQueue from '../../../../ra-workbench/services/core/src/agent/workspace-queue.mts';
import {intoSubmissionRequest, type PrepareRequest} from '../../../../ra-workbench/services/core/src/agent/workspace-submission-commands.mts';
import {wireRequest} from '../../../../ra-workbench/services/core/src/agent/workspace-submission/prepare-owned.mts';
import {LOOKUP_WRITING_PREPARATION, PREPARE_WRITING_SUBMISSION} from '../../backend/src/operation-specs.ts';
import {callOp, createProfile, openProfile, type OpReply, type Runtime} from './writing-backend-harness.mts';

const ok = (reply: OpReply): unknown => {
  assert.equal(reply.ok, true, reply.ok ? '' : JSON.stringify(reply.error));
  return reply.value;
};
const MODEL = {providerId: 'deepseek', modelId: 'deepseek-v4-pro', reasoningEffort: null, serviceTier: null};
const BODY = '\\documentclass{article}\nZephyr rises over the ridge.\n';
const SHA = createHash('sha256').update(BODY).digest('hex');
/** A state for a message: bigints as decimal text. */
const shown = (state: unknown): string => JSON.stringify(state, (_key, value: unknown) => typeof value === 'bigint' ? value.toString() : value);
const describe = (cause: unknown): string => {
  const parts: string[] = [];
  let current = cause;
  for (let depth = 0; depth < 5 && current !== undefined && current !== null; depth++) {
    const value = current as {kind?: unknown; code?: unknown; original?: unknown; failure?: unknown; message?: string};
    let evidence = '';
    try {const detail = typeof (current as {diagnostic?: unknown}).diagnostic === 'function' ? (current as {diagnostic: () => {toJSON?: () => unknown}}).diagnostic() : undefined;
      evidence = detail === undefined ? '' : ` ${shown(typeof detail.toJSON === 'function' ? detail.toJSON() : detail)}`;} catch {/* a diagnostic that cannot be read is not shown */}
    parts.push(`${(current as {constructor: {name: string}}).constructor.name} kind=${String(value.kind)} code=${String(value.code)}${evidence}`);
    // A command's storage failure states its identities beside the SQL failure it carries (`cause`).
    const nested = value.failure ?? value.original;
    current = (nested !== undefined && nested !== null ? nested : typeof value.cause === 'object' && value.cause !== null && typeof (value.cause as {diagnostic?: unknown}).diagnostic === 'function' ? value.cause : undefined) as unknown;
  }
  return parts.join(' <- ');
};
/** The SQL failure a command's storage error carries: its kind, the domain's code where it is the domain's answer, or its diagnostic. */
const carried = (cause: unknown): {kind: string; code: string | null; detail: unknown} => {
  const failure = (cause as {original?: {cause?: unknown}})?.original?.cause as {kind?: string; reason?: unknown; diagnostic?: () => unknown} | undefined;
  assert.ok(failure !== undefined && failure !== null, `the refusal is not a storage failure: ${describe(cause)}`);
  const detail = typeof failure.diagnostic === 'function' ? failure.diagnostic() : undefined;
  const code = failure.reason !== null && typeof failure.reason === 'object' ? String((failure.reason as {code?: unknown}).code) : null;
  return {kind: String(failure.kind), code, detail: detail === undefined || detail === null ? null : typeof detail.toJSON === 'function' ? detail.toJSON() : detail};
};
/** The queue's answer as a queued compaction command states it: the domain's code alone. */
const queueAnswer = (cause: unknown): string => {
  const error = cause as {kind?: unknown; original?: {kind?: unknown}};
  assert.equal(error.kind, 'Queue', `the refusal is not the queue's answer: ${describe(cause)}`);
  return String(error.original?.kind);
};
/** A diagnostic without the epoch and the fence of the transaction that reported it. */
const at = (detail: unknown): unknown => {
  assert.ok(detail !== null && typeof detail === 'object', `the failure carries no diagnostic: ${detail}`);
  const {operationId, epoch, sqlFence, ...rest} = detail as Record<string, unknown>;
  assert.equal(operationId, requestId, 'the diagnostic names another operation');
  return rest;
};
let requestId = '';

const withLiterature = process.argv.includes('--with-literature');
const profile = await createProfile({withLiterature});
let runtime: Runtime | undefined, models: AgentModelResolver | undefined;
/** The operations of the preparation the built package is asked, in order. */
const preparations: string[] = [];
try {
  const opened = await openProfile(profile, {compose: true});
  runtime = opened;
  const run = opened.dataService.run.bind(opened.dataService);
  let lookupCall: Parameters<typeof run>[0] | undefined;
  let literatureChoice: PrepareRequest['resources'][number] | undefined;
  const labelSql: string[] = [];
  const operations: string[] = [];
  let rejectLabels = false;
  opened.dataService.run = async request => {
    operations.push(request.operation);
    if (rejectLabels && request.operation === 'label_context_resource') throw new Error('synthetic label failure');
    if (request.operation === LOOKUP_WRITING_PREPARATION) lookupCall = structuredClone(request);
    if (request.operation === LOOKUP_WRITING_PREPARATION || request.operation === PREPARE_WRITING_SUBMISSION) preparations.push(request.operation);
    return run(request);
  };
  {
    const guard = await opened.store.connection();
    try {
      await guard.raw.run("insert into llm_provider_configs(provider_id,enabled,base_url,timeout_ms,updated_at) values ('deepseek',1,'',60000,'now') on conflict(provider_id) do update set enabled=1,base_url=''", []);
      for (const [kind, id, model] of [['default', 'text', 'default-fixture'], ['use_case', 'note_agent', 'note-fixture']]) {
        await guard.raw.run("insert into llm_model_routes(route_kind,route_id,model_kind,provider_id,model_id,updated_at) values (?1,?2,'text','deepseek',?3,'now') on conflict(route_kind,route_id) do update set provider_id='deepseek',model_id=excluded.model_id", [kind, id, model]);
      }
    } finally {await guard.close();}
  }
  const credentials = JsonCredentialStore.fromPath(join(profile.root, 'credentials.json'));
  await credentials.set('deepseek', 'synthetic-writing-fixture');
  models = AgentModelResolver.fromAppStore(opened.store, credentials);
  const store = opened.store, context = opened.context, packageKey = opened.packageKey;
  const service = (): submission.WorkspaceSubmissionService => submission.WorkspaceSubmissionService.fromAppStore(store);

  /** Each purpose on its own: a failure is recorded and the next purpose still runs, so one run reports all of them. */
  const failures: Record<string, string> = {};
  const step = async (name: string, run: () => Promise<void>): Promise<void> => {
    try {await run();}
    catch (cause) {
      const at = String((cause as {stack?: string})?.stack).split('\n').find(line => line.includes('writing-preparation.mts'))?.trim() ?? '';
      failures[name] = `${describe(cause)} | ${String((cause as {message?: string})?.message).split('\n')[0]} | ${at}`;
    }
  };
  const manuscriptId = (ok(await callOp(context, packageKey, 'create_runtime_manuscript', {draft: {title: 'Purposes', rootPath: 'main.tex'}}, 'req-create-1')) as {id: string}).id;
  ok(await callOp(context, packageKey, 'save_runtime_manuscript_file', {request: {manuscriptId, relativePath: 'main.tex', content: BODY}}, 'req-save-1'));
  /** A conversation bound to the manuscript, as the application binds one. */
  const bind = async (title: string): Promise<string> => {
    const conversation = randomUUID(), guard = await store.connection();
    try {
      await guard.raw.run('insert into agent_conversations(id,title) values (?1,?2)', [conversation, title]);
      await guard.raw.run("insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values (?1,'manuscript',?2)", [conversation, manuscriptId]);
    } finally {await guard.close();}
    return conversation;
  };
  /** The request as the command states it: the wire object of the preparation, with the digest the file has now. */
  const wire = (conversation: string, text: string): PrepareRequest => wireRequest({
    resources: [], userInput: [], conversationId: conversation, requestId: randomUUID(), text, sessionConfig: null, turnConfig: null, model: {...MODEL},
    context: {resourceId: manuscriptId, files: [{relativePath: 'main.tex', expectedDiskSha256: SHA, buffer: null, selection: null}]}, retrieval: null,
  });
  /** What Core keeps for a conversation: the submission, the queue's own records of a preparation — the prepared head, the origin of the submission, the queue's receipt with Core's frozen command and the SQL receipt of the preparation's family — and the compaction freeze. The queue's receipts of its own edits are not a preparation's and are not counted. */
  const kept = async (conversation: string) => {
    const guard = await store.connection();
    try {
      const db = guard.raw;
      const count = async (sql: string, parameters: readonly unknown[]): Promise<bigint> => BigInt(String(Object.values(await db.get(sql, parameters) ?? {c: 0})[0]));
      const preparations = await db.all("select request_id,command_json from agent_input_queue_receipts where conversation_id=?1 and command_json like '{%' order by rowid", [conversation]);
      return {
        submissions: await count('select count(*) as c from agent_submissions where conversation_id=?1', [conversation]),
        previews: await count('select count(*) as c from agent_input_queue_previews where conversation_id=?1', [conversation]),
        origins: await count('select count(*) as c from agent_queue_submission_origins where conversation_id=?1', [conversation]),
        receipts: preparations,
        commands: preparations.map(row => JSON.parse(String(row.command_json)).kind),
        sql: await db.all("select operation_id,kind from data_sql_operation_receipts where operation_id in (select request_id from agent_submissions where conversation_id=?1) or operation_id in (select request_id from agent_input_queue_receipts where conversation_id=?1 and command_json like '{%')", [conversation]),
        // The frozen revisions, as the driver reads them: integers as bigints.
        compactions: (await db.all('select request_id,expected_revision from agent_compaction_preparations where conversation_id=?1', [conversation]))
          .map(row => ({request_id: String(row.request_id), expected_revision: BigInt(String(row.expected_revision))})),
        queue: String((await db.get('select revision from agent_input_queues where conversation_id=?1', [conversation]))?.revision),
      };
    } finally {await guard.close();}
  };
  /** A message queued behind a turn, as the application queues one. */
  const enqueue = async (conversation: string, text: string): Promise<{inputId: string; revision: bigint}> => {
    const before = (await writingQueue.agentReadWorkspaceInputQueue(service(), {conversationId: conversation, resourceId: manuscriptId})).queue;
    const inputId = randomUUID();
    const edited = await writingQueue.edit(service(), new writingQueue.EditRequest(conversation, manuscriptId, randomUUID(), before.revision, null, {type: 'add', inputId, text, userInput: []}));
    return {inputId, revision: edited.queue.revision};
  };

  await step('ordinary', async () => {
  // 1. The ordinary preparation: the package is asked its lookup and its preparation, and the submission is Core's.
  {
    const conversation = await bind('Ordinary'), request = wire(conversation, 'Explain');
    requestId = request.requestId;
    const prepared = await service().prepare(models, intoSubmissionRequest(request));
    assert.deepEqual(preparations.splice(0), [LOOKUP_WRITING_PREPARATION, PREPARE_WRITING_SUBMISSION], 'the ordinary preparation did not go through the package as it declares it');
    const state = await kept(conversation);
    assert.deepEqual([state.submissions, state.previews, state.origins, state.receipts.length, state.compactions.length], [1n, 0n, 0n, 0, 0], `the ordinary preparation settled something else: ${shown(state)}`);
    assert.deepEqual(state.sql.map(row => row.kind), ['agent.writing.submission.prepare']);
    assert.equal(prepared.record.input.text, 'Explain');
    assert.ok(lookupCall);
    assert.equal((await run(lookupCall) as {receipt: boolean}).receipt, true, 'the package rejected its own stored file source');
  }

  });

  await step('supplementalContext', async () => {
    const note = randomUUID(), guard = await store.connection();
    try {await guard.raw.run("insert into note_pages(id,title,created_at,updated_at) values(?1,'Synthetic note','now','now')", [note]);}
    finally {await guard.close();}
    const conversation = await bind('Supplemental');
    const base = wire(conversation, 'Explain with a note');
    const request: PrepareRequest = {...base, resources: [
      {kind: 'manuscript', resourceId: manuscriptId, newMemberAccess: null, groupAccess: 'readWrite', parts: [
        {resource: {kind: 'manuscriptFile', resourceId: manuscriptId, path: 'main.tex'}, label: 'main.tex', selected: true, access: 'readWrite'},
      ]},
      {kind: 'note', resourceId: note},
    ]};
    requestId = request.requestId;
    const prepared = await service().prepare(models, intoSubmissionRequest(request));
    assert.deepEqual(preparations.splice(0), [LOOKUP_WRITING_PREPARATION, PREPARE_WRITING_SUBMISSION]);
    const supplemental = prepared.record.input.context.find(source => source.kind === 'note');
    assert.ok(supplemental?.anchor);
    assert.equal(JSON.parse(supplemental.anchor).supplementalContext, true);
    assert.ok(lookupCall);
    assert.equal((await run(lookupCall) as {receipt: boolean}).receipt, true);
    const replayed = await service().prepare(models, intoSubmissionRequest(request));
    assert.deepEqual(replayed.record.input.context, prepared.record.input.context);
    assert.deepEqual(preparations.splice(0), []);
  });

  await step('parityContext', async () => {
    const note = randomUUID(), guard = await store.connection();
    try {await guard.raw.run("insert into note_pages(id,title,created_at,updated_at) values(?1,'Parity note','now','now')", [note]);}
    finally {await guard.close();}
    const secBody = '\\section{Results}\nBuffer and dynamic group parity.\n';
    ok(await callOp(context, packageKey, 'save_runtime_manuscript_file', {request: {manuscriptId, relativePath: 'section.tex', content: secBody}}, 'req-save-2'));
    const conversation = await bind('ParityContext');
    const dynamicGroup = {kind: 'manuscript' as const, resourceId: manuscriptId, newMemberAccess: 'readWrite' as const, groupAccess: 'readWrite' as const, parts: []};
    const noteSelection = {kind: 'note' as const, resourceId: note};
    const rawUserInput = [
      {type: 'text' as const, text: 'Compare main and note', textElements: []},
      {type: 'mention' as const, name: 'main.tex', target: {kind: 'file' as const, sourceId: `context:${JSON.stringify({kind: 'manuscriptFile', resourceId: manuscriptId, path: 'main.tex'})}`, resourceId: 'main.tex', sourceUrl: null, revision: ''}},
      {type: 'mention' as const, name: 'Parity note', target: {kind: 'file' as const, sourceId: `context:${JSON.stringify(noteSelection)}`, resourceId: note, sourceUrl: null, revision: ''}},
    ];
    const request: PrepareRequest = {
      ...wire(conversation, 'Compare main and note'),
      resources: [dynamicGroup, noteSelection],
      userInput: rawUserInput,
      context: {
        resourceId: manuscriptId,
        files: [{
          relativePath: 'main.tex',
          expectedDiskSha256: SHA,
          buffer: {revision: randomUUID(), text: 'Unsaved buffer text for selection test.'},
          selection: {startUtf16: 0n, endUtf16: 14n},
        }],
      },
    };
    requestId = request.requestId;
    const prepared = await service().prepare(models, intoSubmissionRequest(request));
    assert.deepEqual(preparations.splice(0), [LOOKUP_WRITING_PREPARATION, PREPARE_WRITING_SUBMISSION]);
    const mainFile = prepared.record.input.context.find(source => source.kind === 'manuscript' && source.resourceId === 'main.tex');
    assert.ok(mainFile, 'materialized main.tex missing');
    assert.equal(mainFile.text, 'Unsaved buffer');
    const dynamicGrant = prepared.record.input.context.find(source => source.kind === 'manuscript' && source.sourceId.startsWith('resource:'));
    assert.ok(dynamicGrant?.anchor, 'dynamic manuscript grant missing');
    assert.equal(JSON.parse(dynamicGrant.anchor).supplementalContext, false);
    const noteGrant = prepared.record.input.context.find(source => source.kind === 'note');
    assert.ok(noteGrant, 'note grant missing');
    const mentions = prepared.record.input.userInput.filter(item => item.type === 'mention');
    assert.equal(mentions.length, 2);
    assert.equal((mentions[0] as {target: {sourceId: string}}).target.sourceId, mainFile.sourceId);
    assert.equal((mentions[1] as {target: {sourceId: string}}).target.sourceId, noteGrant.sourceId);
    assert.ok(lookupCall);
    assert.equal((await run(lookupCall) as {receipt: boolean}).receipt, true, 'package lookup rejected resolved context mentions');
    const replayed = await service().prepare(models, intoSubmissionRequest(request));
    assert.deepEqual(replayed.record.input.context, prepared.record.input.context);
    assert.deepEqual(replayed.record.input.userInput, prepared.record.input.userInput);
    assert.deepEqual(preparations.splice(0), []);
  });

  if (withLiterature) await step('literatureGroup', async () => {
    const paper = randomUUID(), readingNote = randomUUID(), pdfId = randomUUID(), guard = await store.connection();
    const db = guard.raw, originalGet = db.get, originalAll = db.all;
    const attachmentSql: string[] = [];
    try {
      const pdfSha = 'e'.repeat(64);
      await db.run("insert into content_objects(sha256,relative_path,mime_type,byte_size,created_at) values(?1,'objects/paper.pdf','application/pdf',12,'now')", [pdfSha]);
      await db.run("insert into bibliographic_items(id,item_type,title,created_at,updated_at) values(?1,'journalArticle','Synthetic paper','now','now')", [paper]);
      await db.run("insert into attachments(id,item_id,content_sha256,display_name,attachment_kind,created_at) values(?1,?2,?3,'paper.pdf','pdf','now')", [pdfId, paper, pdfSha]);
      await db.run("insert into note_pages(id,title,created_at,updated_at) values(?1,'Reading note','now','now')", [readingNote]);
      // Owned ONLY via literature's reading_note_sources (no note_links row), so Core must learn ownership through read_context_note_owners.
      await db.run("insert into reading_note_sources(block_id,page_id,note_type,color,paper_id_snapshot,paper_title_snapshot,attachment_id_snapshot,attachment_name_snapshot,content_sha256,page_index,rects_json,quote_exact,quote_prefix,quote_suffix,locator_version,created_at,updated_at) values(?1,?2,'highlight','#f4cf65',?3,'Synthetic paper',?4,'paper.pdf',?5,0,'[]','','','',1,'now','now')", [randomUUID(), readingNote, paper, pdfId, pdfSha]);
      db.get = async <T,>(sql: string, ...parameters: unknown[]) => {labelSql.push(sql); return originalGet.call(db, sql, ...parameters) as Promise<T | undefined>;};
      db.all = async <T,>(sql: string, ...parameters: unknown[]) => {attachmentSql.push(sql); return originalAll.call(db, sql, ...parameters) as Promise<T[]>;};
    } finally {await guard.close();}
    const conversation = await bind('Literature');
    literatureChoice = {
      kind: 'paperGroup', resourceId: paper, newMemberAccess: 'readOnly', groupAccess: 'readOnly',
      parts: [{resource: {kind: 'paper', resourceId: paper, attachmentId: pdfId, pageIndex: null}, label: 'paper.pdf', selected: false, access: 'readOnly'}],
    };
    const readingNoteChoice = {kind: 'note' as const, resourceId: readingNote};
    const request: PrepareRequest = {
      ...wire(conversation, 'Explain with literature'),
      resources: [literatureChoice, readingNoteChoice],
      userInput: [
        {type: 'text', text: 'Explain with literature', textElements: []},
        {type: 'mention', name: 'Reading note', target: {kind: 'file', sourceId: `context:${JSON.stringify(readingNoteChoice)}`, resourceId: readingNote, sourceUrl: null, revision: ''}},
      ],
    };
    requestId = request.requestId;
    operations.length = 0;
    const prepared = await service().prepare(models, intoSubmissionRequest(request));
    assert.deepEqual(preparations.splice(0), [LOOKUP_WRITING_PREPARATION, PREPARE_WRITING_SUBMISSION]);
    const prepareAt = operations.indexOf(PREPARE_WRITING_SUBMISSION);
    for (const op of ['label_context_resource', 'inventory_context_group', 'check_context_member_owner', 'read_context_note_owners']) {
      const idx = operations.indexOf(op);
      assert.ok(idx >= 0 && idx < prepareAt, `expected ${op} before preparation, saw ${JSON.stringify(operations)}`);
    }
    const source = prepared.record.input.context.find(value => value.kind === 'paper');
    assert.ok(source?.anchor);
    assert.equal(JSON.parse(source.anchor).supplementalContext, true);
    // Direct reading note is deduplicated because it is covered by the dynamic paperGroup via read_context_note_owners, while its context: mention still resolves.
    assert.equal(prepared.record.input.context.some(value => value.kind === 'note' && value.resourceId === readingNote), false, 'covered reading note was not deduplicated');
    const resolvedMention = prepared.record.input.userInput.find(item => item.type === 'mention') as {target: {sourceId: string; sourceUrl: string | null}} | undefined;
    assert.ok(resolvedMention, 'reading note mention missing');
    assert.equal(resolvedMention.target.sourceUrl, `source://notes/${readingNote}`);
    assert.ok(!labelSql.some(sql => sql.includes('select title as label from bibliographic_items')));
    assert.ok(!labelSql.some(sql => sql.includes('select item_id from attachments')), `unexpected Core attachment owner SQL: ${JSON.stringify(labelSql)}`);
    assert.ok(!labelSql.some(sql => sql.includes('reading_note_sources')), `unexpected Core reading_note_sources SQL: ${JSON.stringify(labelSql)}`);
    assert.ok(!attachmentSql.some(sql => sql.includes('select id,display_name from attachments')), `unexpected Core attachment inventory SQL: ${JSON.stringify(attachmentSql)}`);
    assert.ok(lookupCall);
    assert.equal((await run(lookupCall) as {receipt: boolean}).receipt, true);
    operations.length = 0;
    assert.deepEqual((await service().prepare(models, intoSubmissionRequest(request))).record.input.context, prepared.record.input.context);
    assert.deepEqual(preparations.splice(0), []);
    assert.ok(!operations.includes('label_context_resource'));
    const refused = {...request, requestId: randomUUID()};
    const before = await kept(conversation);
    rejectLabels = true;
    try {await assert.rejects(service().prepare(models, intoSubmissionRequest(refused)));}
    finally {rejectLabels = false;}
    assert.deepEqual(await kept(conversation), before);
    assert.ok(!labelSql.some(sql => sql.includes('select title as label from bibliographic_items')));
    preparations.length = 0;
  });

  await step('manualCompaction', async () => {
  // 2. The manual compaction: `/compact` prepared while no turn runs. Core states the revision the conversation must
  //    still have; the package has Core's participant check it before the record and freeze it after, so the compaction
  //    restores with the revision it was prepared against.
  {
    const conversation = await bind('Manual'), base = wire(conversation, '/compact');
    const request = literatureChoice === undefined ? base : {...base, resources: [literatureChoice]};
    operations.length = 0;
    requestId = request.requestId;
    const prepared = await compact.prepare(service(), models, {request, expectedRevision: 0n});
    if (literatureChoice !== undefined) assert.ok(operations.indexOf('label_context_resource') >= 0 && operations.indexOf('label_context_resource') < operations.indexOf(PREPARE_WRITING_SUBMISSION));
    assert.equal(prepared.expectedRevision, 0n);
    assert.deepEqual(preparations.splice(0), [LOOKUP_WRITING_PREPARATION, PREPARE_WRITING_SUBMISSION], 'the manual compaction did not go through the package as it declares it');
    const receipt = {conversation_id: conversation, request_id: request.requestId, resource_id: manuscriptId};
    const restored = await service().restoreCompaction(models, receipt);
    assert.deepEqual([restored.expectedRevision, restored.submission.record.input.text], [0n, '/compact'], 'the compaction does not restore with the revision it was prepared against');
    // The revision was frozen with the submission by Core's participant, inside the package's transaction: one row, for this request.
    const state = await kept(conversation);
    assert.deepEqual([state.submissions, state.previews, state.origins, state.receipts.length], [1n, 0n, 0n, 0], `the manual compaction settled something else: ${shown(state)}`);
    assert.deepEqual(state.compactions, [{request_id: request.requestId, expected_revision: 0n}], `the compaction's revision was not frozen with its submission: ${shown(state.compactions)}`);
    assert.deepEqual(state.sql.map(row => [row.operation_id, row.kind]), [[request.requestId, 'agent.writing.submission.prepare']]);
    // A revision the conversation does not have is refused before anything is written, as the preparation's own refusal.
    const stale = wire(conversation, '/compact');
    const before = await kept(conversation);
    requestId = stale.requestId;
    await assert.rejects(compact.prepare(service(), models, {request: stale, expectedRevision: 3n}), (cause: unknown) => {
      // The ordinary family's statement of a refused preparation, as the seventh slice settled it: a storage failure whose diagnostic is the
      // conflict of the compaction check, at the materialization's step with the cause of a changed input.
      const failure = carried(cause);
      assert.deepEqual([failure.kind, at(failure.detail)], ['Conflict', {phase: 'workspace-prepare-materialize', sqliteCode: null, sqliteExtendedCode: null, safeCause: 'workspace_input_changed'}],
        `a compaction was prepared against a revision the conversation does not have: ${describe(cause)}`);
      return true;
    });
    assert.deepEqual(await kept(conversation), before, 'a refused manual compaction left something behind');
    assert.deepEqual(preparations.splice(0), [LOOKUP_WRITING_PREPARATION, PREPARE_WRITING_SUBMISSION], 'the refused manual compaction did not reach the package');
  }

  });

  await step('queuedPreview', async () => {
  // 3. The preview of a queued message: the queue's own records — the prepared head, the submission's origin, the
  //    queue's receipt with Core's frozen command and the SQL receipt of the queue's family — are settled in the
  //    package's transaction, so Core's replay finds them without asking the package again.
  {
    const conversation = await bind('Preview'), {inputId, revision} = await enqueue(conversation, 'Explain later');
    const base = wire(conversation, 'Explain later');
    const request = literatureChoice === undefined ? base : {...base, resources: [literatureChoice]};
    operations.length = 0;
    requestId = request.requestId;
    const command = {inputId, expectedRevision: revision, submission: request};
    const prepared = await preview.prepare(service(), models, structuredClone(command));
    if (literatureChoice !== undefined) assert.ok(operations.indexOf('label_context_resource') >= 0 && operations.indexOf('label_context_resource') < operations.indexOf(PREPARE_WRITING_SUBMISSION));
    assert.deepEqual(preparations.splice(0), [PREPARE_WRITING_SUBMISSION], `the queued preview did not go through the package as it declares it: ${JSON.stringify(preparations)}`.replace('[]', '(printed after the list was cleared)'));
    const state = await kept(conversation);
    assert.deepEqual([state.submissions, state.previews, state.origins, state.receipts.length], [1n, 1n, 1n, 1], `the queued preview did not settle the queue's records: ${shown(state)}`);
    // Core's frozen command of the request, as the queue's own preparation wrote it.
    assert.deepEqual(state.commands, ['queuePreviewPrepare:v1']);
    assert.deepEqual(JSON.parse(String(state.receipts[0]?.command_json)).request_id, request.requestId);
    assert.deepEqual(state.sql.map(row => [row.operation_id, row.kind]), [[request.requestId, 'agent.queue.preview.prepare']]);
    assert.equal(prepared.queue.queue.revision, revision + 1n, 'the queue did not move to its prepared head');
    // The exact request again is answered by Core's replay: the same preview, the package not asked.
    assert.deepEqual(await preview.prepare(service(), models, structuredClone(command)), prepared, 'the replayed preview differs from the prepared one');
    assert.deepEqual(preparations.splice(0), [], 'the replay asked the package');
    const status = await preview.prepareStatus(service(), structuredClone(command));
    assert.equal(status.status.type, 'committed');
    if (status.status.type === 'committed') assert.equal(status.status.proof.family, 'agent.queue.preview.prepare');
    // A revision the queue no longer has is refused and leaves nothing: no submission, no preview, the queue as it was.
    const {inputId: other} = await enqueue(conversation, 'Explain after');
    const staleCommand = {inputId: other, expectedRevision: revision, submission: wire(conversation, 'Explain after')};
    requestId = staleCommand.submission.requestId;
    const before = await kept(conversation);
    await assert.rejects(preview.prepare(service(), models, staleCommand), (cause: unknown) => {
      // The queue's own answer to a request its records refused: the domain's code and nothing beside it, as the queue's transaction gave it.
      assert.deepEqual(carried(cause), {kind: 'Domain', code: 'Conflict', detail: null}, `a preview was prepared against a revision the queue does not have: ${describe(cause)}`);
      // Core's own replay refuses it before a model is prepared or the package is asked, as it did before the preparation moved into the package.
      assert.deepEqual(preparations.splice(0), [], 'the refused preview reached the package');
      return true;
    });
    assert.deepEqual(await kept(conversation), before, 'a refused queued preview left something behind');
  }

  });

  await step('queuedCompaction', async () => {
  // 4. A queued compaction: `/compact` queued behind a turn. The same records as a queued preview, with the compaction's
  //    frozen revision beside them, in the queue compaction's own receipt family; the compaction restores by it.
  {
    const conversation = await bind('Queued'), {inputId, revision} = await enqueue(conversation, '/compact');
    const base = wire(conversation, '/compact');
    const request = literatureChoice === undefined ? base : {...base, resources: [literatureChoice]};
    operations.length = 0;
    requestId = request.requestId;
    const command = {inputId, expectedQueueRevision: revision, previousRequestId: null, expectedRevision: 0n, submission: request};
    const prepared = await queued.prepare(service(), models, command);
    if (literatureChoice !== undefined) assert.ok(operations.indexOf('label_context_resource') >= 0 && operations.indexOf('label_context_resource') < operations.indexOf(PREPARE_WRITING_SUBMISSION));
    assert.deepEqual(preparations.splice(0), [PREPARE_WRITING_SUBMISSION], `the queued compaction did not go through the package as it declares it: ${JSON.stringify(preparations)}`);
    const state = await kept(conversation);
    assert.deepEqual([state.submissions, state.previews, state.origins, state.receipts.length], [1n, 1n, 1n, 1], `the queued compaction did not settle the queue's records: ${shown(state)}`);
    assert.deepEqual(state.commands, ['queuedCompactionPrepare:v1']);
    assert.deepEqual(JSON.parse(String(state.receipts[0]?.command_json)).request_id, request.requestId);
    assert.deepEqual(state.sql.map(row => [row.operation_id, row.kind]), [[request.requestId, 'agent.queue.compaction.prepare']]);
    assert.deepEqual([prepared.claimRevision, prepared.expectedRevision, prepared.queue.queue.revision], [revision, 0n, revision + 1n], 'the queued compaction state is not the one Core settled');
    // Frozen before the grants, as the queue's own preparation froze it, with the compaction's revision.
    assert.deepEqual(state.compactions, [{request_id: request.requestId, expected_revision: 0n}], `the queued compaction's revision was not frozen with its submission: ${shown(state.compactions)}`);
    const restored = await service().restoreCompaction(models, {conversation_id: conversation, request_id: request.requestId, resource_id: manuscriptId});
    assert.deepEqual([restored.expectedRevision, restored.submission.record.input.text], [0n, '/compact'], 'the queued compaction does not restore with the revision it was prepared against');
    assert.deepEqual(await queued.prepare(service(), models, structuredClone(command)), prepared, 'the replayed queued compaction differs from the prepared one');
    assert.deepEqual(preparations.splice(0), [], 'the replay asked the package');
    // A compaction revision the conversation does not have is refused and leaves nothing.
    const {inputId: other, revision: later} = await enqueue(conversation, '/compact');
    const stale = {inputId: other, expectedQueueRevision: later, previousRequestId: null, expectedRevision: 3n, submission: wire(conversation, '/compact')};
    requestId = stale.submission.requestId;
    const before = await kept(conversation);
    await assert.rejects(queued.prepare(service(), models, stale), (cause: unknown) => {
      // The queue's own answer, as its transaction gave it before anything was materialized: the compaction command states a domain answer as the queue's.
      assert.equal(queueAnswer(cause), 'Conflict', `a queued compaction was prepared against a revision the conversation does not have: ${describe(cause)}`);
      assert.deepEqual(preparations.splice(0), [PREPARE_WRITING_SUBMISSION], 'the refused queued compaction did not reach the package');
      return true;
    });
    assert.deepEqual(await kept(conversation), before, 'a refused queued compaction left something behind');
  }

  });

  await step('userLayer', async () => {
  // 5. The user layer of the configuration directory reaches the package: Core reads it and states it beside the request, and the package
  //    freezes it into the configuration snapshots of a trusted workspace's record. Before the correction Core stated it and the package
  //    read a field Core never sent, so no submission of the package carried the user's instruction settings.
  {
    const root = join(profile.root, 'configuration');
    await mkdir(join(root, 'agent'), {recursive: true});
    await writeFile(join(root, 'agent', 'config.toml'), "schema_version = 1\n[instructions]\nmax_bytes = 2048\nfallback_filenames = ['TEAM.md']\n");
    // The manuscript's workspace is trusted, as the application grants trust.
    assert.deepEqual(await trust.update(store, {resourceId: manuscriptId, expectedRevision: 0n, granted: true}), {schemaVersion: 1, resourceId: manuscriptId, revision: 1n, granted: true, rootMatches: true});
    const conversation = await bind('User layer'), request = wire(conversation, 'Explain');
    requestId = request.requestId;
    const prepared = await service().prepare(models, intoSubmissionRequest(request));
    assert.deepEqual(preparations.splice(0), [LOOKUP_WRITING_PREPARATION, PREPARE_WRITING_SUBMISSION], 'the preparation over a trusted workspace did not go through the package');
    const snapshots = prepared.record.input.instructionConfigs as {environment_id: string; layers: {origin: {tier: string; source_id: string}; instructions: {max_bytes: bigint | null; fallback_filenames: readonly string[] | null}}[]}[];
    assert.ok(snapshots.length > 0, 'the record of a trusted workspace carries no configuration snapshots');
    for (const snapshot of snapshots) {
      const user = snapshot.layers.filter(layer => layer.origin.tier === 'user');
      assert.deepEqual(user, [{origin: {tier: 'user', source_id: 'agent/config.toml', revision: user[0]?.origin.revision}, instructions: {max_bytes: 2048n, fallback_filenames: ['TEAM.md']}}],
        `the user layer of the configuration directory is not in the resolution chain of ${snapshot.environment_id}: ${shown(snapshot.layers)}`);
      assert.ok(/^[0-9a-f]{64}$/u.test(String(user[0]?.origin.revision)), 'the user layer does not carry the revision of the document');
    }
    // The same record after a cold read: what Core keeps carries the user layer.
    const restored = await service().restore(models, {conversation_id: conversation, request_id: request.requestId, resource_id: manuscriptId});
    assert.deepEqual(restored.record.input.instructionConfigs, prepared.record.input.instructionConfigs, 'the stored record lost the user layer');
  }

  });

  assert.deepEqual(failures, {}, `a purpose of the preparation does not run over the built package: ${JSON.stringify(failures)}`);
  if (withLiterature) assert.ok(!labelSql.some(sql => sql.includes('select title as label from bibliographic_items')));
  console.info(JSON.stringify({status: 'passed', purposes: ['ordinary', 'supplementalContext', 'parityContext', ...(withLiterature ? ['literatureGroup'] : []), 'manualCompaction', 'queuedPreview', 'queuedCompaction', 'userLayer'], realStore: true, realPackage: true, replayByCore: true, packageLookupAfterPrepare: true,
    queueBookkeepingByParticipant: ['queuedPreview', 'queuedCompaction'], refusalsLeaveNothing: ['manualCompaction', 'queuedPreview', 'queuedCompaction'],
    queueRefusalsAreTheDomainsAnswer: ['queuedPreview', 'queuedCompaction'], userLayerStatedByCore: true, userLayerFrozenByPackage: true, syntheticModel: true, syntheticData: true}));
} finally {
  await runtime?.close();
  await rm(profile.root, {recursive: true, force: true});
}
