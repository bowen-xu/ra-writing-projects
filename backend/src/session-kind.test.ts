import {describe, expect, it} from "vitest";
import {BackendFailure, type DataValue, type JsonValue, type OperationContext} from "@research-assistant/workbench-backend-sdk/plugin-backend";
import {CHECK_WRITING_SCOPE, LOOKUP_WRITING_PREPARATION, PREPARE_WRITING_SUBMISSION, WRITING_AGENT, WRITING_BACKEND_OPERATIONS, WRITING_PROJECT_FILES_CAPABILITY} from "./operation-specs.ts";
import {createWritingScopeCheckHandler} from "./session-kind.ts";
import {WRITING_PREAMBLE} from "./writing-preamble.ts";

const text = (value: string): DataValue => ({kind: "text", value});
const ID = "11111111-1111-4111-8111-111111111111";

function manuscript(status = "active"): readonly DataValue[] {
  return [text(ID), text("__standalone_writing__"), text("Paper"), text("main.tex"), text(status), text("2026-12-01T00:00:00.000Z"), text("2026-12-02T00:00:00.000Z")];
}

/** One scope check over the manuscript rows the test supplies. */
function setup(payload: JsonValue, rows: readonly (readonly DataValue[])[] = [manuscript()]) {
  const asked: string[] = [];
  const context: OperationContext = {
    operation: CHECK_WRITING_SCOPE,
    access: "read",
    payload,
    async read(statement) {
      asked.push(statement);
      if (statement === "project-get") return [...rows];
      throw new Error(`unexpected statement ${statement}`);
    },
    async write() {throw new Error("a read must not write");},
    async notifyDelete() {throw new Error("a read must not notify a delete");},
    async callParticipant(participant, action) {throw new Error(`a scope check needs no participant: ${participant}.${action}`);},
  };
  return {asked, check: () => createWritingScopeCheckHandler()[CHECK_WRITING_SCOPE]!(context)};
}

/** The check ends with the failure the package declares for it. */
async function refused(check: Promise<unknown>, code: string): Promise<void> {
  let cause: unknown;
  await check.then(() => undefined, (error: unknown) => {cause = error;});
  expect(cause).toBeInstanceOf(BackendFailure);
  expect((cause as BackendFailure).code).toBe(code);
}

describe("the scope of a writing session", () => {
  it("is declared as the manuscript kind with the scope check, the preparation and its lookup", () => {
    expect(WRITING_BACKEND_OPERATIONS.filter(op => op.name === CHECK_WRITING_SCOPE)).toEqual([
      {name: "check_writing_scope", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "read"},
    ]);
    expect(WRITING_AGENT.submissionKinds).toHaveLength(1);
    expect(WRITING_AGENT.submissionKinds[0]).toMatchObject({kind: "manuscript", instructions: WRITING_PREAMBLE, check: CHECK_WRITING_SCOPE,
      prepare: PREPARE_WRITING_SUBMISSION, lookup: LOOKUP_WRITING_PREPARATION});
    expect(WRITING_AGENT.submissionKinds[0].tools.map(t => t.name)).toEqual(["read_compile_diagnostics", "forward_synctex"]);
    expect(WRITING_AGENT.submissionKinds[0].workspaceBuild.toolName).toBe("compile_workspace");
    // Core's bounds for a declared preamble: text, not blank, at most 8 KiB, no control characters but newlines.
    expect(WRITING_PREAMBLE.startsWith("You are a research writing assistant. ")).toBe(true);
    expect(WRITING_PREAMBLE.endsWith("the live manuscript was updated.\n\n")).toBe(true);
    expect(Buffer.byteLength(WRITING_PREAMBLE)).toBe(1487);
    expect(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(WRITING_PREAMBLE)).toBe(false);
  });

  it("lets a conversation be bound to a manuscript that exists, whatever its state", async () => {
    const target: JsonValue = {conversationId: null, resourceId: ID, submission: null};
    await expect(setup(target).check()).resolves.toBeNull();
    await expect(setup(target, [manuscript("archived")]).check()).resolves.toBeNull();
    await refused(setup(target, []).check(), "unbound");
  });

  it("keeps a session within its scope only while its manuscript is active", async () => {
    const scope: JsonValue = {conversationId: "22222222-2222-4222-8222-222222222222", resourceId: ID, submission: null};
    await expect(setup(scope).check()).resolves.toBeNull();
    await refused(setup(scope, [manuscript("archived")]).check(), "unbound");
    await refused(setup(scope, []).check(), "unbound");
    // The scope a saved submission claims is Core's to carry and this package's to read; this kind stores none, so the answer is the manuscript's.
    const saved: JsonValue = {...scope, submission: {requestId: "33333333-3333-4333-8333-333333333333", scope: {}}};
    await expect(setup(saved).check()).resolves.toBeNull();
  });

  it("keeps work Core already admitted within the scope only while its manuscript is active, naming no conversation", async () => {
    const admitted: JsonValue = {conversationId: null, resourceId: ID, submission: null, admitted: true};
    await expect(setup(admitted).check()).resolves.toBeNull();
    await refused(setup(admitted, [manuscript("archived")]).check(), "unbound");
    await refused(setup(admitted, []).check(), "unbound");
    // Without the mark the same request asks whether a conversation may be bound, which an archived manuscript still allows.
    const target: JsonValue = {conversationId: null, resourceId: ID, submission: null};
    await expect(setup(target, [manuscript("archived")]).check()).resolves.toBeNull();
    await refused(setup({...admitted, admitted: "yes"}).check(), "invalid_input");
  });

  it("reads the manuscript statement alone, and refuses a request it cannot read", async () => {
    const scoped = setup({conversationId: "22222222-2222-4222-8222-222222222222", resourceId: ID, submission: null});
    await scoped.check();
    expect(scoped.asked).toEqual(["project-get"]);
    await refused(setup({conversationId: null, resourceId: 7, submission: null}).check(), "invalid_input");
    await refused(setup({conversationId: 5, resourceId: ID, submission: null}).check(), "invalid_input");
    await refused(setup("scope").check(), "invalid_input");
  });
});
