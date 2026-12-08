/** The context sources this package provides to Agent sessions: the current content
 * of one manuscript file, and the candidates of the resource search over those
 * files. Core names the source as the session's context froze it, or asks the search
 * with its query, and evaluates the tool over the answer; which file is current,
 * whether the project is active and the file registered, and what the source states
 * are decided here, by the same decisions the host gives over the ProjectFiles
 * protocol. */

import {
  BackendFailure,
  type DataValue,
  type JsonValue,
  type OperationHandler,
} from "@research-assistant/workbench-backend-sdk/plugin-backend";
import {validateRelativePath} from "@research-assistant/workbench-backend-sdk/resource-path";
import {readContextSource, rowsFiles, type ContextRejection} from "../../host/src/context-source.mts";
import {CHECK_CONTEXT_MEMBER_OWNER, INVENTORY_CONTEXT_GROUP, LABEL_CONTEXT_RESOURCE, READ_CONTEXT_SOURCE, SEARCH_CONTEXT_FILES} from "./operation-specs.ts";
import {requireObject, requireString, rowText, textParam} from "./rows.ts";
import {MANUSCRIPT_ROOT, fileKindOf, isObject, sourcePath} from "./workspace-files.ts";

const REFUSAL: Readonly<Record<ContextRejection, string>> = {
  invalidInput: "上下文来源的请求无效。",
  conflict: "来源文件在读取时已改变；请重新列出来源后再读取。",
  unavailable: "来源文件当前不可用。",
  budget: "来源文件超过一次读取的大小上限。",
};

export function createWritingContextSourceHandler(): Readonly<Record<string, OperationHandler>> {
  return {
    async [INVENTORY_CONTEXT_GROUP](context) {
      const request = requireObject(requireObject(context.payload, "清单问询无效。").request, "清单问询无效。");
      if (request.question !== "inventory" || request.kind !== "manuscript") throw new BackendFailure("invalid_input", "清单种类无效。");
      const resourceId = requireString(request, "resourceId", "稿件标识无效");
      if (request.hostFiles === true) {
        const rows = await context.read("project-files", [textParam(resourceId)]);
        let files;
        try {
          files = rowsFiles({rows}, resourceId).map(file => ({
            relativePath: file.relativePath,
            kind: file.kind,
            sha256: file.sha256,
          }));
        } catch {
          throw new BackendFailure("storage_error", "稿件文件记录无效。");
        }
        return {kind: request.kind, resourceId, files};
      }
      const rows = await context.read("project-context-text-paths", [textParam(resourceId)]);
      return {kind: request.kind, resourceId, members: rows.map(row => {
        const path = rowText(row, 0, "context group inventory");
        return {id: path, label: path};
      })};
    },
    async [CHECK_CONTEXT_MEMBER_OWNER](context) {
      const request = requireObject(requireObject(context.payload, "成员归属问询无效。").request, "成员归属问询无效。");
      if (request.question !== "memberOwner" || request.kind !== "manuscript") throw new BackendFailure("invalid_input", "成员归属种类无效。");
      const resourceId = requireString(request, "resourceId", "稿件标识无效");
      const memberId = requireString(request, "memberId", "成员标识无效");
      let validPath = true;
      try {validateRelativePath(memberId);} catch {validPath = false;}
      const allowed = validPath && ["tex", "bib", "style"].includes(fileKindOf(memberId));
      return {kind: request.kind, resourceId, memberId, allowed};
    },
    async [LABEL_CONTEXT_RESOURCE](context) {
      const request = requireObject(requireObject(context.payload, "标签问询无效。").request, "标签问询无效。");
      const resource = requireObject(request.resource, "资源无效。");
      if (request.question !== "label" || (resource.kind !== "manuscript" && resource.kind !== "manuscriptFile")) throw new BackendFailure("invalid_input", "标签种类无效。");
      const id = requireString(resource, "resourceId", "稿件标识无效");
      const rows = resource.kind === "manuscript"
        ? await context.read("project-context-label", [textParam(id)])
        : await context.read("project-context-file-label", [textParam(id), textParam(requireString(resource, "path", "路径无效"))]);
      if (rows.length > 1) throw new BackendFailure("storage_error", "标签记录重复。");
      return {resource, label: rows.length === 0 ? null : rowText(rows[0]!, 0, "context label")};
    },
    async [READ_CONTEXT_SOURCE](context) {
      const record = requireObject(context.payload, "上下文来源读取请求无效。");
      const request = requireObject(record.request, "上下文来源无效。");
      if (request.kind !== "manuscriptFile") throw new BackendFailure("unavailable", "这个包不提供这类上下文来源。");
      const manuscriptId = requireString(request, "resourceId", "稿件标识无效").trim();
      const relativePath = requireString(request, "path", "稿件路径无效");
      const rows = (values: readonly (readonly DataValue[])[]) => ({rows: values});
      const read = await readContextSource({
        manuscriptId,
        relativePath,
        current: async () => rows(await context.read("project-context-current-file", [textParam(manuscriptId), textParam(relativePath)])),
        project: async () => rows(await context.read("project-get", [textParam(manuscriptId)])),
        files: async () => rows(await context.read("project-files", [textParam(manuscriptId)])),
        disk: async () => {
          const file = await context.callParticipant("core.workspace-files", "readText", {
            adoptedRoot: MANUSCRIPT_ROOT,
            scope: manuscriptId,
            relativePath: sourcePath(relativePath),
          });
          if (!isObject(file) || typeof file.content !== "string" || typeof file.sha256 !== "string") {
            throw new Error("工作区文件读取返回格式无效。");
          }
          return [file.content, file.sha256];
        },
      });
      if (!read.ok) throw new BackendFailure(read.rejection, REFUSAL[read.rejection], {path: relativePath});
      const source = read.sources[0];
      if (source === undefined || read.sources.length !== 1) throw new BackendFailure("unavailable", REFUSAL.unavailable, {path: relativePath});
      return source as unknown as JsonValue;
    },

    /** The context resource search's question (plan 6.5): the text, bibliography
     * and style files of the active manuscripts whose manuscript title or path
     * contains the query, without regard to case, the newest manuscript first and
     * by path among its files — the candidates the search always listed, at most
     * sixty. The query is the statement's one bound parameter. */
    async [SEARCH_CONTEXT_FILES](context) {
      const record = requireObject(context.payload, "上下文来源搜索请求无效。");
      const request = requireObject(record.request, "上下文来源无效。");
      if (request.question !== "search" || (request.kind !== "manuscriptFile" && request.kind !== "manuscript")) {
        throw new BackendFailure("unavailable", "这个包不回答这类搜索问询。");
      }
      const query = requireString(request, "query", "搜索词无效");
      if (Buffer.byteLength(query) > 512) throw new BackendFailure("invalid_input", "搜索词超过长度上限。");
      if (request.kind === "manuscript") {
        const projects = await context.read("project-context-catalog", [textParam(query)]);
        const candidates: JsonValue[] = [];
        for (const project of projects) {
          const id = rowText(project, 0, "context catalog search");
          const title = rowText(project, 1, "context catalog search");
          const pathRows = await context.read("project-context-text-paths", [textParam(id)]);
          const parts = pathRows.map(row => {
            const path = rowText(row, 0, "context catalog text paths");
            return {
              resource: {kind: "manuscriptFile", resourceId: id, path},
              label: path,
              selected: true,
              access: "readWrite",
            };
          });
          candidates.push({
            label: title,
            resource: {kind: "manuscript", resourceId: id, parts, newMemberAccess: "readWrite", groupAccess: "readWrite"},
          });
        }
        return {candidates};
      }
      const rows = await context.read("project-context-file-search", [textParam(query)]);
      return {candidates: rows.map(row => {
        const path = rowText(row, 1, "context file search");
        return {resource: {kind: "manuscriptFile", resourceId: rowText(row, 0, "context file search"), path},
          label: `${rowText(row, 2, "context file search")} · ${path}`};
      })};
    },
  };
}
