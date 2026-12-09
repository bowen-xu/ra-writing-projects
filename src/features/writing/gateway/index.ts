import type {PluginTransport} from "@research-assistant/workbench-sdk/transport";

import { browserWritingGateway } from "./browserWritingGateway";
import type { WritingGateway } from "./writingGateway";
import { observeWritingNotes } from "./observeWritingNotes";
import {createTransportWritingGateway} from "./transportWritingGateway";

let active: {readonly transport?: PluginTransport; readonly gateway: WritingGateway} | undefined;

/** Bind the activated package's transport before any writing view mounts. */
export function bindWritingTransport(transport: PluginTransport): () => void {
  if (transport.packageKey === undefined) return () => undefined;
  const gateway = createTransportWritingGateway(transport);
  const previous = active;
  active = {transport, gateway};
  return () => {
    if (active?.transport === transport) active = previous;
  };
}
/** Preview composition supplies its explicitly constructed browser owner. The
 * owner is scoped like a transport so one preview cannot leak into another. */
export function bindWritingGateway(gateway: WritingGateway): () => void {
  const previous = active;
  active = {gateway};
  return () => {
    if (active?.gateway === gateway) active = previous;
  };
}
export function getWritingGateway(): WritingGateway {
  return observeWritingNotes(active?.gateway ?? browserWritingGateway);
}

export {bindWritingCheckpointTransport} from "./writingCheckpointGateway";
export {createTransportWritingCheckpointGateway} from "./writingCheckpointGateway";
export {bindWritingNoteAssetGateway, bindWritingNoteAssetTransport} from "./writingNoteAssetGateway";
export {createTransportWritingNoteAssetGateway} from "./writingNoteAssetGateway";
export {
  bindGitWorktreeGateway,
  bindManuscriptVersionGateway,
  bindWritingGitTransport,
  createTransportGitWorktreeGateway,
  createTransportManuscriptVersionGateway,
  getGitWorktreeGateway,
  getManuscriptVersionGateway,
} from "./writingGitGateways";
export {
  bindAgentCompileResultGateway,
  bindAgentCompileResultTransport,
  createTransportAgentCompileResultGateway,
  getAgentCompileResultGateway,
} from "./agentCompileResultGateway";
export type {
  AgentCompileResultGateway,
  AgentSynctexPdfLocation,
  AgentSynctexSourceLocation,
} from "./agentCompileResultGateway";
export type { WritingGateway } from "./writingGateway";
