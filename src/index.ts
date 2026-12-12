import {FilePenLine} from "lucide-react";
import {createElement} from "react";
import {registerSourceReferenceRoot} from "@research-assistant/core/source";
import type {PluginActivationContext, PluginEditorRuntimeProps} from "@research-assistant/workbench-sdk/activation";
import type {AgentDomainExtensionFacets, AgentExtensionRequest} from "@research-assistant/workbench-sdk/agent-extensions";
import {WritingWorkspace} from "./public/workspace";
import {WritingFileRuntimeProvider} from "./public/fileRuntime";
import {WritingBoundConversationSession, WritingConversationSession} from "./public/conversationSession";
import {getWritingGateway} from "./public/writingGateway";
import {createWritingNoteCatalogCapability} from "./writingNoteCatalogCapability";
import {bindAgentCompileResultTransport, bindWritingCheckpointTransport, bindWritingGitTransport, bindWritingNoteAssetTransport, bindWritingTransport} from "./features/writing/gateway";

export {writingProjectsManifest} from "./public/manifest";
export {writingConfiguration as configuration} from "./public/configuration";

function WritingRuntime(props: PluginEditorRuntimeProps): React.JSX.Element {
  return createElement(WritingFileRuntimeProvider, {runtime: props, children: null});
}

function writingAgentExtensions(): AgentDomainExtensionFacets {
  const result = (request: AgentExtensionRequest, payload: unknown) => ({operation: request.operation, payload});
  return {workspace: {
    list: async request => result(request, await getWritingGateway().listManuscripts()),
    read: async request => {
      const payload = request.payload;
      const projectId = payload !== null && typeof payload === "object" && "projectId" in payload
        && typeof payload.projectId === "string" ? payload.projectId : undefined;
      if (projectId === undefined) return result(request, []);
      return result(request, await getWritingGateway().listFiles(projectId));
    },
  }};
}

/** The Core registration retains the original three production roles together. */
export function activate(context: PluginActivationContext): void {
  registerSourceReferenceRoot("manuscript", "writings");
  registerSourceReferenceRoot("manuscriptFile", "writings");
  const releaseWritingTransport = bindWritingTransport(context.transport);
  const releaseWritingCheckpointTransport = bindWritingCheckpointTransport(context.transport);
  const releaseWritingNoteAssetTransport = bindWritingNoteAssetTransport(context.transport);
  const releaseWritingGitTransport = bindWritingGitTransport(context.transport);
  const releaseAgentCompileResultTransport = bindAgentCompileResultTransport(context.transport);
  const sourceCapability = context.provideCapability({id: "project.sources", version: 1, service: {
    listProjects: () => getWritingGateway().listManuscripts(),
    listFiles: (projectId: string) => getWritingGateway().listFiles(projectId),
  }});
  const noteCatalogCapability = context.provideCapability({
    id: "note.catalog-sources",
    version: 1,
    service: createWritingNoteCatalogCapability(),
  });
  const view = context.registerView({
    id: "writing", title: "写作", sourceRole: "editor", icon: FilePenLine, priority: 100,
    agent: writingAgentExtensions(),
    editor: {Runtime: WritingRuntime, Session: WritingConversationSession},
    sessionOwner: {Runtime: WritingRuntime},
    sessions: [{kind: "manuscript", Session: WritingBoundConversationSession}],
    render({active, editorWorkspace}) {
      if (!editorWorkspace) throw new Error("plugin_workspace_host_unavailable:writing_projects/writing");
      const {openTargetId, onTargetOpened, ...rest} = editorWorkspace;
      return createElement(WritingWorkspace, {
        ...rest,
        openManuscriptId: openTargetId,
        onManuscriptOpened: onTargetOpened,
        tabsActive: active && editorWorkspace.tabsActive !== false,
      });
    },
  });
  context.onDispose(async () => {
    await view.dispose();
    noteCatalogCapability.dispose();
    sourceCapability.dispose();
    releaseWritingTransport();
    releaseWritingCheckpointTransport();
    releaseWritingNoteAssetTransport();
    releaseWritingGitTransport();
    releaseAgentCompileResultTransport();
  });
}
