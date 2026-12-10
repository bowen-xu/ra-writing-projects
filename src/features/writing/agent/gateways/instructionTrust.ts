import { decodeAgentInstructionTrust, instructionTrustId, type AgentInstructionTrust } from "../contracts/index";
import type { AgentMetadataInvoke } from "@research-assistant/data/agent";
export function createAgentInstructionTrustGateway(invoke: AgentMetadataInvoke) {
  function scoped(value: unknown, id: string): AgentInstructionTrust {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid instruction trust");
    const { resourceId, ...rest } = value as Record<string, unknown>;
    const result = decodeAgentInstructionTrust({ ...rest, manuscriptId: resourceId });
    if (result.manuscriptId !== id) throw new Error("Instruction trust scope mismatch");
    return result;
  }
  return {
    async read(manuscriptId: string): Promise<AgentInstructionTrust> {
      const id = instructionTrustId(manuscriptId);
      return scoped(await invoke("agent_read_workspace_instruction_trust", { request: { resourceId: id } }), id);
    },
    async update(manuscriptId: string, expectedRevision: number, granted: boolean): Promise<AgentInstructionTrust> {
      const id = instructionTrustId(manuscriptId);
      if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || expectedRevision >= Number.MAX_SAFE_INTEGER || typeof granted !== "boolean") throw new Error("Invalid instruction trust update");
      const result = scoped(await invoke("agent_update_workspace_instruction_trust", { request: { resourceId: id, expectedRevision, granted } }), id);
      if (result.revision !== expectedRevision + 1 || result.granted !== granted || result.rootMatches !== granted) throw new Error("Instruction trust update mismatch");
      return result;
    },
  };
}
