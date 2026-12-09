import {describe, expect, it} from "vitest";
import type {JsonValue, OperationContext} from "@research-assistant/workbench-backend-sdk/plugin-backend";
import {createWritingGitHandlers} from "./operations-git.ts";
import {createWritingWorkspaceHandlers} from "./operations-workspace.ts";

const MANUSCRIPT_ID = "11111111-1111-4111-8111-111111111111";
const CONVERSATION_ID = "22222222-2222-4222-8222-222222222222";
const REQUEST_ID = "33333333-3333-4333-8333-333333333333";
const SNAPSHOT_ID = "44444444-4444-4444-8444-444444444444";
const SHA1 = "a".repeat(40);
const SHA2 = "b".repeat(40);
const REPO_ROOT = "/tmp/manuscripts/11111111-1111-4111-8111-111111111111/source";

function textCell(value: string) {
  return {kind: "text" as const, value};
}

function intCell(value: bigint) {
  return {kind: "integer" as const, value};
}

function manuscriptRow(status: "active" | "archived" = "active") {
  return [
    textCell(MANUSCRIPT_ID),
    textCell("proj-1"),
    textCell("Test Manuscript"),
    textCell("main.tex"),
    textCell(status),
    textCell("2026-01-01T00:00:00.000Z"),
    textCell("2026-01-01T00:00:00.000Z"),
  ];
}

function makeContext(overrides: {
  payload: JsonValue;
  read?: OperationContext["read"];
  write?: OperationContext["write"];
  callParticipant?: OperationContext["callParticipant"];
}): OperationContext {
  return {
    operation: "test",
    access: "write",
    payload: overrides.payload,
    read: overrides.read ?? (async statement => statement === "project-get" ? [manuscriptRow("active")] : []),
    write: overrides.write ?? (async () => 1n),
    notifyDelete: async () => 0n,
    callParticipant: overrides.callParticipant ?? (async () => null),
  };
}

describe("writing plugin git and worktree backend handlers", () => {
  const gitHandlers = createWritingGitHandlers();
  const workspaceHandlers = createWritingWorkspaceHandlers();

  it("initializes repository, lists versions, branches, diffs, and reads historical files via core.process", async () => {
    const processCalls: {args: readonly string[]}[] = [];
    const callParticipant: OperationContext["callParticipant"] = async (participant, action, payload) => {
      if (participant === "core.workspace-files" && action === "identity") {
        return {canonicalPath: REPO_ROOT, device: "1", inode: "2"};
      }
      if (participant === "core.process" && action === "run") {
        const record = payload as {readonly args: readonly string[]};
        processCalls.push({args: record.args});
        const cmd = record.args.slice(2);
        if (cmd[0] === "rev-parse" && cmd[1] === "--show-toplevel") {
          return {exitCode: 0, timedOut: false, cancelled: false, truncated: false, stdout: "", stdoutBase64: Buffer.from(`${REPO_ROOT}\n`).toString("base64"), stderr: ""};
        }
        if (cmd[0] === "rev-parse" && cmd[1] === "--verify") {
          return {exitCode: 0, timedOut: false, cancelled: false, truncated: false, stdout: "", stdoutBase64: Buffer.from(`${SHA2}\n`).toString("base64"), stderr: ""};
        }
        if (cmd[0] === "symbolic-ref") {
          return {exitCode: 0, timedOut: false, cancelled: false, truncated: false, stdout: "", stdoutBase64: Buffer.from("main\n").toString("base64"), stderr: ""};
        }
        if (cmd[0] === "status") {
          const status = "# branch.head main\0";
          return {exitCode: 0, timedOut: false, cancelled: false, truncated: false, stdout: "", stdoutBase64: Buffer.from(status).toString("base64"), stderr: ""};
        }
        if (cmd[0] === "log") {
          const log = `${SHA2}\x001700000002\x00Second\x00${SHA1}\x001700000001\x00First\x00`;
          return {exitCode: 0, timedOut: false, cancelled: false, truncated: false, stdout: "", stdoutBase64: Buffer.from(log).toString("base64"), stderr: ""};
        }
        if (cmd[0] === "for-each-ref") {
          return {exitCode: 0, timedOut: false, cancelled: false, truncated: false, stdout: "", stdoutBase64: Buffer.from("main\nfeature\n").toString("base64"), stderr: ""};
        }
        if (cmd[0] === "diff") {
          return {exitCode: 0, timedOut: false, cancelled: false, truncated: false, stdout: "", stdoutBase64: Buffer.from("diff --git a/main.tex b/main.tex\n").toString("base64"), stderr: ""};
        }
        if (cmd[0] === "show") {
          return {exitCode: 0, timedOut: false, cancelled: false, truncated: false, stdout: "", stdoutBase64: Buffer.from("\\documentclass{article}\n").toString("base64"), stderr: ""};
        }
      }
      return null;
    };

    const repo = await gitHandlers.initialize_runtime_manuscript_git_repository!(makeContext({payload: {manuscriptId: MANUSCRIPT_ID}, callParticipant}));
    expect(repo).toEqual({schemaVersion: 1, manuscriptId: MANUSCRIPT_ID, root: REPO_ROOT, branch: "main", head: SHA2});

    const history = await gitHandlers.list_runtime_manuscript_git_versions!(makeContext({payload: {manuscriptId: MANUSCRIPT_ID, limit: 10}, callParticipant}));
    expect(history).toEqual({
      schemaVersion: 1,
      manuscriptId: MANUSCRIPT_ID,
      commits: [
        {sha: SHA2, timestampUnixSeconds: 1700000002, subject: "Second"},
        {sha: SHA1, timestampUnixSeconds: 1700000001, subject: "First"},
      ],
    });

    const branches = await gitHandlers.list_runtime_manuscript_git_branches!(makeContext({payload: {manuscriptId: MANUSCRIPT_ID}, callParticipant}));
    expect(branches).toEqual({schemaVersion: 1, manuscriptId: MANUSCRIPT_ID, current: "main", branches: ["main", "feature"]});

    const diff = await gitHandlers.diff_runtime_manuscript_git_versions!(makeContext({payload: {manuscriptId: MANUSCRIPT_ID, fromRevision: SHA1, toRevision: SHA2}, callParticipant}));
    expect(diff).toMatchObject({schemaVersion: 1, manuscriptId: MANUSCRIPT_ID, kind: "text", fromRevision: SHA1, toRevision: SHA2});

    const file = await gitHandlers.read_runtime_manuscript_git_version_file!(makeContext({payload: {manuscriptId: MANUSCRIPT_ID, revision: SHA1, relativePath: "main.tex"}, callParticipant}));
    expect(file).toEqual({schemaVersion: 1, manuscriptId: MANUSCRIPT_ID, revision: SHA1, relativePath: "main.tex", kind: "text", content: "\\documentclass{article}\n", byteSize: 24});
    expect(processCalls.length).toBeGreaterThan(0);
  });

  it("queries latest restore scope and publishes restore proposals via core.agent-sessions", async () => {
    const participantCalls: {participant: string; action: string}[] = [];
    const callParticipant: OperationContext["callParticipant"] = async (participant, action, payload) => {
      participantCalls.push({participant, action});
      if (participant === "core.agent-sessions" && action === "latestPreparedScope") {
        return {conversationId: CONVERSATION_ID, resourceId: MANUSCRIPT_ID, requestId: REQUEST_ID, contextSnapshotId: SNAPSHOT_ID};
      }
      if (participant === "core.agent-sessions" && action === "publishWorkspaceRevision") {
        return {proposalId: "55555555-5555-4555-8555-555555555555", changeCount: 1};
      }
      if (participant === "core.workspace-files" && action === "identity") {
        return {canonicalPath: REPO_ROOT, device: "1", inode: "2"};
      }
      if (participant === "core.process" && action === "run") {
        const cmd = (payload as {readonly args: readonly string[]}).args.slice(2);
        if (cmd[0] === "rev-parse" && cmd[1] === "--show-toplevel") {
          return {exitCode: 0, timedOut: false, cancelled: false, truncated: false, stdout: "", stdoutBase64: Buffer.from(`${REPO_ROOT}\n`).toString("base64"), stderr: ""};
        }
        if (cmd[0] === "rev-parse" && cmd[1] === "--verify") {
          return {exitCode: 0, timedOut: false, cancelled: false, truncated: false, stdout: "", stdoutBase64: Buffer.from(`${SHA1}\n`).toString("base64"), stderr: ""};
        }
        if (cmd[0] === "symbolic-ref") {
          return {exitCode: 0, timedOut: false, cancelled: false, truncated: false, stdout: "", stdoutBase64: Buffer.from("main\n").toString("base64"), stderr: ""};
        }
        if (cmd[0] === "status") {
          return {exitCode: 0, timedOut: false, cancelled: false, truncated: false, stdout: "", stdoutBase64: Buffer.from("# branch.head main\0").toString("base64"), stderr: ""};
        }
        if (cmd[0] === "ls-tree") {
          return {exitCode: 0, timedOut: false, cancelled: false, truncated: false, stdout: "", stdoutBase64: Buffer.from(`100644 blob ${SHA1}\tmain.tex\0`).toString("base64"), stderr: ""};
        }
        if (cmd[0] === "show") {
          return {exitCode: 0, timedOut: false, cancelled: false, truncated: false, stdout: "", stdoutBase64: Buffer.from("restored\n").toString("base64"), stderr: ""};
        }
      }
      return null;
    };

    const scope = await gitHandlers.latest_runtime_manuscript_git_restore_scope!(makeContext({
      payload: {conversationId: CONVERSATION_ID, manuscriptId: MANUSCRIPT_ID},
      callParticipant,
    }));
    expect(scope).toEqual({
      schemaVersion: 1,
      conversationId: CONVERSATION_ID,
      manuscriptId: MANUSCRIPT_ID,
      requestId: REQUEST_ID,
      contextSnapshotId: SNAPSHOT_ID,
    });

    const proposal = await gitHandlers.restore_runtime_manuscript_git_version!(makeContext({
      payload: {conversationId: CONVERSATION_ID, requestId: REQUEST_ID, manuscriptId: MANUSCRIPT_ID, contextSnapshotId: SNAPSHOT_ID, revision: SHA1},
      callParticipant,
    }));
    expect(proposal).toEqual({
      schemaVersion: 1,
      manuscriptId: MANUSCRIPT_ID,
      revision: SHA1,
      proposalId: "55555555-5555-4555-8555-555555555555",
      changeCount: 1,
    });
    expect(participantCalls).toContainEqual({participant: "core.agent-sessions", action: "publishWorkspaceRevision"});
  });

  it("refuses deleting a manuscript that still has git workspace records", async () => {
    await expect(
      workspaceHandlers.delete_runtime_manuscript!(makeContext({
        payload: {manuscriptId: MANUSCRIPT_ID},
        read: async statement => {
          if (statement === "project-get") return [manuscriptRow("archived")];
          if (statement === "project-active-compile") return [[intCell(0n)]];
          if (statement === "git-workspace-count") return [[intCell(1n)]];
          return [];
        },
      })),
    ).rejects.toMatchObject({code: "storage_error", message: "稿件仍有 Git 工作区，不能删除；未清除任何文件。"});
  });
});
