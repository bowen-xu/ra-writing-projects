import {buildFrontendPlugin} from "../.dependencies/sdk/tooling/frontend-plugin-build.mjs";
await buildFrontendPlugin({
  role: "project",
  task: "C04",
  label: "project",
  receipt: "project-plugin-build",
  wrapper: "build-writing-projects-plugin.mjs",
  manifestExport: "writingProjectsManifest",
  nativeCapabilities: ["writing.project-files", "writing.import-preview"],
});
