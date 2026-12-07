import {fileURLToPath} from "node:url";
import {defineConfig} from "vitest/config";

/** The writing backend runs in Node and resolves installed public SDK modules. */
export default defineConfig({
  root: fileURLToPath(new URL("../", import.meta.url)),
  resolve: {
    alias: [
      {
        find: "@research-assistant/workbench-backend-sdk",
        replacement: fileURLToPath(new URL("../.dependencies/sdk/web/workbench-backend-sdk/lib", import.meta.url)),
      },
      {
        find: "@research-assistant/agent-api",
        replacement: fileURLToPath(new URL("../.dependencies/sdk/web/agent-api/lib", import.meta.url)),
      },
      {
        // The shared Agent lifecycle contracts, published beside the SDK (plan 5.18, fourth step, seventh slice).
        // The installed artifact is one self-contained bundle every export names; any
        // subpath therefore names a binding of that bundle.
        find: /^@research-assistant\/agent-core(?:\/.*)?$/u,
        replacement: fileURLToPath(new URL("../.dependencies/sdk/web/agent-core/lib/index.mjs", import.meta.url)),
      },
    ],
  },
  test: {
    environment: "node",
    include: ["backend/src/**/*.test.ts"],
  },
});
