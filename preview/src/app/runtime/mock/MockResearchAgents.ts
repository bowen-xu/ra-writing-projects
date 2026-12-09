import { decodeAgentNoteSubmissionPreview, decodeAgentReadingNoteSubmissionPreview, type AgentNoteSubmissionPreview, type AgentReadingNoteSubmissionPreview, type AgentSubmissionInput, type AgentModelSelection, type AgentContextText, type AgentUserInput } from "@research-assistant/core/agent";
import type { AppGateways } from "@research-assistant/workbench-preview/app-gateway-types";
import type { PreviewControls } from "@research-assistant/workbench-preview/app-runtime";
import type { MockWritingAgents } from "./MockWritingAgents";
import { createMockResearchContexts } from "@research-assistant/literature-library-preview";
import { WritingDemoSingleText } from "../../previews/agent/WritingDemoSingleText";
import type { WritingSubmissionAdmission } from "../../../../../src/features/writing/agent/submission/writingSubmissionController";

type Preview = AgentNoteSubmissionPreview | AgentReadingNoteSubmissionPreview;
/** Mock evidence and event I/O for the existing note hosts. No UI fork. */
export class MockResearchAgents {
  private readonly records: Map<string, Preview>;
  private readonly contexts: ReturnType<typeof createMockResearchContexts>;
  private readonly running = new Map<string, { admission: WritingSubmissionAdmission; timer: ReturnType<typeof setTimeout> }>();
  constructor(private readonly storage: Storage, private readonly agents: MockWritingAgents, private readonly controls: PreviewControls) {
    this.records = new Map(JSON.parse(storage.getItem("research-submissions") ?? "[]") as [string, Preview][]);
    this.contexts = createMockResearchContexts(storage);
  }
  private store<T extends Preview>(preview: T): T {
    this.records.set(preview.requestId, structuredClone(preview));
    this.storage.setItem("research-submissions", JSON.stringify([...this.records]));
    return preview;
  }
  private input(request: { text: string; model?: AgentModelSelection | null; userInput?: readonly AgentUserInput[] }, context: readonly AgentContextText[]): AgentSubmissionInput {
    return { text: request.text, ...(request.userInput ? { userInput: request.userInput } : {}), model: { providerId: request.model?.providerId ?? "deepseek", modelId: request.model?.modelId ?? "deepseek-v4-pro", revision: "preview-v1" }, reasoningEffort: request.model?.reasoningEffort ?? null, context };
  }
  private restore<T extends Preview>(requestId: string, guard: (value: unknown) => T): T {
    const value = this.records.get(requestId); if (!value) throw new Error("模拟冻结提交不存在"); return guard(value);
  }
  private async start(preview: Preview) {
    await this.controls.beforeOperation("agent");
    const kind = "pageId" in preview ? "note" : "readingNote";
    const id = "pageId" in preview ? preview.pageId : preview.readingNoteId;
    const backend = this.agents.backend(id, kind), history = backend.agent.history;
    const admission: WritingSubmissionAdmission = { scope: { manuscriptId: id, conversationId: preview.conversationId, requestId: preview.requestId, contextSnapshotId: preview.contextSnapshotId }, turnId: preview.turnId };
    if (this.running.has(preview.conversationId)) throw new Error("模拟对话正在运行");
    history.start(admission, preview.input.text, preview.input.model);
    const stream = new WritingDemoSingleText("已读取当前笔记上下文。这是一条模拟回复，用于验证对话、流式输出与停止行为。");
    const step = () => {
      stream.next(history, admission);
      if (!stream.remainingSteps) { history.complete(admission, [], true); this.running.delete(preview.conversationId); return; }
      const timer = setTimeout(step, 50); this.running.set(preview.conversationId, { admission, timer });
    };
    const timer = setTimeout(step, Math.max(100, this.controls.delayMs));
    this.running.set(preview.conversationId, { admission, timer });
    return { schemaVersion: 1 as const, conversationId: preview.conversationId, requestId: preview.requestId, turnId: preview.turnId, alreadyStarted: false, outcome: null };
  }
  async interrupt(conversationId: string): Promise<boolean> {
    const value = this.running.get(conversationId); if (!value) return false;
    clearTimeout(value.timer); this.running.delete(conversationId);
    this.agents.backend(value.admission.scope.manuscriptId).agent.history.finish(value.admission, "canceled"); return true;
  }
  gateways(): Partial<AppGateways> {
    return {
      agentNoteContextGateway: this.contexts.note, agentReadingNoteContextGateway: this.contexts.reading,
      agentNoteSubmissionGateway: {
        prepare: async request => this.store(decodeAgentNoteSubmissionPreview({ schemaVersion: 1, conversationId: request.conversationId, requestId: request.requestId, pageId: request.context.pageId, turnId: crypto.randomUUID(), contextSnapshotId: crypto.randomUUID(), input: this.input(request, [(await this.contexts.note.preview(request.context)).source]) })),
        restore: async request => this.restore(request.requestId, decodeAgentNoteSubmissionPreview), start: preview => this.start(preview),
      },
      agentReadingNoteSubmissionGateway: {
        prepare: async request => this.store(decodeAgentReadingNoteSubmissionPreview({ schemaVersion: 1, conversationId: request.conversationId, requestId: request.requestId, readingNoteId: request.context.readingNoteId, turnId: crypto.randomUUID(), contextSnapshotId: crypto.randomUUID(), input: this.input(request, [(await this.contexts.reading.preview(request.context)).source]) })),
        restore: async request => this.restore(request.requestId, decodeAgentReadingNoteSubmissionPreview), start: preview => this.start(preview),
      },
      agentNoteRecoveryGateway: { list: async request => ({ schemaVersion: 1, conversationId: request.conversationId, pageId: request.pageId, items: [], nextCursor: null }) },
      agentReadingNoteRecoveryGateway: { list: async request => ({ schemaVersion: 1, conversationId: request.conversationId, readingNoteId: request.readingNoteId, items: [], nextCursor: null }) },
    };
  }
  dispose(): void { for (const running of this.running.values()) clearTimeout(running.timer); this.running.clear(); }
}
