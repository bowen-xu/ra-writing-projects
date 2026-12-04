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
  ],
  pluginData: WRITING_PLUGIN_DATA,
});
