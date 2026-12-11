import type {BuiltinPluginManifest} from "@research-assistant/workbench-sdk";

/** Pure build and application declaration; importing it cannot load the workspace. */
export const writingProjectsManifest = {
  id: "writing_projects",
  nativeRole: "project",
  displayName: "写作项目",
  description: "管理稿件、文件、参考文献与写作笔记。",
  contributes: {
    views: [{id: "writing", title: "写作", icon: "file-pen-line", priority: 100, sourceRole: "editor"}],
  },
  activationEvents: [
    "onView:writing",
    "onSourceRole:editor",
    "onSessionKind:manuscript",
    "onCapability:project.sources",
    "onCapability:writing.note-catalog",
  ],
  apiVersion: 1,
  dependencies: { required: [], optional: [{ id: "literature_library", apiVersion: 1 }] },
  provides: [{ id: "writing.projects", version: 1 }, { id: "writing.note-catalog", version: 1 }, { id: "project.sources", version: 1 }],
  consumes: {
    required: ["core.workbench", "core.workbench.workspace-frontend", "core.workbench.workspace-runtime", "core.notes", "core.editor", "core.hbs", "core.agent", "core.agent.tools", "core.agent.workspace-dispatch-admission", "core.agent.workspace-compaction-retirement", "core.resources", "core.pdf", "core.models", "core.git", "core.platform"]
      .map(id => ({ id, version: 1, provider: "core" })),
    optional: [{ id: "source.citations", version: 1 },
      ...["core.agent.skills", "core.agent.mcp"].map(id => ({id, version: 1, provider: "core"}))],
  },
} as const satisfies BuiltinPluginManifest;
