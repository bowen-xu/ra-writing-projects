import {readdirSync, readFileSync} from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {expect, it, vi} from "vitest";
import type {PluginTransport, PluginTransportRequest} from "@research-assistant/workbench-sdk/transport";
import fixture from "../../../../../../ra-workbench-sdk/packages/writing/fixtures/document-checkpoint-v1.json";
import {BACKEND_WRITE_OPERATIONS} from "./transportWritingGateway";
import {createTransportWritingCheckpointGateway} from "./writingCheckpointGateway";
import {createTransportWritingNoteAssetGateway} from "./writingNoteAssetGateway";

const here = path.dirname(fileURLToPath(import.meta.url));
const source = (relative: string): string => readFileSync(path.resolve(here, relative), "utf8");
/** The write operations served by their own gateways rather than the main one. */
const GATEWAY_WRITES = {checkpoint: "save_runtime_writing_document_checkpoint", noteAsset: "import_runtime_writing_note_asset"} as const;
const GATEWAYS = ["features/writing/gateway/transportWritingGateway.ts", "features/writing/gateway/writingCheckpointGateway.ts",
  "features/writing/gateway/writingNoteAssetGateway.ts"];

it("requests a request id for exactly the write operations the backend declares", () => {
  const spec = source("../../../../backend/src/operation-specs.ts");
  const entries = [...spec.matchAll(/\{name:\s*"(\w+)",\s*capability:\s*[\w.]+,\s*access:\s*"(\w+)"\}/gu)];
  // An entry the pattern does not recognise must not drop out of the comparison.
  expect(entries).toHaveLength([...spec.matchAll(/\baccess:\s*"/gu)].length);
  const declared = new Set(entries.filter(([, , access]) => access === "write").map(([, name]) => name));
  expect(new Set([...BACKEND_WRITE_OPERATIONS, ...Object.values(GATEWAY_WRITES)])).toEqual(declared);
});

function sources(directory: string): string[] {
  return readdirSync(directory, {withFileTypes: true}).flatMap((entry) => {
    const child = path.join(directory, entry.name);
    if (entry.isDirectory()) return sources(child);
    return /\.(ts|tsx)$/u.test(child) && !/\.(test|spec)\./u.test(child) ? [child] : [];
  });
}

it("sends every plugin operation through a gateway that attaches request ids", () => {
  const root = path.resolve(here, "../../..");
  const senders = sources(root)
    .filter((file) => /\btransport\.request\b/u.test(readFileSync(file, "utf8")))
    .map((file) => path.relative(root, file)).sort();
  expect(senders).toEqual(GATEWAYS);
});

it("attaches a request id to the checkpoint save and the note-asset import, and none to their reads", async () => {
  const requests: PluginTransportRequest[] = [];
  const request = vi.fn(async (input: PluginTransportRequest): Promise<unknown> => {
    requests.push(input);
    if (input.operation === GATEWAY_WRITES.checkpoint) {
      const {write} = input.payload as {write: {checkpoint: unknown}};
      return {revision: 1, checkpoint: write.checkpoint};
    }
    if (input.operation === "list_runtime_writing_document_checkpoints") return [];
    if (input.operation === GATEWAY_WRITES.noteAsset) return {assetId: "asset-1", displayName: "image.png", mimeType: "image/png"};
    if (input.operation === "read_runtime_writing_note_asset") return [];
    return {destinationPath: "/downloads/image.png"};
  }) as unknown as PluginTransport["request"];
  const transport: PluginTransport = {packageKey: "a".repeat(64), request, prepareSettlement: vi.fn(), isActive: () => true,
    onClose: () => () => undefined};
  const checkpoint = {...fixture, schemaVersion: 1 as const};
  const checkpoints = createTransportWritingCheckpointGateway(transport);
  await checkpoints.save({expectedRevision: null, checkpoint});
  await checkpoints.list(checkpoint.manuscriptId);
  const assets = createTransportWritingNoteAssetGateway(transport);
  await assets.importAsset({manuscriptId: "project-1", displayName: "image.png", mimeType: "image/png", bytes: [1]});
  await assets.readAsset("project-1", "asset-1");

  const hasId = (value: PluginTransportRequest): boolean => typeof value.requestId === "string" && value.requestId.length > 0 && value.requestId.length <= 128;
  expect(requests.map((value) => [value.operation, hasId(value)])).toEqual([
    [GATEWAY_WRITES.checkpoint, true], ["list_runtime_writing_document_checkpoints", false],
    [GATEWAY_WRITES.noteAsset, true], ["read_runtime_writing_note_asset", false],
  ]);
  const ids = requests.flatMap((value) => (value.requestId === undefined ? [] : [value.requestId]));
  expect(new Set(ids).size).toBe(2);
});
