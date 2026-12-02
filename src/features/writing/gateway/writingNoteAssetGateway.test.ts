import {afterEach, expect, it, vi} from "vitest";
import type {PluginTransport, PluginTransportRequest} from "@research-assistant/workbench-sdk/transport";
import {bindWritingNoteAssetTransport, getWritingNoteAssetGateway} from "./writingNoteAssetGateway";

let release = () => undefined;
afterEach(() => {release(); release = () => undefined;});

it("routes writing-note assets through the activated package transport", async () => {
  const requests: PluginTransportRequest[] = [];
  const request = vi.fn(async (input: PluginTransportRequest): Promise<unknown> => {
    requests.push(input);
    if (input.operation === "import_runtime_writing_note_asset") return {assetId: "asset-1", displayName: "image.png", mimeType: "image/png"};
    if (input.operation === "read_runtime_writing_note_asset") return [1, 2, 3];
    return {destinationPath: "/downloads/image.png"};
  }) as unknown as PluginTransport["request"];
  const transport: PluginTransport = {
    packageKey: "b".repeat(64), request, prepareSettlement: vi.fn(), isActive: () => true,
    onClose: () => () => undefined,
  };
  release = bindWritingNoteAssetTransport(transport);
  const gateway = getWritingNoteAssetGateway();

  await expect(gateway.importAsset({manuscriptId: "project-1", displayName: "image.png", mimeType: "image/png", bytes: [1]}))
    .resolves.toEqual({assetId: "asset-1", displayName: "image.png", mimeType: "image/png"});
  await expect(gateway.readAsset("project-1", "asset-1")).resolves.toEqual([1, 2, 3]);
  await expect(gateway.exportAsset({manuscriptId: "project-1", assetId: "asset-1", destinationPath: "/downloads/image.png"}))
    .resolves.toEqual({destinationPath: "/downloads/image.png"});
  expect(requests.map(value => value.operation)).toEqual([
    "import_runtime_writing_note_asset", "read_runtime_writing_note_asset", "export_runtime_writing_note_asset",
  ]);
});
