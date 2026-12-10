import {
  AgentSubmissionDecodeError,
  decodeAgentSubmissionInput,
  decodeAgentStartResponse,
  type AgentExecutionMode,
  type AgentInstructionConfigOverride,
  type AgentModelSelection,
  type AgentSubmissionInput,
  type AgentStartResponse,
  type AgentModelIdentity,
  type AgentRetrievalSelection,
  type AgentContextResource,
  type AgentUserInput,
} from "@research-assistant/core/agent";
import {
  decodeAgentWritingQueueResponse,
  type AgentWritingQueueResponse,
  type AgentWritingQueueScope,
} from "./writingQueue";
import { decodeAgentUserInput } from "@research-assistant/core/agent";

function fail(): never { throw new AgentSubmissionDecodeError(); }
function utf8Bytes(value: string): number {
  let bytes = 0;
  for (const character of value) {
    const code = character.codePointAt(0)!;
    if (code >= 0xd800 && code <= 0xdfff) return fail();
    bytes += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
  }
  return bytes;
}
function object(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return fail();
  const row = value as Record<string, unknown>;
  if (Object.keys(row).length !== keys.length || keys.some((key) => !Object.hasOwn(row, key))) return fail();
  return row;
}
function uuid(value: unknown): string {
  return typeof value === "string" && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value) ? value.toLowerCase() : fail();
}
function queueUuid(value: unknown): string {
  const id = uuid(value);
  return id === "00000000-0000-0000-0000-000000000000" ? fail() : id;
}

export interface AgentWritingContextFile {
  readonly relativePath: string;
  readonly expectedDiskSha256: string;
  readonly buffer?: { readonly revision: string; readonly text: string } | null;
  readonly selection?: { readonly startUtf16: number; readonly endUtf16: number } | null;
}
export interface AgentWritingPrepareRequest {
  readonly conversationId: string;
  readonly requestId: string;
  readonly text: string;
  readonly userInput?: readonly AgentUserInput[];
  readonly resources?: readonly AgentContextResource[];
  readonly context: { readonly manuscriptId: string; readonly files: readonly AgentWritingContextFile[] };
  readonly retrieval?: AgentRetrievalSelection | null;
  readonly model?: AgentModelSelection | null;
  readonly sessionConfig?: AgentInstructionConfigOverride | null;
  readonly turnConfig?: AgentInstructionConfigOverride | null;
}
export interface AgentWritingReceipt {
  readonly conversationId: string;
  readonly requestId: string;
  readonly manuscriptId: string;
}
export interface AgentSubmissionPreview extends AgentWritingReceipt {
  readonly schemaVersion: 1;
  readonly turnId: string;
  readonly contextSnapshotId: string;
  readonly input: AgentSubmissionInput;
}
export function decodeAgentSubmissionPreview(value: unknown): AgentSubmissionPreview {
  const row = object(value, ["schemaVersion", "conversationId", "requestId", "manuscriptId", "turnId", "contextSnapshotId", "input"]);
  if (row.schemaVersion !== 1) return fail();
  return { schemaVersion: 1, conversationId: uuid(row.conversationId), requestId: uuid(row.requestId), manuscriptId: uuid(row.manuscriptId),
    turnId: uuid(row.turnId), contextSnapshotId: uuid(row.contextSnapshotId), input: decodeAgentSubmissionInput(row.input) };
}
export interface AgentWritingStartRequest extends AgentWritingReceipt {
  readonly contextSnapshotId: string;
  readonly model: AgentModelIdentity;
  readonly mode: AgentExecutionMode;
}
export interface AgentWritingQueuedStartRequest {
  readonly inputId: string;
  readonly expectedRevision: number;
  readonly start: AgentWritingStartRequest;
}
export interface AgentWritingRecoveryRequest {
  readonly conversationId: string;
  readonly manuscriptId: string;
  readonly turnId: string;
}
export interface AgentWritingQueuePreviewRequest {
  readonly inputId: string;
  readonly expectedRevision: number;
  readonly submission: AgentWritingPrepareRequest;
}
export interface AgentWritingQueueCancelRequest extends AgentWritingQueueScope {
  readonly requestId: string;
  readonly expectedRevision: number;
  readonly inputId: string;
  readonly previewRequestId: string;
}
export interface AgentWritingQueuePreviewResponse {
  readonly schemaVersion: 1;
  readonly inputId: string;
  readonly preview: AgentSubmissionPreview;
  readonly queue: AgentWritingQueueResponse;
}
export function decodeAgentWritingQueuePreview(value: unknown): AgentWritingQueuePreviewResponse {
  const row = object(value, ["schemaVersion", "inputId", "preview", "queue"]);
  if (row.schemaVersion !== 1) return fail();
  const inputId = queueUuid(row.inputId);
  const preview = decodeAgentSubmissionPreview(row.preview);
  const queue = decodeAgentWritingQueueResponse(row.queue);
  if (queue.preparingInputId !== inputId || preview.conversationId !== queue.conversationId
    || preview.manuscriptId !== queue.manuscriptId || preview.input.text !== queue.inputs.find(input => input.inputId === inputId)?.text) return fail();
  return { schemaVersion: 1, inputId, preview, queue };
}
export interface AgentWritingRecoveryResponse extends AgentWritingRecoveryRequest {
  readonly schemaVersion: 1;
  readonly inputs: readonly { readonly inputId: string; readonly text: string; readonly userInput?: readonly AgentUserInput[] }[];
}
export function decodeAgentWritingRecoveryResponse(value: unknown): AgentWritingRecoveryResponse {
  const row = object(value, ["schemaVersion", "conversationId", "manuscriptId", "turnId", "inputs"]);
  if (row.schemaVersion !== 1 || !Array.isArray(row.inputs) || row.inputs.length > 64) return fail();
  const ids = new Set<string>();
  const inputs = row.inputs.map((value) => {
    const input = object(value, ["inputId", "text", ...((value as {userInput?:unknown}).userInput!==undefined?["userInput"]:[])]);
    const inputId = uuid(input.inputId);
    if (ids.has(inputId) || typeof input.text !== "string" || !input.text.trim() || utf8Bytes(input.text) > 65536) return fail();
    ids.add(inputId);
    return { inputId, text: input.text, ...(input.userInput!==undefined?{userInput:decodeAgentUserInput(input.userInput,input.text)}:{}) };
  });
  return { schemaVersion: 1, conversationId: uuid(row.conversationId), manuscriptId: uuid(row.manuscriptId), turnId: uuid(row.turnId), inputs };
}
export type AgentWritingStartResponse = AgentStartResponse;
export { decodeAgentStartResponse as decodeAgentWritingStartResponse };
