/** The kind of submission this package provides sessions of: a conversation bound to one
 * manuscript (plan 5.18, fourth step). Core appends the fragments every host shares to the
 * preamble this package declares (`writing-preamble.ts`), so the instructions a writing
 * session receives are those bytes followed by those fragments. A session of the kind is
 * within its scope when this package's `check_writing_scope` operation says so: Core asks
 * before it binds a conversation to the manuscript, and before it restores a submission of
 * the kind — which precedes every model request — and before the queue is read or edited.
 * Work Core already admitted — a change set applied, rolled back or undone, a delivery
 * settled — is asked about with no conversation, because the conversation may be archived
 * or unbound by then.
 * Preparing a writing submission is still Core's; the kind names no preparation operation. */

import {
  BackendFailure,
  type OperationHandler,
} from "@research-assistant/workbench-backend-sdk/plugin-backend";
import {CHECK_WRITING_SCOPE} from "./operation-specs.ts";
import {decodeManuscript, requireObject, requireString, textParam} from "./rows.ts";

const unbound = (message: string): BackendFailure => new BackendFailure("unbound", message);

/** Whether a writing session, or work already admitted, is within its scope.
 *
 * Without a conversation (`conversationId` null) Core asks, before it creates one, whether
 * a conversation may be bound to the manuscript: it may when the manuscript exists,
 * whatever its state, as Core once checked in its own table before it bound one. With a
 * conversation the manuscript must be active, as Core once required of its own table.
 * Without a conversation but with `admitted` true, Core asks whether work it already
 * admitted may go on: the manuscript must be active then too, as Core once required of its
 * own table inside each such transaction.
 * `unbound` ends the request as unbound; anything else is reported as `unavailable`. */
export function createWritingScopeCheckHandler(): Readonly<Record<string, OperationHandler>> {
  return {
    async [CHECK_WRITING_SCOPE](context) {
      const check = requireObject(context.payload, "写作会话作用域检查请求无效。");
      const manuscriptId = requireString(check, "resourceId", "稿件标识无效。").trim();
      if (check.conversationId !== null && typeof check.conversationId !== "string") {
        throw new BackendFailure("invalid_input", "会话标识无效。");
      }
      if (check.admitted !== undefined && typeof check.admitted !== "boolean") {
        throw new BackendFailure("invalid_input", "准入标记无效。");
      }
      const admitted = check.admitted === true;
      const rows = await context.read("project-get", [textParam(manuscriptId)]);
      if (rows.length > 1) throw new BackendFailure("unavailable", "稿件记录无效。");
      if (rows.length === 0) throw unbound("稿件不存在。");
      const manuscript = decodeManuscript(rows[0]!, manuscriptId);
      if ((check.conversationId !== null || admitted) && manuscript.status !== "active") throw unbound("稿件已归档。");
      return null;
    },
  };
}
