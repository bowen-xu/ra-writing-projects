import {describe, expect, it} from "vitest";
import {BackendFailure, type JsonValue, type OperationContext} from "@research-assistant/workbench-backend-sdk/plugin-backend";
import {createWritingCompileHandlers} from "./operations-compile.ts";

const ID = "11111111-1111-4111-8111-111111111111";
const HASH = "a".repeat(64);
const BASE_PAYLOAD = {
  resultId: ID,
  conversationId: ID,
  requestId: ID,
  turnId: ID,
  contextSnapshotId: ID,
  manuscriptId: ID,
  leaseId: ID,
  manifestHash: HASH,
};

function makeContext(
  payload: JsonValue,
  callParticipant: (participant: string, action: string, args: JsonValue) => Promise<JsonValue>,
): OperationContext {
  return {
    operation: "test",
    payload,
    requestId: null,
    read: async () => [],
    write: async () => ({changes: 0}),
    callParticipant,
  } as unknown as OperationContext;
}

function validMetadata(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    resultId: ID,
    rootPath: "main.tex",
    identity: {
      conversationId: ID,
      requestId: ID,
      turnId: ID,
      contextSnapshotId: ID,
      manuscriptId: ID,
      leaseId: ID,
      manifestHash: HASH,
    },
    createdAtUnixSeconds: Math.floor(Date.now() / 1000),
    pdf: true,
    synctex: true,
    sourceSnapshot: true,
    ...overrides,
  });
}

describe("runtime agent compile result operations", () => {
  it("read_runtime_agent_compile_pdf verifies identity and PDF header", async () => {
    const handlers = createWritingCompileHandlers();
    const pdfBytes = Buffer.from("%PDF-1.7\n%%EOF");
    const ctx = makeContext(BASE_PAYLOAD, async (participant, action, args) => {
      expect(participant).toBe("core.workspace-files");
      const rec = args as Record<string, unknown>;
      expect(rec.adoptedRoot).toBe("manuscripts");
      expect(rec.scope).toBe(ID);
      if (action === "readText") return {content: validMetadata()};
      if (action === "stat") return {exists: true, kind: "file", byteSize: pdfBytes.byteLength};
      if (action === "readBytes") return {bytesBase64: pdfBytes.toString("base64")};
      throw new Error(`unexpected action ${action}`);
    });
    const result = await handlers.read_runtime_agent_compile_pdf!(ctx);
    expect(result).toEqual(Array.from(pdfBytes));
  });

  it("read_runtime_agent_compile_pdf rejects identity mismatch, expired TTL, and non-PDF bytes", async () => {
    const handlers = createWritingCompileHandlers();
    await expect(
      handlers.read_runtime_agent_compile_pdf!(makeContext({...BASE_PAYLOAD, manifestHash: "b".repeat(64)}, async (_, action) => {
        if (action === "readText") return {content: validMetadata()};
        throw new Error(`unexpected ${action}`);
      })),
    ).rejects.toMatchObject({code: "compile_result_identity_mismatch"});

    await expect(
      handlers.read_runtime_agent_compile_pdf!(makeContext(BASE_PAYLOAD, async (_, action) => {
        if (action === "readText") return {content: validMetadata({createdAtUnixSeconds: Math.floor(Date.now() / 1000) - 7200})};
        throw new Error(`unexpected ${action}`);
      })),
    ).rejects.toMatchObject({code: "compile_result_expired"});

    await expect(
      handlers.read_runtime_agent_compile_pdf!(makeContext(BASE_PAYLOAD, async (_, action) => {
        if (action === "readText") return {content: validMetadata()};
        if (action === "stat") return {exists: true, kind: "file", byteSize: 4};
        if (action === "readBytes") return {bytesBase64: Buffer.from("NOPE").toString("base64")};
        throw new Error(`unexpected ${action}`);
      })),
    ).rejects.toSatisfy((err: unknown) => err instanceof BackendFailure && err.code === "compile_result_invalid_pdf");
  });

  it("forward and inverse runtime agent compile synctex run through core.process", async () => {
    const handlers = createWritingCompileHandlers();
    const forward = await handlers.forward_runtime_agent_compile_synctex!(
      makeContext({...BASE_PAYLOAD, relativePath: "main.tex", line: 12, column: 0}, async (participant, action) => {
        if (participant === "core.workspace-files") {
          if (action === "readText") return {content: validMetadata()};
          if (action === "stat") return {exists: true, kind: "file", byteSize: 100};
        }
        if (participant === "core.process" && action === "run") {
          return {exitCode: 0, stdout: "SyncTeX result begin\nPage:2\nx:100.5\ny:220.25\nW:50\nH:12\nSyncTeX result end\n", stderr: ""};
        }
        throw new Error(`unexpected ${participant}.${action}`);
      }),
    );
    expect(forward).toEqual([{page: 2, x: 100.5, y: 220.25, width: 50, height: 12}]);

    const inverse = await handlers.inverse_runtime_agent_compile_synctex!(
      makeContext({...BASE_PAYLOAD, page: 2, x: 100.5, y: 220.25}, async (participant, action) => {
        if (participant === "core.workspace-files") {
          if (action === "readText") return {content: validMetadata()};
          if (action === "stat") return {exists: true, kind: "file", byteSize: 100};
          if (action === "list") return {entries: [{kind: "file", relativePath: "main.tex"}]};
        }
        if (participant === "core.process" && action === "run") {
          return {exitCode: 0, stdout: "SyncTeX result begin\nInput:/tmp/source/./main.tex\nLine:12\nColumn:4\nSyncTeX result end\n", stderr: ""};
        }
        throw new Error(`unexpected ${participant}.${action}`);
      }),
    );
    expect(inverse).toEqual([{relativePath: "main.tex", line: 12, column: 4}]);
  });
});
