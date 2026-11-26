import {defineConfig} from "vitest/config";
import {fileURLToPath} from "node:url";
import {createRequire} from "node:module";
import preview from "./vite.config.mts";

const require = createRequire(import.meta.url);
const reactEntries = ["react", "react/jsx-runtime", "react/jsx-dev-runtime", "react-dom", "react-dom/client", "react-dom/test-utils", "lucide-react"];
const pdfWorkerStub = fileURLToPath(new URL("./tests/pdf-worker-url.ts", import.meta.url));
const escapeAlias = (value: string) => value.replace(/[.*+?^${}()|[\\]\\\\]/g, "\\\\$&");
export default defineConfig({...preview,
  resolve: {...preview.resolve, dedupe: [...(preview.resolve.dedupe ?? []), "prosemirror-model", "prosemirror-state", "prosemirror-transform", "prosemirror-view"], alias: [
    {find: /^pdfjs-dist\/legacy\/build\/pdf\.worker\.mjs\?url$/u, replacement: pdfWorkerStub},
    ...reactEntries.map(name => ({find: new RegExp("^" + name.replaceAll("/", "\\/") + "$"), replacement: require.resolve(name)})),
    ...Object.entries(preview.resolve.alias).map(([find, replacement]) => ({
      find: find.endsWith("$") ? new RegExp("^" + escapeAlias(find.slice(0, -1)) + "$") : find,
      replacement,
    })),
  ]},
  test: {
  include: ["agent/**/*.test.{ts,tsx}", "tests/**/*.test.{ts,tsx}"],
  setupFiles: ["browser-test-setup", "markdown-test-setup"].map(name =>
    fileURLToPath(import.meta.resolve("@research-assistant/workbench-preview/" + name))),
  execArgv: process.allowedNodeEnvironmentFlags.has("--no-experimental-webstorage") ? ["--no-experimental-webstorage"] : [],
}});
