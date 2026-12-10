import { AgentSubmissionDecodeError } from "@research-assistant/core/agent";
import { decodeAgentQueueAdmissionsRequest, decodeAgentQueueAdmissionsPage, type AgentQueueAdmissionsRequest, type AgentQueueAdmissionsPage } from "../contracts/index";
import type { AgentMetadataInvoke } from "@research-assistant/data/agent";
export interface AgentQueueAdmissionsGateway {
  list(request: AgentQueueAdmissionsRequest): Promise<AgentQueueAdmissionsPage>;
}
export function createAgentQueueAdmissionsGateway(invoke: AgentMetadataInvoke): AgentQueueAdmissionsGateway {
  return { async list(input) {
    const request = decodeAgentQueueAdmissionsRequest(input);
    const page = decodeAgentQueueAdmissionsPage(await invoke("agent_list_unstarted_workspace_queue_admissions", { request }));
    if (page.conversationId !== request.conversationId || page.manuscriptId !== request.manuscriptId
      || page.items.length > request.limit || (page.nextCursor !== null && page.items.length !== request.limit)
      || page.items.some((item) => request.after !== null && item.inputId <= request.after)) throw new AgentSubmissionDecodeError();
    return page;
  } };
}
