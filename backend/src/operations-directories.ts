/** Moving or removing a directory keeps the file index, recovery drafts and
 * the writing session in step with the files. */

import {BackendFailure, type OperationHandler} from "@research-assistant/workbench-backend-sdk/plugin-backend";
import {decodeSession, invalidPath, optionalTextParam, requireObject, requireString, rowText, textParam} from "./rows.ts";
import {
  MANUSCRIPT_ROOT,
  assertRelative,
  pathWithin,
  relocateJsonKeys,
  relocatePath,
  refuseManagedBib,
  removeJsonKeys,
  requireManuscript,
  sourcePath,
} from "./workspace-files.ts";

export function createWritingDirectoryHandlers(): Readonly<Record<string, OperationHandler>> {
  return {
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
  };
}
