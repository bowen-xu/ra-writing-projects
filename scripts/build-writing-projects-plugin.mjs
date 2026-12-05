import {buildFrontendPlugin} from "../.dependencies/sdk/tooling/frontend-plugin-build.mjs";
import {WRITING_PLUGIN_DATA} from "../backend/src/plugin-data.ts";
import {WRITING_AGENT} from "../backend/src/operation-specs.ts";

await buildFrontendPlugin({
  role: "project",
  task: "C04",
  label: "project",
  receipt: "project-plugin-build",
  wrapper: "build-writing-projects-plugin.mjs",
  manifestExport: "writingProjectsManifest",
  backendEntry: "backend/src/main.ts",
  // Every operation of this package is served by its PluginBackend; the
  // capabilities stay declared for what may call it.
  nativeCapabilities: ["writing.project-files", "writing.import-preview", "writing.submissions"],
  nativeOperations: [],
  pluginData: WRITING_PLUGIN_DATA,
  agent: WRITING_AGENT,
});
