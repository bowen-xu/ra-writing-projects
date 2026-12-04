/** The manuscript workspace as the file operations see it: the `source/` tree
 * under the adopted `manuscripts` root, reached only through Core's
 * `core.workspace-files` participant, with the manuscript row that owns it. */

import {
  BackendFailure,
  type JsonValue,
  type OperationContext,
} from "@research-assistant/workbench-backend-sdk/plugin-backend";
import {validateRelativePath} from "@research-assistant/workbench-backend-sdk/resource-path";
import {
  decodeManuscript,
  integerParam,
  invalidPath,
  manuscriptNotFound,
  textParam,
} from "./rows.ts";

export type JsonObject = {readonly [key: string]: JsonValue};

export const MANUSCRIPT_ROOT = "manuscripts";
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

export function isObject(value: JsonValue | undefined): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function assertRelative(value: string): string {
  const trimmed = value.trim();
  try {
    validateRelativePath(trimmed);
  } catch {
    throw invalidPath();
  }
  return trimmed;
}

export function fileKindOf(relativePath: string): string {
  const name = relativePath.slice(relativePath.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return "other";
  const ext = name.slice(dot + 1).toLowerCase();
  return FILE_KIND_BY_EXT[ext] ?? "other";
}

export function refuseManagedBib(relativePath: string): void {
  if (relativePath.trim().toLowerCase().endsWith(".bib")) {
    throw new BackendFailure("managed_bibliography", `BibTeX 文件由参考文献管理器维护，不能直接编辑：${relativePath}`);
  }
}

export function sourcePath(relativePath: string): string {
  return `source/${relativePath}`;
}

export function pathWithin(value: string, directory: string): boolean {
  return value === directory || value.startsWith(`${directory}/`);
}

export function relocatePath(value: string, fromPath: string, toPath: string): string {
  if (value === fromPath) return toPath;
  return value.startsWith(`${fromPath}/`) ? `${toPath}/${value.slice(fromPath.length + 1)}` : value;
}

export function relocateJsonKeys(value: JsonValue, fromPath: string, toPath: string): JsonValue {
  if (!isObject(value)) return {};
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [relocatePath(k, fromPath, toPath), v]));
}

export function removeJsonKeys(value: JsonValue, directory: string): JsonValue {
  if (!isObject(value)) return {};
  return Object.fromEntries(Object.entries(value).filter(([k]) => !pathWithin(k, directory)));
}

function writingNoteTitle(relativePath: string): string {
  const name = relativePath.slice(relativePath.lastIndexOf("/") + 1);
  return /\.ranote$/iu.test(name) ? name.slice(0, -7) : name;
}

/** The manuscript row, or the original `manuscriptNotFound` rejection. */
export async function requireManuscript(context: OperationContext, manuscriptId: string) {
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

export async function writeManuscriptFile(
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
