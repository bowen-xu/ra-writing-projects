import type {PluginTransport} from "@research-assistant/workbench-sdk/transport";
import type {WritingNoteAssetGateway} from "@research-assistant/data/writing";

let active: {readonly transport?: PluginTransport; readonly gateway: WritingNoteAssetGateway} | undefined;

export function createTransportWritingNoteAssetGateway(transport: PluginTransport): WritingNoteAssetGateway {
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
  return gateway;
}

export function bindWritingNoteAssetTransport(transport: PluginTransport): () => void {
  if (transport.packageKey === undefined) return () => undefined;
  const gateway = createTransportWritingNoteAssetGateway(transport);
  const previous = active;
  active = {transport, gateway};
  return () => {
    if (active?.transport === transport) active = previous;
  };
}
export function bindWritingNoteAssetGateway(gateway: WritingNoteAssetGateway): () => void {
  const previous = active;
  active = {gateway};
  return () => {
    if (active?.gateway === gateway) active = previous;
  };
}

export function getWritingNoteAssetGateway(): WritingNoteAssetGateway {
  if (active) return active.gateway;
  throw Object.assign(new Error("writing_note_asset_gateway_unavailable：当前桌面未接入写作插件资产 transport。"), {
    code: "writing_note_asset_gateway_unavailable",
  });
}
