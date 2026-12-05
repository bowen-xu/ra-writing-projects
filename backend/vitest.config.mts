import {mkdirSync, symlinkSync} from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {defineConfig} from "vitest/config";

// The installed SDK modules import cborg from their own dependency closure; the tests run
// them from the installed copy, so the dependency is linked beside it the way Node would
// resolve it from the SDK's own tree. The production build aliases it the same way.
const sdkWeb = fileURLToPath(new URL("../.dependencies/sdk/web", import.meta.url));
const cborgTarget = fileURLToPath(new URL("../../ra-workbench-sdk/node_modules/cborg", import.meta.url));
for (const name of ["workbench-backend-sdk", "agent-core"]) {
  const modules = path.join(sdkWeb, name, "node_modules");
  const link = path.join(modules, "cborg");
  mkdirSync(modules, {recursive: true});
  try {symlinkSync(cborgTarget, link, "dir");} catch (error) {
    if ((error as {code?: string}).code !== "EEXIST") throw error;
  }
}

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
      {
        // The wire encoder the installed modules share (its symlink above serves Node's own
        // resolution; this alias serves the resolver).
        find: /^cborg$/u,
        replacement: fileURLToPath(new URL("../../ra-workbench-sdk/node_modules/cborg/package.json", import.meta.url)).replace("/package.json", ""),
      },
      {
        // The wire encoder the installed modules share, kept beside the SDK's own dependencies.
        find: "cborg",
        replacement: fileURLToPath(new URL("../../ra-workbench-sdk/node_modules/cborg", import.meta.url)),
      },
    ],
  },
  test: {
    environment: "node",
    include: ["backend/src/**/*.test.ts"],
  },
});
