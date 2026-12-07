import {describe, expect, it, vi} from "vitest";
import {WritingBoundConversationSession, WritingConversationSession} from "./WritingConversationSession";
import {WRITING_AGENT} from "../../../../backend/src/operation-specs";

// Compare the adapters before mounting their shared production body.
vi.mock("../WritingAgentRuntimePanel", () => ({WritingAgentRuntimePanel: () => null}));
vi.mock("../persistence/WritingFileRuntimeProvider", () => ({useWritingFileRuntime: () => ({}), useWritingProjectFiles: () => undefined}));
vi.mock("./writingSubmissionSources", () => ({readWritingSubmissionBuffers: () => []}));

const shared = {id: "conversation", title: "Title", archived: false, open: true, onOpenChange: vi.fn(),
  headerControls: null, onRenamed: vi.fn()};

describe("writing session contribution", () => {
  it("assigns the package's declared kind to the same implementation as the legacy session", () => {
    const kind = WRITING_AGENT.submissionKinds[0].kind;
    const old = WritingConversationSession({...shared, directory: {manuscriptId: "project-a", title: "Project", path: "/project"}});
    const modern = WritingBoundConversationSession({...shared, binding: {kind, resourceId: "project-a"}});
    expect(modern.type).toBe(old.type);
    expect(modern.props).toEqual(old.props);
    expect(modern.props).toMatchObject({manuscriptId: "project-a", id: "conversation"});
  });
  it("refuses another domain's binding instead of interpreting its resource", () => {
    expect(() => WritingBoundConversationSession({...shared, binding: {kind: "another.kind", resourceId: "project-a"}}))
      .toThrow("writing_session_kind_invalid");
  });
});
