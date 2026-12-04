/** The context source this package provides to Agent sessions: the current content
 * of one manuscript file. Core names the source as the session's context froze it
 * and evaluates the tool over the answer; which file is current, whether the project
 * is active and the file registered, and what the source states are decided here,
 * by the same decisions the host gives over the ProjectFiles protocol. */

import {
  BackendFailure,
  type DataValue,
  type JsonValue,
  type OperationHandler,
} from "@research-assistant/workbench-backend-sdk/plugin-backend";
import {readContextSource, type ContextRejection} from "../../host/src/context-source.mts";
import {READ_CONTEXT_SOURCE} from "./operation-specs.ts";
import {requireObject, requireString, textParam} from "./rows.ts";
import {MANUSCRIPT_ROOT, isObject, sourcePath} from "./workspace-files.ts";

const REFUSAL: Readonly<Record<ContextRejection, string>> = {
  invalidInput: "上下文来源的请求无效。",
  conflict: "来源文件在读取时已改变；请重新列出来源后再读取。",
  unavailable: "来源文件当前不可用。",
  budget: "来源文件超过一次读取的大小上限。",
};

export function createWritingContextSourceHandler(): Readonly<Record<string, OperationHandler>> {
  return {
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
  };
}
