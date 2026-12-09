import {randomUUID} from "node:crypto";
import {git as agentGit, workspace as agentWorkspace} from "@research-assistant/agent-core";
import {
  BackendFailure,
  type JsonValue,
  type OperationContext,
  type OperationHandler,
} from "@research-assistant/workbench-backend-sdk/plugin-backend";
import {
  decodeManuscript,
  requireObject,
  requireOptionalString,
  requireString,
  rowText,
  textParam,
} from "./rows.ts";

type JsonObject = {readonly [key: string]: JsonValue};

const MANUSCRIPT_ROOT = "manuscripts";
const NIL_UUID = "00000000-0000-0000-0000-000000000000";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const HOOKS_NULL = process.platform === "win32" ? "core.hooksPath=NUL" : "core.hooksPath=/dev/null";
const MAX_DIFF_BYTES = 16 * 1024 * 1024;
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_SNAPSHOT_FILES = 10_000;
const MAX_SNAPSHOT_BYTES = 512 * 1024 * 1024;
const trim = (value: string): string => value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, "");

function isObject(value: JsonValue | undefined): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function worktreeScopeFor(manuscriptId: string): string {
  return `git-${manuscriptId}`;
}

function validateUuid(value: string, message: string): string {
  const id = value.trim();
  if (!UUID_RE.test(id) || id === NIL_UUID) {
    throw new BackendFailure("invalid_input", message);
  }
  return id;
}

function validateRevision(value: string): string {
  if (trim(value) === "" || Buffer.byteLength(value, "utf8") > 256 || value.startsWith("-") || /\p{Cc}/u.test(value)) {
    throw new BackendFailure("invalid_input", "Git 版本标识无效。");
  }
  return value;
}

async function requireManuscriptExists(context: OperationContext, manuscriptId: string, requireActive: boolean): Promise<void> {
  validateUuid(manuscriptId, "稿件标识无效。");
  const rows = await context.read("project-get", [textParam(manuscriptId)]);
  const row = rows[0];
  if (row === undefined) {
    throw new BackendFailure("manuscript_not_found", "找不到对应稿件。");
  }
  if (requireActive) {
    const manuscript = decodeManuscript(row, manuscriptId);
    if (manuscript.status !== "active") {
      throw new BackendFailure("manuscript_not_found", "归档稿件不支持此 Git 操作。");
    }
  }
}

interface GitExecResult {
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly cancelled: boolean;
  readonly truncated: boolean;
  readonly stdout: Buffer;
  readonly stderr: string;
  readonly resolvedPathVars: Readonly<Record<string, string>>;
}

async function execGit(
  context: OperationContext,
  manuscriptId: string,
  args: readonly string[],
  options?: {
    readonly pathVars?: Readonly<Record<string, JsonValue>>;
    readonly returnPathVars?: boolean;
    readonly maxOutputBytes?: number;
  },
): Promise<GitExecResult> {
  let raw: JsonValue;
  try {
    raw = await context.callParticipant("core.process", "run", {
      program: "git",
      adoptedRoot: MANUSCRIPT_ROOT,
      scope: manuscriptId,
      cwdRelative: "source",
      mustExistCwd: true,
      offline: true,
      binaryStdout: true,
      timeoutMs: 10_000,
      maxOutputBytes: options?.maxOutputBytes ?? MAX_DIFF_BYTES,
      args: ["-c", HOOKS_NULL, ...args],
      ...(options?.pathVars === undefined ? {} : {pathVars: options.pathVars}),
      ...(options?.returnPathVars === true ? {returnPathVars: true} : {}),
    });
  } catch (cause) {
    if (cause instanceof BackendFailure && cause.code === "not_found") {
      throw new BackendFailure("not_a_git_repository", "稿件源码目录不存在或不是 Git 仓库。");
    }
    throw new BackendFailure("git_unavailable", "Git 工具不可用。");
  }
  if (!isObject(raw)) {
    throw new BackendFailure("git_unavailable", "Git 进程返回结果无效。");
  }
  const stdoutBase64 = typeof raw.stdoutBase64 === "string" ? raw.stdoutBase64 : "";
  const stderr = typeof raw.stderr === "string" ? raw.stderr : "";
  const exitCode = typeof raw.exitCode === "number" ? raw.exitCode : null;
  const timedOut = raw.timedOut === true;
  const cancelled = raw.cancelled === true;
  const truncated = raw.truncated === true;
  const resolvedPathVars: Record<string, string> = {};
  if (isObject(raw.resolvedPathVars)) {
    for (const [key, val] of Object.entries(raw.resolvedPathVars)) {
      if (typeof val === "string") resolvedPathVars[key] = val;
    }
  }
  return {
    exitCode,
    timedOut,
    cancelled,
    truncated,
    stdout: Buffer.from(stdoutBase64, "base64"),
    stderr,
    resolvedPathVars,
  };
}

function decodeUtf8Strict(bytes: Buffer): string {
  try {
    return new TextDecoder("utf-8", {fatal: true, ignoreBOM: true}).decode(bytes);
  } catch {
    throw new BackendFailure("git_unavailable", "Git 输出不是有效的 UTF-8 文本。");
  }
}

async function gitBytes(
  context: OperationContext,
  manuscriptId: string,
  args: readonly string[],
  options?: {
    readonly pathVars?: Readonly<Record<string, JsonValue>>;
    readonly returnPathVars?: boolean;
    readonly maxOutputBytes?: number;
    readonly errorCode?: string;
    readonly errorMessage?: string;
  },
): Promise<{readonly stdout: Buffer; readonly resolvedPathVars: Readonly<Record<string, string>>}> {
  const result = await execGit(context, manuscriptId, args, options);
  if (result.timedOut || result.cancelled) {
    throw new BackendFailure("git_unavailable", "Git 操作已超时或被取消。");
  }
  if (result.exitCode !== 0) {
    throw new BackendFailure(
      options?.errorCode ?? "not_a_git_repository",
      options?.errorMessage ?? (trim(result.stderr) || "Git 命令执行失败。"),
    );
  }
  return {stdout: result.stdout, resolvedPathVars: result.resolvedPathVars};
}

async function gitText(
  context: OperationContext,
  manuscriptId: string,
  args: readonly string[],
  options?: {
    readonly pathVars?: Readonly<Record<string, JsonValue>>;
    readonly returnPathVars?: boolean;
    readonly errorCode?: string;
    readonly errorMessage?: string;
  },
): Promise<{readonly text: string; readonly resolvedPathVars: Readonly<Record<string, string>>}> {
  const res = await gitBytes(context, manuscriptId, args, options);
  return {text: trim(decodeUtf8Strict(res.stdout)), resolvedPathVars: res.resolvedPathVars};
}

interface InspectedRepo {
  readonly root: string;
  readonly head: string | null;
  readonly branch: string | null;
}

async function sourceCanonicalRoot(context: OperationContext, manuscriptId: string): Promise<string> {
  try {
    const id = await context.callParticipant("core.workspace-files", "identity", {
      adoptedRoot: MANUSCRIPT_ROOT,
      scope: manuscriptId,
      relativePath: "source",
    });
    if (!isObject(id) || typeof id.canonicalPath !== "string") {
      throw new BackendFailure("not_a_git_repository", "无法读取稿件目录身份。");
    }
    return id.canonicalPath;
  } catch (cause) {
    if (cause instanceof BackendFailure && cause.code === "not_a_git_repository") throw cause;
    throw new BackendFailure("not_a_git_repository", "稿件目录不存在或不可访问。");
  }
}

async function inspectRepository(context: OperationContext, manuscriptId: string, requireExactRoot = true): Promise<InspectedRepo> {
  const expectedRoot = await sourceCanonicalRoot(context, manuscriptId);
  const top = await gitText(context, manuscriptId, ["rev-parse", "--show-toplevel"], {
    errorCode: "not_a_git_repository",
    errorMessage: "当前稿件尚未初始化 Git 仓库。",
  });
  const root = top.text;
  if (requireExactRoot && root !== expectedRoot) {
    throw new BackendFailure("not_a_git_repository", "当前稿件目录不是独立的 Git 仓库根目录。");
  }
  let head: string | null = null;
  const headRes = await execGit(context, manuscriptId, ["rev-parse", "--verify", "HEAD"]);
  if (headRes.exitCode === 0 && !headRes.timedOut && !headRes.cancelled) {
    try {
      head = new agentGit.GitSha(trim(decodeUtf8Strict(headRes.stdout))).asStr();
    } catch {
      head = null;
    }
  }
  let branch: string | null = null;
  const branchRes = await execGit(context, manuscriptId, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  if (branchRes.exitCode === 0 && !branchRes.timedOut && !branchRes.cancelled) {
    const rawBranch = trim(decodeUtf8Strict(branchRes.stdout));
    branch = rawBranch === "" ? null : rawBranch;
  }
  const statusRes = await gitBytes(context, manuscriptId, ["status", "--porcelain=v2", "-z", "--branch"], {
    errorCode: "not_a_git_repository",
    errorMessage: "无法读取 Git 仓库状态。",
  });
  try {
    agentGit.parseStatusPorcelainV2(statusRes.stdout);
  } catch {
    throw new BackendFailure("git_unavailable", "Git 状态输出解析失败。");
  }
  return {root, head, branch};
}

async function listBranchesFor(context: OperationContext, manuscriptId: string, current: string | null): Promise<JsonValue> {
  const out = await gitText(context, manuscriptId, ["for-each-ref", "--format=%(refname:short)", "refs/heads/"], {
    errorCode: "not_a_git_repository",
    errorMessage: "无法读取 Git 分支列表。",
  });
  const branches: string[] = [];
  for (const rawLine of out.text.split(/\r?\n/u)) {
    const name = trim(rawLine);
    if (name === "") continue;
    try {
      agentGit.validateBranchName(name);
    } catch {
      throw new BackendFailure("invalid_input", "Git 分支名称无效。");
    }
    branches.push(name);
    if (branches.length > 1000) {
      throw new BackendFailure("git_unavailable", "Git 分支数量超过上限。");
    }
  }
  return {
    schemaVersion: 1,
    manuscriptId,
    ...(current === null ? {} : {current}),
    branches,
  };
}

async function listGitWorktreesRaw(context: OperationContext, manuscriptId: string) {
  const out = await gitText(context, manuscriptId, ["worktree", "list", "--porcelain"], {
    errorCode: "not_a_git_repository",
    errorMessage: "无法读取 Git 工作区列表。",
  });
  try {
    return agentGit.parseWorktreePorcelain(out.text);
  } catch {
    throw new BackendFailure("git_unavailable", "Git 工作区输出解析失败。");
  }
}

interface WorktreeStatusView {
  readonly dirty: boolean;
  readonly stagedCount: number;
  readonly unstagedCount: number;
  readonly untrackedCount: number;
}

async function worktreeStatusFor(
  context: OperationContext,
  manuscriptId: string,
  worktreePath: string,
): Promise<WorktreeStatusView | null> {
  const res = await execGit(context, manuscriptId, ["-C", worktreePath, "status", "--porcelain=v2", "-z", "--branch"]);
  if (res.exitCode !== 0 || res.timedOut || res.cancelled) return null;
  try {
    const [, entries] = agentGit.parseStatusPorcelainV2(res.stdout);
    return {
      dirty: entries.length !== 0,
      stagedCount: entries.filter(entry => entry.staged).length,
      unstagedCount: entries.filter(entry => entry.unstaged).length,
      untrackedCount: entries.filter(entry => entry.kind === "untracked").length,
    };
  } catch {
    return null;
  }
}

function encodeWorktreeView(
  row: {
    readonly id: string;
    readonly manuscriptId: string;
    readonly repositoryRoot: string;
    readonly worktreePath: string;
    readonly revision: string;
    readonly state: "active" | "released" | "recovery_required";
  },
  git: {
    readonly path: string;
    readonly head: {asStr(): string} | null;
    readonly branch: string | null;
    readonly bare: boolean;
    readonly locked: boolean;
    readonly prunable: boolean;
  } | null,
  status: WorktreeStatusView | null,
): JsonValue {
  const out: Record<string, JsonValue> = {
    schemaVersion: 1,
    id: row.id,
    manuscriptId: row.manuscriptId,
    repositoryRoot: row.repositoryRoot,
    worktreePath: row.worktreePath,
    revision: row.revision,
    state: row.state,
  };
  if (git !== null) {
    const gitView: Record<string, JsonValue> = {
      path: git.path,
      bare: git.bare,
      locked: git.locked,
      prunable: git.prunable,
    };
    if (git.head !== null) gitView.head = git.head.asStr();
    if (git.branch !== null) gitView.branch = git.branch;
    out.git = gitView;
  }
  if (status !== null) {
    out.status = {
      dirty: status.dirty,
      stagedCount: status.stagedCount,
      unstagedCount: status.unstagedCount,
      untrackedCount: status.untrackedCount,
    };
  }
  return out;
}

function decodeWorktreeRow(row: Parameters<typeof rowText>[0]) {
  const state = rowText(row, 5, "git-workspace");
  if (state !== "active" && state !== "released" && state !== "recovery_required") {
    throw new BackendFailure("storage_error", "Git 工作区状态无效。");
  }
  return {
    id: rowText(row, 0, "git-workspace"),
    manuscriptId: rowText(row, 1, "git-workspace"),
    repositoryRoot: rowText(row, 2, "git-workspace"),
    worktreePath: rowText(row, 3, "git-workspace"),
    revision: rowText(row, 4, "git-workspace"),
    state,
  } as const;
}

export function createWritingGitHandlers(): Readonly<Record<string, OperationHandler>> {
  return {
    async initialize_runtime_manuscript_git_repository(context) {
      const record = requireObject(context.payload, "Git 初始化请求无效。");
      const manuscriptId = requireString(record, "manuscriptId", "稿件标识无效。").trim();
      await requireManuscriptExists(context, manuscriptId, true);
      let repo: InspectedRepo;
      try {
        repo = await inspectRepository(context, manuscriptId, true);
      } catch {
        await gitBytes(context, manuscriptId, ["init", "--initial-branch=main"], {
          errorCode: "git_unavailable",
          errorMessage: "初始化 Git 仓库失败。",
        });
        repo = await inspectRepository(context, manuscriptId, true);
      }
      return {
        schemaVersion: 1,
        manuscriptId,
        root: repo.root,
        ...(repo.branch === null ? {} : {branch: repo.branch}),
        ...(repo.head === null ? {} : {head: repo.head}),
      };
    },

    async create_runtime_manuscript_git_version(context) {
      const record = requireObject(context.payload, "创建 Git 版本请求无效。");
      const manuscriptId = requireString(record, "manuscriptId", "稿件标识无效。").trim();
      const rawMessage = requireString(record, "message", "版本说明无效。");
      const message = trim(rawMessage);
      if (message === "" || Buffer.byteLength(rawMessage, "utf8") > 4096 || rawMessage.includes("\0")) {
        throw new BackendFailure("invalid_input", "版本说明无效。");
      }
      await requireManuscriptExists(context, manuscriptId, true);
      await inspectRepository(context, manuscriptId, true);
      const statusRes = await gitBytes(context, manuscriptId, ["status", "--porcelain=v2", "-z", "--branch"], {
        errorCode: "git_unavailable",
        errorMessage: "无法读取 Git 仓库状态。",
      });
      let branch: string | null;
      let entries: ReturnType<typeof agentGit.parseStatusPorcelainV2>[1];
      try {
        [branch, entries] = agentGit.parseStatusPorcelainV2(statusRes.stdout);
      } catch {
        throw new BackendFailure("git_unavailable", "Git 状态输出解析失败。");
      }
      if (branch === null || entries.some(entry => entry.unstaged) || entries.length === 0) {
        throw new BackendFailure("dirty_working_tree", "请先暂存所有修改后再创建版本，且不能存在未暂存变更。");
      }
      await gitBytes(context, manuscriptId, ["commit", "--no-verify", "--message", message], {
        errorCode: "git_unavailable",
        errorMessage: "Git 提交失败。",
      });
      const logRes = await gitBytes(context, manuscriptId, ["log", "--no-decorate", "--format=%H%x00%ct%x00%s%x00", "-n", "1"], {
        errorCode: "git_unavailable",
        errorMessage: "提交后无法读取最新提交记录。",
      });
      const commits = agentGit.parseLogRecords(logRes.stdout);
      const latest = commits[0];
      if (latest === undefined) {
        throw new BackendFailure("git_unavailable", "提交未生成有效 HEAD。");
      }
      return {
        schemaVersion: 1,
        manuscriptId,
        commit: {
          sha: latest.sha.asStr(),
          timestampUnixSeconds: Number(latest.timestamp_unix_seconds),
          subject: latest.subject,
        },
      };
    },

    async list_runtime_manuscript_git_versions(context) {
      const record = requireObject(context.payload, "读取 Git 版本历史请求无效。");
      const manuscriptId = requireString(record, "manuscriptId", "稿件标识无效。").trim();
      const rawLimit = record.limit;
      const limit = rawLimit === undefined || rawLimit === null ? 50 : rawLimit;
      if (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
        throw new BackendFailure("invalid_input", "版本列表数量上限必须在 1 到 100 之间。");
      }
      await requireManuscriptExists(context, manuscriptId, true);
      await inspectRepository(context, manuscriptId, true);
      const logRes = await gitBytes(context, manuscriptId, ["log", "--no-decorate", "--format=%H%x00%ct%x00%s%x00", "-n", String(limit)], {
        errorCode: "not_a_git_repository",
        errorMessage: "无法读取 Git 提交历史。",
      });
      let commits;
      try {
        commits = agentGit.parseLogRecords(logRes.stdout);
      } catch {
        throw new BackendFailure("git_unavailable", "Git 提交历史解析失败。");
      }
      return {
        schemaVersion: 1,
        manuscriptId,
        commits: commits.map(commit => ({
          sha: commit.sha.asStr(),
          timestampUnixSeconds: Number(commit.timestamp_unix_seconds),
          subject: commit.subject,
        })),
      };
    },

    async list_runtime_manuscript_git_branches(context) {
      const record = requireObject(context.payload, "读取 Git 分支请求无效。");
      const manuscriptId = requireString(record, "manuscriptId", "稿件标识无效。").trim();
      await requireManuscriptExists(context, manuscriptId, true);
      const repo = await inspectRepository(context, manuscriptId, true);
      return listBranchesFor(context, manuscriptId, repo.branch);
    },

    async create_runtime_manuscript_git_branch(context) {
      const record = requireObject(context.payload, "创建 Git 分支请求无效。");
      const manuscriptId = requireString(record, "manuscriptId", "稿件标识无效。").trim();
      const branch = requireString(record, "branch", "分支名称无效。");
      if (trim(branch) === "") throw new BackendFailure("invalid_input", "分支名称不能为空。");
      try {
        agentGit.validateBranchName(branch);
      } catch {
        throw new BackendFailure("invalid_input", "分支名称格式无效。");
      }
      await requireManuscriptExists(context, manuscriptId, true);
      const repo = await inspectRepository(context, manuscriptId, true);
      await gitBytes(context, manuscriptId, ["branch", "--", branch, "HEAD"], {
        errorCode: "not_a_git_repository",
        errorMessage: "创建 Git 分支失败。",
      });
      return listBranchesFor(context, manuscriptId, repo.branch);
    },

    async delete_runtime_manuscript_git_branch(context) {
      const record = requireObject(context.payload, "删除 Git 分支请求无效。");
      const manuscriptId = requireString(record, "manuscriptId", "稿件标识无效。").trim();
      const branch = requireString(record, "branch", "分支名称无效。");
      if (trim(branch) === "") throw new BackendFailure("invalid_input", "分支名称不能为空。");
      try {
        agentGit.validateBranchName(branch);
      } catch {
        throw new BackendFailure("invalid_input", "分支名称格式无效。");
      }
      await requireManuscriptExists(context, manuscriptId, true);
      const repo = await inspectRepository(context, manuscriptId, true);
      if (repo.branch === branch) {
        throw new BackendFailure("dirty_working_tree", "不能删除当前检出的分支。");
      }
      await gitBytes(context, manuscriptId, ["branch", "-d", "--", branch], {
        errorCode: "not_a_git_repository",
        errorMessage: "删除 Git 分支失败。",
      });
      return listBranchesFor(context, manuscriptId, repo.branch);
    },

    async diff_runtime_manuscript_git_versions(context) {
      const record = requireObject(context.payload, "比较 Git 版本请求无效。");
      const manuscriptId = requireString(record, "manuscriptId", "稿件标识无效。").trim();
      const fromRevision = validateRevision(requireString(record, "fromRevision", "起始版本无效。"));
      const toRevision = validateRevision(requireString(record, "toRevision", "目标版本无效。"));
      await requireManuscriptExists(context, manuscriptId, true);
      await inspectRepository(context, manuscriptId, true);
      const diffRes = await execGit(context, manuscriptId, ["diff", "--no-ext-diff", "--no-color", "--binary", fromRevision, toRevision, "--"], {
        maxOutputBytes: MAX_DIFF_BYTES,
      });
      if (diffRes.timedOut || diffRes.cancelled) throw new BackendFailure("git_unavailable", "Git 比较超时或被取消。");
      if (diffRes.truncated || diffRes.stdout.byteLength > MAX_DIFF_BYTES) {
        throw new BackendFailure("dirty_working_tree", "版本差异超过 16 MiB 上限。");
      }
      if (diffRes.exitCode !== 0) {
        throw new BackendFailure("not_a_git_repository", trim(diffRes.stderr) || "无法计算版本差异。");
      }
      let kind: "text" | "binary" = "text";
      let content: string | undefined;
      try {
        content = new TextDecoder("utf-8", {fatal: true, ignoreBOM: true}).decode(diffRes.stdout);
      } catch {
        kind = "binary";
      }
      return {
        schemaVersion: 1,
        manuscriptId,
        fromRevision,
        toRevision,
        kind,
        ...(content === undefined ? {} : {content}),
        byteSize: diffRes.stdout.byteLength,
      };
    },

    async read_runtime_manuscript_git_version_file(context) {
      const record = requireObject(context.payload, "读取历史版本文件请求无效。");
      const manuscriptId = requireString(record, "manuscriptId", "稿件标识无效。").trim();
      const revision = requireString(record, "revision", "版本号无效。");
      const relativePath = requireString(record, "relativePath", "文件路径无效。");
      let sha: string;
      try {
        sha = new agentGit.GitSha(revision).asStr();
      } catch {
        throw new BackendFailure("invalid_input", "版本号必须是完整的 Git SHA。");
      }
      if (Buffer.byteLength(relativePath, "utf8") > 4096) {
        throw new BackendFailure("invalid_input", "文件路径过长。");
      }
      try {
        agentWorkspace.validatePath(relativePath);
      } catch {
        throw new BackendFailure("invalid_input", "文件路径无效。");
      }
      await requireManuscriptExists(context, manuscriptId, false);
      await inspectRepository(context, manuscriptId, false);
      const showRes = await execGit(context, manuscriptId, ["show", "--no-ext-diff", `${sha}:${relativePath}`], {
        maxOutputBytes: MAX_FILE_BYTES + 1,
      });
      if (showRes.timedOut || showRes.cancelled) throw new BackendFailure("git_unavailable", "读取历史文件超时或被取消。");
      if (showRes.exitCode !== 0) throw new BackendFailure("file_not_found", "该版本不存在指定文件。");
      if (showRes.truncated || showRes.stdout.byteLength > MAX_FILE_BYTES) {
        throw new BackendFailure("git_unavailable", "历史文件超过 8 MiB 读取上限。");
      }
      let kind: "text" | "binary" = "text";
      let content: string | undefined;
      try {
        content = new TextDecoder("utf-8", {fatal: true, ignoreBOM: true}).decode(showRes.stdout);
      } catch {
        kind = "binary";
      }
      return {
        schemaVersion: 1,
        manuscriptId,
        revision,
        relativePath,
        kind,
        ...(content === undefined ? {} : {content}),
        byteSize: showRes.stdout.byteLength,
      };
    },

    async latest_runtime_manuscript_git_restore_scope(context) {
      const record = requireObject(context.payload, "查询恢复范围请求无效。");
      const conversationId = validateUuid(requireString(record, "conversationId", "会话标识无效。"), "会话标识无效。");
      const manuscriptId = validateUuid(requireString(record, "manuscriptId", "稿件标识无效。"), "稿件标识无效。");
      let raw: JsonValue;
      try {
        raw = await context.callParticipant("core.agent-sessions", "latestPreparedScope", {
          conversationId,
          resourceId: manuscriptId,
        });
      } catch {
        throw new BackendFailure("git_unavailable", "无法读取可恢复的 Agent 工作区范围。");
      }
      if (raw === null) return null;
      if (!isObject(raw) || typeof raw.requestId !== "string" || typeof raw.contextSnapshotId !== "string") {
        throw new BackendFailure("git_unavailable", "恢复范围响应格式无效。");
      }
      return {
        schemaVersion: 1,
        conversationId,
        manuscriptId,
        requestId: raw.requestId,
        contextSnapshotId: raw.contextSnapshotId,
      };
    },

    async restore_runtime_manuscript_git_version(context) {
      const record = requireObject(context.payload, "恢复 Git 版本请求无效。");
      const conversationId = validateUuid(requireString(record, "conversationId", "会话标识无效。"), "会话标识无效。");
      const requestId = validateUuid(requireString(record, "requestId", "提交标识无效。"), "提交标识无效。");
      const manuscriptId = validateUuid(requireString(record, "manuscriptId", "稿件标识无效。"), "稿件标识无效。");
      const contextSnapshotId = validateUuid(requireString(record, "contextSnapshotId", "上下文快照标识无效。"), "上下文快照标识无效。");
      const revision = requireString(record, "revision", "目标版本无效。");
      if (trim(revision) === "") throw new BackendFailure("invalid_input", "目标版本无效。");
      let sha: string;
      try {
        sha = new agentGit.GitSha(revision).asStr();
      } catch {
        throw new BackendFailure("invalid_input", "目标版本必须是完整的 Git SHA。");
      }
      await requireManuscriptExists(context, manuscriptId, true);
      await inspectRepository(context, manuscriptId, true);
      const treeRes = await gitBytes(context, manuscriptId, ["ls-tree", "-r", "-z", "--full-tree", sha], {
        errorCode: "not_a_git_repository",
        errorMessage: "无法读取目标版本文件树。",
      });
      const files: {readonly path: string; readonly bytesBase64: string; readonly executable: boolean}[] = [];
      let totalBytes = 0;
      let offset = 0;
      const buf = treeRes.stdout;
      while (offset < buf.length) {
        const zero = buf.indexOf(0, offset);
        const end = zero < 0 ? buf.length : zero;
        const entry = buf.subarray(offset, end);
        offset = end + 1;
        if (entry.length === 0) continue;
        const tab = entry.indexOf(0x09);
        if (tab < 0) throw new BackendFailure("git_unavailable", "Git 文件树格式无效。");
        const header = decodeUtf8Strict(entry.subarray(0, tab));
        const mode = header.split(/\p{White_Space}+/u)[0] ?? "";
        const filePath = decodeUtf8Strict(entry.subarray(tab + 1));
        try {
          agentWorkspace.validatePath(filePath);
        } catch {
          throw new BackendFailure("dirty_working_tree", "目标版本包含无效路径。");
        }
        if (files.length >= MAX_SNAPSHOT_FILES) {
          throw new BackendFailure("dirty_working_tree", "目标版本文件数超过上限。");
        }
        const blobRes = await execGit(context, manuscriptId, ["show", "--no-ext-diff", `${sha}:${filePath}`], {
          maxOutputBytes: MAX_FILE_BYTES + 1,
        });
        if (blobRes.exitCode !== 0 || blobRes.timedOut || blobRes.cancelled || blobRes.truncated || blobRes.stdout.byteLength > MAX_FILE_BYTES) {
          throw new BackendFailure("git_unavailable", "读取目标版本文件内容失败。");
        }
        totalBytes += blobRes.stdout.byteLength;
        if (totalBytes > MAX_SNAPSHOT_BYTES) {
          throw new BackendFailure("dirty_working_tree", "目标版本总大小超过上限。");
        }
        files.push({
          path: filePath,
          bytesBase64: blobRes.stdout.toString("base64"),
          executable: mode === "100755",
        });
      }
      let published: JsonValue;
      try {
        published = await context.callParticipant("core.agent-sessions", "publishWorkspaceRevision", {
          conversationId,
          requestId,
          resourceId: manuscriptId,
          contextSnapshotId,
          files,
        });
      } catch (cause) {
        if (cause instanceof BackendFailure && cause.code === "invalid_input") {
          throw new BackendFailure("invalid_input", cause.message);
        }
        throw new BackendFailure("git_unavailable", "无法生成版本恢复提案。");
      }
      if (!isObject(published) || typeof published.proposalId !== "string" || typeof published.changeCount !== "number") {
        throw new BackendFailure("git_unavailable", "版本恢复提案返回格式无效。");
      }
      return {
        schemaVersion: 1,
        manuscriptId,
        revision,
        proposalId: published.proposalId,
        changeCount: published.changeCount,
      };
    },

    async create_runtime_git_worktree(context) {
      const record = requireObject(context.payload, "创建 Git 工作区请求无效。");
      const manuscriptId = requireString(record, "manuscriptId", "稿件标识无效。").trim();
      const rawRevision = requireOptionalString(record, "revision", "版本号无效。");
      const revision = validateRevision(rawRevision ?? "HEAD");
      await requireManuscriptExists(context, manuscriptId, true);
      const repo = await inspectRepository(context, manuscriptId, false);
      const worktreeId = randomUUID();
      const scope = worktreeScopeFor(manuscriptId);
      const added = await gitBytes(context, manuscriptId, ["worktree", "add", "--detach", "${pathVar:WORKTREE}", revision], {
        pathVars: {
          WORKTREE: {
            scope,
            relativePath: worktreeId,
            createScope: true,
            createParent: true,
          },
        },
        returnPathVars: true,
        errorCode: "not_a_git_repository",
        errorMessage: "创建 Git 隔离工作区失败。",
      });
      const targetPath = added.resolvedPathVars.WORKTREE;
      if (targetPath === undefined) {
        throw new BackendFailure("git_unavailable", "无法解析新创建的 Git 工作区路径。");
      }
      let worktrees = await listGitWorktreesRaw(context, manuscriptId).catch(() => []);
      const matched = worktrees.find(item => item.path === targetPath) ?? null;
      const storedPath = matched?.path ?? targetPath;
      try {
        await context.write("git-workspace-insert", [
          textParam(worktreeId),
          textParam(manuscriptId),
          textParam(repo.root),
          textParam(storedPath),
          textParam(revision),
        ]);
      } catch {
        await execGit(context, manuscriptId, ["worktree", "remove", "--force", storedPath]).catch(() => undefined);
        throw new BackendFailure("conflict", "Git 工作区登记冲突。");
      }
      if (matched === null) {
        worktrees = await listGitWorktreesRaw(context, manuscriptId).catch(() => []);
      }
      const opened = worktrees.find(item => item.path === storedPath) ?? null;
      const status = opened === null ? null : await worktreeStatusFor(context, manuscriptId, opened.path);
      return encodeWorktreeView(
        {
          id: worktreeId,
          manuscriptId,
          repositoryRoot: repo.root,
          worktreePath: storedPath,
          revision,
          state: "active",
        },
        opened,
        status,
      );
    },

    async list_runtime_git_worktrees(context) {
      const record = requireObject(context.payload, "读取 Git 工作区列表请求无效。");
      const manuscriptId = requireString(record, "manuscriptId", "稿件标识无效。").trim();
      await requireManuscriptExists(context, manuscriptId, true);
      const rows = await context.read("git-workspace-list", [textParam(manuscriptId)]);
      const saved = rows.map(decodeWorktreeRow);
      if (saved.length === 0) return [];
      const worktrees = await listGitWorktreesRaw(context, manuscriptId).catch(() => []);
      const byPath = new Map(worktrees.map(item => [item.path, item]));
      const output: JsonValue[] = [];
      for (const row of saved) {
        const matched = byPath.get(row.worktreePath) ?? null;
        const alive = matched !== null && !matched.prunable;
        const git = alive ? matched : null;
        const status = git === null ? null : await worktreeStatusFor(context, manuscriptId, git.path);
        let state = row.state;
        if (git === null && state === "active") {
          state = "recovery_required";
          await context.write("git-workspace-mark-recovery", [textParam(row.id)]).catch(() => undefined);
        }
        output.push(encodeWorktreeView({...row, state}, git, status));
      }
      return output;
    },

    async remove_runtime_git_worktree(context) {
      const record = requireObject(context.payload, "移除 Git 工作区请求无效。");
      const manuscriptId = requireString(record, "manuscriptId", "稿件标识无效。").trim();
      const worktreeId = validateUuid(requireString(record, "worktreeId", "工作区标识无效。"), "工作区标识无效。");
      const discardChanges = record.discardChanges === true;
      await requireManuscriptExists(context, manuscriptId, true);
      const rows = await context.read("git-workspace-get", [textParam(worktreeId), textParam(manuscriptId)]);
      const row = rows[0];
      if (row === undefined) {
        throw new BackendFailure("worktree_not_found", "找不到对应的 Git 隔离工作区。");
      }
      const saved = decodeWorktreeRow(row);
      if (saved.state === "released") return null;
      if (saved.state === "recovery_required" && !discardChanges) {
        throw new BackendFailure("recovery_required", "该工作区需要恢复确认，请勾选丢弃变更后再释放。");
      }
      await inspectRepository(context, manuscriptId, false);
      const worktrees = await listGitWorktreesRaw(context, manuscriptId);
      const matched = worktrees.find(item => item.path === saved.worktreePath) ?? null;
      if (matched === null || matched.prunable) {
        if (saved.state === "recovery_required" && discardChanges) {
          if (matched?.prunable) {
            await execGit(context, manuscriptId, ["worktree", "prune"]).catch(() => undefined);
          }
          await context.write("git-workspace-release", [textParam(saved.id)]);
          return null;
        }
        throw new BackendFailure("recovery_required", "Git 工作区目录已缺失，需要确认丢弃后释放。");
      }
      const status = await worktreeStatusFor(context, manuscriptId, matched.path);
      if (status === null) {
        throw new BackendFailure("git_unavailable", "无法检查 Git 工作区状态。");
      }
      if (status.dirty && !discardChanges) {
        throw new BackendFailure("dirty_worktree", "工作区存在未提交变更，请选择丢弃并释放。");
      }
      await gitBytes(
        context,
        manuscriptId,
        ["worktree", "remove", ...(discardChanges ? ["--force"] : []), matched.path],
        {
          errorCode: "git_unavailable",
          errorMessage: "移除 Git 隔离工作区失败。",
        },
      );
      await context.write("git-workspace-release", [textParam(saved.id)]);
      return null;
    },
  };
}
