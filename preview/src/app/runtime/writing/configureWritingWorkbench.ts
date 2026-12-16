import type {AppRuntime} from "@research-assistant/workbench-preview/app-runtime";
import {getWritingGateway} from "../../../../../src/public/writingGateway.ts";
import type {PluginTransport, PluginTransportRequest} from "@research-assistant/workbench-sdk/transport";
import {createTransportWritingGateway} from "../../../../../src/features/writing/gateway/transportWritingGateway.ts";
import {createTransportWritingCheckpointGateway} from "../../../../../src/features/writing/gateway/writingCheckpointGateway.ts";
import {createTransportWritingNoteAssetGateway} from "../../../../../src/features/writing/gateway/writingNoteAssetGateway.ts";

export function configureWritingWorkbench(runtime: AppRuntime): void {
  if (runtime.mode === "preview" && !runtime.nativeAgentPreview) return;
  const transport = runtimeTransport(runtime);
  if (transport) {
    runtime.gateways.getWritingGateway ??= createTransportWritingGateway(transport);
    runtime.gateways.getWritingCheckpointGateway ??= createTransportWritingCheckpointGateway(transport);
    if (runtime.mode === "desktop") runtime.gateways.getWritingNoteAssetGateway ??= createTransportWritingNoteAssetGateway(transport);
  }
  if (!runtime.gateways.getWritingGateway) {
    runtime.gateways.getWritingGateway = getWritingGateway();
  }
  if (runtime.mode === "browser") {
    runtime.gateways.agentWritingFileDeliveryGateway ??= {
      list: async ({manuscriptId}) => ({manuscriptId, items: [], nextCursor: null}),
      acknowledge: async () => undefined,
    };
    runtime.gateways.agentPendingWritingApplicationGateway ??= {
      list: async ({manuscriptId}) => ({manuscriptId, items: [], nextCursor: null}),
    };
    runtime.gateways.agentPendingWritingUndoGateway ??= {
      list: async ({manuscriptId}) => ({manuscriptId, items: [], nextCursor: null}),
    };
  }
}

function runtimeTransport(runtime: AppRuntime): PluginTransport | undefined {
  if (!runtime.invoke || (runtime.mode !== "desktop" && !runtime.nativeAgentPreview)) return undefined;
  const packageKey = "p".repeat(64);
  return {
    packageKey,
    request<T>({operation, payload, signal}: PluginTransportRequest): Promise<T> {
      return runtime.invoke!(operation, {...payload, packageKey}, signal === undefined ? undefined : {signal}) as Promise<T>;
    },
    prepareSettlement: () => {throw new Error("preview transport does not support settlement");},
    isActive: () => true,
    onClose: () => () => undefined,
  };
}
