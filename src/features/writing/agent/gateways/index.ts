import type { AgentApplicationScope } from "../contracts/index";
import { invokeWritingAgentCommand, resolveWritingAgentGateway, runtimeWritingAgentGateway } from "./writingAgentHostBridge";
import { createAgentInstructionTrustGateway } from "./instructionTrust";
import { createAgentPendingWritingApplicationGateway } from "./pendingWritingApplications";
import { createAgentPendingWritingUndoGateway } from "./pendingWritingUndos";
import { createAgentWritingFileDeliveryGateway } from "./writingFileDelivery";
import { createAgentWorkspaceGateway } from "./workspace";
import { createAgentWorkspaceReviewGateway } from "./workspaceReview";
import { createAgentWorkspaceDiscardGateway } from "./workspaceDiscard";
import { createAgentWorkspaceSuccessorGateway } from "./workspaceSuccessor";
import { createAgentProposalGateway } from "./proposals";
import { createAgentApplicationGateway } from "./proposalApplications";
import { createAgentUndoGateway } from "./proposalUndos";
import { createAgentEditorRestorationGateway } from "./editorRestorations";
import { createAgentUndoEditorRestorationGateway } from "./undoEditorRestorations";

export * from "./instructionTrust";
export * from "./pendingWritingApplications";
export * from "./pendingWritingUndos";
export * from "./writingFileDelivery";
export * from "./workspace";
export * from "./workspaceReview";
export * from "./workspaceDiscard";
export * from "./workspaceSuccessor";
export * from "./proposals";
export * from "./proposalApplications";
export * from "./proposalUndos";
export * from "./editorRestorations";
export * from "./undoEditorRestorations";
export * from "./writingDeliveryToolGateway";
export * from "./writingSuccessorToolGateway";

export const agentInstructionTrustGateway = runtimeWritingAgentGateway("agentInstructionTrustGateway", createAgentInstructionTrustGateway(invokeWritingAgentCommand));
export const agentPendingWritingApplicationGateway = runtimeWritingAgentGateway("agentPendingWritingApplicationGateway", createAgentPendingWritingApplicationGateway(invokeWritingAgentCommand));
export const agentPendingWritingUndoGateway = runtimeWritingAgentGateway("agentPendingWritingUndoGateway", createAgentPendingWritingUndoGateway(invokeWritingAgentCommand));
export const agentWritingFileDeliveryGateway = runtimeWritingAgentGateway("agentWritingFileDeliveryGateway", createAgentWritingFileDeliveryGateway(invokeWritingAgentCommand));
export const agentWorkspaceGateway = runtimeWritingAgentGateway("agentWorkspaceGateway", createAgentWorkspaceGateway(invokeWritingAgentCommand));
export const agentWorkspaceReviewGateway = runtimeWritingAgentGateway("agentWorkspaceReviewGateway", createAgentWorkspaceReviewGateway(invokeWritingAgentCommand));
export const agentWorkspaceDiscardGateway = runtimeWritingAgentGateway("agentWorkspaceDiscardGateway", createAgentWorkspaceDiscardGateway(invokeWritingAgentCommand));
export const agentWorkspaceSuccessorGateway = runtimeWritingAgentGateway("agentWorkspaceSuccessorGateway", createAgentWorkspaceSuccessorGateway(invokeWritingAgentCommand));
export const agentProposalGateway = runtimeWritingAgentGateway("agentProposalGateway", createAgentProposalGateway(invokeWritingAgentCommand));
export const agentApplicationGateway = runtimeWritingAgentGateway("agentApplicationGateway", createAgentApplicationGateway(invokeWritingAgentCommand));
export const agentUndoGateway = runtimeWritingAgentGateway("agentUndoGateway", createAgentUndoGateway(invokeWritingAgentCommand));
export const agentEditorRestorationGateway = runtimeWritingAgentGateway("agentEditorRestorationGateway", createAgentEditorRestorationGateway(invokeWritingAgentCommand));

export function getAgentUndoEditorRestorationGateway(scope: AgentApplicationScope): ReturnType<typeof createAgentUndoEditorRestorationGateway> {
  return resolveWritingAgentGateway("getAgentUndoEditorRestorationGateway", (value: AgentApplicationScope) => createAgentUndoEditorRestorationGateway(invokeWritingAgentCommand, value))(scope);
}

import { createAgentWritingQueuedCompactionGateway } from "./queuedCompaction";
import { createAgentQueueAdmissionsGateway } from "./queueAdmissions";
import { createAgentInputQueuePreviewGateway } from "./inputQueuePreview";
import { createAgentCompactionGateway } from "./compaction";
import { createAgentSteeringRecoveryGateway } from "./steeringRecovery";
import { createAgentSubmissionGateway } from "./writingSubmission";

export * from "./queuedCompaction";
export * from "./queueAdmissions";
export * from "./inputQueuePreview";
export * from "./compaction";
export * from "./steeringRecovery";
export * from "./writingSubmission";

export const agentQueueAdmissionsGateway = runtimeWritingAgentGateway("agentQueueAdmissionsGateway", createAgentQueueAdmissionsGateway(invokeWritingAgentCommand));
export const agentInputQueuePreviewGateway = runtimeWritingAgentGateway("agentInputQueuePreviewGateway", createAgentInputQueuePreviewGateway(invokeWritingAgentCommand));
export const agentCompactionGateway = runtimeWritingAgentGateway("agentCompactionGateway", createAgentCompactionGateway(invokeWritingAgentCommand));
export const agentSteeringRecoveryGateway = runtimeWritingAgentGateway("agentSteeringRecoveryGateway", createAgentSteeringRecoveryGateway(invokeWritingAgentCommand));
export const agentSubmissionGateway = runtimeWritingAgentGateway("agentSubmissionGateway", createAgentSubmissionGateway(invokeWritingAgentCommand));
export { createAgentWritingQueuedCompactionGateway };
