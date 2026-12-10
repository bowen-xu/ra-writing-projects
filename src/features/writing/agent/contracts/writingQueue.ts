import {
  AgentSubmissionDecodeError,
  decodeAgentWorkspaceQueueEditRequest,
  decodeAgentWorkspaceQueueResponse,
  decodeAgentWorkspaceQueueScope,
  type AgentQueueCommand,
  type AgentQueueState,
  type AgentUserInput,
} from "@research-assistant/core/agent";

export interface AgentWritingQueueScope {
  readonly conversationId: string;
  readonly manuscriptId: string;
}

export interface AgentWritingQueueEditRequest extends AgentWritingQueueScope, AgentQueueCommand {
  readonly expectedEpoch?: string;
}

export interface AgentWritingQueueResponse extends AgentWritingQueueScope, AgentQueueState {}

export interface AgentWritingSteerRequest {
  readonly conversationId: string;
  readonly manuscriptId: string;
  readonly turnId: string;
  readonly inputId: string;
  readonly text: string;
  readonly userInput?: readonly AgentUserInput[];
}

function swapKey(value: unknown, from: string, to: string): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new AgentSubmissionDecodeError();
  const row = value as Record<string, unknown>;
  if (!Object.hasOwn(row, from) || Object.hasOwn(row, to)) throw new AgentSubmissionDecodeError();
  const {[from]: id, ...rest} = row;
  return {...rest, [to]: id};
}

export function decodeAgentWritingQueueScope(value: unknown): AgentWritingQueueScope {
  const {resourceId, ...rest} = decodeAgentWorkspaceQueueScope(swapKey(value, "manuscriptId", "resourceId"));
  return {...rest, manuscriptId: resourceId};
}

export function decodeAgentWritingQueueEditRequest(value: unknown): AgentWritingQueueEditRequest {
  const {resourceId, ...rest} = decodeAgentWorkspaceQueueEditRequest(swapKey(value, "manuscriptId", "resourceId"));
  return {...rest, manuscriptId: resourceId};
}

export function decodeAgentWritingQueueResponse(value: unknown): AgentWritingQueueResponse {
  const {resourceId, ...rest} = decodeAgentWorkspaceQueueResponse(swapKey(value, "manuscriptId", "resourceId"));
  return {...rest, manuscriptId: resourceId};
}
