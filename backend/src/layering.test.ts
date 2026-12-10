import {createHash} from "node:crypto";
import {describe, expect, it} from "vitest";
import {materializeWorkspaceInstructions, workspaceFs, LayerError, type WorkspaceFs} from "./preparation-instructions.ts";

const MANUSCRIPT = "44444444-4444-4444-8444-444444444444";
const sha = (text: string) => createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");
const ROOT = {canonicalPath: "/workspace", device: "1", inode: "2"};
const TRUST = {granted: true, canonicalPath: ROOT.canonicalPath, device: ROOT.device, inode: ROOT.inode};
const USER_LAYER = {origin: {tier: "user", source_id: "agent/config.toml", revision: "u1"}, instructions: {max_bytes: 4096n, fallback_filenames: null}};
const HOST = {userLayer: USER_LAYER};

/** A workspace whose files the test writes; reads and identities run over them. */
function workspace(files: Record<string, string>): {handle: WorkspaceFs; files: {[path: string]: string}} {
  const store: {[path: string]: string} = {...files};
  const out: WorkspaceFs = {
    async identity(relativePath) {
      const root = relativePath === "" ? "" : `/${relativePath}`;
      void root;
      return ROOT;
    },
    async readText(relativePath) {
      const content = store[relativePath];
      return content === undefined ? null : {content, sha256: sha(content), byteSize: Buffer.byteLength(content, "utf8")};
    },
    async list(relativePath) {
      const prefix = relativePath === "" ? "" : `${relativePath}/`;
      const entries = new Map<string, "file" | "directory">();
      for (const path of Object.keys(store)) {
        if (!path.startsWith(prefix)) continue;
        const rest = path.slice(prefix.length);
        const parts = rest.split("/");
        const head = parts[0]!;
        entries.set(head, parts.length > 1 ? "directory" : "file");
      }
      return [...entries].map(([relativePath, kind]) => ({relativePath, kind}));
    },
  };
  return {handle: out, files: store};
}
const run = (fs: WorkspaceFs, sources: {resourceId: string}[], host: unknown = HOST) =>
  materializeWorkspaceInstructions(fs, ROOT, TRUST, host as never, sources, "Review the draft", [null, null], MANUSCRIPT);
const source = (path: string) => ({resourceId: path});

describe("the workspace instruction layering", () => {
  it("assembles the root and directory documents within the user layer's budget", async () => {
    const {handle} = workspace({
      "AGENTS.md": "Root instructions.",
      "chapter/AGENTS.md": "Chapter instructions.",
      "chapter/main.tex": "\\documentclass{article}",
    });
    const parts = await run(handle, [source("main.tex"), source("chapter/main.tex")]);
    const texts = parts.instructions.map(fragment => fragment.text);
    expect(texts).toContain("Root instructions.");
    expect(texts).toContain("Chapter instructions.");
    // The snapshots name one chain per scope directory.
    // One chain per scope directory: the root and the chapter directory (the sources name two files in two scopes).
    expect(parts.instructionConfigs.length).toBe(2);
    const config = parts.instructionConfigs.at(-1) as {layers: {instructions: {max_bytes: bigint}}[]};
    expect(config.layers.at(-1)!.instructions.max_bytes).toBe(4096n);
  });

  it("a workspace layer may not carry profiles, and the document files filter to the sources", async () => {
    const {handle} = workspace({"chapter/.research-assistant/agent.toml": "schema_version = 1\n[profiles.paper]\nmodel = \"x\"\n"});
    await expect(run(handle, [source("chapter/main.tex")])).rejects.toMatchObject({cause_: "workspace_instructions_scope_invalid"});
    const parts = await run(workspace({"AGENTS.md": "Root instructions."}).handle, [source("main.tex")], HOST);
    expect(parts.instructions.map(fragment => fragment.text)).toEqual(["Root instructions."]);
  });

  it("an override on an untrusted workspace is unauthorized; a granted mismatch too", async () => {
    const {handle} = workspace({"AGENTS.md": "Root instructions."});
    const override = {origin: {tier: "session", source_id: "submission:session", revision: "r"}, instructions: {max_bytes: 512n, fallback_filenames: null as readonly string[] | null}};
    await expect(materializeWorkspaceInstructions(handle, ROOT, {granted: false, canonicalPath: ROOT.canonicalPath, device: ROOT.device, inode: ROOT.inode}, HOST as never, [source("main.tex")], "Review the draft", [override as never, null], MANUSCRIPT))
      .rejects.toMatchObject({cause_: "workspace_instructions_unauthorized"});
    await expect(materializeWorkspaceInstructions(workspaceFs({async callParticipant() {return null as never;}}, MANUSCRIPT), ROOT, TRUST, HOST, [], "Review the draft", [null, null], MANUSCRIPT))
      .rejects.toBeInstanceOf(LayerError);
  });
});
