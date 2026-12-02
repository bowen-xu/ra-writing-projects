import type {PluginTransport} from "@research-assistant/workbench-sdk/transport";
import {getWritingNoteAssetNativeGateway as resolveNativeGateway} from "@research-assistant/workbench-sdk/writing-runtime";
import type {WritingNoteAssetGateway} from "@research-assistant/data/writing";

let active: {readonly transport: PluginTransport; readonly gateway: WritingNoteAssetGateway} | undefined;

export function bindWritingNoteAssetTransport(transport: PluginTransport): () => void {
  if (transport.packageKey === undefined) return () => undefined;
  const request = <T>(operation: string, payload: Readonly<Record<string, unknown>>) =>
    transport.request<T>({capability: "writing.project-files", operation, payload});
  const gateway: WritingNoteAssetGateway = {
    importAsset: requestImport,
    readAsset: (manuscriptId, assetId) => request<readonly number[]>("read_runtime_writing_note_asset", {manuscriptId, assetId}),
    exportAsset: (payload) => request<{readonly destinationPath: string}>("export_runtime_writing_note_asset", payload),
  };
  async function requestImport(payload: Parameters<WritingNoteAssetGateway["importAsset"]>[0]) {
    return request<Awaited<ReturnType<WritingNoteAssetGateway["importAsset"]>>>("import_runtime_writing_note_asset", payload);
  }
  const previous = active;
  active = {transport, gateway};
  return () => {
    if (active?.transport === transport) active = previous;
  };
}

export function getWritingNoteAssetGateway(): WritingNoteAssetGateway {
  return active?.gateway ?? resolveNativeGateway();
}
