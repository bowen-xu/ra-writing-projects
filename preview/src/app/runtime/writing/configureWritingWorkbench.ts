import type {AppRuntime} from "@research-assistant/workbench-preview/app-runtime";
import {getWritingGateway} from "../../../../../src/public/writingGateway.ts";
import {electronWritingGateway} from "@research-assistant/workbench-preview/electron-writing-gateway";
import {electronWritingCheckpointGateway} from "@research-assistant/workbench-preview/electron-writing-checkpoint-gateway";
import {electronWritingNoteAssetGateway} from "@research-assistant/workbench-preview/electron-writing-note-asset-gateway";

export function configureWritingWorkbench(runtime: AppRuntime): void {
  if (runtime.mode === "preview" && !runtime.nativeAgentPreview) return;
  if (runtime.mode === "desktop" || runtime.nativeAgentPreview)
    runtime.gateways.getWritingCheckpointGateway ??= electronWritingCheckpointGateway;
  if (runtime.mode === "desktop") runtime.gateways.getWritingNoteAssetGateway ??= electronWritingNoteAssetGateway;
  if (!runtime.gateways.getWritingGateway) {
    if (runtime.mode === "desktop" || runtime.nativeAgentPreview) runtime.gateways.getWritingGateway = electronWritingGateway;
    runtime.gateways.getWritingGateway = getWritingGateway();
  }
}
