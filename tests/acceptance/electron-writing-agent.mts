import {randomUUID} from 'node:crypto';
import {cp, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {createServer} from 'node:net';
import path from 'node:path';
import {startElectronDevelopment, type DevelopmentEvent} from '../../../../ra-workbench/scripts/electron-development.mts';
import {callRuntimePluginOp, findRuntimePackage, invokeCoreCommand, type ElectronDevOwner} from './electron-verification-helpers.mts';

const root = path.resolve(import.meta.dirname, '../../../..');
const workbench = path.join(root, 'ra-workbench');
const writingRoot = path.join(root, 'plugins/ra-writing-projects');
const latest = JSON.parse(await readFile(path.join(writingRoot, 'artifacts/plugin/latest.json'), 'utf8')) as {package: string};
const composition = await mkdtemp(path.join(workbench, '.tmp/native-writing-agent-'));
const profile = await mkdtemp(path.join(composition, 'profile-'));
const fixtureRoot = await mkdtemp('/private/tmp/research-assistant-writing-diff-agent-');
const plugins = path.join(profile, 'plugins');
await mkdir(plugins, {recursive: true});
await cp(path.join(writingRoot, 'artifacts/plugin', latest.package), path.join(plugins, 'writing_projects'), {recursive: true});
await writeFile(path.join(profile, 'core-initialization.json'), JSON.stringify({
  identifier: 'com.bowenxu.research-assistant.dev', version: '0.8.0', isDebugBuild: false, usesDevelopmentData: true,
  paths: {data: path.join(profile, 'data'), configuration: path.join(profile, 'configuration'), cache: path.join(profile, 'cache'), home: path.join(profile, 'home'), resources: workbench, development: profile},
}));

const freePort = async (): Promise<number> => {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {server.once('error', reject); server.listen(0, '127.0.0.1', resolve);});
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('NATIVE_AGENT_PORT_MISSING');
  const port = address.port;
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return port;
};

async function createAgentFixture(owner: ElectronDevOwner): Promise<{packageKey: string; manuscriptId: string; sha256: string; content: string}> {
  const errPrefix = 'DESKTOP_DEV_WRITING_FIXTURE_COMMAND_FAILED';
  await invokeCoreCommand(owner, 'set_ai_credential', {providerId: 'deepseek', apiKey: 'native-acceptance-fixture'}, errPrefix);
  await invokeCoreCommand(owner, 'save_llm_provider_config', {draft: {providerId: 'deepseek', enabled: true, baseUrl: 'https://api.deepseek.com', timeoutMs: 60000}}, errPrefix);
  const config = await invokeCoreCommand<{providers?: {providerId: string; enabled: boolean; credentialConfigured: boolean; baseUrl: string}[]}>(owner, 'get_llm_configuration', {}, errPrefix);
  const provider = config.providers?.find(item => item.providerId === 'deepseek');
  if (!provider?.enabled || !provider.credentialConfigured || provider.baseUrl !== 'https://api.deepseek.com') {
    throw new Error('DESKTOP_DEV_WRITING_FIXTURE_PROVIDER_INVALID');
  }
  const createOp = 'create_runtime_manuscript';
  const pkg = await findRuntimePackage(owner, createOp, 'project');
  if (!pkg || typeof pkg.packageKey !== 'string') throw new Error('DESKTOP_DEV_WRITING_FIXTURE_PACKAGE_MISSING');
  const manuscript = await callRuntimePluginOp<{id: string}>(owner, pkg, createOp, {draft: {projectId: null, title: 'Synthetic Electron Agent Manuscript', rootPath: 'main.tex'}}, errPrefix);
  const manuscriptId = manuscript.id;
  if (typeof manuscriptId !== 'string') throw new Error('DESKTOP_DEV_WRITING_FIXTURE_MANUSCRIPT_INVALID');
  const content = 'Synthetic Electron Agent fixture.';
  try {
    const file = await callRuntimePluginOp<{relativePath: string; sha256: string}>(owner, pkg, 'save_runtime_manuscript_file', {request: {manuscriptId, relativePath: 'main.tex', content, expectedSha256: null}}, errPrefix);
    if (file.relativePath !== 'main.tex' || typeof file.sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(file.sha256)) {
      throw new Error('DESKTOP_DEV_WRITING_FIXTURE_FILE_INVALID');
    }
    return {packageKey: pkg.packageKey, manuscriptId, sha256: file.sha256, content};
  } catch (cause) {
    await callRuntimePluginOp(owner, pkg, 'delete_runtime_manuscript', {manuscriptId}, errPrefix).catch(() => undefined);
    throw cause;
  }
}

async function cleanupAgentFixture(owner: ElectronDevOwner, packageKey: string, manuscriptId: string): Promise<void> {
  const deleteOp = 'delete_runtime_manuscript';
  const pkg = await findRuntimePackage(owner, deleteOp, 'project', packageKey);
  await callRuntimePluginOp(owner, pkg, deleteOp, {manuscriptId}, 'DESKTOP_DEV_WRITING_FIXTURE_CLEANUP_FAILED');
}

async function runAgentToolFlow(owner: ElectronDevOwner, manuscriptId: string, expectedSha256: string): Promise<Record<string, unknown>> {
  const errPrefix = 'DESKTOP_DEV_WRITING_TOOL_COMMAND_FAILED';
  const {observerId} = await owner.verify('observe-event', undefined, {eventName: 'research-writing-file-delivery'}) as {observerId: string};
  try {
    const conversationId = randomUUID(), requestId = randomUUID(), operationId = randomUUID();
    const binding = {kind: 'manuscript', resourceId: manuscriptId};
    await invokeCoreCommand(owner, 'agent_create_bound_conversation', {request: {operationId, id: conversationId, binding}}, errPrefix);
    const request = {
      conversationId, requestId, text: 'Apply the approved synthetic writing patch.', userInput: [],
      context: {manuscriptId, files: [{relativePath: 'main.tex', expectedDiskSha256: expectedSha256, buffer: null, selection: null}]},
      resources: [], retrieval: null, model: {providerId: 'deepseek', modelId: 'deepseek-v4-pro', reasoningEffort: null, serviceTier: null}, sessionConfig: null, turnConfig: null,
    };
    const preview = await invokeCoreCommand<{contextSnapshotId: string; input: {model: {providerId: string; modelId: string}}}>(owner, 'agent_prepare_writing_submission', {request}, errPrefix);
    const model = preview.input.model;
    const scope = {conversationId, requestId, manuscriptId, contextSnapshotId: preview.contextSnapshotId};
    const workspace = await invokeCoreCommand<{approved: boolean; turnId: string; leaseId: string; manifestHash: string}>(owner, 'agent_prepare_writing_workspace', {request: {scope, buffers: []}}, errPrefix);
    if (workspace.approved !== true) throw new Error('DESKTOP_DEV_WRITING_TOOL_WORKSPACE_NOT_APPROVED');
    const approval = await invokeCoreCommand<{approved: boolean}>(owner, 'agent_approve_writing_workspace', {request: {scope, turnId: workspace.turnId, leaseId: workspace.leaseId, manifestHash: workspace.manifestHash}}, errPrefix);
    if (approval.approved !== true) throw new Error('DESKTOP_DEV_WRITING_TOOL_WORKSPACE_APPROVAL_INVALID');

    let deliveryRequest: {scope: unknown; turnId: string; binding: unknown} | null = null;
    let deliveryFailure: string | null = null;
    const deliveryReady = Promise.withResolvers<{changes: number; proposalId: string; application: unknown}>();
    const deliveryTask = (async () => {
      try {
        let rawEvent: string | undefined;
        const waitDeadline = performance.now() + 60_000;
        while (rawEvent === undefined && performance.now() < waitDeadline) {
          const drained = await owner.verify('read-events', undefined, {observerId}) as {events: string[]};
          rawEvent = drained.events[0];
          if (rawEvent === undefined) await new Promise(resolve => setTimeout(resolve, 25));
        }
        if (rawEvent === undefined) throw new Error('DESKTOP_DEV_WRITING_DELIVERY_TIMEOUT');
        const incoming = JSON.parse(rawEvent) as {scope?: {conversationId?: string; requestId?: string}; turnId: string; binding: unknown};
        if (!incoming || typeof incoming !== 'object' || incoming.scope?.conversationId !== conversationId || incoming.scope?.requestId !== requestId) {
          throw new Error('DESKTOP_DEV_WRITING_DELIVERY_IDENTITY_INVALID');
        }
        deliveryRequest = incoming as {scope: unknown; turnId: string; binding: unknown};
        const review = await invokeCoreCommand<{changes: {path: string; before: unknown; after: unknown}[]}>(owner, 'agent_review_writing_workspace_binding', {request: incoming.binding}, errPrefix);
        const changes = review.changes.map(change => ({path: change.path, before: change.before, after: change.after}));
        if (changes.length === 0) throw new Error('DESKTOP_DEV_WRITING_DELIVERY_EMPTY');
        const proposal = await invokeCoreCommand<{proposalId: string}>(owner, 'agent_publish_writing_proposal', {request: {binding: incoming.binding, changes}}, errPrefix);
        const application = {conversationId, manuscriptId, proposalId: proposal.proposalId, operationId: randomUUID()};
        await invokeCoreCommand(owner, 'agent_writing_proposal_application', {request: {action: 'begin', scope: application, buffers: []}}, errPrefix);
        for (const change of changes) {
          await invokeCoreCommand(owner, 'agent_writing_proposal_application', {request: {action: 'applyDisk', scope: application, path: change.path}}, errPrefix);
        }
        deliveryReady.resolve({changes: changes.length, proposalId: proposal.proposalId, application});
        await invokeCoreCommand(owner, 'agent_report_writing_file_delivery', {result: {request: incoming, complete: true, message: 'Synthetic Electron delivery applied.'}}, errPrefix);
      } catch (error) {
        deliveryFailure = String(error);
        deliveryReady.reject(error);
      }
    })();
    void deliveryTask;

    const start = await invokeCoreCommand<{turnId: string}>(owner, 'agent_start_writing_submission', {
      request: {conversationId, requestId, manuscriptId, contextSnapshotId: preview.contextSnapshotId, model: {providerId: model.providerId, modelId: model.modelId, revision: null}, mode: 'deepSeekNonThinking'},
    }, errPrefix);
    const deadline = performance.now() + 60_000;
    let history: {events?: unknown[]};
    do {
      await new Promise(resolve => setTimeout(resolve, 100));
      history = await invokeCoreCommand(owner, 'agent_read_history', {request: {conversationId, afterSeq: 0, limit: 100, snapshotId: null}}, errPrefix);
    } while (performance.now() < deadline && !JSON.stringify(history).includes('turnFinished'));
    const encoded = JSON.stringify(history), toolCall = encoded.includes('research_apply_patch'), toolResult = encoded.includes('toolResult');
    if (!toolCall || !toolResult) throw new Error('DESKTOP_DEV_WRITING_TOOL_RECEIPT_MISSING');
    const terminal = encoded.includes('"type":"turnFinished"') && encoded.includes('"outcome":"completed"');
    if (!terminal) throw new Error('DESKTOP_DEV_WRITING_TOOL_TERMINAL_MISSING');
    const deliveryReceipt = await deliveryReady.promise;
    await invokeCoreCommand(owner, 'agent_acknowledge_writing_file_delivery', {request: {scope: deliveryRequest!.scope, turnId: deliveryRequest!.turnId}}, errPrefix);
    if (deliveryFailure !== null) throw new Error(deliveryFailure);
    const durable = await invokeCoreCommand(owner, 'agent_read_history', {request: {conversationId, afterSeq: 0, limit: 100, snapshotId: null}}, errPrefix);
    if (!JSON.stringify(durable).includes('research_apply_patch')) throw new Error('DESKTOP_DEV_WRITING_TOOL_DURABLE_HISTORY_MISSING');
    return {conversationId, requestId, turnId: start.turnId, toolCall, toolResult, terminal, durable: true, delivery: deliveryReceipt !== null, eventCount: history.events?.length ?? 0};
  } finally {
    await owner.verify('unobserve-event', undefined, {observerId}).catch(() => undefined);
  }
}

async function runDeliveryReopenCheck(owner: ElectronDevOwner, conversationId: string, manuscriptId: string): Promise<Record<string, unknown>> {
  const errPrefix = 'DESKTOP_DEV_WRITING_DELIVERY_REOPEN_COMMAND_FAILED';
  const history = await invokeCoreCommand(owner, 'agent_read_history', {request: {conversationId, afterSeq: 0, limit: 100, snapshotId: null}}, errPrefix);
  const encoded = JSON.stringify(history);
  const deliveries = await invokeCoreCommand<{items: unknown[]}>(owner, 'agent_list_writing_file_deliveries', {request: {manuscriptId, after: null, limit: 64}}, errPrefix);
  if (!encoded.includes('research_apply_patch') || !encoded.includes('research_deliver_files') || !encoded.includes('"outcome":"completed"')) {
    throw new Error('DESKTOP_DEV_WRITING_DELIVERY_REOPEN_HISTORY_INVALID');
  }
  if (!Array.isArray(deliveries.items) || deliveries.items.length !== 0) throw new Error('DESKTOP_DEV_WRITING_DELIVERY_REOPEN_UNSETTLED');
  return {conversationId, historyDurable: true, deliverySettled: true, pendingDeliveries: deliveries.items.length};
}

async function runCancelRecoveryFlow(owner: ElectronDevOwner, manuscriptId: string, expectedSha256: string): Promise<Record<string, unknown>> {
  const errPrefix = 'DESKTOP_DEV_WRITING_CANCEL_COMMAND_FAILED';
  const conversationId = randomUUID(), requestId = randomUUID(), operationId = randomUUID();
  const binding = {kind: 'manuscript', resourceId: manuscriptId};
  try {
    await invokeCoreCommand(owner, 'agent_create_bound_conversation', {request: {operationId, id: conversationId, binding}}, errPrefix);
    const request = {
      conversationId, requestId, text: 'Apply the approved synthetic writing patch.', userInput: [],
      context: {manuscriptId, files: [{relativePath: 'main.tex', expectedDiskSha256: expectedSha256, buffer: null, selection: null}]},
      resources: [], retrieval: null, model: {providerId: 'deepseek', modelId: 'deepseek-v4-pro', reasoningEffort: null, serviceTier: null}, sessionConfig: null, turnConfig: null,
    };
    const preview = await invokeCoreCommand<{contextSnapshotId: string; input: {model: {providerId: string; modelId: string}}}>(owner, 'agent_prepare_writing_submission', {request}, errPrefix);
    const model = preview.input.model;
    const scope = {conversationId, requestId, manuscriptId, contextSnapshotId: preview.contextSnapshotId};
    const workspace = await invokeCoreCommand<{approved: boolean; turnId: string; leaseId: string; manifestHash: string}>(owner, 'agent_prepare_writing_workspace', {request: {scope, buffers: []}}, errPrefix);
    if (workspace.approved !== true) throw new Error('DESKTOP_DEV_WRITING_CANCEL_WORKSPACE_NOT_APPROVED');
    const approval = await invokeCoreCommand<{approved: boolean}>(owner, 'agent_approve_writing_workspace', {request: {scope, turnId: workspace.turnId, leaseId: workspace.leaseId, manifestHash: workspace.manifestHash}}, errPrefix);
    if (approval.approved !== true) throw new Error('DESKTOP_DEV_WRITING_CANCEL_WORKSPACE_APPROVAL_INVALID');
    const start = await invokeCoreCommand<{turnId: string; runId: string}>(owner, 'agent_start_writing_submission', {
      request: {conversationId, requestId, manuscriptId, contextSnapshotId: preview.contextSnapshotId, model: {providerId: model.providerId, modelId: model.modelId, revision: null}, mode: 'deepSeekNonThinking'},
    }, errPrefix);
    if (typeof start.turnId !== 'string' || typeof start.runId !== 'string') throw new Error('DESKTOP_DEV_WRITING_CANCEL_START_INVALID');
    const startedDeadline = performance.now() + 15_000;
    let history: {events?: {payload?: {type?: string; isError?: boolean}}[]};
    do {
      await new Promise(resolve => setTimeout(resolve, 100));
      history = await invokeCoreCommand(owner, 'agent_read_history', {request: {conversationId, afterSeq: 0, limit: 100, snapshotId: null}}, errPrefix);
    } while (performance.now() < startedDeadline && !JSON.stringify(history).includes('modelRequestStarted'));
    const interrupt = await invokeCoreCommand<{conversationId: string; turnId: string; cancellationRequested: boolean}>(owner, 'agent_interrupt_turn', {request: {conversationId, turnId: start.turnId}}, errPrefix);
    if (interrupt.conversationId !== conversationId || interrupt.turnId !== start.turnId || interrupt.cancellationRequested !== true) {
      throw new Error('DESKTOP_DEV_WRITING_CANCEL_NOT_ACCEPTED');
    }
    const terminalDeadline = performance.now() + 30_000;
    do {
      await new Promise(resolve => setTimeout(resolve, 100));
      history = await invokeCoreCommand(owner, 'agent_read_history', {request: {conversationId, afterSeq: 0, limit: 100, snapshotId: null}}, errPrefix);
    } while (performance.now() < terminalDeadline && !JSON.stringify(history).includes('turnFinished'));
    const encoded = JSON.stringify(history), modelStarted = encoded.includes('modelRequestStarted');
    const toolResult = history.events?.some(event => event.payload?.type === 'toolResult' && event.payload.isError === false) === true;
    const cancelled = encoded.includes('"outcome":"canceled"'), interrupted = encoded.includes('"outcome":"interrupted"');
    const terminal = encoded.includes('"type":"turnFinished"') && (cancelled || interrupted);
    if (!modelStarted || toolResult || !terminal) throw new Error('DESKTOP_DEV_WRITING_CANCEL_TERMINAL_INVALID');
    const restored = await invokeCoreCommand<{conversationId: string; requestId: string; manuscriptId: string; turnId: string}>(owner, 'agent_restore_writing_submission', {request: {conversationId, requestId, manuscriptId}}, errPrefix);
    if (restored.conversationId !== conversationId || restored.requestId !== requestId || restored.manuscriptId !== manuscriptId || restored.turnId !== start.turnId) {
      throw new Error('DESKTOP_DEV_WRITING_CANCEL_RESTORE_INVALID');
    }
    const durable = await invokeCoreCommand<{events?: unknown[]}>(owner, 'agent_read_history', {request: {conversationId, afterSeq: 0, limit: 100, snapshotId: null}}, errPrefix);
    const durableEncoded = JSON.stringify(durable);
    if (!durableEncoded.includes('"outcome":"canceled"') && !durableEncoded.includes('"outcome":"interrupted"')) {
      throw new Error('DESKTOP_DEV_WRITING_CANCEL_DURABLE_HISTORY_MISSING');
    }
    return {conversationId, requestId, turnId: start.turnId, runId: start.runId, cancelled: true, terminal: true, outcome: cancelled ? 'canceled' : 'interrupted', durable: true, restored: true, eventCount: durable.events?.length ?? 0};
  } finally {
    await invokeCoreCommand(owner, 'agent_delete_conversation', {request: {schemaVersion: 1, requestId: randomUUID(), conversationId, binding, expectedTitle: '新对话', expectedDurableCount: 0, force: true, expectedEpoch: null}}, errPrefix).catch(() => undefined);
  }
}

const previous = {
  enabled: process.env.RESEARCH_ASSISTANT_NATIVE_AGENT_ACCEPTANCE,
  fixture: process.env.RESEARCH_ASSISTANT_NATIVE_AGENT_ACCEPTANCE_ROOT,
  profile: process.env.RESEARCH_ASSISTANT_DESKTOP_CORE_PROFILE,
};
process.env.RESEARCH_ASSISTANT_NATIVE_AGENT_ACCEPTANCE = '1';
process.env.RESEARCH_ASSISTANT_NATIVE_AGENT_ACCEPTANCE_ROOT = fixtureRoot;
process.env.RESEARCH_ASSISTANT_DESKTOP_CORE_PROFILE = 'development';
const events: DevelopmentEvent[] = [];
let owner: ElectronDevOwner | undefined;
let packageKey = '';
let manuscriptId = '';
let cancellationManuscriptId = '';
try {
  owner = await startElectronDevelopment({root: workbench, profile, port: await freePort(), verify: true, onEvent: event => events.push(event)});
  const deadline = performance.now() + 120_000;
  while (!events.some(event => event.kind === 'ready') && performance.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
  if (!events.some(event => event.kind === 'ready')) throw new Error('NATIVE_AGENT_ELECTRON_READY_TIMEOUT');
  await owner.verify('status');
  const fixture = await createAgentFixture(owner);
  packageKey = fixture.packageKey; manuscriptId = fixture.manuscriptId;
  const requiredInput = 'Apply the approved synthetic writing patch.';
  await writeFile(path.join(fixtureRoot, 'native-acceptance.json'), JSON.stringify({dataDirectory: fixtureRoot, manuscriptId}));
  await writeFile(path.join(fixtureRoot, 'native-acceptance-model.json'), JSON.stringify({schemaVersion: 1, manuscriptId, requiredInput, pauseBeforeCall: null,
    steps: [{kind: 'tool', name: 'research_apply_patch', arguments: {patch: `*** Begin Patch\n*** Update File: workspace/${manuscriptId}/main.tex\n@@\n-Synthetic Electron Agent fixture.\n+Synthetic Electron Agent fixture changed.\n*** End Patch`}}, {kind: 'text', text: 'Synthetic workspace patch completed.'},
      {kind: 'text', text: 'Synthetic final answer after delivery.'}, {kind: 'text', text: 'Synthetic final answer continuation.'}, {kind: 'text', text: 'Synthetic final answer complete.'}]}));
  const result = await runAgentToolFlow(owner, manuscriptId, fixture.sha256);
  if (result.toolCall !== true || result.toolResult !== true || result.terminal !== true || result.durable !== true || result.delivery !== true) throw new Error('NATIVE_AGENT_ACCEPTANCE_INCOMPLETE');
  const deliveryConversationId = String(result.conversationId);
  await owner.close(); owner = undefined;
  await new Promise(resolve => setTimeout(resolve, 500));
  const reopenedEvents: DevelopmentEvent[] = [];
  owner = await startElectronDevelopment({root: workbench, profile, port: await freePort(), verify: true, onEvent: event => reopenedEvents.push(event)});
  const reopenedDeadline = performance.now() + 120_000;
  while (!reopenedEvents.some(event => event.kind === 'ready') && performance.now() < reopenedDeadline) await new Promise(resolve => setTimeout(resolve, 50));
  if (!reopenedEvents.some(event => event.kind === 'ready')) throw new Error('NATIVE_AGENT_REOPEN_READY_TIMEOUT');
  const deliveryReopen = await runDeliveryReopenCheck(owner, deliveryConversationId, manuscriptId);
  if (deliveryReopen.historyDurable !== true || deliveryReopen.deliverySettled !== true) throw new Error('NATIVE_AGENT_DELIVERY_REOPEN_INCOMPLETE');
  const cancellationFixture = await createAgentFixture(owner);
  cancellationManuscriptId = cancellationFixture.manuscriptId;
  await writeFile(path.join(fixtureRoot, 'native-acceptance.json'), JSON.stringify({dataDirectory: fixtureRoot, manuscriptId: cancellationFixture.manuscriptId}));
  await writeFile(path.join(fixtureRoot, 'native-acceptance-model.json'), JSON.stringify({schemaVersion: 1, manuscriptId: cancellationFixture.manuscriptId, requiredInput, pauseBeforeCall: null,
    steps: [{kind: 'tool', name: 'research_apply_patch', arguments: {patch: `*** Begin Patch\n*** Update File: workspace/${cancellationFixture.manuscriptId}/main.tex\n@@\n-Synthetic Electron Agent fixture.\n+Synthetic canceled workspace patch.\n*** End Patch`}}, {kind: 'text', text: 'Synthetic canceled workspace patch.'}]}));
  const cancelled = await runCancelRecoveryFlow(owner, cancellationFixture.manuscriptId, cancellationFixture.sha256);
  if (cancelled.cancelled !== true || cancelled.terminal !== true || cancelled.durable !== true || cancelled.restored !== true) throw new Error('NATIVE_AGENT_CANCEL_RECOVERY_INCOMPLETE');
  console.log(JSON.stringify({status: 'passed', packageKey, manuscriptId, fixtureRoot, events: events.filter(event => event.kind === 'ready').length + reopenedEvents.filter(event => event.kind === 'ready').length, deliveryColdReopen: true, ...result, ...cancelled}));
} finally {
  if (owner !== undefined) {
    if (packageKey !== '' && manuscriptId !== '') await cleanupAgentFixture(owner, packageKey, manuscriptId).catch(() => undefined);
    if (packageKey !== '' && cancellationManuscriptId !== '') await cleanupAgentFixture(owner, packageKey, cancellationManuscriptId).catch(() => undefined);
    await owner.close().catch(() => undefined);
  }
  await rm(fixtureRoot, {recursive: true, force: true});
  await rm(composition, {recursive: true, force: true});
  for (const [key, value] of Object.entries(previous)) {
    const name = key === 'enabled' ? 'RESEARCH_ASSISTANT_NATIVE_AGENT_ACCEPTANCE' : key === 'fixture' ? 'RESEARCH_ASSISTANT_NATIVE_AGENT_ACCEPTANCE_ROOT' : 'RESEARCH_ASSISTANT_DESKTOP_CORE_PROFILE';
    if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
}
