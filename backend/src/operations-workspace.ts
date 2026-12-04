import {randomUUID} from "node:crypto";
import {
  BackendFailure,
  type JsonValue,
  type OperationContext,
  type OperationHandler,
} from "@research-assistant/workbench-backend-sdk/plugin-backend";
import {validateRelativePath} from "@research-assistant/workbench-backend-sdk/resource-path";
import {
  decodeManuscript,
  decodeSession,
  integerParam,
  invalidManuscript,
  invalidPath,
  manuscriptNotFound,
  optionalTextParam,
  requireObject,
  requireOptionalString,
  requireString,
  rowSafeNumber,
  rowText,
  textParam,
} from "./rows.ts";

type JsonObject = {readonly [key: string]: JsonValue};

const STANDALONE_PROJECT_ID = "__standalone_writing__";
const MANUSCRIPT_ROOT = "manuscripts";
const DUPLICATE_NOTE_IDENTITY_CAUSE = "writing_note_identity_duplicate：同一写作项目中存在重复的笔记标识，请核对文件。";

const FILE_KIND_BY_EXT: Readonly<Record<string, string>> = {
  tex: "tex",
  bib: "bib",
  png: "image",
  jpg: "image",
  jpeg: "image",
  pdf: "image",
  eps: "image",
  svg: "image",
  sty: "style",
  cls: "style",
  bst: "style",
  bbx: "style",
  cbx: "style",
};

function isObject(value: JsonValue | undefined): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function assertRelative(value: string): string {
  const trimmed = value.trim();
  try {
    validateRelativePath(trimmed);
  } catch {
    throw invalidPath();
  }
  return trimmed;
}

function fileKindOf(relativePath: string): string {
  const name = relativePath.slice(relativePath.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return "other";
  const ext = name.slice(dot + 1).toLowerCase();
  return FILE_KIND_BY_EXT[ext] ?? "other";
}

function refuseManagedBib(relativePath: string): void {
  if (relativePath.trim().toLowerCase().endsWith(".bib")) {
    throw new BackendFailure("managed_bibliography", `BibTeX 文件由参考文献管理器维护，不能直接编辑：${relativePath}`);
  }
}

function sourcePath(relativePath: string): string {
  return `source/${relativePath}`;
}

function pathWithin(value: string, directory: string): boolean {
  return value === directory || value.startsWith(`${directory}/`);
}

function relocatePath(value: string, fromPath: string, toPath: string): string {
  if (value === fromPath) return toPath;
  return value.startsWith(`${fromPath}/`) ? `${toPath}/${value.slice(fromPath.length + 1)}` : value;
}

function relocateJsonKeys(value: JsonValue, fromPath: string, toPath: string): JsonValue {
  if (!isObject(value)) return {};
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [relocatePath(k, fromPath, toPath), v]));
}

function removeJsonKeys(value: JsonValue, directory: string): JsonValue {
  if (!isObject(value)) return {};
  return Object.fromEntries(Object.entries(value).filter(([k]) => !pathWithin(k, directory)));
}

function validateTitle(raw: string): string {
  const title = raw.trim();
  if (title.length === 0 || [...title].length > 180) throw invalidManuscript();
  return title;
}

function initialTexTemplate(title: string): string {
  return `\\documentclass{article}\n\\usepackage[utf8]{inputenc}\n\\title{${title.replace(/[{}]/gu, "")}}\n\\begin{document}\n\\maketitle\n\n\\bibliographystyle{plain}\n\\bibliography{references}\n\\end{document}\n`;
}

function writingNoteTitle(relativePath: string): string {
  const name = relativePath.slice(relativePath.lastIndexOf("/") + 1);
  return /\.ranote$/iu.test(name) ? name.slice(0, -7) : name;
}

async function requireManuscript(context: OperationContext, manuscriptId: string) {
  const rows = await context.read("project-get", [textParam(manuscriptId)]);
  const row = rows[0];
  if (row === undefined) throw manuscriptNotFound();
  if (rows.length > 1) throw new BackendFailure("storage_error", "稿件记录存在重复主标识。");
  return decodeManuscript(row, manuscriptId);
}

async function recordWritingNoteCatalog(
  context: OperationContext,
  manuscriptId: string,
  relativePath: string,
  content: string,
): Promise<void> {
  if (!relativePath.toLowerCase().endsWith(".ranote")) return;
  let errorCause: string | null = null;
  let readyNote: {readonly noteId: string; readonly text: string; readonly foldedText: string} | null = null;
  if (writingNoteTitle(relativePath).length === 0) {
    errorCause = "writing_note_title_invalid：写作笔记文件名为空。";
  } else {
    try {
      const parsed = JSON.parse(content) as {readonly schemaVersion?: unknown; readonly noteId?: unknown; readonly blocks?: unknown};
      if (parsed.schemaVersion !== 1) {
        errorCause = "writing_note_version_invalid：不支持的写作笔记版本。";
      } else if (typeof parsed.noteId !== "string" || parsed.noteId.length === 0 || [...parsed.noteId].length > 128) {
        errorCause = "writing_note_identity_invalid：写作笔记标识为空或过长。";
      } else if (!Array.isArray(parsed.blocks)) {
        errorCause = "writing_note_blocks_invalid：写作笔记块结构无效。";
      } else {
        const analyzed = await context.callParticipant("core.notes", "analyzeDocument", {
          document: {schemaVersion: 1, pageId: "projection", title: null, blocks: parsed.blocks as JsonValue},
        });
        if (isObject(analyzed) && analyzed.kind === "ready" && typeof analyzed.text === "string" && typeof analyzed.foldedText === "string") {
          readyNote = {noteId: parsed.noteId, text: analyzed.text, foldedText: analyzed.foldedText};
        } else {
          const reason = isObject(analyzed) && typeof analyzed.cause === "string" ? analyzed.cause : "写作笔记无效。";
          errorCause = `writing_note_blocks_invalid：${reason}`;
        }
      }
    } catch (cause) {
      errorCause = `writing_note_json_invalid：${cause instanceof Error ? cause.message : String(cause)}；原始文件已保留。`;
    }
  }
  if (readyNote !== null) {
    try {
      await context.write("project-note-ready", [textParam(manuscriptId), textParam(relativePath), textParam(readyNote.noteId)]);
      await context.write("project-note-body-upsert", [
        textParam(manuscriptId),
        textParam(relativePath),
        textParam(readyNote.text),
        textParam(readyNote.foldedText),
      ]);
      return;
    } catch (cause) {
      if (cause instanceof BackendFailure && cause.code === "plugin_data_constraint") {
        errorCause = DUPLICATE_NOTE_IDENTITY_CAUSE;
      } else {
        throw cause;
      }
    }
  }
  await context.write("project-note-error", [
    textParam(manuscriptId),
    textParam(relativePath),
    textParam(errorCause ?? "writing_note_blocks_invalid：写作笔记无效。"),
  ]);
  await context.write("project-note-body-delete", [textParam(manuscriptId), textParam(relativePath)]);
}

async function writeManuscriptFile(
  context: OperationContext,
  manuscriptId: string,
  relativePath: string,
  content: string,
  options: {readonly createOnly: boolean; readonly expectedSha256: string | null},
): Promise<JsonValue> {
  const rel = assertRelative(relativePath);
  refuseManagedBib(rel);
  await requireManuscript(context, manuscriptId);
  const written = await context.callParticipant("core.workspace-files", "writeText", {
    adoptedRoot: MANUSCRIPT_ROOT,
    scope: manuscriptId,
    relativePath: sourcePath(rel),
    content,
    ...(options.createOnly ? {createOnly: true} : {}),
    ...(options.expectedSha256 !== null ? {expectedSha256: options.expectedSha256} : {}),
  });
  if (!isObject(written) || typeof written.sha256 !== "string" || typeof written.byteSize !== "number") {
    throw new BackendFailure("storage_error", "工作区文件写入返回格式无效。");
  }
  await context.write("project-file-upsert", [
    textParam(manuscriptId),
    textParam(rel),
    textParam(fileKindOf(rel)),
    integerParam(BigInt(written.byteSize)),
    textParam(written.sha256),
  ]);
  await context.write("project-touch", [textParam(manuscriptId)]);
  await recordWritingNoteCatalog(context, manuscriptId, rel, content);
  return {relativePath, content, sha256: written.sha256};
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

    async rename_runtime_manuscript_directory(context) {
      const record = requireObject(context.payload, "重命名稿件目录请求无效。");
      const manuscriptId = requireString(record, "manuscriptId", "稿件标识无效").trim();
      const fromPath = assertRelative(requireString(record, "fromPath", "原目录路径无效"));
      const toPath = assertRelative(requireString(record, "toPath", "目标目录路径无效"));
      const current = await requireManuscript(context, manuscriptId);
      const fileRows = await context.read("project-files", [textParam(manuscriptId)]);
      const matchedFiles = fileRows
        .map(row => rowText(row, 1, "file"))
        .filter(p => pathWithin(p, fromPath));
      for (const p of matchedFiles) refuseManagedBib(p);
      await context.callParticipant("core.workspace-files", "rename", {
        adoptedRoot: MANUSCRIPT_ROOT,
        scope: manuscriptId,
        fromPath: sourcePath(fromPath),
        toPath: sourcePath(toPath),
        kind: "directory",
      });
      for (const p of matchedFiles) {
        const changed = await context.write("project-file-rename", [
          textParam(manuscriptId),
          textParam(p),
          textParam(relocatePath(p, fromPath, toPath)),
        ]);
        if (changed === 0n) throw new BackendFailure("not_found", "稿件文件不存在");
      }
      const draftRows = await context.read("project-directory-draft-paths", [textParam(manuscriptId)]);
      for (const row of draftRows) {
        const draftPath = rowText(row, 0, "draft-path");
        if (pathWithin(draftPath, fromPath)) {
          await context.write("project-directory-draft-rename", [
            textParam(manuscriptId),
            textParam(draftPath),
            textParam(relocatePath(draftPath, fromPath, toPath)),
          ]);
        }
      }
      const sessionRows = await context.read("project-session", [textParam(manuscriptId)]);
      if (sessionRows[0] !== undefined) {
        const session = decodeSession(sessionRows[0], manuscriptId);
        const openPaths = session.openPaths.map(p => relocatePath(p, fromPath, toPath));
        const activePath = session.activePath === null ? null : relocatePath(session.activePath, fromPath, toPath);
        const cursorState = relocateJsonKeys(session.cursorState, fromPath, toPath);
        await context.write("project-session-upsert", [
          textParam(manuscriptId),
          textParam(JSON.stringify(openPaths)),
          optionalTextParam(activePath),
          textParam(JSON.stringify(cursorState)),
          textParam(JSON.stringify(session.layoutState)),
        ]);
      }
      await context.write("project-update", [
        textParam(manuscriptId),
        textParam(current.title),
        textParam(relocatePath(current.rootPath, fromPath, toPath)),
      ]);
      return await requireManuscript(context, manuscriptId);
    },

    async delete_runtime_manuscript_directory(context) {
      const record = requireObject(context.payload, "删除稿件目录请求无效。");
      const manuscriptId = requireString(record, "manuscriptId", "稿件标识无效").trim();
      const rel = assertRelative(requireString(record, "relativePath", "目录路径无效"));
      const current = await requireManuscript(context, manuscriptId);
      if (pathWithin(current.rootPath, rel)) throw invalidPath();
      const fileRows = await context.read("project-files", [textParam(manuscriptId)]);
      const matchedFiles = fileRows
        .map(row => rowText(row, 1, "file"))
        .filter(p => pathWithin(p, rel));
      for (const p of matchedFiles) refuseManagedBib(p);
      await context.callParticipant("core.workspace-files", "remove", {
        adoptedRoot: MANUSCRIPT_ROOT,
        scope: manuscriptId,
        relativePath: sourcePath(rel),
        mustExist: true,
        kind: "directory",
      });
      for (const p of matchedFiles) {
        await context.write("project-file-delete", [textParam(manuscriptId), textParam(p)]);
      }
      const draftRows = await context.read("project-directory-draft-paths", [textParam(manuscriptId)]);
      for (const row of draftRows) {
        const draftPath = rowText(row, 0, "draft-path");
        if (pathWithin(draftPath, rel)) {
          await context.write("project-draft-delete", [textParam(manuscriptId), textParam(draftPath)]);
        }
      }
      const sessionRows = await context.read("project-session", [textParam(manuscriptId)]);
      if (sessionRows[0] !== undefined) {
        const session = decodeSession(sessionRows[0], manuscriptId);
        const openPaths = session.openPaths.filter(p => !pathWithin(p, rel));
        const activePath = session.activePath !== null && pathWithin(session.activePath, rel) ? null : session.activePath;
        const cursorState = removeJsonKeys(session.cursorState, rel);
        await context.write("project-session-upsert", [
          textParam(manuscriptId),
          textParam(JSON.stringify(openPaths)),
          optionalTextParam(activePath),
          textParam(JSON.stringify(cursorState)),
          textParam(JSON.stringify(session.layoutState)),
        ]);
      }
      return null;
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
