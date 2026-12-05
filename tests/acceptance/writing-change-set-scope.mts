// Work Core already admitted on a manuscript, over the built writing package, end to end. Core used
// to join the manuscript's own table inside each transaction over a change set — an application, a
// rollback, an undo, a review — to learn whether the manuscript was still active. It now asks the
// package that provides the manuscript's kind before the transaction, and the transaction is then
// given the confirmed scope and checks Core's records alone. No conversation is named: the
// conversation that asked for the work may be archived or unbound by then, and the work outlives it
// (plan 5.18, fourth step, fourth slice). The package decides by the manuscript's own state, as its
// operation keeps it: archived through that operation, the manuscript carries no work; restored
// through it, it does again. A package that cannot answer leaves the scope unconfirmed.
// Real store, preparation, copy and change-set services over the built package; synthetic data
// under `/tmp`; no model is asked and no file is applied to the manuscript's source.
import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {JsonCredentialStore} from '../../../../ra-workbench/services/core/src/ai/credential.mts';
import {AgentModelResolver} from '../../../../ra-workbench/services/core/src/agent/model.mts';
import {PluginDataError} from '../../../../ra-workbench/services/core/src/plugin-data/errors.mts';
import * as discovery from '../../../../ra-workbench/services/core/src/agent/writing-application-commands/discovery.mts';
import {Error as CommandError} from '../../../../ra-workbench/services/core/src/agent/writing-workspace-commands.mts';
import {WorkspaceError as RepositoryError} from '../../../../ra-workbench/services/core/src/agent/repository/execution-workspaces.mts';
import * as submission from '../../../../ra-workbench/services/core/src/agent/writing-submission.mts';
import {callOp, createProfile, openProfile, type OpReply, type Runtime} from './writing-backend-harness.mts';

const ok = (reply: OpReply): unknown => {
  assert.equal(reply.ok, true, reply.ok ? '' : JSON.stringify(reply.error));
  return reply.value;
};
const MODEL = {providerId: 'deepseek', modelId: 'deepseek-v4-pro'};
const BODY = '\\documentclass{article}\nZephyr rises over the ridge.\n', REVISED = '\\documentclass{article}\nZephyr sets behind the ridge.\n';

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
try {
  runtime = await openProfile(profile, {compose: true});
  observe(runtime);
  const current = (): Runtime => {assert.ok(runtime !== undefined); return runtime;};
  {
    const guard = await current().store.connection();
    try {
      await guard.raw.run("insert into llm_provider_configs(provider_id,enabled,base_url,timeout_ms,updated_at) values ('deepseek',1,'',60000,'now') on conflict(provider_id) do update set enabled=1,base_url=''", []);
      await guard.raw.run("insert into llm_model_routes(route_kind,route_id,model_kind,provider_id,model_id,updated_at) values ('default','text','text','deepseek','default-fixture','now') on conflict(route_kind,route_id) do update set provider_id='deepseek',model_id=excluded.model_id", []);
    } finally {await guard.close();}
    const credentials = JsonCredentialStore.fromPath(join(profile.root, 'credentials.json'));
    await credentials.set('deepseek', 'synthetic-writing-fixture');
    models = AgentModelResolver.fromAppStore(current().store, credentials);
  }
  const store = current().store, service = () => submission.WritingSubmissionService.fromAppStore(store);

  // 1. A manuscript through the package's own operations, and a conversation bound to it.
  const manuscriptId = (ok(await callOp(current().context, current().packageKey, 'create_runtime_manuscript', {draft: {title: 'Admitted', rootPath: 'main.tex'}}, 'req-create-1')) as {id: string}).id;
  ok(await callOp(current().context, current().packageKey, 'save_runtime_manuscript_file', {request: {manuscriptId, relativePath: 'main.tex', content: BODY}}, 'req-save-1'));
  const conversation = randomUUID();
  {
    const guard = await store.connection();
    try {
      await guard.raw.run("insert into agent_conversations(id,title) values (?1,'Admitted')", [conversation]);
      await guard.raw.run("insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values (?1,'manuscript',?2)", [conversation, manuscriptId]);
    } finally {await guard.close();}
  }

  // 2. A real preparation over the manuscript's file, a private copy whose file is revised, reviewed and published as a change set, and its application begun.
  const preparedOnce = await service().prepare(models, {
    resources: [], userInput: [], conversationId: conversation, requestId: randomUUID(), text: 'Revise', sessionConfig: null, turnConfig: null,
    model: {providerId: MODEL.providerId, modelId: MODEL.modelId, reasoningEffort: null, serviceTier: null},
    context: {manuscriptId, files: [{relativePath: 'main.tex', expectedDiskSha256: createHash('sha256').update(BODY).digest('hex'), buffer: null, selection: null}]}, retrieval: null,
  });
  const record = preparedOnce.record, context = record.context_snapshot_id, receipt = {conversation_id: conversation, request_id: record.request_id, manuscript_id: manuscriptId};
  const copy = await service().prepareWorkspace(receipt, context, {manuscriptId, buffers: []});
  await writeFile(join(await copy.lease.workingDirectory(), 'main.tex'), REVISED);
  await copy.lease[Symbol.asyncDispose]();
  const review = await service().reviewWorkspace(receipt, context), proposal = await service().publishWorkspaceChanges(review.binding, review.changes);
  const original = {conversation, manuscript: manuscriptId, proposal, operation: randomUUID()};
  const request = () => ({manuscriptId, buffers: []});
  // The preparation, the copy, the review and the publication asked about the conversation's scope, as before (the third slice).
  assert.ok(checks.length > 0, 'the conversation\'s scope was never asked'); checks.length = 0;
  await service().beginProposalApplication(conversation, proposal, original.operation, request());
  /** What Core asks about work it admitted to: the manuscript alone, and that the work was admitted. */
  const admitted = {conversationId: null, resourceId: manuscriptId, submission: null, admitted: true};
  const asked = () => checks.splice(0).map(check => check.payload);
  /** The asks an entry made about admitted work. An entry the package's runtime retries asks once per attempt: each attempt is a transaction of its own. */
  const allAdmitted = (who: string, least = 1) => {const payloads = asked(); assert.ok(payloads.length >= least, `${who} asked the package ${payloads.length} time(s)`); assert.deepEqual(payloads, payloads.map(() => admitted), `${who} asked the package about something other than the manuscript alone`);};
  allAdmitted('the application');

  // 3. The admitted work is read, and listed, each after one ask that names no conversation.
  const found = await service().findProposalApplication(conversation, manuscriptId, proposal);
  assert.equal(found?.status, 'applying');
  allAdmitted('the entry');
  assert.deepEqual(await service().readProposalApplication(conversation, manuscriptId, proposal, original.operation), found);
  allAdmitted('the read');
  const page = await discovery.list(store, {manuscriptId, after: null, limit: 64});
  assert.deepEqual(page.items.map(item => item.application.kind === 'state' ? item.application.status : item.application.kind), ['applying']);
  allAdmitted('the listing');

  // 4. The conversation is archived and unbound: the admitted work continues, and a new admission is refused by Core's records.
  {
    const guard = await store.connection();
    try {await guard.raw.run('update agent_conversations set archived=1 where id=?1', [conversation]); await guard.raw.run('delete from agent_conversation_bindings where conversation_id=?1', [conversation]);} finally {await guard.close();}
  }
  assert.deepEqual(await service().findProposalApplication(conversation, manuscriptId, proposal), found);
  allAdmitted('the entry');
  await assert.rejects(service().beginProposalApplication(conversation, proposal, randomUUID(), request()),
    (cause: unknown) => cause instanceof submission.workspace.Error && cause.kind === 'Binding');
  await assert.rejects(service().preflightProposal(conversation, proposal, request()),
    (cause: unknown) => cause instanceof submission.workspace.Error && cause.kind === 'Binding');
  allAdmitted('the entries', 2);

  // 5. The manuscript is archived through the package: every entry is refused before its transaction, by the package's answer; nothing changed.
  ok(await callOp(current().context, current().packageKey, 'archive_runtime_manuscript', {manuscriptId}, 'req-archive-1'));
  const binding = (cause: unknown) => cause instanceof submission.workspace.Error && cause.kind === 'Binding';
  await assert.rejects(service().findProposalApplication(conversation, manuscriptId, proposal), binding);
  await assert.rejects(service().readProposalApplication(conversation, manuscriptId, proposal, original.operation), binding);
  await assert.rejects(discovery.list(store, {manuscriptId, after: null, limit: 64}), (cause: unknown) => cause instanceof CommandError && cause.kind === 'Denied');
  allAdmitted('the entries', 3);
  ok(await callOp(current().context, current().packageKey, 'restore_runtime_manuscript', {manuscriptId}, 'req-restore-1'));
  assert.deepEqual(await service().findProposalApplication(conversation, manuscriptId, proposal), found);
  // A package that cannot answer leaves the scope unconfirmed; nothing changed, and the work is read again once it answers.
  refusing = true;
  await assert.rejects(service().findProposalApplication(conversation, manuscriptId, proposal), (cause: unknown) => cause instanceof submission.workspace.Error && cause.kind === 'Binding' && cause.original instanceof RepositoryError && cause.original.code === 'Storage');
  assert.deepEqual(await service().findProposalApplication(conversation, manuscriptId, proposal), found);
  allAdmitted('the entries', 2);
  // The manuscript the package does not have is denied, as the listing's own lookup used to refuse it: asked about that manuscript alone.
  const unknown = randomUUID();
  await assert.rejects(discovery.list(store, {manuscriptId: unknown, after: null, limit: 64}), (cause: unknown) => cause instanceof CommandError && cause.kind === 'Denied');
  assert.deepEqual(asked(), [{...admitted, resourceId: unknown}]);

  // 6. The admitted work itself continues with the conversation gone: the file is applied to the manuscript's source, and undone, each transaction after its own ask.
  const applied = await service().applyDiskProposalFile(original, 'main.tex');
  assert.equal(applied.status, 'applied');
  assert.equal(await readFileOf(current(), manuscriptId), REVISED);
  allAdmitted('the apply');
  assert.deepEqual(await service().findProposalApplication(conversation, manuscriptId, proposal), applied);
  const undo = randomUUID();
  await service().prepareProposalUndo(original, undo, request());
  await service().startProposalUndo(original, undo, request());
  allAdmitted('the undo preparation', 2);
  const undone = await service().applyDiskUndoFile(original, undo, 'main.tex');
  assert.equal(undone.application.status, 'applied');
  assert.equal(await readFileOf(current(), manuscriptId), BODY);
  allAdmitted('the undo');
  // Archived through the package, the manuscript carries no undo either.
  ok(await callOp(current().context, current().packageKey, 'archive_runtime_manuscript', {manuscriptId}, 'req-archive-2'));
  await assert.rejects(service().findLatestProposalUndo(original), binding);
  await assert.rejects(service().readProposalUndo(original, undo), binding);

  console.info(JSON.stringify({status: 'passed', realPackage: true, realStore: true, changeSetPublished: true, applicationBegun: true, workAskedAboutManuscriptAlone: true,
    archivedRefusedByPackage: true, detachedConversationKeepsAdmittedWork: true, fileAppliedAndUndone: true, syntheticData: true}));
} finally {
  await runtime?.close();
  await rm(profile.root, {recursive: true, force: true});
}
async function readFileOf(opened: Runtime, manuscript: string): Promise<string> {
  const saved = ok(await callOp(opened.context, opened.packageKey, 'read_runtime_manuscript_file', {manuscriptId: manuscript, relativePath: 'main.tex'}, 'req-read-1')) as {content: string};
  return saved.content;
}
