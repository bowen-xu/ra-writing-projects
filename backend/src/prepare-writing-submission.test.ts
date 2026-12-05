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
    const anchored = {sourceId: "writing:one", kind: "manuscript", resourceId: MANUSCRIPT, revision: "r1", anchor: {manuscriptId: MANUSCRIPT}, text: "The draft."};
    const {run} = setup(LOOKUP_WRITING_PREPARATION, PAYLOAD(), async (action, payload) => {
      if (action === "lookupPreparation") return {...FENCE, receipt: true};
      expect(action).toBe("readSubmission");
      expect((payload as {conversationId: string}).conversationId).toBe(CONVERSATION);
      return {turnId: "turn-1", sources: [anchored], images: []};
    });
    expect(await run()).toEqual({epoch: "epoch-1", sqlFence: "7", receipt: true});
  });

  it("refuses a settled record whose sources name another resource, as corruption", async () => {
    const foreign = {sourceId: "paper:one", kind: "paper", resourceId: "other", revision: "r1", anchor: null, text: "A paper."};
    const {run} = setup(LOOKUP_WRITING_PREPARATION, PAYLOAD(), async (action) => {
      if (action === "lookupPreparation") return {...FENCE, receipt: true};
      expect(action).toBe("readSubmission");
      return {turnId: "turn-1", sources: [foreign], images: []};
    });
    let cause: unknown;
    await run().then(() => undefined, (error: unknown) => {cause = error;});
    expect(cause).toBeInstanceOf(BackendFailure);
    expect((cause as BackendFailure).code).toBe("corrupt");
    expect((cause as BackendFailure).details as {safeCause?: string}).toMatchObject({safeCause: "writing_prepare_result_invalid"});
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
    expect((cause as BackendFailure).details as {safeCause?: string}).toMatchObject({safeCause: "writing_instructions_unauthorized"});
  });

  it("an untrusted workspace prepares with the host's facts and the file context, and settles the receipt", async () => {
    const host = {remoteCompactionV2: null, userInput: [], skillInstructions: [], text: "Explain the draft",
      model: {providerId: "sample", modelId: "synthetic", revision: null}, reasoningEffort: null, serviceTier: null,
      instructions: [], instructionConfigs: [], skills: []};
    const payload = PAYLOAD({host, compaction: {expectedRevision: null}, request: REQUEST_OF({context: {manuscriptId: MANUSCRIPT, files: [{relativePath: "main.tex", expectedDiskSha256: DRAFT_DIGEST, buffer: null, selection: null}]}})});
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
    expect(record.compaction).toEqual({expectedRevision: null});
    expect(record.identity.scope).toBe("writing");
  });
});
