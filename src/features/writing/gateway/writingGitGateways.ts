import type {PluginTransport} from "@research-assistant/workbench-sdk/transport";
import type {
  GitRepositoryView,
  GitRestoreScope,
  HistoricalVersionFile,
  ManuscriptGitBranches,
  ManuscriptGitRestoreProposal,
  ManuscriptVersionCommit,
  ManuscriptVersionDiff,
  ManuscriptVersionGateway,
  ManuscriptVersionHistory,
} from "../../../public/contracts/gitVersionGateway";
import type {GitWorktreeGateway, ManuscriptGitWorktree} from "../../../public/contracts/gitWorktreeGateway";

const CAPABILITY = "writing.project-files";

const unavailableVersion = (): never => {
  throw new Error("Git 版本只在桌面应用中可用");
};

const unavailableWorktree = (): never => {
  throw new Error("Git 隔离工作区只在桌面应用中可用");
};

const browserVersionGateway: ManuscriptVersionGateway = {
  async initialize() { return unavailableVersion(); },
  async listBranches() { return unavailableVersion(); },
  async createBranch() { return unavailableVersion(); },
  async deleteBranch() { return unavailableVersion(); },
  async diffVersions() { return unavailableVersion(); },
  async list() { return unavailableVersion(); },
  async create() { return unavailableVersion(); },
  async readFile() { return unavailableVersion(); },
  async restoreVersion() { return unavailableVersion(); },
  async latestRestoreScope() { return unavailableVersion(); },
};

const browserWorktreeGateway: GitWorktreeGateway = {
  async list() { return unavailableWorktree(); },
  async create() { return unavailableWorktree(); },
  async remove() { return unavailableWorktree(); },
};

let writeCounter = 0;
function createWriteRequestId(operation: string): string {
  if (typeof globalThis.crypto?.randomUUID === "function") return globalThis.crypto.randomUUID();
  writeCounter += 1;
  return `${operation}-${Date.now()}-${writeCounter}`;
}

export function createTransportManuscriptVersionGateway(transport: PluginTransport): ManuscriptVersionGateway {
  const read = <T>(operation: string, payload: Readonly<Record<string, unknown>>) =>
    transport.request<T>({capability: CAPABILITY, operation, payload});
  const write = <T>(operation: string, payload: Readonly<Record<string, unknown>>) =>
    transport.request<T>({capability: CAPABILITY, operation, payload, requestId: createWriteRequestId(operation)});
  return {
    initialize: (manuscriptId) =>
      write<GitRepositoryView>("initialize_runtime_manuscript_git_repository", {manuscriptId}),
    listBranches: (manuscriptId) =>
      read<ManuscriptGitBranches>("list_runtime_manuscript_git_branches", {manuscriptId}),
    createBranch: (manuscriptId, branch) =>
      write<ManuscriptGitBranches>("create_runtime_manuscript_git_branch", {manuscriptId, branch}),
    deleteBranch: (manuscriptId, branch) =>
      write<ManuscriptGitBranches>("delete_runtime_manuscript_git_branch", {manuscriptId, branch}),
    diffVersions: (manuscriptId, fromRevision, toRevision) =>
      read<ManuscriptVersionDiff>("diff_runtime_manuscript_git_versions", {manuscriptId, fromRevision, toRevision}),
    list: (manuscriptId, limit) =>
      read<ManuscriptVersionHistory>("list_runtime_manuscript_git_versions", {
        manuscriptId,
        ...(limit === undefined ? {} : {limit}),
      }),
    create: async (manuscriptId, message) => {
      const result = await write<{readonly commit: ManuscriptVersionCommit}>("create_runtime_manuscript_git_version", {
        manuscriptId,
        message,
      });
      return result.commit;
    },
    readFile: (manuscriptId, revision, relativePath) =>
      read<HistoricalVersionFile>("read_runtime_manuscript_git_version_file", {
        manuscriptId,
        revision,
        relativePath,
      }),
    restoreVersion: (scope, revision) =>
      write<ManuscriptGitRestoreProposal>("restore_runtime_manuscript_git_version", {
        ...scope,
        revision,
      }),
    latestRestoreScope: (conversationId, manuscriptId) =>
      read<GitRestoreScope | null>("latest_runtime_manuscript_git_restore_scope", {
        conversationId,
        manuscriptId,
      }),
  };
}

export function createTransportGitWorktreeGateway(transport: PluginTransport): GitWorktreeGateway {
  const write = <T>(operation: string, payload: Readonly<Record<string, unknown>>) =>
    transport.request<T>({capability: CAPABILITY, operation, payload, requestId: createWriteRequestId(operation)});
  return {
    list: (manuscriptId) =>
      write<readonly ManuscriptGitWorktree[]>("list_runtime_git_worktrees", {manuscriptId}),
    create: (manuscriptId, revision) =>
      write<ManuscriptGitWorktree>("create_runtime_git_worktree", {
        manuscriptId,
        ...(revision === undefined ? {} : {revision}),
      }),
    remove: async (manuscriptId, worktreeId, discardChanges) => {
      await write<null>("remove_runtime_git_worktree", {manuscriptId, worktreeId, discardChanges});
    },
  };
}

let activeVersion: {readonly transport?: PluginTransport; readonly gateway: ManuscriptVersionGateway} | undefined;
let activeWorktree: {readonly transport?: PluginTransport; readonly gateway: GitWorktreeGateway} | undefined;

export function bindWritingGitTransport(transport: PluginTransport): () => void {
  if (transport.packageKey === undefined) return () => undefined;
  const previousVersion = activeVersion;
  const previousWorktree = activeWorktree;
  activeVersion = {transport, gateway: createTransportManuscriptVersionGateway(transport)};
  activeWorktree = {transport, gateway: createTransportGitWorktreeGateway(transport)};
  return () => {
    if (activeVersion?.transport === transport) activeVersion = previousVersion;
    if (activeWorktree?.transport === transport) activeWorktree = previousWorktree;
  };
}

export function bindManuscriptVersionGateway(gateway: ManuscriptVersionGateway): () => void {
  const previous = activeVersion;
  activeVersion = {gateway};
  return () => {
    if (activeVersion?.gateway === gateway) activeVersion = previous;
  };
}

export function bindGitWorktreeGateway(gateway: GitWorktreeGateway): () => void {
  const previous = activeWorktree;
  activeWorktree = {gateway};
  return () => {
    if (activeWorktree?.gateway === gateway) activeWorktree = previous;
  };
}

export function getManuscriptVersionGateway(): ManuscriptVersionGateway {
  return activeVersion?.gateway ?? browserVersionGateway;
}

export function getGitWorktreeGateway(): GitWorktreeGateway {
  return activeWorktree?.gateway ?? browserWorktreeGateway;
}
