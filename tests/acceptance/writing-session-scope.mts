// A writing session over the built writing package, end to end. The store is composed
// from the built package the way the application composes it. The manuscript is created
// through the package's own operations; a conversation is bound to it; a writing
// submission is really prepared over the manuscript's file; the first model request is
// recorded; the turn waits on the model after a tool call; the application restarts and
// reads the frozen parts and the history by their original bytes. Recorded before the
// manuscript kind moved from Core into this package (plan 5.18, fourth step) and repeated
// after it: the test states what the application stores and sends, not who answers. After the
// move the package is also asked to confirm the scope of the session — before Core restores
// the submission and before the model is asked anything — and decides it: archived through its
// own operation, the manuscript hosts no session. The preparation itself is the package's
// since it moved from Core: step 3 is the real operation over the built package, with its
// refusals as the preparation's own failures.
// Real store, preparation and session service; a synthetic transport; synthetic data
// under `/tmp`.
import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {mkdir, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {executionProfileForHost} from '../../../../ra-workbench/services/core/src/agent/execution-profile.mts';
import {JsonCredentialStore} from '../../../../ra-workbench/services/core/src/ai/credential.mts';
import {AgentModelResolver} from '../../../../ra-workbench/services/core/src/agent/model.mts';
import {AgentSessionService} from '../../../../ra-workbench/services/core/src/agent/service.mts';
import {PluginDataError} from '../../../../ra-workbench/services/core/src/plugin-data/errors.mts';
import * as execution from '../../../../ra-workbench/services/core/src/agent/workspace-submission/execution.mts';
import * as submission from '../../../../ra-workbench/services/core/src/agent/workspace-submission.mts';
import * as writingQueue from '../../../../ra-workbench/services/core/src/agent/workspace-queue.mts';
import {CommandError} from '../../../../ra-workbench/services/core/src/agent/queue-contract.mts';
import {SqliteConversationStore} from '../../../../ra-workbench/services/core/src/agent/repository/index.mts';
import {carried, digest, names, WaitingTransport} from '../../../../ra-workbench/services/core/tests/contracts/session-start-fixture.mts';
import {CHECK_WRITING_SCOPE, LOOKUP_WRITING_PREPARATION, PREPARE_WRITING_SUBMISSION, WRITING_PROJECT_FILES_CAPABILITY, WRITING_SUBMISSIONS_CAPABILITY} from '../../backend/src/operation-specs.ts';
import {WRITING_PARTICIPANTS} from '../../backend/src/plugin-data.ts';
import {WRITING_PREAMBLE} from '../../backend/src/writing-preamble.ts';
import {callOp, createProfile, openProfile, type OpReply, type Runtime} from './writing-backend-harness.mts';

const ok = (reply: OpReply): unknown => {
  assert.equal(reply.ok, true, reply.ok ? '' : JSON.stringify(reply.error));
  return reply.value;
};
const MODEL = {providerId: 'deepseek', modelId: 'deepseek-v4-pro', revision: null};
const MODE = 'deepSeekNonThinking';
const BODY = '\\documentclass{article}\nZephyr rises over the ridge.\n';
/** The instructions of the first request of a writing session, recorded on 2026-12-05 at
 * Core `22641317`, before the manuscript kind moved into this package: one system message,
 * the preamble this package declares followed by the fragments every host shares. */
const RECORDED = {system: ['ceb31a60e881bb89adeac205a78c3a31fcc5a3ae8d5b658a377d4c379f0d8932']};
/** The tools of that request, updated after compile diagnostics and SyncTeX moved into
 * this package's `submissionKinds.tools` (plan wave 46) and are offered under the plugin
 * prefix `writing_projects__*`. */
const RECORDED_TOOLS: readonly string[] = ['research_apply_patch', 'research_list_sources', 'research_read_file', 'research_read_source',
  'research_review_workspace_changes', 'research_search_sources', 'writing_projects__forward_synctex', 'writing_projects__read_compile_diagnostics'];
const RECORDED_TOOLS_DIGEST = '2dede9bd32242d47b467f6be71dccc83326f830765ff6f1baefb115271f1aa2d';

const profile = await createProfile();
let runtime: Runtime | undefined, models: AgentModelResolver | undefined;
/** The scope checks Core asks of the built package, each with the number of model requests made when it was asked.
 * Observed at every start, because the application restarts between the steps. */
const checks: {payload: unknown; requests: number}[] = [];
/** The operations of the preparation the built package is asked, in order: the lookup, then the preparation itself. */
const preparations: string[] = [];
let transport: WaitingTransport | undefined, refusing = false;
/** A failure of the plugin machinery to inject once, before the named operation reaches the backend. */
let failing: {operation: string; error: Error} | undefined;
const observe = (opened: Runtime): void => {
  const run = opened.dataService.run.bind(opened.dataService);
  opened.dataService.run = async request => {
    if (request.operation === LOOKUP_WRITING_PREPARATION || request.operation === PREPARE_WRITING_SUBMISSION) preparations.push(request.operation);
    if (failing !== undefined && request.operation === failing.operation) {const failure = failing.error; failing = undefined; throw failure;}
    if (request.operation !== 'check_writing_scope') return run(request);
    checks.push({payload: request.payload, requests: transport?.requests.length ?? 0});
    if (refusing) {refusing = false; throw new PluginDataError('plugin_backend_exited', 'the backend is gone', 'notStarted');}
    return run(request);
  };
};
const cleanups: (() => Promise<void>)[] = [];
try {
  /** A fresh or reopened profile whose store is composed from the built packages, with the
   * model routes and the credential Core's own fixtures use; no provider is called. */
  const open = async (): Promise<void> => {
    runtime = await openProfile(profile, {compose: true});
    observe(runtime);
    const guard = await runtime.store.connection();
    try {
      await guard.raw.run("insert into llm_provider_configs(provider_id,enabled,base_url,timeout_ms,updated_at) values ('deepseek',1,'',60000,'now') on conflict(provider_id) do update set enabled=1,base_url=''", []);
      for (const [kind, id, model] of [['default', 'text', 'default-fixture'], ['use_case', 'note_agent', 'note-fixture']]) {
        await guard.raw.run("insert into llm_model_routes(route_kind,route_id,model_kind,provider_id,model_id,updated_at) values (?1,?2,'text','deepseek',?3,'now') on conflict(route_kind,route_id) do update set provider_id='deepseek',model_id=excluded.model_id", [kind, id, model]);
      }
    } finally {await guard.close();}
    const credentials = JsonCredentialStore.fromPath(join(profile.root, 'credentials.json'));
    await credentials.set('deepseek', 'synthetic-writing-fixture');
    models = AgentModelResolver.fromAppStore(runtime.store, credentials);
  };
  await open();
  const current = (): Runtime => {assert.ok(runtime !== undefined); return runtime;};
  const resolver = (): AgentModelResolver => {assert.ok(models !== undefined); return models;};

  // 1. The kind of submission this package provides, as the application composes it: the scope check, and — since
  // the preparation moved from Core into the package — the preparation and its lookup, each as the package declares it.
  const kinds = current().store.sessionKinds();
  assert.ok(kinds !== null, 'the built package provides no kind of submission');
  const kind = kinds.provider('manuscript');
  const declared = (operation: {readonly name?: string; readonly operation?: string; readonly capability: string} | undefined): unknown =>
    operation === undefined ? undefined : [operation.name ?? operation.operation, operation.capability];
  assert.deepEqual([kind?.pluginId, declared(kind?.check), declared(kind?.prepare?.operation), declared(kind?.prepare?.lookup)],
    ['writing_projects', [CHECK_WRITING_SCOPE, WRITING_PROJECT_FILES_CAPABILITY], [PREPARE_WRITING_SUBMISSION, WRITING_SUBMISSIONS_CAPABILITY], [LOOKUP_WRITING_PREPARATION, WRITING_SUBMISSIONS_CAPABILITY]],
  'the manuscript kind is not provided as this package declares it');
  // The records and the receipt the preparation settles are Core's, reached through the participant the package declares.
  assert.ok(WRITING_PARTICIPANTS.includes('core.agent-sessions'), 'the package does not declare the participant its preparation calls');
  // The instructions Core composes for the kind from this package's preamble are the recorded ones.
  assert.equal(digest(kinds.instructions('manuscript') ?? ''), RECORDED.system[0], 'the declared preamble does not compose the recorded instructions');

  // 2. A manuscript through the package's own operations, and a conversation bound to it.
  const manuscriptId = (ok(await callOp(current().context, current().packageKey, 'create_runtime_manuscript', {draft: {title: 'Scope', rootPath: 'main.tex'}}, 'req-create-1')) as {id: string}).id;
  ok(await callOp(current().context, current().packageKey, 'save_runtime_manuscript_file', {request: {manuscriptId, relativePath: 'main.tex', content: BODY}}, 'req-save-1'));
  const conversation = randomUUID();
  /** What Core asks: the conversation, the manuscript it is bound to, and no submission to vouch for. */
  const scope = {conversationId: conversation, resourceId: manuscriptId, submission: null};
  {
    const guard = await current().store.connection();
    try {
      await guard.raw.run("insert into agent_conversations(id,title) values (?1,'Scope')", [conversation]);
      await guard.raw.run("insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values (?1,'manuscript',?2)", [conversation, manuscriptId]);
    } finally {await guard.close();}
  }

  // 3. A real preparation of a writing submission over the manuscript's file.
  const preparedOnce = await submission.WorkspaceSubmissionService.fromAppStore(current().store).prepare(resolver(), {
    resources: [], userInput: [], conversationId: conversation, requestId: randomUUID(), text: 'Explain', sessionConfig: null, turnConfig: null,
    model: {providerId: MODEL.providerId, modelId: MODEL.modelId, reasoningEffort: null, serviceTier: null},
    context: {resourceId: manuscriptId, files: [{relativePath: 'main.tex', expectedDiskSha256: createHash('sha256').update(BODY).digest('hex'), buffer: null, selection: null}]}, retrieval: null,
  });
  const record = preparedOnce.record;
  // The preparation is the package's own since it moved from Core: Core asks its lookup, then its preparation, and no
  // separate scope check before either — the operation judges the scope itself. A manuscript archived through the
  // package hosts no preparation, exactly as it hosts no session; restored, it does again.
  assert.deepEqual(preparations.splice(0), [LOOKUP_WRITING_PREPARATION, PREPARE_WRITING_SUBMISSION], 'the preparation did not go through the package as it declares it');
  assert.deepEqual(checks.splice(0), [], 'a separate scope check was asked before the preparation');
  const requestOf = (text: string) => ({resources: [], userInput: [], conversationId: conversation, requestId: randomUUID(), text, sessionConfig: null, turnConfig: null,
    model: {providerId: MODEL.providerId, modelId: MODEL.modelId, reasoningEffort: null, serviceTier: null},
    context: {resourceId: manuscriptId, files: [{relativePath: 'main.tex', expectedDiskSha256: createHash('sha256').update(BODY).digest('hex'), buffer: null, selection: null}]}, retrieval: null});
  let lastRequestId = '';
  const prepareAgain = (text: string) => {
    const request = requestOf(text);
    lastRequestId = request.requestId;
    return submission.WorkspaceSubmissionService.fromAppStore(current().store).prepare(resolver(), request);
  };
  /** The preparation's own refusal, as Core gave the same refusal when it materialized the submission itself: a storage failure of the class and the cause named. */
  const refusedPreparation = (cause: unknown, kind: string, safeCause: string): boolean => {
    assert.ok(cause instanceof submission.WorkspaceSubmissionError && cause.kind === 'Storage', `the refusal is not the preparation's own: ${String(cause)}`);
    const failure = (cause.original as {failure: {kind: string; reason: {safeCause?: string}}}).failure;
    assert.deepEqual([failure.kind, failure.reason.safeCause], [kind, safeCause]);
    return true;
  };
  // The application reads a failed preparation as rejected — one that left nothing behind — only by these facts of the
  // refusal: the materialization's phase, a class and a cause it documents for that class, the request's own identity and
  // every field of the diagnostic (`apps/web/src/core/features/agent/writingPreparationRejection.ts`). By any other name it is an
  // outcome the application cannot confirm. The names are the host's own: the package kept them when the preparation moved into it.
  const DOCUMENTED: Readonly<Record<string, readonly string[]>> = {Conflict: ['workspace_context_changed', 'workspace_input_changed', 'workspace_instructions_unauthorized'],
    Invalid: ['workspace_binding_unavailable', 'workspace_context_invalid', 'workspace_context_budget_exceeded', 'workspace_input_invalid', 'workspace_instructions_scope_invalid',
      'workspace_instructions_budget_exceeded', 'workspace_instructions_encoding_invalid']};
  const rejectedPreparation = (cause: unknown, kind: string, safeCause: string): boolean => {
    assert.ok(refusedPreparation(cause, kind, safeCause));
    const detail = (cause as {original: {failure: {reason: object}}}).original.failure.reason;
    assert.equal((detail as {phase?: string}).phase, 'workspace-prepare-materialize');
    assert.ok((DOCUMENTED[kind] ?? []).includes(safeCause), `${kind}: ${safeCause}`);
    assert.equal((detail as {operationId?: string}).operationId, lastRequestId);
    assert.deepEqual(Object.keys(detail).sort(), ['epoch', 'operationId', 'phase', 'safeCause', 'sqlFence', 'sqliteCode', 'sqliteExtendedCode']);
    return true;
  };
  // Archived through its own operation, the manuscript hosts no preparation; the refusal is the preparation's own, of the class and the cause Core gave when it materialized the submission itself.
  ok(await callOp(current().context, current().packageKey, 'archive_runtime_manuscript', {manuscriptId}, 'req-archive-0'));
  await assert.rejects(prepareAgain('Archived'), (cause: unknown) => rejectedPreparation(cause, 'Invalid', 'workspace_binding_unavailable'), 'a preparation was admitted for an archived manuscript');
  ok(await callOp(current().context, current().packageKey, 'restore_runtime_manuscript', {manuscriptId}, 'req-restore-0'));
  // A file that changed since the request stated its digest refuses the preparation as a conflict, with the phase and the cause the host's own preparation gave it.
  const CHANGED = '\\documentclass{article}\nZephyr falls into the sea.\n';
  ok(await callOp(current().context, current().packageKey, 'save_runtime_manuscript_file', {request: {manuscriptId, relativePath: 'main.tex', content: CHANGED}}, 'req-save-0'));
  await assert.rejects(prepareAgain('Changed'), (cause: unknown) => rejectedPreparation(cause, 'Conflict', 'workspace_context_changed'), 'a preparation was admitted over a file that changed');
  ok(await callOp(current().context, current().packageKey, 'save_runtime_manuscript_file', {request: {manuscriptId, relativePath: 'main.tex', content: BODY}}, 'req-save-0b'));
  // A backend that fails before the preparation starts leaves it unavailable; the cause names the plugin machinery, not the package.
  failing = {operation: PREPARE_WRITING_SUBMISSION, error: new PluginDataError('plugin_backend_exited', 'the backend is gone', 'notStarted')};
  await assert.rejects(prepareAgain('Unanswered'), (cause: unknown) => refusedPreparation(cause, 'Unavailable', 'plugin_operation_unavailable'), 'a preparation was admitted although its package never ran');
  const receipt = {conversation_id: conversation, request_id: record.request_id, resource_id: manuscriptId};
  /** What the application stored for the conversation: the frozen parts in full, the history by its items. */
  const stored = async () => {
    const guard = await current().store.connection();
    try {
      const db = guard.raw;
      return {
        submission: await db.all('select * from agent_submissions where conversation_id=?1', [conversation]),
        workspaces: await db.all('select * from agent_execution_workspaces where conversation_id=?1', [conversation]),
        binding: await db.all('select * from agent_conversation_bindings where conversation_id=?1', [conversation]),
        items: await db.all('select ordinal,payload_json from agent_items where conversation_id=?1 order by ordinal', [conversation]),
      };
    } finally {await guard.close();}
  };
  const frozen = (state: Awaited<ReturnType<typeof stored>>) => JSON.stringify({submission: state.submission, workspaces: state.workspaces, binding: state.binding});
  const restore = async () => submission.WorkspaceSubmissionService.fromAppStore(current().store).restoreRecord(receipt);

  // 4. Prepared, not started.
  const prepared = await stored();
  assert.equal(prepared.submission.length, 1, 'the preparation saved no submission, or a refused one left a record behind');
  await current().close();
  // The application stops here and starts again on the same data.
  await open();
  assert.equal(frozen(await stored()), frozen(prepared), 'the prepared submission changed across the restart');
  assert.deepEqual(await restore(), record, 'the submission is not read by its original bytes');
  assert.deepEqual(checks.splice(0), [{payload: scope, requests: 0}], 'the package was not asked to confirm the scope before the restore');
  // The package decides whether the manuscript may still host a session. Archived through its own operation, the
  // scope is not confirmed and Core restores nothing; restored through the same package, it is again. A package that
  // cannot answer leaves the scope unconfirmed.
  ok(await callOp(current().context, current().packageKey, 'archive_runtime_manuscript', {manuscriptId}, 'req-archive-1'));
  await assert.rejects(restore(), (cause: unknown) => cause instanceof submission.WorkspaceSubmissionError && cause.kind === 'Unbound');
  ok(await callOp(current().context, current().packageKey, 'restore_runtime_manuscript', {manuscriptId}, 'req-restore-1'));
  assert.deepEqual(await restore(), record, 'the submission is not restored once the package confirms the scope again');
  refusing = true;
  await assert.rejects(restore(), (cause: unknown) => cause instanceof submission.WorkspaceSubmissionError && cause.kind === 'Unavailable');
  assert.deepEqual(await restore(), record);
  assert.equal(frozen(await stored()), frozen(prepared), 'a refused restore changed the frozen parts');
  checks.length = 0;

  // 5. The first model request, and a turn waiting on the model after a tool call.
  await mkdir(current().store.contentDirectory(), {recursive: true});
  const store = current().store, sessions = await AgentSessionService.fromAppStore(store);
  const executionProfile = executionProfileForHost(record.input.model, MODE, 'Writing').withSubmissionCompaction(record.input);
  const waiting = new WaitingTransport(record.input.context[0]!.sourceId);
  transport = waiting;
  const admitted = await execution.startTransport(submission.WorkspaceSubmissionService.fromAppStore(store), sessions, record, executionProfile, waiting);
  assert.equal(admitted.kind, 'Started'); if (admitted.kind !== 'Started') assert.fail('the turn must start');
  // The turn that was waiting ends when its owner is asked to stop.
  cleanups.push(async () => {await sessions.shutdown().catch(() => undefined); await admitted.owned.task.wait().catch(() => 'settled');});
  await waiting.waiting;
  assert.equal(waiting.requests.length, 2, 'the source was read and the model is asked again');
  // The package confirmed the scope of the session before the model was asked anything, and every later ask is about the same scope.
  assert.deepEqual(checks.map(check => check.payload), checks.map(() => scope), 'the session asked the package about another scope');
  assert.equal(checks[0]?.requests, 0, 'the model was asked before the package confirmed the scope of the session');
  const first = carried(waiting.requests[0]!);
  assert.equal(first.system.length, RECORDED.system.length, `the system messages changed: ${JSON.stringify({system: first.system.map(digest)})}`);
  assert.ok(first.system[0]!.startsWith(WRITING_PREAMBLE), 'the instructions are not those this package declares');
  assert.deepEqual(first.system.map(digest), RECORDED.system, `the system message changed: ${JSON.stringify({system: first.system.map(digest)})}`);
  const offered = names(first.tools);
  assert.deepEqual(offered, [...RECORDED_TOOLS].sort(), `the tools changed: ${JSON.stringify(offered)}`);
  assert.equal(digest(first.tools as never), RECORDED_TOOLS_DIGEST, `a tool definition changed: ${JSON.stringify({digest: digest(first.tools as never)})}`);
  const beforeRestart = await stored();
  assert.ok(beforeRestart.items.length > prepared.items.length, 'the turn stored its items');

  // 6. The application stops here, with the model unanswered.
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await current().close();
  await open();
  const afterRestart = await stored();
  assert.equal(frozen(afterRestart), frozen(beforeRestart), 'the frozen parts changed across the restart');
  assert.equal(JSON.stringify(afterRestart.items.slice(0, beforeRestart.items.length)), JSON.stringify(beforeRestart.items), 'the stored history is not read by its original bytes');
  assert.deepEqual(await restore(), record, 'the submission is not read by its original bytes after the restart');

  // A session service started afresh reads the conversation without rewriting its history.
  const fresh = await AgentSessionService.fromAppStore(current().store);
  cleanups.push(() => fresh.shutdown().then(() => undefined, () => undefined));
  const history = await fresh.open(conversation as never);
  assert.ok(history.seq() > 0n, 'the conversation is read');
  assert.equal(JSON.stringify((await stored()).items.slice(0, beforeRestart.items.length)), JSON.stringify(beforeRestart.items), 'reading the conversation rewrote its history');

  // 7. The queue is read and edited, steering admitted and the workspaces listed within a confirmed scope only. Archived
  //    through the package, the manuscript hosts no session: each entry refuses with its own refusal before Core takes
  //    its connection, having asked the package once; restored through the same package, everything is read again.
  const service = submission.WorkspaceSubmissionService.fromAppStore(current().store), queueRequest = {conversationId: conversation, resourceId: manuscriptId};
  const closed = (cause: unknown) => cause instanceof CommandError && cause.kind === 'Closed', // Core's steering error is the package's class; the test reads the refusal by its code.
  steeringClosed = (cause: unknown) => cause instanceof Error && (cause as {code?: unknown}).code === 'Closed';
  // An edit states the revision it expects: the one its conversation's queue was last read with.
  let revision = (await writingQueue.agentReadWorkspaceInputQueue(service, queueRequest)).queue.revision;
  assert.equal((await writingQueue.agentReadWorkspaceInputQueue(service, queueRequest)).queue.inputs.length, 0);
  const editRequest = () => new writingQueue.EditRequest(conversation, manuscriptId, randomUUID(), revision, null, {type: 'add', inputId: randomUUID(), text: 'Later', userInput: []});
  const edited = await writingQueue.edit(service, editRequest());
  assert.equal(edited.queue.inputs.length, 1); revision = edited.queue.revision;
  ok(await callOp(current().context, current().packageKey, 'archive_runtime_manuscript', {manuscriptId}, 'req-archive-2'));
  let asked = checks.length;
  await assert.rejects(writingQueue.agentReadWorkspaceInputQueue(service, queueRequest), closed);
  await assert.rejects(writingQueue.edit(service, editRequest()), closed);
  await assert.rejects(service.steer(manuscriptId, {scope: {conversation_id: conversation, turn_id: record.turn_id}, input_id: randomUUID(), text: 'Steer', user_input: [], skill_instructions: []}), steeringClosed);
  await assert.rejects(service.listWorkspaceReviews(conversation, manuscriptId, null, 10), (cause: unknown) => cause instanceof submission.workspace.Error && cause.kind === 'Submission');
  assert.equal(checks.length, asked + 4, 'an entry did not ask the package exactly once');
  ok(await callOp(current().context, current().packageKey, 'restore_runtime_manuscript', {manuscriptId}, 'req-restore-2'));
  assert.equal((await writingQueue.agentReadWorkspaceInputQueue(service, queueRequest)).queue.inputs.length, 1, 'the queue is not read again once the package confirms the scope');

  console.info(JSON.stringify({status: 'passed', writingSessionRestart: true, realPreparation: true, realStore: true, realPackage: true, unfinishedTurn: true, firstRequestRecorded: true, scopeConfirmedByPackage: true, archivedRefusedByPackage: true,
    preparationRefusals: ['unbound', 'changed', 'machinery'], participantsDeclared: WRITING_PARTICIPANTS.length,
    syntheticModel: true, syntheticData: true, itemsBeforeRestart: beforeRestart.items.length, tools: offered.length}));
} finally {
  for (const cleanup of cleanups.reverse()) await cleanup();
  await runtime?.close();
  await rm(profile.root, {recursive: true, force: true});
}
