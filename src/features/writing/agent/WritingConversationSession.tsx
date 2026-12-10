import {useSyncExternalStore} from "react";
import type {AgentDomainSessionProps} from "@research-assistant/workbench-sdk/agent-presentation";
import type {PluginBoundSessionProps} from "@research-assistant/workbench-sdk/activation";
import {useAgentConversation} from "@research-assistant/workbench-sdk/agent-conversations";
import {projectConversationMessages} from "@research-assistant/workbench-sdk/agent-conversations";
import {openAgentConversation} from "@research-assistant/workbench-sdk/agent-ui";
import {WritingAgentRuntimePanel} from "../WritingAgentRuntimePanel";
import {useWritingFileRuntime, useWritingProjectFiles} from "../persistence/WritingFileRuntimeProvider";
import {readWritingSubmissionBuffers} from "./writingSubmissionSources";
import {notify} from "@research-assistant/workbench-sdk/feedback";

/** Old hosts still supply the original directory shape. */
export function WritingConversationSession({directory, ...props}: AgentDomainSessionProps): React.JSX.Element {
  const resourceId = (directory as {readonly resourceId?: string; readonly manuscriptId?: string}).resourceId ?? directory.manuscriptId;
  return <WritingProjectConversationSession {...props} manuscriptId={resourceId}/>;
}

/** The new contribution names its kind explicitly and interprets its own resource. */
export function WritingBoundConversationSession({binding, ...props}: PluginBoundSessionProps): React.JSX.Element {
  if (binding.kind !== "manuscript") throw new Error("writing_session_kind_invalid");
  return <WritingProjectConversationSession {...props} manuscriptId={binding.resourceId}/>;
}

/** Project execution without a project page, editor view, or workspace tab. */
function WritingProjectConversationSession({id, manuscriptId, title, archived, open, onOpenChange, headerControls, onRenamed, messageRequest}:
  Omit<AgentDomainSessionProps, "directory"> & {readonly manuscriptId: string}): React.JSX.Element {
  const owner = useWritingFileRuntime(), applications = useWritingProjectFiles(manuscriptId);
  const history = useAgentConversation(id), metadata = owner.getMetadata(manuscriptId);
  const error = useSyncExternalStore(owner.subscribe, () => owner.getFailure(manuscriptId));
  return <WritingAgentRuntimePanel messageRequest={messageRequest ?? null} manuscriptId={manuscriptId} conversationId={id} conversationTitle={title}
    open={open} onOpenChange={onOpenChange} headerControls={headerControls} showLauncher={false} archived={archived}
    files={metadata?.files ?? []} activePath={undefined} content="" contentHash={undefined} fileSessions={owner.files}
    readFileBuffers={() => readWritingSubmissionBuffers(manuscriptId, owner.files, owner.access.gateway)}
    {...(applications ? {onSubmissionAdmitted: applications.agentDelivery.register, fileDeliveries: applications.agentDelivery.entries,
      undoProposal: applications.undoProposal} : {})}
    metadataLoading={!error && !applications?.filesReady} {...(error ? {metadataUnavailable: error} : {})}
    onRetryMetadata={() => owner.retry(manuscriptId)} onConversationTitleChanged={onRenamed}
    messages={projectConversationMessages(history.projection)} projection={history.projection}
    historyReady={history.status === "ready"} historyError={history.status === "error"}
    onOpenConversation={conversation => {void openAgentConversation(conversation.id).catch(reason => notify.error(String(reason)));}}/>;
}
