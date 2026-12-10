import {readdirSync, readFileSync} from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {expect, it, vi} from "vitest";
import type {PluginTransport, PluginTransportRequest} from "@research-assistant/workbench-sdk/transport";
import fixture from "./__fixtures__/document-checkpoint-v1.json";
import {BACKEND_WRITE_OPERATIONS} from "./transportWritingGateway";
import {createTransportWritingCheckpointGateway} from "./writingCheckpointGateway";
import {createTransportWritingNoteAssetGateway} from "./writingNoteAssetGateway";

const here = path.dirname(fileURLToPath(import.meta.url));
const source = (relative: string): string => readFileSync(path.resolve(here, relative), "utf8");
/** The write operations served by their own gateways rather than the main one. */
const GATEWAY_WRITES = {
  checkpoint: "save_runtime_writing_document_checkpoint",
  noteAsset: "import_runtime_writing_note_asset",
  gitInit: "initialize_runtime_manuscript_git_repository",
  gitCreateBranch: "create_runtime_manuscript_git_branch",
  gitDeleteBranch: "delete_runtime_manuscript_git_branch",
  gitCreateVersion: "create_runtime_manuscript_git_version",
  gitRestoreVersion: "restore_runtime_manuscript_git_version",
  worktreeList: "list_runtime_git_worktrees",
  worktreeCreate: "create_runtime_git_worktree",
  worktreeRemove: "remove_runtime_git_worktree",
} as const;
const GATEWAYS = [
  "features/writing/gateway/agentCompileResultGateway.ts",
  "features/writing/gateway/transportWritingGateway.ts",
  "features/writing/gateway/writingCheckpointGateway.ts",
  "features/writing/gateway/writingGitGateways.ts",
  "features/writing/gateway/writingNoteAssetGateway.ts",
];

it("requests a request id for exactly the write operations the backend declares", () => {
  const spec = source("../../../../backend/src/operation-specs.ts");
  const entries = [...spec.matchAll(/\{name:\s*"(\w+)",\s*capability:\s*([\w.]+),\s*access:\s*"(\w+)"\}/gu)];
  // Some operations name their operation by a constant, not a literal: the session operations
  // (Core's to call) and the context operations (questions Core asks). Every entry is one or the
  // other, so none the literal pattern does not recognise drops out of the comparison below.
  const byConstant = [...spec.matchAll(/\{name:\s*([A-Z_]+),\s*capability:\s*([\w.]+),\s*access:\s*"(\w+)"\}/gu)];
  expect(entries.length + byConstant.length).toBe([...spec.matchAll(/\baccess:\s*"/gu)].length);
  // An operation named by a constant is never the web gateway's to send: it is a read, or a write under the sessions capability.
  for (const [, name, capability, access] of byConstant) expect(access === "read" || capability === "WRITING_SUBMISSIONS_CAPABILITY", `${name}: ${capability} ${access}`).toBe(true);
  // The session operations (the preparation of a writing submission and its lookup) are
  // Core's to call, not the web gateway's; the gateway sends the rest of the writes.
  const declared = new Set(entries.filter(([, , capability, access]) => access === "write" && capability !== "WRITING_SUBMISSIONS_CAPABILITY").map(([, name]) => name));
  expect(new Set([...BACKEND_WRITE_OPERATIONS, ...Object.values(GATEWAY_WRITES)])).toEqual(declared);
});

function sources(directory: string): string[] {
  return readdirSync(directory, {withFileTypes: true}).flatMap((entry) => {
    const child = path.join(directory, entry.name);
    if (entry.isDirectory()) return sources(child);
    return /\.(ts|tsx)$/u.test(child) && !/\.(test|spec)\./u.test(child) ? [child] : [];
  });
}

it("sends every plugin operation through a gateway that attaches request ids", () => {
  const root = path.resolve(here, "../../..");
  const senders = sources(root)
    .filter((file) => /\btransport\.request\b/u.test(readFileSync(file, "utf8")))
    .map((file) => path.relative(root, file)).sort();
  expect(senders).toEqual(GATEWAYS);
});

/** Top-level arguments of a call that opens at `open`, with strings kept whole. */
function argumentsOf(text: string, open: number): string[] {
  const parts: string[] = [];
  let depth = 0, current = "", quote = "";
  for (let index = open + 1; index < text.length; index += 1) {
    const character = text[index]!;
    if (quote !== "") {
      if (character === "\\") {current += text.slice(index, index + 2); index += 1; continue;}
      if (character === quote) quote = "";
    } else if (character === '"' || character === "'" || character === "`") quote = character;
    else if ("([{".includes(character)) depth += 1;
    else if (")]}".includes(character)) {if (depth === 0) {parts.push(current.trim()); return parts;} depth -= 1;}
    else if (character === "," && depth === 0) {parts.push(current.trim()); current = ""; continue;}
    current += character;
  }
  throw new Error("unbalanced call");
}

/** The first argument of each `name(...)` or `name<...>(...)`, as written. */
function firstArguments(text: string, name: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(new RegExp(`(?<![\\w.])${name}(?=<|\\()`, "gu"))) {
    let open = match.index! + match[0].length;
    if (text[open] === "<") {
      // Skip the generic argument list: nested `<` and `>` only.
      let depth = 0;
      for (; open < text.length; open += 1) {
        if (text[open] === "<") depth += 1;
        else if (text[open] === ">" && --depth === 0) break;
      }
      open += 1;
    }
    found.push(argumentsOf(text, open)[0] ?? "");
  }
  return found;
}

it("sends only operations the backend declares, each under its declared capability", () => {
  const spec = source("../../../../backend/src/operation-specs.ts");
  const entries = [...spec.matchAll(/\{name:\s*"(\w+)",\s*capability:\s*([\w.]+),\s*access:\s*"\w+"\}/gu)];
  const declared = new Map(entries.map(([, name, capability]) => [name!, capability!]));
  const literal = (argument: string): string | undefined => /^"\w+"$/u.test(argument) ? argument.slice(1, -1) : undefined;

  const gateway = source("./transportWritingGateway.ts");
  const mapping = new Map([...gateway.slice(gateway.indexOf("const RUNTIME_OPERATIONS"))
    .matchAll(/^\s+(\w+): "(\w+)",$/gmu)].map(([, method, operation]) => [method!, operation!]));
  const body = gateway.slice(gateway.indexOf("export function createTransportWritingGateway"));
  const invoked = firstArguments(body, "invoke").map(literal).filter((name): name is string => name !== undefined);
  const previewed = firstArguments(body, "preview").map(literal).filter((name): name is string => name !== undefined);
  expect(invoked.length).toBeGreaterThan(40);
  for (const method of invoked) expect(declared.get(mapping.get(method) ?? method), method).toBe("WRITING_PROJECT_FILES_CAPABILITY");
  for (const operation of previewed) expect(declared.get(operation), operation).toBe("WRITING_IMPORT_PREVIEW_CAPABILITY");
  for (const [method, operation] of mapping) if (invoked.includes(method)) expect(declared.get(operation), method).toBe("WRITING_PROJECT_FILES_CAPABILITY");

  // The gateways with their own request helper name their operations literally.
  const dedicated: readonly (readonly [string, string])[] = [
    ["writingCheckpointGateway.ts", "WRITING_PROJECT_FILES_CAPABILITY"], ["writingNoteAssetGateway.ts", "WRITING_PROJECT_FILES_CAPABILITY"],
  ];
  for (const [file, capability] of dedicated) {
    const named = new Set([...source(file).matchAll(/"([a-z]+_runtime_[a-z_]+)"/gu)].map(([, operation]) => operation!));
    expect(named.size).toBeGreaterThan(0);
    for (const operation of named) expect(declared.get(operation), `${file}: ${operation}`).toBe(capability);
  }
});

it("attaches a request id to the checkpoint save and the note-asset import, and none to their reads", async () => {
  const requests: PluginTransportRequest[] = [];
  const request = vi.fn(async (input: PluginTransportRequest): Promise<unknown> => {
    requests.push(input);
    if (input.operation === GATEWAY_WRITES.checkpoint) {
      const {write} = input.payload as {write: {checkpoint: unknown}};
      return {revision: 1, checkpoint: write.checkpoint};
    }
    if (input.operation === "list_runtime_writing_document_checkpoints") return [];
    if (input.operation === GATEWAY_WRITES.noteAsset) return {assetId: "asset-1", displayName: "image.png", mimeType: "image/png"};
    if (input.operation === "read_runtime_writing_note_asset") return [];
    return {destinationPath: "/downloads/image.png"};
  }) as unknown as PluginTransport["request"];
  const transport: PluginTransport = {packageKey: "a".repeat(64), request, prepareSettlement: vi.fn(), isActive: () => true,
    onClose: () => () => undefined};
  const checkpoint = {...fixture, schemaVersion: 1 as const};
  const checkpoints = createTransportWritingCheckpointGateway(transport);
  await checkpoints.save({expectedRevision: null, checkpoint});
  await checkpoints.list(checkpoint.manuscriptId);
  const assets = createTransportWritingNoteAssetGateway(transport);
  await assets.importAsset({manuscriptId: "project-1", displayName: "image.png", mimeType: "image/png", bytes: [1]});
  await assets.readAsset("project-1", "asset-1");

  const hasId = (value: PluginTransportRequest): boolean => typeof value.requestId === "string" && value.requestId.length > 0 && value.requestId.length <= 128;
  expect(requests.map((value) => [value.operation, hasId(value)])).toEqual([
    [GATEWAY_WRITES.checkpoint, true], ["list_runtime_writing_document_checkpoints", false],
    [GATEWAY_WRITES.noteAsset, true], ["read_runtime_writing_note_asset", false],
  ]);
  const ids = requests.flatMap((value) => (value.requestId === undefined ? [] : [value.requestId]));
  expect(new Set(ids).size).toBe(2);
});
