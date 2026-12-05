// Work Core already admitted on a manuscript, over the built writing package, end to end. Core used
// to join the manuscript's own table inside each transaction over a change set — an application, a
// rollback, an undo, a review — to learn whether the manuscript was still active. It now asks the
// package that provides the manuscript's kind before the transaction, and the transaction is then
// given the confirmed scope and checks Core's records alone. No conversation is named: the
// conversation that asked for the work may be archived or unbound by then, and the work outlives it
// (plan 5.18, fourth step, fourth slice). The package decides by the manuscript's own state, as its
// operation keeps it: archived through that operation, the manuscript carries no work; restored
// through it, it does again. A package that cannot answer leaves the scope unconfirmed.
// Real store, preparation, copy and change-set services over the built package; the file is applied
// to the manuscript's source and undone; the application stops with an application interrupted and
// starts again on the same data. Synthetic data under `/tmp`; no model is asked.
import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {JsonCredentialStore} from '../../../../ra-workbench/services/core/src/ai/credential.mts';
import {AgentModelResolver} from '../../../../ra-workbench/services/core/src/agent/model.mts';
import {AgentSessionService} from '../../../../ra-workbench/services/core/src/agent/service.mts';
import {PluginDataError} from '../../../../ra-workbench/services/core/src/plugin-data/errors.mts';
import {WorkspaceError as RepositoryError} from '../../../../ra-workbench/services/core/src/agent/repository/execution-workspaces.mts';
import * as discovery from '../../../../ra-workbench/services/core/src/agent/writing-application-commands/discovery.mts';
import * as delivery from '../../../../ra-workbench/services/core/src/agent/writing-delivery-commands.mts';
import {Scope} from '../../../../ra-workbench/services/core/src/agent/writing-workspace-commands.mts';
import {Error as CommandError} from '../../../../ra-workbench/services/core/src/agent/writing-workspace-commands.mts';
import * as submission from '../../../../ra-workbench/services/core/src/agent/writing-submission.mts';
import {callOp, createProfile, openProfile, type OpReply, type Runtime} from './writing-backend-harness.mts';

const ok = (reply: OpReply): unknown => {
  assert.equal(reply.ok, true, reply.ok ? '' : JSON.stringify(reply.error));
  return reply.value;
};
const MODEL = {providerId: 'deepseek', modelId: 'deepseek-v4-pro'};
const BODY = '\\documentclass{article}\nZephyr rises over the ridge.\n', REVISED = '\\documentclass{article}\nZephyr sets behind the ridge.\n';
const sha = (text: string) => createHash('sha256').update(text).digest('hex');
/** The kind of the resource, as a conversation binding stores it. */
const KIND = 'manuscript';
/** A stored row as plain JSON, whatever integer class the store reads. */
const plain = (value: unknown) => JSON.stringify(value, (_key, item: unknown) => typeof item === 'bigint' ? `${item}n` : item);

const profile = await createProfile();
let runtime: Runtime | undefined, models: AgentModelResolver | undefined;
/** The scope checks Core asks of the built package, with the operation's payload. */
const checks: {operation: string; payload: unknown}[] = [];
let refusing = false;
const observe = (opened: Runtime): void => {
  const run = opened.dataService.run.bind(opened.dataService);
  opened.dataService.run = async request => {
    if (request.operation !== 'check_writing_scope') return run(request);
    checks.push({operation: request.operation, payload: request.payload});
    if (refusing) {refusing = false; throw new PluginDataError('plugin_backend_exited', 'the backend is gone', 'notStarted');}
    return run(request);
  };
};
/** The application stopped, and started again on the same data. */
const open = async (): Promise<void> => {runtime = await openProfile(profile, {compose: true}); observe(runtime);};
try {
  await open();
  const current = (): Runtime => {assert.ok(runtime !== undefined); return runtime;};
  const store = () => current().store, service = () => submission.WritingSubmissionService.fromAppStore(store());
  {
    const guard = await store().connection();
    try {
      await guard.raw.run("insert into llm_provider_configs(provider_id,enabled,base_url,timeout_ms,updated_at) values ('deepseek',1,'',60000,'now') on conflict(provider_id) do update set enabled=1,base_url=''", []);
      await guard.raw.run("insert into llm_model_routes(route_kind,route_id,model_kind,provider_id,model_id,updated_at) values ('default','text','text','deepseek','default-fixture','now') on conflict(route_kind,route_id) do update set provider_id='deepseek',model_id=excluded.model_id", []);
    } finally {await guard.close();}
    const credentials = JsonCredentialStore.fromPath(join(profile.root, 'credentials.json'));
    await credentials.set('deepseek', 'synthetic-writing-fixture');
    models = AgentModelResolver.fromAppStore(store(), credentials);
  }
  /** The manuscript's file as the package keeps it. */
  const readFileOf = async (): Promise<string> =>
    (ok(await callOp(current().context, current().packageKey, 'read_runtime_manuscript_file', {manuscriptId, relativePath: 'main.tex'}, `req-read-${randomUUID()}`)) as {content: string}).content;
  /** A row of Core's records, by its own statement. */
  const row = async (statement: string, id: string): Promise<string | undefined> => {
    const guard = await store().connection();
    try {const [found] = await guard.raw.all(statement, [id]); return found === undefined ? undefined : plain(found);} finally {await guard.close();}
  };

  // 1. A manuscript through the package's own operations, and a conversation bound to it.
  const manuscriptId = (ok(await callOp(current().context, current().packageKey, 'create_runtime_manuscript', {draft: {title: 'Admitted', rootPath: 'main.tex'}}, 'req-create-1')) as {id: string}).id;
  ok(await callOp(current().context, current().packageKey, 'save_runtime_manuscript_file', {request: {manuscriptId, relativePath: 'main.tex', content: BODY}}, 'req-save-1'));
  const conversation = randomUUID();
  /** The conversation active and bound to the manuscript again, as it was created. */
  const bind = async (): Promise<void> => {
    const guard = await store().connection();
    try {
      await guard.raw.run('update agent_conversations set archived=0 where id=?1', [conversation]);
      await guard.raw.run('delete from agent_conversation_bindings where conversation_id=?1', [conversation]);
      await guard.raw.run('insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values(?1,?2,?3)', [conversation, KIND, manuscriptId]);
    } finally {await guard.close();}
  };
  {
    const guard = await store().connection();
    try {await guard.raw.run("insert into agent_conversations(id,title) values (?1,'Admitted')", [conversation]);} finally {await guard.close();}
  }
  await bind();
  const request = () => ({manuscriptId, buffers: []});
  /** A real preparation over the manuscript's file, a private copy whose file carries `text`, reviewed, published as a change set. */
  const publish = async (text: string) => {
    const resolver = (): AgentModelResolver => {assert.ok(models !== undefined); return models;};
    const preparedOnce = await service().prepare(resolver(), {
      resources: [], userInput: [], conversationId: conversation, requestId: randomUUID(), text: 'Revise', sessionConfig: null, turnConfig: null,
      model: {providerId: MODEL.providerId, modelId: MODEL.modelId, reasoningEffort: null, serviceTier: null},
      context: {manuscriptId, files: [{relativePath: 'main.tex', expectedDiskSha256: sha(await readFileOf()), buffer: null, selection: null}]}, retrieval: null,
    });
    const record = preparedOnce.record, receipt = {conversation_id: conversation, request_id: record.request_id, manuscript_id: manuscriptId}, context = record.context_snapshot_id;
    const copy = await service().prepareWorkspace(receipt, context, request());
    await writeFile(join(await copy.lease.workingDirectory(), 'main.tex'), text);
    await copy.lease[Symbol.asyncDispose]();
    const review = await service().reviewWorkspace(receipt, context), proposal = await service().publishWorkspaceChanges(review.binding, review.changes);
    return {conversation, manuscript: manuscriptId, proposal, operation: randomUUID(), scope: new Scope(conversation, record.request_id, manuscriptId, context)};
  };
  const begin = (change: {proposal: string; operation: string}) => service().beginProposalApplication(conversation, change.proposal, change.operation, request());

  // 2. The change set's application is begun: Core asks about the manuscript alone, and that the work was admitted.
  const original = await publish(REVISED);
  /** What Core asks about work it admitted to: the manuscript alone, and that the work was admitted. */
  const admitted = {conversationId: null, resourceId: manuscriptId, submission: null, admitted: true};
  const asked = () => checks.splice(0).map(check => check.payload);
  /** The asks since the last look. An entry the package's runtime retries asks once per attempt: each attempt is a transaction of its own. */
  const allAdmitted = (who: string, least = 1) => {const payloads = asked(); assert.ok(payloads.length >= least, `${who} asked the package ${payloads.length} time(s)`); assert.deepEqual(payloads, payloads.map(() => admitted), `${who} asked the package about something other than the manuscript alone`);};
  // The preparations, copies, reviews and publications asked about the conversation's scope, as before (the third slice).
  assert.ok(checks.length > 0, 'the conversation\'s scope was never asked'); checks.length = 0;
  await begin(original);
  allAdmitted('the application');

  // 3. The admitted work is read, and listed, each after asks that name no conversation.
  const found = await service().findProposalApplication(conversation, manuscriptId, original.proposal);
  assert.equal(found?.status, 'applying');
  allAdmitted('the read');
  assert.deepEqual(await service().readProposalApplication(conversation, manuscriptId, original.proposal, original.operation), found);
  allAdmitted('the read');
  const list = {manuscriptId, after: null, limit: 64};
  const page = await discovery.list(store(), list);
  assert.deepEqual(page.items.map(item => item.application.kind === 'state' ? item.application.status : item.application.kind), ['applying']);
  allAdmitted('the listing');

  // 4. The conversation is archived and unbound: the admitted work continues, and a new admission is refused by Core's records.
  await (async () => {
    const guard = await store().connection();
    try {await guard.raw.run('update agent_conversations set archived=1 where id=?1', [conversation]); await guard.raw.run('delete from agent_conversation_bindings where conversation_id=?1', [conversation]);} finally {await guard.close();}
  })();
  const binding = (cause: unknown) => cause instanceof submission.workspace.Error && cause.kind === 'Binding';
  assert.deepEqual(await service().findProposalApplication(conversation, manuscriptId, original.proposal), found);
  allAdmitted('the read');
  await assert.rejects(begin({...original, operation: randomUUID()}), binding);
  await assert.rejects(service().preflightProposal(conversation, original.proposal, request()), binding);
  allAdmitted('the admissions', 2);
  // The work itself: the file is applied to the manuscript's source, and undone, each transaction after its own ask.
  const applied = await service().applyDiskProposalFile(original, 'main.tex');
  assert.equal(applied.status, 'applied');
  assert.equal(await readFileOf(), REVISED);
  allAdmitted('the apply');
  assert.deepEqual(await service().findProposalApplication(conversation, manuscriptId, original.proposal), applied);
  const undo = randomUUID();
  await service().prepareProposalUndo(original, undo, request());
  await service().startProposalUndo(original, undo, request());
  allAdmitted('the undo preparation', 2);
  assert.equal((await service().applyDiskUndoFile(original, undo, 'main.tex')).application.status, 'applied');
  assert.equal(await readFileOf(), BODY);
  allAdmitted('the undo');

  // 5. The manuscript is archived through the package: every entry is refused before its transaction, by the package's answer.
  ok(await callOp(current().context, current().packageKey, 'archive_runtime_manuscript', {manuscriptId}, 'req-archive-1'));
  await assert.rejects(service().findProposalApplication(conversation, manuscriptId, original.proposal), binding);
  await assert.rejects(service().readProposalApplication(conversation, manuscriptId, original.proposal, original.operation), binding);
  await assert.rejects(service().findLatestProposalUndo(original), binding);
  await assert.rejects(discovery.list(store(), list), (cause: unknown) => cause instanceof CommandError && cause.kind === 'Denied');
  allAdmitted('the entries', 4);
  ok(await callOp(current().context, current().packageKey, 'restore_runtime_manuscript', {manuscriptId}, 'req-restore-1'));
  assert.deepEqual(await service().findProposalApplication(conversation, manuscriptId, original.proposal), applied);
  allAdmitted('the read');
  // A package that cannot answer leaves the scope unconfirmed; nothing changed, and the work is read again once it answers.
  refusing = true;
  await assert.rejects(service().findProposalApplication(conversation, manuscriptId, original.proposal), (cause: unknown) => binding(cause) && cause.original instanceof RepositoryError && cause.original.code === 'Storage');
  assert.deepEqual(await service().findProposalApplication(conversation, manuscriptId, original.proposal), applied);
  allAdmitted('the reads', 2);
  // A manuscript the package does not have is denied, as the listing's own lookup used to refuse it: asked about that manuscript alone.
  const unknown = randomUUID();
  await assert.rejects(discovery.list(store(), {...list, manuscriptId: unknown}), (cause: unknown) => cause instanceof CommandError && cause.kind === 'Denied');
  assert.deepEqual(asked(), [{...admitted, resourceId: unknown}]);

  // 6. The application stops with an application interrupted, and starts again on the same data. Core's own recovery settles its
  //    records without asking about the work; the listing, which asks once, shows the application as needing recovery. Nothing else changed.
  await bind();
  const second = await publish(REVISED);
  await begin(second);
  assert.equal((await service().findProposalApplication(conversation, manuscriptId, second.proposal))?.status, 'applying');
  const application = 'select * from agent_proposal_applications where id=?1', changeSet = 'select * from agent_change_sets where id=?1';
  const before = {application: await row(application, second.operation), changeSet: await row(changeSet, second.proposal)};
  assert.ok(before.application !== undefined && before.changeSet !== undefined);
  await current().close();
  await open();
  const sessions = await AgentSessionService.fromAppStore(store());
  await sessions.shutdown();
  // The service's start asks about its conversations' scopes, as before, and its entries about the work they admitted; the settle-
  // ment of the interrupted application itself asks nothing (the Core contract states it over the stand-in). Here the listing's ask is what is counted.
  checks.length = 0;
  const recovered = await discovery.list(store(), list);
  assert.deepEqual(recovered.items.map(item => item.application.kind === 'state' ? item.application.status : item.application.kind), ['recoveryRequired']);
  assert.deepEqual(asked(), [admitted]);
  const after = {application: await row(application, second.operation), changeSet: await row(changeSet, second.proposal)};
  assert.ok(after.application !== undefined && after.changeSet !== undefined);
  /** The columns that differ between two rows read by their own statement. */
  const changed = (was: string, now: string) => {const a = JSON.parse(now), b = JSON.parse(was); assert.deepEqual(Object.keys(a), Object.keys(b)); return Object.keys(b).filter(key => plain(a[key]) !== plain(b[key]));};
  // Every other column is read by its original bytes across the restart: the recovery settled the status of the application — with the
  // update time its table keeps — and of its change set, and nothing more.
  assert.equal(JSON.parse(before.changeSet).status, 'applying'); assert.equal(JSON.parse(before.application).status, 'applying');
  assert.deepEqual(changed(before.changeSet, after.changeSet), ['status']); assert.deepEqual(changed(before.application, after.application), ['status', 'updated_at']);
  assert.equal(JSON.parse(after.changeSet).status, 'recovery_required'); assert.equal(JSON.parse(after.application).status, 'recovery_required');
  // Archived through the package, the manuscript carries no recovery either; restored, the first application is read again.
  ok(await callOp(current().context, current().packageKey, 'archive_runtime_manuscript', {manuscriptId}, 'req-archive-2'));
  await assert.rejects(service().findProposalApplication(conversation, manuscriptId, original.proposal), binding);
  ok(await callOp(current().context, current().packageKey, 'restore_runtime_manuscript', {manuscriptId}, 'req-restore-2'));
  assert.equal(await readFileOf(), BODY);

  // 7. The delivery commands ask the same way: the listing about the manuscript alone — it lists nothing, without a transaction, once the
  //    package does not confirm the manuscript — and the acknowledgement before its first connection.
  const deliveries = () => delivery.list(store(), {manuscriptId, after: null, limit: 64});
  const listed = await deliveries();
  allAdmitted('the delivery listing');
  ok(await callOp(current().context, current().packageKey, 'archive_runtime_manuscript', {manuscriptId}, 'req-archive-3'));
  assert.deepEqual(await deliveries(), {schemaVersion: 1, manuscriptId, items: [], nextCursor: null});
  allAdmitted('the delivery listing');
  await assert.rejects(delivery.acknowledge(store(), {scope: original.scope, turnId: randomUUID()}), (cause: unknown) => cause instanceof CommandError && cause.kind === 'Denied');
  allAdmitted('the acknowledgement');
  ok(await callOp(current().context, current().packageKey, 'restore_runtime_manuscript', {manuscriptId}, 'req-restore-3'));
  assert.deepEqual(await deliveries(), listed);
  allAdmitted('the delivery listing');

  console.info(JSON.stringify({status: 'passed', realPackage: true, realStore: true, changeSetsPublished: 2, applicationBegun: true, workAskedAboutManuscriptAlone: true,
    archivedRefusedByPackage: true, detachedConversationKeepsAdmittedWork: true, fileAppliedAndUndone: true, restartWithInterruptedApplication: true, deliveryCommandsAsked: true, syntheticData: true}));
} finally {
  await runtime?.close();
  await rm(profile.root, {recursive: true, force: true});
}
