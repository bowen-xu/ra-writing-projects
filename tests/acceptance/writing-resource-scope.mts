// Work over a resource the package provides, outside any change set: instruction trust and the Git
// version commands. Core used to join the manuscript's own table — before reading or granting trust,
// and before inspecting a manuscript's repository — to learn whether it was still active. It now asks
// the package that provides the resource's kind before taking its connection, naming the resource
// alone because these entries have no conversation; the transaction then checks Core's records alone
// (plan 5.18, fourth step, sixth slice). The package decides by the manuscript's own state, as its
// operation keeps it. A package that cannot answer leaves the scope unconfirmed.
// Real store over the built package; synthetic data under `/tmp`. No model is asked and no repository
// is created: the version listing stops where it always did on a manuscript without one.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {rm} from 'node:fs/promises';
import {PluginDataError} from '../../../../ra-workbench/services/core/src/plugin-data/errors.mts';
import * as trust from '../../../../ra-workbench/services/core/src/agent/instruction-trust-commands.mts';
import * as git from '../../../../ra-workbench/services/core/src/agent/git-commands.mts';
import {callOp, createProfile, openProfile, type OpReply, type Runtime} from './writing-backend-harness.mts';

const ok = (reply: OpReply): unknown => {
  assert.equal(reply.ok, true, reply.ok ? '' : JSON.stringify(reply.error));
  return reply.value;
};
const BODY = '\\documentclass{article}\nZephyr rises over the ridge.\n';

const profile = await createProfile();
let runtime: Runtime | undefined;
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
  runtime = await openProfile(profile, {compose: true}); observe(runtime);
  const current = (): Runtime => {assert.ok(runtime !== undefined); return runtime;};
  const store = () => current().store;
  /** What Core asks about a resource it is about to read or work on: the resource alone, and that the work was admitted. */
  const asked = (who: string, resource: string) => {
    const payloads = checks.splice(0).map(check => check.payload);
    assert.deepEqual(payloads, [{conversationId: null, resourceId: resource, submission: null, admitted: true}], `${who} asked the package about something else, or more than once`);
  };
  const unavailable = (cause: unknown) => cause instanceof trust.TrustCommandError && cause.kind === 'Unavailable';
  const gitRefused = (kind: git.GitVersionError['kind']) => (cause: unknown) => cause instanceof git.GitVersionError && cause.kind === kind;

  // 1. A manuscript through the package's own operations.
  const manuscriptId = (ok(await callOp(current().context, current().packageKey, 'create_runtime_manuscript', {draft: {title: 'Trusted', rootPath: 'main.tex'}}, 'req-create-1')) as {id: string}).id;
  ok(await callOp(current().context, current().packageKey, 'save_runtime_manuscript_file', {request: {manuscriptId, relativePath: 'main.tex', content: BODY}}, 'req-save-1'));

  // 2. Trust is read, granted and read again: each after one ask about the manuscript alone.
  assert.deepEqual(await trust.read(store(), manuscriptId), {schemaVersion: 1, manuscriptId, revision: 0n, granted: false, rootMatches: false});
  asked('the trust read', manuscriptId);
  assert.deepEqual(await trust.update(store(), {manuscriptId, expectedRevision: 0n, granted: true}), {schemaVersion: 1, manuscriptId, revision: 1n, granted: true, rootMatches: true});
  asked('the trust grant', manuscriptId);
  const granted = await trust.read(store(), manuscriptId);
  assert.equal(granted.granted, true); assert.equal(granted.rootMatches, true);
  asked('the trusted read', manuscriptId);

  // 3. The Git version listing asks the same way, then goes on to the repository, which this manuscript does not have.
  const versions = () => git.listVersions(store(), {manuscriptId, limit: null});
  await assert.rejects(versions(), gitRefused('NotAGitRepository'));
  asked('the version listing', manuscriptId);

  // 4. Archived through the package: the package's own answer refuses each entry, and the grant is kept as it was.
  ok(await callOp(current().context, current().packageKey, 'archive_runtime_manuscript', {manuscriptId}, 'req-archive-1'));
  await assert.rejects(trust.read(store(), manuscriptId), unavailable); asked('the archived trust read', manuscriptId);
  await assert.rejects(trust.update(store(), {manuscriptId, expectedRevision: 1n, granted: false}), unavailable); asked('the archived revocation', manuscriptId);
  await assert.rejects(versions(), gitRefused('ManuscriptNotFound')); asked('the archived version listing', manuscriptId);
  ok(await callOp(current().context, current().packageKey, 'restore_runtime_manuscript', {manuscriptId}, 'req-restore-1'));
  assert.deepEqual(await trust.read(store(), manuscriptId), granted); asked('the restored read', manuscriptId);

  // 5. A manuscript the package does not have, and a package that cannot answer: nothing is read, and the refusals are the ones the entries always gave.
  const unknown = randomUUID();
  await assert.rejects(trust.read(store(), unknown), unavailable); asked('the unknown manuscript', unknown);
  await assert.rejects(git.listVersions(store(), {manuscriptId: unknown, limit: null}), gitRefused('ManuscriptNotFound')); asked('the unknown manuscript', unknown);
  refusing = true;
  await assert.rejects(trust.read(store(), manuscriptId), unavailable); asked('the unanswering package', manuscriptId);
  refusing = true;
  await assert.rejects(versions(), gitRefused('GitUnavailable')); asked('the unanswering package', manuscriptId);
  assert.deepEqual(await trust.read(store(), manuscriptId), granted); asked('the read after the package answers again', manuscriptId);

  console.info(JSON.stringify({status: 'passed', realPackage: true, realStore: true, trustAskedAboutManuscriptAlone: true, trustGrantedAndKept: true,
    archivedRefusedByPackage: true, unknownRefusedByPackage: true, gitVersionListingAsked: true, syntheticData: true, repositoryCreated: false}));
} finally {
  await runtime?.close();
  await rm(profile.root, {recursive: true, force: true});
}
