import {defineConfig} from "vitest/config";
import production from "./vite.config.ts";
import {runtimeSdkTestPlugin} from "./.dependencies/sdk/tooling/runtime-sdk-tests.mjs";
const paths = (production.build!.rolldownOptions!.output as {paths: (id: string) => string}).paths;
export default defineConfig({plugins: [runtimeSdkTestPlugin(paths)], test: {
  // The packaged components import CSS, which Node alone cannot load.
  server: {deps: {inline: [/@research-assistant\/common-components/]}},
  // Node contract tests under host/ are executed by `node --test` from
  // package.json. Keep Vitest focused on the browser-facing source tests;
  // otherwise it loads the Node files and reports "No test suite found".
  include: ["src/**/*.{test,spec}.{ts,tsx,js,jsx}"],
  exclude: ["preview/**", "artifacts/**", ".cache/**", "**/node_modules/**", ".tmp/**", ".dependencies/**", "build/**"],
  execArgv: process.allowedNodeEnvironmentFlags.has("--no-experimental-webstorage") ? ["--no-experimental-webstorage"] : [],
}});
