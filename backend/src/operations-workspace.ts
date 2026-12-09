/** Manuscript, manuscript file and directory operations that change one
 * manuscript's record or its `source/` tree. */

import {randomUUID} from "node:crypto";
import {
  BackendFailure,
  type JsonValue,
  type OperationHandler,
} from "@research-assistant/workbench-backend-sdk/plugin-backend";
import {
  integerParam,
  invalidManuscript,
  invalidPath,
  requireObject,
  requireOptionalString,
  requireString,
  rowSafeNumber,
  rowText,
  textParam,
} from "./rows.ts";
import {
  MANUSCRIPT_ROOT,
  assertRelative,
  fileKindOf,
  isObject,
  refuseManagedBib,
  requireManuscript,
  sourcePath,
  writeManuscriptFile,
  type JsonObject,
} from "./workspace-files.ts";

/** The project every manuscript without one belongs to. */
export const STANDALONE_PROJECT_ID = "__standalone_writing__";

/** A manuscript title as creation and import accept it. */
export function validateTitle(raw: string): string {
  const title = raw.trim();
  if (title.length === 0 || [...title].length > 180) throw invalidManuscript();
  return title;
}

function initialTexTemplate(title: string): string {
  return `\\documentclass{article}\n\\usepackage[utf8]{inputenc}\n\\title{${title.replace(/[{}]/gu, "")}}\n\\begin{document}\n\\maketitle\n\n\\bibliographystyle{plain}\n\\bibliography{references}\n\\end{document}\n`;
}

export function createWritingWorkspaceHandlers(): Readonly<Record<string, OperationHandler>> {
  return {
    async create_runtime_manuscript(context) {
      const record = requireObject(context.payload, "新建稿件请求无效。");
      const draft = requireObject(record.draft, "新建稿件草稿无效。");
      const title = validateTitle(requireString(draft, "title", "稿件信息无效"));
      const rawRootPath = requireOptionalString(draft, "rootPath", "稿件路径无效");
      const rootPath = assertRelative(rawRootPath ?? "main.tex");
      const rawProjectId = requireOptionalString(draft, "projectId", "研究项目标识无效");
      const requestedProject = rawProjectId !== null && rawProjectId.trim().length > 0 ? rawProjectId.trim() : null;
      let projectId: string;
      if (requestedProject !== null) {
        const res = await context.callParticipant("core.projects", "exists", {id: requestedProject});
        if (!isObject(res) || res.exists !== true) {
          throw new BackendFailure("not_found", "研究项目不存在");
        }
        projectId = requestedProject;
      } else {
        await context.callParticipant("core.projects", "ensure", {
          id: STANDALONE_PROJECT_ID,
          title: "论文写作",
          summary: "",
        });
        projectId = STANDALONE_PROJECT_ID;
      }
      const manuscriptId = randomUUID();
      await context.write("project-insert", [
        textParam(manuscriptId),
        textParam(projectId),
        textParam(title),
        textParam(rootPath),
      ]);
      const template = initialTexTemplate(title);
      let wroteWorkspace = false;
      try {
        const written = await context.callParticipant("core.workspace-files", "writeText", {
          adoptedRoot: MANUSCRIPT_ROOT,
          scope: manuscriptId,
          relativePath: sourcePath(rootPath),
          content: template,
        });
        wroteWorkspace = true;
        if (!isObject(written) || typeof written.sha256 !== "string" || typeof written.byteSize !== "number") {
          throw new BackendFailure("storage_error", "稿件模板写入返回格式无效。");
        }
        await context.write("project-file-upsert", [
          textParam(manuscriptId),
          textParam(rootPath),
          textParam("tex"),
          integerParam(BigInt(written.byteSize)),
          textParam(written.sha256),
        ]);
        await context.write("project-touch", [textParam(manuscriptId)]);
        return await requireManuscript(context, manuscriptId);
      } catch (cause) {
        if (wroteWorkspace) {
          await context.callParticipant("core.workspace-files", "remove", {
            adoptedRoot: MANUSCRIPT_ROOT,
            scope: manuscriptId,
            relativePath: "",
          }).catch(() => undefined);
        }
        throw cause;
      }
    },

    async update_runtime_manuscript(context) {
      const record = requireObject(context.payload, "更新稿件请求无效。");
      const req = requireObject(record.request, "更新稿件参数无效。");
      const manuscriptId = requireString(req, "manuscriptId", "稿件标识无效").trim();
      const rawTitle = requireOptionalString(req, "title", "稿件标题无效");
      const rawRootPath = requireOptionalString(req, "rootPath", "稿件根路径无效");
      const current = await requireManuscript(context, manuscriptId);
      let nextRootPath = current.rootPath;
      if (rawRootPath !== null) {
        const candidate = assertRelative(rawRootPath);
        if (fileKindOf(candidate) !== "tex") throw invalidPath();
        await context.callParticipant("core.workspace-files", "readText", {
          adoptedRoot: MANUSCRIPT_ROOT,
          scope: manuscriptId,
          relativePath: sourcePath(candidate),
        });
        nextRootPath = candidate;
      }
      const nextTitle = validateTitle(rawTitle ?? current.title);
      await context.write("project-update", [
        textParam(manuscriptId),
        textParam(nextTitle),
        textParam(nextRootPath),
      ]);
      return await requireManuscript(context, manuscriptId);
    },

    async delete_runtime_manuscript(context) {
      const record = requireObject(context.payload, "删除稿件请求无效。");
      const manuscriptId = requireString(record, "manuscriptId", "稿件标识无效").trim();
      const current = await requireManuscript(context, manuscriptId);
      if (current.status !== "archived") {
        throw new BackendFailure("invalid_input", "请先归档稿件，再永久删除");
      }
      const activeRows = await context.read("project-active-compile", [textParam(manuscriptId)]);
      const activeFlag = activeRows[0] === undefined ? 0 : rowSafeNumber(activeRows[0], 0, "active-compile");
      if (activeFlag !== 0) {
        throw new BackendFailure("compile_already_running", "该稿件已有编译任务正在运行");
      }
      const gitRows = await context.read("git-workspace-count", [textParam(manuscriptId)]);
      const gitCount = gitRows[0] === undefined ? 0 : rowSafeNumber(gitRows[0], 0, "git-workspace-count");
      if (gitCount !== 0) {
        throw new BackendFailure("storage_error", "稿件仍有 Git 工作区，不能删除；未清除任何文件。");
      }
      try {
        await context.callParticipant("core.projects", "releaseRecord", {id: manuscriptId});
      } catch (cause) {
        if (cause instanceof BackendFailure && cause.code === "record_in_use") {
          throw new BackendFailure("storage_error", cause.message);
        }
        throw cause;
      }
      await context.callParticipant("core.workspace-files", "remove", {
        adoptedRoot: MANUSCRIPT_ROOT,
        scope: manuscriptId,
        relativePath: "",
      });
      await context.callParticipant("core.workspace-files", "remove", {
        scope: `compile-${manuscriptId}`,
        relativePath: "",
      }).catch(() => undefined);
      await context.callParticipant("core.workspace-files", "remove", {
        scope: `git-${manuscriptId}`,
        relativePath: "",
      }).catch(() => undefined);
      await context.write("project-delete", [textParam(manuscriptId)]);
      return null;
    },

    async read_runtime_manuscript_file(context) {
      const record = requireObject(context.payload, "读取稿件文件请求无效。");
      const manuscriptId = requireString(record, "manuscriptId", "稿件标识无效").trim();
      const relativePath = requireString(record, "relativePath", "稿件路径无效");
      const rel = assertRelative(relativePath);
      await requireManuscript(context, manuscriptId);
      const result = await context.callParticipant("core.workspace-files", "readText", {
        adoptedRoot: MANUSCRIPT_ROOT,
        scope: manuscriptId,
        relativePath: sourcePath(rel),
      });
      if (!isObject(result) || typeof result.content !== "string" || typeof result.sha256 !== "string") {
        throw new BackendFailure("storage_error", "工作区文件读取返回格式无效。");
      }
      return {relativePath, content: result.content, sha256: result.sha256};
    },

    async save_runtime_manuscript_file(context) {
      const record = requireObject(context.payload, "保存稿件文件请求无效。");
      const req = requireObject(record.request, "保存稿件文件参数无效。");
      const manuscriptId = requireString(req, "manuscriptId", "稿件标识无效").trim();
      const relativePath = requireString(req, "relativePath", "稿件路径无效");
      const content = requireString(req, "content", "稿件文件内容无效");
      const expectedSha256 = requireOptionalString(req, "expectedSha256", "预期摘要无效");
      return writeManuscriptFile(context, manuscriptId, relativePath, content, {
        createOnly: false,
        expectedSha256,
      });
    },

    async create_runtime_manuscript_file(context) {
      const record = requireObject(context.payload, "创建稿件文件请求无效。");
      const manuscriptId = requireString(record, "manuscriptId", "稿件标识无效").trim();
      const relativePath = requireString(record, "relativePath", "稿件路径无效");
      const content = requireOptionalString(record, "content", "稿件文件内容无效") ?? "";
      return writeManuscriptFile(context, manuscriptId, relativePath, content, {
        createOnly: true,
        expectedSha256: null,
      });
    },

    async rename_runtime_manuscript_file(context) {
      const record = requireObject(context.payload, "重命名稿件文件请求无效。");
      const manuscriptId = requireString(record, "manuscriptId", "稿件标识无效").trim();
      const fromPath = assertRelative(requireString(record, "fromPath", "原文件路径无效"));
      const toPath = assertRelative(requireString(record, "toPath", "目标文件路径无效"));
      refuseManagedBib(fromPath);
      refuseManagedBib(toPath);
      const current = await requireManuscript(context, manuscriptId);
      await context.callParticipant("core.workspace-files", "rename", {
        adoptedRoot: MANUSCRIPT_ROOT,
        scope: manuscriptId,
        fromPath: sourcePath(fromPath),
        toPath: sourcePath(toPath),
        kind: "file",
        touchMtime: toPath.toLowerCase().endsWith(".ranote"),
      });
      const changed = await context.write("project-file-rename", [
        textParam(manuscriptId),
        textParam(fromPath),
        textParam(toPath),
      ]);
      if (changed === 0n) {
        await context.callParticipant("core.workspace-files", "rename", {
          adoptedRoot: MANUSCRIPT_ROOT,
          scope: manuscriptId,
          fromPath: sourcePath(toPath),
          toPath: sourcePath(fromPath),
          kind: "file",
        }).catch(() => undefined);
        throw new BackendFailure("not_found", "稿件文件不存在");
      }
      if (current.rootPath === fromPath) {
        await context.write("project-update", [
          textParam(manuscriptId),
          textParam(current.title),
          textParam(toPath),
        ]);
        return await requireManuscript(context, manuscriptId);
      }
      return current;
    },

    async delete_runtime_manuscript_file(context) {
      const record = requireObject(context.payload, "删除稿件文件请求无效。");
      const manuscriptId = requireString(record, "manuscriptId", "稿件标识无效").trim();
      const rel = assertRelative(requireString(record, "relativePath", "稿件路径无效"));
      refuseManagedBib(rel);
      const current = await requireManuscript(context, manuscriptId);
      if (current.rootPath === rel || rel === "references.bib") throw invalidPath();
      await context.callParticipant("core.workspace-files", "remove", {
        adoptedRoot: MANUSCRIPT_ROOT,
        scope: manuscriptId,
        relativePath: sourcePath(rel),
        mustExist: true,
        kind: "file",
      });
      await context.write("project-file-delete", [textParam(manuscriptId), textParam(rel)]);
      return null;
    },

    async list_runtime_manuscript_directories(context) {
      const record = requireObject(context.payload, "稿件目录列表请求无效。");
      const manuscriptId = requireString(record, "manuscriptId", "稿件标识无效").trim();
      await requireManuscript(context, manuscriptId);
      const listed = await context.callParticipant("core.workspace-files", "list", {
        adoptedRoot: MANUSCRIPT_ROOT,
        scope: manuscriptId,
        subpath: "source",
      });
      if (!isObject(listed) || !Array.isArray(listed.entries)) {
        throw new BackendFailure("storage_error", "工作区目录列表返回格式无效。");
      }
      const directories = (listed.entries as readonly JsonValue[])
        .filter((entry): entry is JsonObject => isObject(entry) && entry.kind === "directory" && typeof entry.relativePath === "string")
        .map(entry => String(entry.relativePath))
        .sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
      return directories.map(relativePath => ({relativePath}));
    },

    async create_runtime_manuscript_directory(context) {
      const record = requireObject(context.payload, "创建稿件目录请求无效。");
      const manuscriptId = requireString(record, "manuscriptId", "稿件标识无效").trim();
      const rel = assertRelative(requireString(record, "relativePath", "目录路径无效"));
      await requireManuscript(context, manuscriptId);
      await context.callParticipant("core.workspace-files", "createDirectory", {
        adoptedRoot: MANUSCRIPT_ROOT,
        scope: manuscriptId,
        relativePath: sourcePath(rel),
        createOnly: true,
      });
      return {relativePath: rel};
    },

    async is_runtime_manuscript_compile_current(context) {
      const record = requireObject(context.payload, "编译最新状态查询请求无效。");
      const runId = requireString(record, "runId", "编译任务标识无效").trim();
      const rows = await context.read("project-compile-input-context", [textParam(runId)]);
      const row = rows[0];
      if (row === undefined) return false;
      const manuscriptId = rowText(row, 0, "compile-input-context");
      const inputHash = rowText(row, 1, "compile-input-context");
      try {
        const manifest = await context.callParticipant("core.workspace-files", "manifestHash", {
          adoptedRoot: MANUSCRIPT_ROOT,
          scope: manuscriptId,
          subpath: "source",
          excludeExtensions: [".ranote"],
          excludeDirectories: [".ranote-assets"],
        });
        return isObject(manifest) && manifest.sha256 === inputHash;
      } catch (cause) {
        if (cause instanceof BackendFailure && cause.code === "not_found") return false;
        throw cause;
      }
    },
  };
}
