import {buildFrontendPlugin} from "../.dependencies/sdk/tooling/frontend-plugin-build.mjs";
import {WRITING_PLUGIN_DATA} from "../backend/src/plugin-data.ts";

await buildFrontendPlugin({
  role: "project",
  task: "C04",
  label: "project",
  receipt: "project-plugin-build",
  wrapper: "build-writing-projects-plugin.mjs",
  manifestExport: "writingProjectsManifest",
  backendEntry: "backend/src/main.ts",
  nativeCapabilities: ["writing.project-files", "writing.import-preview"],
  nativeOperations: [
    "preview_runtime_writing_project_import",
    "import_runtime_manuscript_resources",
    "import_runtime_manuscript_project",
    "duplicate_runtime_manuscript",
    "list_runtime_manuscript_bibliography_entries",
    "sync_runtime_manuscript_bibliography",
    "rekey_runtime_manuscript_citations",
    "bind_runtime_manuscript_citation",
    "search_runtime_manuscript_citations",
    "update_runtime_manuscript_bibliography_entry",
    "link_runtime_manuscript_bibliography_entry",
    "remove_unused_runtime_imported_bibliography_entries",
    "restore_runtime_manuscript_bibliography",
  ],
  pluginData: WRITING_PLUGIN_DATA,
});
