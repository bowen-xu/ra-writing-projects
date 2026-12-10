import {createHash} from "node:crypto";
import {describe, expect, it} from "vitest";
import {BackendFailure, type DataValue, type JsonValue, type OperationContext} from "@research-assistant/workbench-backend-sdk/plugin-backend";
import {LOOKUP_WRITING_PREPARATION, PREPARE_WRITING_SUBMISSION, WRITING_AGENT, WRITING_BACKEND_OPERATIONS, WRITING_SUBMISSIONS_CAPABILITY} from "./operation-specs.ts";
import {createWritingSubmissionPreparationHandlers} from "./prepare-writing-submission.ts";

const text = (value: string): DataValue => ({kind: "text", value});
const CONVERSATION = "22222222-2222-4222-8222-222222222222";
const REQUEST = "33333333-3333-4333-8333-333333333333";
const MANUSCRIPT = "44444444-4444-4444-8444-444444444444";
const RECEIPT = {kind: "agent.writing.submission.prepare", version: 1, fingerprint: "a".repeat(64)};
const COMPACTION_RECEIPT = {kind: "agent.queue.compaction.prepare", version: 1, fingerprint: "b".repeat(64)};
const INPUT = "55555555-5555-4555-8555-555555555555", PREVIOUS = "66666666-6666-4666-8666-666666666666";
const COMMAND = "{\"kind\":\"queuedCompactionPrepare:v1\"}";
/** The user layer as Core's payload states it over the backend's wire: plain JSON, the byte bound a number. */
const USER_LAYER = {origin: {tier: "user", source_id: "agent/config.toml", revision: "u1"}, instructions: {max_bytes: 4096, fallback_filenames: ["TEAM.md"]}};
const ROOT = {canonicalPath: "/workspace", device: "1", inode: "2"};
const REQUEST_OF = (overrides: object = {}): JsonValue => ({
  conversationId: CONVERSATION, requestId: REQUEST, text: "Explain the draft", userInput: [],
  context: {manuscriptId: MANUSCRIPT, files: []}, resources: [], retrieval: null, model: null, sessionConfig: null, turnConfig: null, ...overrides,
} as JsonValue);
const PAYLOAD = (overrides: object = {}): JsonValue => ({
  conversationId: CONVERSATION, requestId: REQUEST, receipt: RECEIPT, expectedEpoch: null, request: REQUEST_OF(),
  ...overrides,
} as JsonValue);
const FENCE = {epoch: "epoch-1", sqlFence: "7"};
const DRAFT = "The draft.";
const DRAFT_DIGEST = createHash("sha256").update(DRAFT, "utf8").digest("hex");

/** One lookup over the participant answers the test supplies. */
function setup(action: string, payload: JsonValue, participant: (action: string, payload: JsonValue) => Promise<JsonValue>) {
  const asked: {participant: string; action: string; payload: JsonValue}[] = [];
  const context: OperationContext = {
    operation: action, access: action === PREPARE_WRITING_SUBMISSION ? "write" : "read", payload,
    async read(statement, args) {
      if (statement === "project-get") {
        const row: readonly DataValue[] = [text(MANUSCRIPT), text("__standalone_writing__"), text("Paper"), text("main.tex"), text("active"), text("now"), text("now")];
        return [row];
      }
      if (statement === "project-context-current-file") {
        const row: readonly DataValue[] = [text(DRAFT_DIGEST)];
        return [row];
      }
      if (statement === "project-files") {
        const row: readonly DataValue[] = [text(MANUSCRIPT), text("main.tex"), text("tex"), {kind: "integer", value: 11n}, text(DRAFT_DIGEST), text("now")];
        return [row];
      }
      if (statement === "project-context-text-paths") {
        return [[text("main.tex")]];
      }
      if (statement === "project-context-label") {
        return [[text("Paper")]];
      }
      if (statement === "project-context-file-label") {
        const arg = args?.[1];
        return [[text(arg?.kind === "text" ? arg.value : "main.tex")]];
      }
      void args;
      throw new Error(`unexpected statement ${statement}`);
    },
    async write() {throw new Error("a lookup must not write");},
    async notifyDelete() {throw new Error("a lookup must not notify a delete");},
    async callParticipant(name, called, calledPayload): Promise<JsonValue> {
      asked.push({participant: name, action: called, payload: calledPayload ?? null});
      const answer = await participant(called, calledPayload ?? null);
      return answer === undefined ? null : answer;
    },
  };
  return {asked, run: () => createWritingSubmissionPreparationHandlers()[action]!(context)};
}
/** The declared failure of an operation: its code, with the phase and the cause it reports,
 * the fence of its transaction and, for a failure of the SQL layer, SQLite's codes. */
async function refusal(run: Promise<JsonValue>) {
  let cause: unknown;
  await run.then(() => undefined, (error: unknown) => {cause = error;});
  expect(cause).toBeInstanceOf(BackendFailure);
  const details = (cause as BackendFailure).details as {phase?: string; safeCause?: string; epoch?: string; sqlFence?: string; sqliteCode?: string; sqliteExtendedCode?: number};
  return {code: (cause as BackendFailure).code, phase: details.phase, safeCause: details.safeCause, epoch: details.epoch, sqlFence: details.sqlFence, sqliteCode: details.sqliteCode, sqliteExtendedCode: details.sqliteExtendedCode};
}
const HOST = {remoteCompactionV2: null, userInput: [], skillInstructions: [], text: "Explain the draft",
  model: {providerId: "sample", modelId: "synthetic", revision: null}, reasoningEffort: null, serviceTier: null,
  instructions: [], instructionConfigs: [], skills: []};
/** A preparation over an untrusted workspace whose one file is the draft on disk, the request
 * freezing it at `expectedDiskSha256`; `record` answers what comes after the file was read. */
function preparing(expectedDiskSha256: string, record: (action: string, payload: JsonValue) => Promise<JsonValue>, stated: object = {}) {
  const payload = PAYLOAD({host: HOST, request: REQUEST_OF({context: {manuscriptId: MANUSCRIPT, files: [{relativePath: "main.tex", expectedDiskSha256, buffer: null, selection: null}]}}), ...stated});
  return setup(PREPARE_WRITING_SUBMISSION, payload, async (action, asked) => {
    if (action === "lookupPreparation") return {...FENCE, receipt: false, record: false, orphaned: false};
    if (action === "readInstructionTrust") return {trust: null};
    if (action === "readText") return {content: DRAFT, sha256: DRAFT_DIGEST};
    return record(action, asked);
  });
}
/** What the settled record was asked as, by a preparation that comes to the record. */
async function inserted(run: Promise<JsonValue>, asked: readonly {action: string; payload: JsonValue}[]): Promise<Record<string, unknown>> {
  await run;
  return asked.find(entry => entry.action === "insertSubmission")!.payload as Record<string, unknown>;
}
const settled = async (action: string): Promise<JsonValue> => {
  if (action === "insertSubmission") return {turnId: "turn-1"};
  if (action === "recordReceipt") return FENCE;
  throw new Error(`unexpected participant call ${action}`);
};

describe("the writing submission preparation", () => {
  it("is declared beside the scope check, each under the sessions capability", () => {
    const kind = WRITING_AGENT.submissionKinds.find(entry => entry.kind === "manuscript")!;
    expect(kind.prepare).toBe(PREPARE_WRITING_SUBMISSION);
    expect(kind.lookup).toBe(LOOKUP_WRITING_PREPARATION);
    const declared = WRITING_BACKEND_OPERATIONS.map(operation => operation.name);
    expect(declared).toContain(PREPARE_WRITING_SUBMISSION);
    expect(declared).toContain(LOOKUP_WRITING_PREPARATION);
    const accesses = new Map(WRITING_BACKEND_OPERATIONS.map(operation => [operation.name, operation]));
    expect(accesses.get(PREPARE_WRITING_SUBMISSION)!.capability).toBe(WRITING_SUBMISSIONS_CAPABILITY);
    expect(accesses.get(PREPARE_WRITING_SUBMISSION)!.access).toBe("write");
    expect(accesses.get(LOOKUP_WRITING_PREPARATION)!.access).toBe("read");
  });

  it("answers that nothing is settled, without reading a record", async () => {
    const {asked, run} = setup(LOOKUP_WRITING_PREPARATION, PAYLOAD(), async (action) => {
      expect(action).toBe("lookupPreparation");
      return {...FENCE, receipt: false};
    });
    expect(await run()).toEqual({epoch: "epoch-1", sqlFence: "7", receipt: false});
    expect(asked.map(entry => entry.action)).toEqual(["lookupPreparation"]);
    const call = asked[0]!;
    expect(call.participant).toBe("core.agent-sessions");
    const payload = call.payload as {records?: boolean; text?: string};
    expect(payload.records).toBe(false);
    expect(payload.text).toBe("Explain the draft");
  });

  it("verifies a settled record's sources belong to the manuscript", async () => {
    const anchored = {sourceId: "writing:one", kind: "manuscript", resourceId: "main.tex", revision: "r1", anchor: {manuscriptId: MANUSCRIPT}, text: "The draft."};
    const {run} = setup(LOOKUP_WRITING_PREPARATION, PAYLOAD(), async (action, payload) => {
      if (action === "lookupPreparation") return {...FENCE, receipt: true};
      expect(action).toBe("readSubmission");
      expect((payload as {conversationId: string}).conversationId).toBe(CONVERSATION);
      return {turnId: "turn-1", sources: [anchored], images: []};
    });
    expect(await run()).toEqual({epoch: "epoch-1", sqlFence: "7", receipt: true});
  });

  it("accepts supplemental sources on a settled record", async () => {
    const sources = [
      {sourceId: "writing:one", kind: "manuscript", resourceId: "main.tex", anchor: {manuscriptId: MANUSCRIPT}},
      {sourceId: "resource:one", kind: "note", resourceId: "note", anchor: {supplementalContext: true}},
    ];
    for (const action of [LOOKUP_WRITING_PREPARATION, PREPARE_WRITING_SUBMISSION]) {
      const {run} = setup(action, PAYLOAD({host: HOST}), async called => {
        if (called === "lookupPreparation") return {...FENCE, receipt: true};
        if (called === "readSubmission") return {turnId: "turn-1", sources, images: []};
        throw new Error(`unexpected participant call ${called}`);
      });
      expect(await run()).toMatchObject({receipt: true});
    }
  });

  it("refuses a settled record whose sources name another resource, as corruption", async () => {
    for (const foreign of [
      {sourceId: "paper:one", kind: "paper", resourceId: "other", revision: "r1", anchor: null, text: "A paper."},
      {sourceId: "paper:two", kind: "paper", resourceId: "other", revision: "r1", anchor: {supplementalContext: false}, text: "A paper."},
      {sourceId: "writing:two", kind: "manuscript", resourceId: "main.tex", revision: "r1", anchor: {manuscriptId: "another"}, text: "Another draft."},
    ]) {
      const {run} = setup(LOOKUP_WRITING_PREPARATION, PAYLOAD(), async (action) => {
        if (action === "lookupPreparation") return {...FENCE, receipt: true};
        expect(action).toBe("readSubmission");
        return {turnId: "turn-1", sources: [foreign], images: []};
      });
      let cause: unknown;
      await run().then(() => undefined, (error: unknown) => {cause = error;});
      expect(cause).toBeInstanceOf(BackendFailure);
      expect((cause as BackendFailure).code).toBe("corrupt");
      expect((cause as BackendFailure).details as {safeCause?: string}).toMatchObject({safeCause: "workspace_prepare_result_invalid"});
    }
  });

  it("a granted workspace whose root does not match the trust is refused as unauthorized", async () => {
    const host = {remoteCompactionV2: null, userInput: [], skillInstructions: [], text: "Explain the draft",
      model: {providerId: "sample", modelId: "synthetic", revision: null}, reasoningEffort: null, serviceTier: null,
      instructions: [], instructionConfigs: [], skills: []};
    const granted = setup(PREPARE_WRITING_SUBMISSION, PAYLOAD({host}), async (action, payload) => {
      if (action === "lookupPreparation") return {...FENCE, receipt: false, record: false, orphaned: false};
      if (action === "readInstructionTrust") return {trust: {granted: true, canonicalPath: "/elsewhere", device: "1", inode: "2"}};
      if (action === "identity") return {canonicalPath: "/workspace", device: "9", inode: "9"};
      throw new Error(`unexpected participant call ${action}:${JSON.stringify(payload)}`);
    });
    let cause: unknown;
    await granted.run().then(() => undefined, (error: unknown) => {cause = error;});
    expect(cause).toBeInstanceOf(BackendFailure);
    expect((cause as BackendFailure).code).toBe("conflict");
    expect((cause as BackendFailure).details as {safeCause?: string}).toMatchObject({safeCause: "workspace_instructions_unauthorized"});
    // The application reads it as a rejected preparation by this phase with that class and cause.
    expect((cause as BackendFailure).details as {phase?: string}).toMatchObject({phase: "workspace-prepare-materialize"});
  });

  // The application reads a failed preparation as rejected only by the materialization's phase with a class and a cause it
  // documents for it — the ones the host's own preparation gave the same refusals (`apps/web/src/core/features/agent/writingPreparationRejection.ts`).
  it("refuses a file the request froze at another digest as changed, at the materialization's phase and with the host's cause", async () => {
    const {run} = preparing("0".repeat(64), async action => {throw new Error(`the record must not be asked for: ${action}`);});
    expect(await refusal(run())).toEqual({code: "conflict", phase: "workspace-prepare-materialize", safeCause: "workspace_context_changed", epoch: "epoch-1", sqlFence: "7"});
  });

  it("declares a refusal of the record's content Core reported under its own name with this preparation's name, at the materialization's phase", async () => {
    const cases = [["invalid", "submission_context_invalid", "workspace_input_invalid", "workspace-prepare-materialize"],
      ["conflict", "submission_conflict", "workspace_input_changed", "workspace-prepare-materialize"],
      ["unavailable", "submission_grants_unavailable", "submission_grants_unavailable", "workspace-prepare-grants"]] as const;
    for (const [code, reported, named, phase] of cases) {
      const {run} = preparing(DRAFT_DIGEST, async action => {
        if (action === "insertSubmission") throw new BackendFailure(code, "Core refused the record.", {phase: "workspace-prepare", safeCause: reported});
        throw new Error(`unexpected participant call ${action}`);
      });
      expect(await refusal(run())).toEqual({code, phase, safeCause: named, epoch: undefined, sqlFence: undefined, sqliteCode: undefined, sqliteExtendedCode: undefined});
    }
  });

  it("declares a refusal Core reported about the record of one of the queue's families as Core stated it: Core states that refusal for the family itself", async () => {
    const {run} = preparing(DRAFT_DIGEST, async action => {
      if (action === "insertSubmission") throw new BackendFailure("invalid", "Core refused the record.", {phase: "workspace-prepare", safeCause: "submission_empty"});
      throw new Error(`unexpected participant call ${action}`);
    }, {receipt: COMPACTION_RECEIPT, compactRevision: null, inputId: INPUT, expectedQueueRevision: "3", queueCommand: COMMAND, expectedRevision: "7", previousRequestId: null});
    expect(await refusal(run())).toEqual({code: "invalid", phase: "workspace-prepare", safeCause: "submission_empty", epoch: undefined, sqlFence: undefined, sqliteCode: undefined, sqliteExtendedCode: undefined});
  });

  it("keeps a failure of the record's SQL as Core reported it: the record's step, the cause and SQLite's codes", async () => {
    const {run} = preparing(DRAFT_DIGEST, async action => {
      if (action === "insertSubmission") throw new BackendFailure("unavailable", "The record was not written.",
        {phase: "workspace-prepare-record", safeCause: "sql_registration_failed", sqliteCode: "ConstraintViolation", sqliteExtendedCode: 1811});
      throw new Error(`unexpected participant call ${action}`);
    });
    expect(await refusal(run())).toEqual({code: "unavailable", phase: "workspace-prepare-record", safeCause: "sql_registration_failed", epoch: undefined, sqlFence: undefined,
      sqliteCode: "ConstraintViolation", sqliteExtendedCode: 1811});
  });

  it("an untrusted workspace prepares with the host's facts and the file context, and settles the receipt", async () => {
    const host = {remoteCompactionV2: null, userInput: [], skillInstructions: [], text: "Explain the draft",
      model: {providerId: "sample", modelId: "synthetic", revision: null}, reasoningEffort: null, serviceTier: null,
      instructions: [], instructionConfigs: [], skills: []};
    const payload = PAYLOAD({host, compactRevision: "5", request: REQUEST_OF({context: {manuscriptId: MANUSCRIPT, files: [{relativePath: "main.tex", expectedDiskSha256: DRAFT_DIGEST, buffer: null, selection: null}]}})});
    const calls: string[] = [];
    const {asked, run} = setup(PREPARE_WRITING_SUBMISSION, payload, async (action) => {
      calls.push(action);
      if (action === "lookupPreparation") return {...FENCE, receipt: false, record: false, orphaned: false};
      if (action === "readInstructionTrust") return {trust: null};
if (action === "readText") return {content: DRAFT, sha256: DRAFT_DIGEST};
      if (action === "insertSubmission") {
        const record = payload as {payload?: unknown};
        void record;
        return {turnId: "turn-1"};
      }
      if (action === "recordReceipt") return FENCE;
      throw new Error(`unexpected participant call ${action}`);
    });
    expect(await run()).toEqual({epoch: "epoch-1", sqlFence: "7", receipt: true, replayed: false});
    expect(calls).toEqual(["lookupPreparation", "readInstructionTrust", "readText", "insertSubmission", "recordReceipt"]);
    const insert = asked.find(entry => entry.action === "insertSubmission")!;
    const record = insert.payload as {context: {sourceId: string}[]; compaction: {expectedRevision: string | null}; identity: {scope: string}};
    // The source identity the context source has always given: the digest of the manuscript and path.
    const sourceId = `writing:${createHash("sha256").update(`${MANUSCRIPT}/main.tex`).digest("hex")}`;
    expect(record.context.map(source => source.sourceId)).toEqual([sourceId]);
    // The revision Core states for a manual compaction, as the decimal text Core states it.
    expect(record.compaction).toEqual({expectedRevision: "5"});
    expect(record.identity.scope).toBe("writing");
  });

  it("keeps a different resource supplemental when the manuscript group is selected", async () => {
    const note = {kind: "note", resourceId: "77777777-7777-4777-8777-777777777777"};
    const group = {kind: "manuscript", resourceId: MANUSCRIPT, newMemberAccess: null, groupAccess: "readWrite",
      parts: [{resource: {kind: "manuscriptFile", resourceId: MANUSCRIPT, path: "main.tex"}, label: "main.tex", selected: true, access: "readWrite"}]};
    const request = REQUEST_OF({context: {manuscriptId: MANUSCRIPT, files: [{relativePath: "main.tex", expectedDiskSha256: DRAFT_DIGEST, buffer: null, selection: null}]}, resources: [group, note]});
    const {asked, run} = preparing(DRAFT_DIGEST, async action => {
      if (action === "materializeContext") return {sources: [{sourceId: "note:one", kind: "note", resourceId: note.resourceId, revision: "r1", anchor: "{}", text: "A note"}]};
      return settled(action);
    }, {request});
    const record = await inserted(run(), asked);
    const context = record.context as {kind: string; anchor: string}[];
    expect(JSON.parse(context.find(source => source.kind === "note")!.anchor)).toMatchObject({supplementalContext: true});
  });

  it.each([true, false])("keeps the first supplemental note's grant when no manuscript group is selected (group first: %s)", async groupFirst => {
    const note = {kind: "note", resourceId: "77777777-7777-4777-8777-777777777777"};
    const group = {kind: "noteGroup", resourceId: note.resourceId, newMemberAccess: null, groupAccess: "readWrite",
      parts: [{resource: note, label: "正文", selected: true, access: "readWrite"}]};
    const source = (grouped: boolean) => ({sourceId: "resource:note", kind: "note", resourceId: note.resourceId, revision: "r1", text: "A note",
      anchor: JSON.stringify({content: "resourceGrant", resource: note, contextAccess: grouped ? "readWrite" : "readOnly",
        ...(grouped ? {contextOwner: {kind: "note", resourceId: note.resourceId}} : {})})});
    const request = REQUEST_OF({context: {manuscriptId: MANUSCRIPT, files: []}, resources: groupFirst ? [group, note] : [note, group]});
    const {asked, run} = preparing(DRAFT_DIGEST, async action => {
      if (action === "materializeContext") return {sources: groupFirst ? [source(true), source(false)] : [source(false), source(true)]};
      return settled(action);
    }, {request});
    const record = await inserted(run(), asked);
    const context = record.context as {sourceId: string; anchor: string}[];
    expect(context).toHaveLength(1);
    const anchor = JSON.parse(context[0]!.anchor) as Record<string, unknown>;
    expect(anchor.contextAccess).toBe(groupFirst ? "readWrite" : "readOnly");
    expect(anchor.contextOwner).toEqual(groupFirst ? {kind: "note", resourceId: note.resourceId} : undefined);
    expect(anchor.supplementalContext).toBe(true);
  });

  it("keeps the first source and updates only grant fields when a manuscript group is selected", async () => {
    const note = {kind: "note", resourceId: "77777777-7777-4777-8777-777777777777"};
    const group = {kind: "manuscript", resourceId: MANUSCRIPT, newMemberAccess: null, groupAccess: "readWrite",
      parts: [{resource: {kind: "manuscriptFile", resourceId: MANUSCRIPT, path: "main.tex"}, label: "main.tex", selected: true, access: "readWrite"}]};
    const request = REQUEST_OF({context: {manuscriptId: MANUSCRIPT, files: []}, resources: [group, note]});
    const base = {sourceId: "resource:note", kind: "note", resourceId: note.resourceId};
    const {asked, run} = preparing(DRAFT_DIGEST, async action => {
      if (action === "materializeContext") return {sources: [
        {...base, text: "first", revision: "r1", anchor: JSON.stringify({resource: note, contextAccess: "readWrite", contextOwner: {kind: "note", resourceId: note.resourceId}, retained: "yes"})},
        {...base, text: "second", revision: "r2", anchor: JSON.stringify({resource: note, contextAccess: "readOnly", replacement: "not retained"})},
      ]};
      return settled(action);
    }, {request});
    const record = await inserted(run(), asked);
    const context = record.context as {kind: string; sourceId: string; text: string; revision: string; anchor: string}[];
    const notes = context.filter(entry => entry.kind === "note");
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({text: "first", revision: "r1"});
    expect(JSON.parse(notes[0]!.anchor)).toEqual({resource: note, contextAccess: "readOnly", contextOwner: null, retained: "yes", supplementalContext: true});
  });

  it.each([false, true])("retains original anchor bytes through duplicate merges (manuscript group: %s)", async selectedProject => {
    const note = {kind: "note", resourceId: "77777777-7777-4777-8777-777777777777"};
    const project = {kind: "manuscript", resourceId: MANUSCRIPT, newMemberAccess: null, groupAccess: "readWrite",
      parts: [{resource: {kind: "manuscriptFile", resourceId: MANUSCRIPT, path: "main.tex"}, label: "main.tex", selected: true, access: "readWrite"}]};
    const request = REQUEST_OF({context: {manuscriptId: MANUSCRIPT, files: []}, resources: selectedProject ? [project, note] : [note]});
    const base = {sourceId: "resource:note", kind: "note", resourceId: note.resourceId, revision: "r1", text: "A note"};
    const {asked, run} = preparing(DRAFT_DIGEST, async action => {
      if (action === "materializeContext") return {sources: [
        {...base, anchor: '{"content":"resourceGrant","big":9007199254740993,"negative":-0.0,"label":"研究笔记","contextAccess":"readOnly"}'},
        {...base, anchor: '{"contextAccess":"readWrite","contextOwner":{"kind":"note","resourceId":"77777777-7777-4777-8777-777777777777"}}'},
      ]};
      return settled(action);
    }, {request});
    const record = await inserted(run(), asked);
    const context = record.context as {kind: string; anchor: string}[];
    const notes = context.filter(entry => entry.kind === "note");
    expect(notes).toHaveLength(1);
    const expected = selectedProject
      ? '{"content":"resourceGrant","big":9007199254740993,"negative":-0.0,"label":"研究笔记","contextAccess":"readWrite","supplementalContext":true,"contextOwner":{"kind":"note","resourceId":"77777777-7777-4777-8777-777777777777"}}'
      : '{"content":"resourceGrant","big":9007199254740993,"negative":-0.0,"label":"研究笔记","contextAccess":"readOnly","supplementalContext":true}';
    expect(notes[0]!.anchor).toBe(expected);
  });

  it("states the queue's part of a queued compaction with the identity of the receipt it is settled under, and no compaction of its own", async () => {
    const {asked, run} = preparing(DRAFT_DIGEST, settled, {receipt: COMPACTION_RECEIPT, compactRevision: null, inputId: INPUT, expectedQueueRevision: "3", queueCommand: COMMAND,
      expectedRevision: "7", previousRequestId: PREVIOUS});
    const record = await inserted(run(), asked);
    expect(record.family).toBe("agent.queue.compaction.prepare");
    expect(record.version).toBe(1);
    expect(record.fingerprint).toBe("b".repeat(64));
    expect(record.queue).toEqual({inputId: INPUT, expectedQueueRevision: "3", command: COMMAND, expectedRevision: "7", previousRequestId: PREVIOUS});
    expect("compaction" in record).toBe(false);
  });

  it("states a preview's queue part — the input and the queue's revision — with the identity of the queue's receipt", async () => {
    const {asked, run} = preparing(DRAFT_DIGEST, settled, {receipt: {kind: "agent.queue.preview.prepare", version: 1, fingerprint: "c".repeat(64)}, compactRevision: null,
      inputId: INPUT, expectedQueueRevision: "3", queueCommand: "{\"kind\":\"queuePreviewPrepare:v1\"}"});
    const record = await inserted(run(), asked);
    expect(record.family).toBe("agent.queue.preview.prepare");
    expect(record.fingerprint).toBe("c".repeat(64));
    expect(record.queue).toEqual({inputId: INPUT, expectedQueueRevision: "3", command: "{\"kind\":\"queuePreviewPrepare:v1\"}"});
    expect("compaction" in record).toBe(false);
  });

  it("refuses a queue revision Core did not state as the decimal text of an integer, before anything is read", async () => {
    const {asked, run} = preparing(DRAFT_DIGEST, settled, {receipt: COMPACTION_RECEIPT, compactRevision: null, inputId: INPUT, expectedQueueRevision: "03", queueCommand: COMMAND, expectedRevision: "7"});
    let cause: unknown;
    await run().then(() => undefined, (error: unknown) => {cause = error;});
    expect(cause).toBeInstanceOf(BackendFailure);
    expect((cause as BackendFailure).code).toBe("invalid_input");
    expect(asked).toEqual([]);
  });

  it("freezes the user layer Core states — the layer of the configuration directory — into the configuration snapshots of a trusted workspace", async () => {
    const files = {content: DRAFT, sha256: DRAFT_DIGEST, byteSize: Buffer.byteLength(DRAFT, "utf8")};
    const payload = PAYLOAD({host: HOST, userLayer: USER_LAYER, compactRevision: null, request: REQUEST_OF({context: {manuscriptId: MANUSCRIPT, files: [{relativePath: "main.tex", expectedDiskSha256: DRAFT_DIGEST, buffer: null, selection: null}]}})});
    const {asked, run} = setup(PREPARE_WRITING_SUBMISSION, payload, async (action, asked) => {
      if (action === "lookupPreparation") return {...FENCE, receipt: false, record: false, orphaned: false};
      if (action === "readInstructionTrust") return {trust: {granted: true, ...ROOT}};
      if (action === "identity") return ROOT;
      if (action === "list") return {entries: []};
      if (action === "readText") {
        // The draft through the context source's own read; no instruction document, configuration or skill of the workspace.
        if ((asked as {relativePath?: string}).relativePath === "source/main.tex") return files;
        throw {code: "not_found"};
      }
      return settled(action);
    });
    const record = await inserted(run(), asked);
    const snapshots = record.instructionConfigs as {environment_id: string; layers: {origin: {tier: string; source_id: string}; instructions: {max_bytes: number | null; fallback_filenames: readonly string[] | null}}[]}[];
    expect(snapshots.map(snapshot => snapshot.environment_id)).toEqual([`manuscript:${MANUSCRIPT}`]);
    // The chain of the workspace's root: the application's layer, then the user layer as Core stated it.
    expect(snapshots[0]!.layers.map(layer => layer.origin.tier)).toEqual(["application", "user"]);
    expect(snapshots[0]!.layers[1]!.origin).toEqual({tier: "user", source_id: "agent/config.toml", revision: "u1"});
    expect(snapshots[0]!.layers[1]!.instructions).toEqual({max_bytes: 4096, fallback_filenames: ["TEAM.md"]});
    // The record is plain JSON, as the backend's wire carries it: no integer of the layering is left in it.
    expect(JSON.parse(JSON.stringify(record.instructionConfigs))).toEqual(record.instructionConfigs);
    expect(() => JSON.stringify(record)).not.toThrow();
  });

  it("refuses a user layer whose byte bound is not an integer, before anything is read", async () => {
    const {asked, run} = preparing(DRAFT_DIGEST, settled, {userLayer: {...USER_LAYER, instructions: {max_bytes: 4096.5, fallback_filenames: null}}});
    let cause: unknown;
    await run().then(() => undefined, (error: unknown) => {cause = error;});
    expect(cause).toBeInstanceOf(BackendFailure);
    expect((cause as BackendFailure).code).toBe("invalid_input");
    expect(asked).toEqual([]);
  });

  it("prepares a trusted workspace with no user layer stated as a chain of the application's layer alone", async () => {
    const payload = PAYLOAD({host: HOST, userLayer: null, compactRevision: null, request: REQUEST_OF({context: {manuscriptId: MANUSCRIPT, files: [{relativePath: "main.tex", expectedDiskSha256: DRAFT_DIGEST, buffer: null, selection: null}]}})});
    const {asked, run} = setup(PREPARE_WRITING_SUBMISSION, payload, async (action, asked) => {
      if (action === "lookupPreparation") return {...FENCE, receipt: false, record: false, orphaned: false};
      if (action === "readInstructionTrust") return {trust: {granted: true, ...ROOT}};
      if (action === "identity") return ROOT;
      if (action === "list") return {entries: []};
      if (action === "readText") {
        if ((asked as {relativePath?: string}).relativePath === "source/main.tex") return {content: DRAFT, sha256: DRAFT_DIGEST, byteSize: Buffer.byteLength(DRAFT, "utf8")};
        throw {code: "not_found"};
      }
      return settled(action);
    });
    const record = await inserted(run(), asked);
    const snapshots = record.instructionConfigs as {layers: {origin: {tier: string}}[]}[];
    expect(snapshots[0]!.layers.map(layer => layer.origin.tier)).toEqual(["application"]);
  });

  it("expands a dynamic manuscript group, materializes its files, and appends its dynamic contextScope grant", async () => {
    const group = {kind: "manuscript", resourceId: MANUSCRIPT, newMemberAccess: "readWrite", groupAccess: "readWrite", parts: []};
    const request = REQUEST_OF({context: {manuscriptId: MANUSCRIPT, files: [{relativePath: "main.tex", expectedDiskSha256: DRAFT_DIGEST, buffer: null, selection: null}]}, resources: [group]});
    const {asked, run} = preparing(DRAFT_DIGEST, settled, {request});
    const record = await inserted(run(), asked);
    const context = record.context as {sourceId: string; kind: string; resourceId: string; anchor: string}[];
    expect(context).toHaveLength(2);
    expect(context[0]!.resourceId).toBe("main.tex");
    expect(JSON.parse(context[0]!.anchor)).toMatchObject({contextAccess: "readWrite", contextOwner: {kind: "manuscript", resourceId: MANUSCRIPT}, supplementalContext: false});
    const grant = context[1]!;
    expect(grant.sourceId.startsWith("resource:")).toBe(true);
    expect(JSON.parse(grant.anchor)).toMatchObject({content: "resourceGrant", contextAccess: "readWrite", contextOwner: {kind: "manuscript", resourceId: MANUSCRIPT}, supplementalContext: false, contextScope: group});
  });

  it("materializes editor buffer overrides and UTF-16 selection slices", async () => {
    const bufferText = "Hello 世界 draft";
    const request = REQUEST_OF({context: {manuscriptId: MANUSCRIPT, files: [{relativePath: "main.tex", expectedDiskSha256: DRAFT_DIGEST, buffer: {text: bufferText, revision: "rev-4"}, selection: {startUtf16: 6, endUtf16: 8}}]}});
    const {asked, run} = preparing(DRAFT_DIGEST, settled, {request});
    const record = await inserted(run(), asked);
    const context = record.context as {text: string; anchor: string}[];
    expect(context).toHaveLength(1);
    expect(context[0]!.text).toBe("世界");
    expect(JSON.parse(context[0]!.anchor)).toMatchObject({bufferRevision: "rev-4", startUtf16: 6, endUtf16: 8});
  });

  it("grants files from another manuscript as supplemental resource grants without Core SQL", async () => {
    const otherId = "88888888-8888-4888-8888-888888888888";
    const request = REQUEST_OF({
      context: {manuscriptId: MANUSCRIPT, files: [{relativePath: "main.tex", expectedDiskSha256: DRAFT_DIGEST, buffer: null, selection: null}]},
      resources: [{kind: "manuscriptFile", resourceId: otherId, path: "intro.tex"}],
    });
    const {asked, run} = preparing(DRAFT_DIGEST, settled, {request});
    const record = await inserted(run(), asked);
    expect(asked.some(entry => entry.action === "materializeContext")).toBe(false);
    const context = record.context as {sourceId: string; resourceId: string; anchor: string}[];
    expect(context).toHaveLength(2);
    expect(context[1]!.sourceId.startsWith("resource:")).toBe(true);
    expect(context[1]!.resourceId).toBe("intro.tex");
    expect(JSON.parse(context[1]!.anchor)).toMatchObject({content: "resourceGrant", manuscriptId: otherId, path: "intro.tex", supplementalContext: true});
  });

  it("consumes a retrieval trace through core.agent-sessions and accepts it on lookup verification", async () => {
    const traceId = "trace-123";
    const retrievalSource = {
      sourceId: `retrieval:${traceId}`, kind: "retrieval", resourceId: "global-research", revision: `trace:${traceId}`,
      anchor: JSON.stringify({manuscriptId: MANUSCRIPT, traceId, query: "find lemmas"}), text: "Retrieved snippet",
    };
    const request = REQUEST_OF({
      context: {manuscriptId: MANUSCRIPT, files: [{relativePath: "main.tex", expectedDiskSha256: DRAFT_DIGEST, buffer: null, selection: null}]},
      retrieval: {traceId, query: "find lemmas"},
    });
    const {asked, run} = preparing(DRAFT_DIGEST, async (action, payload) => {
      if (action === "consumeRetrieval") {
        expect(payload).toMatchObject({conversationId: CONVERSATION, resourceId: MANUSCRIPT, anchorKey: "manuscriptId", traceId, query: "find lemmas"});
        return {source: retrievalSource};
      }
      return settled(action);
    }, {request});
    const record = await inserted(run(), asked);
    expect((record.context as {sourceId: string}[]).map(s => s.sourceId)).toContain(`retrieval:${traceId}`);
    const verified = setup(LOOKUP_WRITING_PREPARATION, PAYLOAD(), async action => {
      if (action === "lookupPreparation") return {...FENCE, receipt: true};
      if (action === "readSubmission") return {turnId: "turn-1", sources: [{...retrievalSource, anchor: JSON.parse(retrievalSource.anchor)}], images: []};
      throw new Error(`unexpected ${action}`);
    });
    expect(await verified.run()).toMatchObject({receipt: true});
  });

  it("resolves own manuscriptFile mentions locally and delegates remaining context: mentions to resolveMentions", async () => {
    const noteId = "77777777-7777-4777-8777-777777777777";
    const ownMention = {type: "mention", label: "main.tex", target: {kind: "file", sourceId: `context:${JSON.stringify({kind: "manuscriptFile", resourceId: MANUSCRIPT, path: "main.tex"})}`, resourceId: "", sourceUrl: null}};
    const noteMention = {type: "mention", label: "Note", target: {kind: "file", sourceId: `context:${JSON.stringify({kind: "note", resourceId: noteId})}`, resourceId: "", sourceUrl: null}};
    const request = REQUEST_OF({
      context: {manuscriptId: MANUSCRIPT, files: [{relativePath: "main.tex", expectedDiskSha256: DRAFT_DIGEST, buffer: null, selection: null}]},
      userInput: [ownMention, noteMention],
    });
    const expectedWritingId = `writing:${createHash("sha256").update(`${MANUSCRIPT}/main.tex`).digest("hex")}`;
    const {asked, run} = preparing(DRAFT_DIGEST, async (action, payload) => {
      if (action === "resolveMentions") {
        const input = (payload as {userInput: {target: {sourceId: string; resourceId: string}}[]}).userInput;
        expect(input[0]!.target.sourceId).toBe(expectedWritingId);
        return {userInput: [input[0]!, {...noteMention, target: {kind: "file", sourceId: "resource:note", resourceId: noteId, sourceUrl: `source://notes/${noteId}`}}]};
      }
      return settled(action);
    }, {request});
    const record = await inserted(run(), asked);
    expect((record.userInput as {target: {sourceId: string}}[]).map(item => item.target.sourceId)).toEqual([expectedWritingId, "resource:note"]);
  });
});
