import { describe, expect, it } from "vitest";
import {
  fromCoreWorkspaceWire,
  toCoreWorkspaceWire,
  translateCoreWorkspaceArgs,
  translateCoreWorkspaceError,
  translateCoreWorkspaceResult,
} from "./resourceWire";

describe("resourceWire", () => {
  it("maps outgoing manuscriptId to resourceId while preserving existing resourceId objects", () => {
    const request = {
      request: {
        conversationId: "c1",
        manuscriptId: "m1",
        resources: [{ kind: "manuscript", resourceId: "m1" }],
        context: { manuscriptId: "m1", files: [{ relativePath: "main.tex" }] },
      },
    };
    expect(translateCoreWorkspaceArgs("agent_prepare_workspace_submission", request)).toEqual({
      request: {
        conversationId: "c1",
        resourceId: "m1",
        resources: [{ kind: "manuscript", resourceId: "m1" }],
        context: { resourceId: "m1", files: [{ relativePath: "main.tex" }] },
      },
    });
  });

  it("maps incoming workspace resourceId back to manuscriptId without altering ContextText or resource descriptors", () => {
    const response = {
      schemaVersion: 1,
      conversationId: "c1",
      resourceId: "m1",
      scope: { conversationId: "c1", requestId: "r1", resourceId: "m1", contextSnapshotId: "s1" },
      input: {
        context: [
          { sourceId: "S1", kind: "manuscript", resourceId: "main.tex", revision: "sha256:abc", anchor: null, text: "hi" },
        ],
      },
      binding: { kind: "manuscript", resourceId: "m1" },
    };
    expect(translateCoreWorkspaceResult("agent_prepare_workspace_submission", response)).toEqual({
      schemaVersion: 1,
      conversationId: "c1",
      manuscriptId: "m1",
      scope: { conversationId: "c1", requestId: "r1", manuscriptId: "m1", contextSnapshotId: "s1" },
      input: {
        context: [
          { sourceId: "S1", kind: "manuscript", resourceId: "main.tex", revision: "sha256:abc", anchor: null, text: "hi" },
        ],
      },
      binding: { kind: "manuscript", resourceId: "m1" },
    });
  });

  it("passes through instruction-trust commands and translates structured error diagnostics", () => {
    const trustArgs = { request: { resourceId: "m1" } };
    expect(translateCoreWorkspaceArgs("agent_read_workspace_instruction_trust", trustArgs)).toBe(trustArgs);
    expect(translateCoreWorkspaceResult("agent_read_workspace_instruction_trust", { resourceId: "m1" })).toEqual({ resourceId: "m1" });
    expect(translateCoreWorkspaceError("agent_prepare_workspace_submission", { code: "storage", reason: { resourceId: "m1", conversationId: "c1" } }))
      .toEqual({ code: "storage", reason: { manuscriptId: "m1", conversationId: "c1" } });
    expect(toCoreWorkspaceWire({ host: { kind: "manuscript", manuscriptId: "m1" } }))
      .toEqual({ host: { kind: "manuscript", resourceId: "m1" } });
    expect(fromCoreWorkspaceWire({ queue: { manuscriptId: "m1" }, preview: { resourceId: "m1" } }))
      .toEqual({ queue: { manuscriptId: "m1" }, preview: { manuscriptId: "m1" } });
  });
});
