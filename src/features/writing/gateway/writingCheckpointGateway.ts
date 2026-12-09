import type { WritingCheckpointGateway } from "../../../public/contracts/writingCheckpointGateway";
export type { WritingCheckpointGateway } from "../../../public/contracts/writingCheckpointGateway";
import type {PluginTransport} from "@research-assistant/workbench-sdk/transport";
import { advanceWritingCheckpoint, decodeWritingCheckpointRecord, decodeWritingDocumentCheckpoint,
  type WritingCheckpointRecord, type WritingCheckpointWrite } from "../../../domain/writing/index";

/** The receipt describes the original dispatch, not the current candidate. */
export async function validateWritingCheckpointWrite(write: WritingCheckpointWrite): Promise<WritingCheckpointWrite> {
  const checkpoint = decodeWritingDocumentCheckpoint(write.checkpoint);
  const receipt = checkpoint.editorReceipt;
  if (receipt) {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(receipt.text));
    const sha256 = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    const operation = checkpoint.operations.find(source => source.operationId === receipt.operationId);
    if (operation?.resultSha256 !== sha256) throw new Error("编辑器回执正文与操作结果不匹配");
  }
  return {expectedRevision: write.expectedRevision, checkpoint};
}

/** The harness owns storage separately from its disposable UI/session lifetime. */
export function createMemoryWritingCheckpointGateway(storage: Map<string, WritingCheckpointRecord>): WritingCheckpointGateway {
  return {
    async save(write) {
      const {checkpoint, expectedRevision} = await validateWritingCheckpointWrite(write);
      const key = JSON.stringify([checkpoint.manuscriptId, checkpoint.relativePath]);
      const next = advanceWritingCheckpoint(storage.get(key), { expectedRevision, checkpoint });
      storage.set(key, next);
      return decodeWritingCheckpointRecord(next);
    },
    async list(manuscriptId) {
      return [...storage.values()].filter((row) => row.checkpoint.manuscriptId === manuscriptId)
        .sort((a, b) => a.checkpoint.relativePath.localeCompare(b.checkpoint.relativePath))
        .map(decodeWritingCheckpointRecord);
    },
  };
}

// The browser manuscript adapter is also process-memory only. Preview harnesses
// inject their own durable mock store rather than using this application store.
const browserCheckpoints = createMemoryWritingCheckpointGateway(new Map());
let active: {readonly transport: PluginTransport; readonly gateway: WritingCheckpointGateway} | undefined;

let writeRequestCounter = 0;
function createWriteRequestId(operation: string): string {
  if (typeof globalThis.crypto?.randomUUID === "function") return globalThis.crypto.randomUUID();
  writeRequestCounter += 1;
  return `${operation}-${Date.now()}-${writeRequestCounter}`;
}

export function createTransportWritingCheckpointGateway(transport: PluginTransport): WritingCheckpointGateway {
  const read = <T>(operation: string, payload: Readonly<Record<string, unknown>>) =>
    transport.request<T>({capability: "writing.project-files", operation, payload});
  // Saving a checkpoint is a write operation the backend declares, so the host
  // data service requires a request id.
  const write = <T>(operation: string, payload: Readonly<Record<string, unknown>>) =>
    transport.request<T>({capability: "writing.project-files", operation, payload, requestId: createWriteRequestId(operation)});
  return {
    async save(writeArgs) {
      const expected = decodeWritingDocumentCheckpoint(writeArgs.checkpoint);
      const saved = decodeWritingCheckpointRecord(await write<unknown>("save_runtime_writing_document_checkpoint", {write: writeArgs}));
      if (JSON.stringify(saved.checkpoint) !== JSON.stringify(expected)) throw new Error("写作检查点回执与请求不匹配");
      return saved;
    },
    async list(manuscriptId) {
      const rows = await read<unknown>("list_runtime_writing_document_checkpoints", {manuscriptId});
      if (!Array.isArray(rows)) throw new Error("无效的写作检查点响应");
      return rows.map(value => {
        const row = decodeWritingCheckpointRecord(value);
        if (row.checkpoint.manuscriptId !== manuscriptId) throw new Error("写作检查点稿件身份不匹配");
        return row;
      });
    },
  };
}

export function bindWritingCheckpointTransport(transport: PluginTransport): () => void {
  if (transport.packageKey === undefined) return () => undefined;
  const gateway = createTransportWritingCheckpointGateway(transport);
  const previous = active;
  active = {transport, gateway};
  return () => {
    if (active?.transport === transport) active = previous;
  };
}

export function getWritingCheckpointGateway(): WritingCheckpointGateway {
  return active?.gateway ?? browserCheckpoints;
}
