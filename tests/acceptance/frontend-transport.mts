/** The plugin's own frontend gateways over the real plugin operation command
 * and a real Core profile, with no native operation service. Core refuses a
 * declared write that has no request id, so a gateway that drops it fails here
 * as it would in the application. Data is synthetic and lives under `/tmp`. */
import assert from 'node:assert/strict';
import {readFile, rm} from 'node:fs/promises';
import path from 'node:path';
import type {PluginTransport, PluginTransportRequest} from '@research-assistant/workbench-sdk/transport';
import type {CommandContext} from '../../../../ra-workbench/services/core/src/app/command-context.mts';
import {createTransportWritingCheckpointGateway} from '../../src/features/writing/gateway/writingCheckpointGateway.ts';
import {createTransportWritingNoteAssetGateway} from '../../src/features/writing/gateway/writingNoteAssetGateway.ts';
import {callOp, createProfile, openProfile} from './writing-backend-harness.mts';
import {manuscriptId, seedFixtureData} from './writing-backend-fixture.mts';

/** The Workbench host's own shape of a request: one Core command per operation. */
function frontendTransport(context: CommandContext, packageKey: string): PluginTransport {
  return {
    packageKey,
    async request<T>(input: PluginTransportRequest): Promise<T> {
      const reply = await callOp(context, packageKey, input.operation, {...input.payload}, input.requestId, input.capability);
      if (reply.ok) return reply.value as T;
      throw Object.assign(new Error(`plugin operation failed: ${input.operation}`), reply.error);
    },
    prepareSettlement() {throw new Error('TEST_UNEXPECTED_SETTLEMENT');},
    isActive: () => true,
    onClose: () => () => undefined,
  };
}

/** The SDK's valid checkpoint record, placed on the manuscript's document.
 * The frontend gateway decodes it strictly before anything is sent. */
async function checkpointFor(id: string): Promise<Record<string, unknown>> {
  const fixture = path.resolve(import.meta.dirname, '../../../../ra-workbench-sdk/packages/writing/fixtures/document-checkpoint-v1.json');
  return {...JSON.parse(await readFile(fixture, 'utf8')) as Record<string, unknown>, manuscriptId: id, relativePath: 'main.tex'};
}

const profile = await createProfile();
try {
  const runtime = await openProfile(profile);
  const {context, packageKey, store} = runtime;
  try {
    await seedFixtureData(store);
    const transport = frontendTransport(context, packageKey);

    // Saving a document checkpoint is a declared write. The gateway attaches
    // the request id itself; the caller supplies none.
    const checkpoints = createTransportWritingCheckpointGateway(transport);
    const checkpoint = await checkpointFor(manuscriptId);
    assert.equal((await checkpoints.save({expectedRevision: null, checkpoint})).revision, 1);
    const next = {...checkpoint, version: 4, content: 'next body'};
    assert.equal((await checkpoints.save({expectedRevision: 1, checkpoint: next})).revision, 2);
    assert.deepEqual((await checkpoints.list(manuscriptId)).map(row => [row.revision, row.checkpoint.content]), [[2, 'next body']]);
    // A changed document against a revision nobody holds is refused; an
    // unchanged one is an idempotent no-op.
    await assert.rejects(checkpoints.save({expectedRevision: 99, checkpoint: {...next, version: 5, content: 'stale'}}),
      (error: unknown) => (error as {code?: string}).code === 'checkpoint_conflict');
    assert.equal((await checkpoints.save({expectedRevision: 99, checkpoint: next})).revision, 2);

    // The refusal those gateways avoid: the same declared writes without a request id.
    const assetBytes = [137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4];
    for (const [operation, payload] of [
      ['save_runtime_writing_document_checkpoint', {write: {checkpoint: next, expectedRevision: 2}}],
      ['import_runtime_writing_note_asset', {manuscriptId, displayName: 'fig.png', mimeType: 'image/png', bytes: assetBytes}],
    ] as const) {
      const refused = await callOp(context, packageKey, operation, payload);
      assert.equal(refused.ok, false, operation);
      assert.equal(!refused.ok && refused.error.code, 'plugin_operation_request_id_required', operation);
    }

    // Importing a note asset is the other declared write with its own gateway.
    const assets = createTransportWritingNoteAssetGateway(transport);
    const imported = await assets.importAsset({manuscriptId, displayName: 'fig.png', mimeType: 'image/png', bytes: assetBytes});
    assert.equal(imported.displayName, `${imported.assetId}.png`);
    assert.deepEqual(await assets.readAsset(manuscriptId, imported.assetId), assetBytes);
  } finally {
    await runtime.close();
  }
} finally {
  await rm(profile.root, {recursive: true, force: true});
}
console.log(JSON.stringify({status: 'passed', frontendGateways: ['writingCheckpointGateway', 'writingNoteAssetGateway'],
  checkpointSave: true, checkpointConflict: true, noteAssetImport: true, missingRequestIdRefused: 2, nativeServiceRegistered: false}));
