import {createHash, randomUUID} from "node:crypto";
import {
  BackendFailure,
  type JsonValue,
  type OperationContext,
} from "@research-assistant/workbench-backend-sdk/plugin-backend";
import {integerParam, isRecord, rowText, textParam} from "./rows.ts";
import {MANUSCRIPT_ROOT, isObject, sourcePath} from "./workspace-files.ts";
import type {SourceStat} from "./bibliography-publication-decision.ts";
import {WritingError, fileError} from "./writing-error.ts";

/** One manuscript's `source/` files for the bibliography workflows, reached
 * through Core's `core.workspace-files` participant.
 *
 * Core commits an operation's SQL as one transaction, after the handler
 * returns, while file writes land at once. A file is therefore never changed
 * before a log entry with its previous content is stored beside it. A failed
 * operation undoes its own writes; after a crash, the next operation reads
 * the entries and undoes them unless the transaction that wrote them
 * committed. The log files carry the `.ra-tmp-` prefix, which listing,
 * compilation, copying and export skip. */

const LOG_PREFIX = ".ra-tmp-bibliography-undo-";
const LOG_LIMIT = 256;
const WORKSPACE = "core.workspace-files";

interface UndoEntry {
  readonly path: string;
  /** `null` when the file did not exist. */
  readonly previous: string | null;
  /** The hash after the write, or `null` after a removal. */
  readonly written: string | null;
}

interface UndoLog extends UndoEntry {
  readonly id: string;
}

/** The payload stored with the operation's SQL. It commits with the same
 * transaction as the writes it describes, so its presence tells a later
 * operation whether those writes were kept. */
interface AppliedMarker {
  readonly kind: "files-applied";
  readonly id: string;
}

const sha256 = (content: string): string => createHash("sha256").update(content).digest("hex");

function appliedMarker(payload: string | null): AppliedMarker | null {
  if (payload === null) return null;
  let value: JsonValue;
  try {
    value = JSON.parse(payload) as JsonValue;
  } catch {
    return null;
  }
  return isRecord(value) && value.kind === "files-applied" && typeof value.id === "string" ? {kind: "files-applied", id: value.id} : null;
}

/** Indexes a file in the manuscript's file list, as the original file
 * resources did after every write. */
export async function indexFile(context: OperationContext, manuscriptId: string, path: string, kind: string, content: string, hash: string): Promise<void> {
  await context.write("project-file-upsert", [
    textParam(manuscriptId), textParam(path), textParam(kind), integerParam(BigInt(Buffer.byteLength(content, "utf8"))), textParam(hash),
  ]);
  await context.write("project-touch", [textParam(manuscriptId)]);
}

export class ManuscriptFiles {
  private readonly id = randomUUID();
  private readonly undo: UndoEntry[] = [];

  /** An unjournaled runtime writes without logging, for a manuscript whose
   * whole directory is still this operation's own: a failed one removes it. */
  constructor(
    private readonly context: OperationContext,
    readonly manuscriptId: string,
    private readonly journaled = true,
  ) {}

  /** Whether this operation changed any file. */
  get touched(): boolean {
    return this.undo.length > 0;
  }

  private async call(action: string, payload: Readonly<Record<string, JsonValue>>): Promise<JsonValue> {
    return this.context.callParticipant(WORKSPACE, action, {adoptedRoot: MANUSCRIPT_ROOT, scope: this.manuscriptId, ...payload});
  }

  /** `null` when no regular file is at the path. */
  private async statFile(path: string, withHash: boolean): Promise<{readonly sha256: string | null} | null> {
    const result = await this.call("stat", {relativePath: sourcePath(path), ...(withHash ? {withHash: true} : {})});
    if (!isObject(result)) throw new BackendFailure("storage_error", "工作区文件状态返回格式无效。");
    if (result.exists !== true || result.kind !== "file") return null;
    if (withHash && typeof result.sha256 !== "string") throw new BackendFailure("storage_error", "工作区文件摘要返回格式无效。");
    return {sha256: withHash && typeof result.sha256 === "string" ? result.sha256 : null};
  }

  /** The file's content and hash. A missing file is the original `FileNotFound`. */
  async read(path: string): Promise<{readonly content: string; readonly sha256: string}> {
    try {
      const result = await this.call("readText", {relativePath: sourcePath(path)});
      if (!isObject(result) || typeof result.content !== "string" || typeof result.sha256 !== "string") {
        throw new BackendFailure("storage_error", "工作区文件读取返回格式无效。");
      }
      return {content: result.content, sha256: result.sha256};
    } catch (cause) {
      throw fileError(cause);
    }
  }

  /** The file's hash, or `null` when no regular file is at the path. */
  async hashOf(path: string): Promise<string | null> {
    try {
      return (await this.statFile(path, true))?.sha256 ?? null;
    } catch (cause) {
      throw fileError(cause);
    }
  }

  /** Whether an entry exists at the path. A symbolic link is refused. */
  async present(path: string): Promise<boolean> {
    try {
      const result = await this.call("stat", {relativePath: sourcePath(path)});
      if (!isObject(result)) throw new BackendFailure("storage_error", "工作区文件状态返回格式无效。");
      return result.exists === true;
    } catch (cause) {
      throw fileError(cause);
    }
  }

  async isFile(path: string): Promise<boolean> {
    try {
      return await this.statFile(path, false) !== null;
    } catch (cause) {
      throw fileError(cause);
    }
  }

  /** The identity the publication proof hashes. */
  async stat(path: string): Promise<SourceStat> {
    try {
      const result = await this.call("stat", {relativePath: sourcePath(path), identity: true});
      if (!isObject(result) || result.exists !== true || result.kind !== "file") throw new BackendFailure("not_found", "稿件文件不存在");
      const field = (name: string): bigint => {
        const value = result[name];
        if (typeof value !== "string" || !/^\d+$/u.test(value)) throw new BackendFailure("storage_error", "工作区文件标识返回格式无效。");
        return BigInt(value);
      };
      return {
        path, dev: field("dev"), ino: field("ino"), len: field("len"), mtime: field("mtime"), mtimeNsec: field("mtimeNsec"), ctime: field("ctime"), ctimeNsec: field("ctimeNsec"),
      };
    } catch (cause) {
      throw fileError(cause);
    }
  }

  /** Writes a file. With an expected hash the write happens only while the
   * file still has that hash; `null` writes unconditionally. */
  async save(path: string, content: string, expectedSha256: string | null): Promise<string> {
    const entry = await this.record(path, sha256(content));
    try {
      const result = await this.call("writeText", {relativePath: sourcePath(path), content, ...(expectedSha256 !== null ? {expectedSha256} : {})});
      if (!isObject(result) || typeof result.sha256 !== "string") throw new BackendFailure("storage_error", "工作区文件写入返回格式无效。");
      await this.rewritten(path, result.sha256);
      return result.sha256;
    } catch (cause) {
      await this.unrecord(entry);
      throw fileError(cause);
    }
  }

  async remove(path: string): Promise<void> {
    const entry = await this.record(path, null);
    try {
      await this.call("remove", {relativePath: sourcePath(path), mustExist: true, kind: "file"});
      await this.rewritten(path, null);
    } catch (cause) {
      await this.unrecord(entry);
      throw fileError(cause);
    }
  }

  /** A file this operation created stays its own: after another write to it,
   * its log names the latest content, so a failure removes it however it was
   * rewritten. */
  private async rewritten(path: string, written: string | null): Promise<void> {
    const index = this.undo.findIndex(entry => entry.path === path && entry.previous === null && entry.written !== written);
    if (index === -1) return;
    const next: UndoLog = {id: this.id, path, previous: null, written};
    this.undo[index] = next;
    if (index < LOG_LIMIT) await this.call("writeText", {relativePath: this.logPath(index), content: JSON.stringify(next)});
  }

  /** Before the first change to a path, stores what the file held beside it.
   * `null` when this operation already logged the path. */
  private async record(path: string, written: string | null): Promise<UndoEntry | null> {
    if (!this.journaled) return null;
    if (this.undo.some(entry => entry.path === path)) return null;
    let previous: string | null = null;
    try {
      if (await this.statFile(path, false) !== null) previous = (await this.read(path)).content;
    } catch (cause) {
      throw fileError(cause);
    }
    const entry: UndoEntry = {path, previous, written};
    await this.log(entry);
    return entry;
  }

  /** Logs a file another Core participant created in this operation and that
   * did not exist before, so that a failure removes it again. */
  async recordCreated(path: string, written: string): Promise<void> {
    if (!this.journaled || this.undo.some(entry => entry.path === path)) return;
    await this.log({path, previous: null, written});
  }

  private async log(entry: UndoEntry): Promise<void> {
    const index = this.undo.length;
    if (index < LOG_LIMIT) {
      const body: UndoLog = {id: this.id, ...entry};
      try {
        await this.call("writeText", {relativePath: this.logPath(index), content: JSON.stringify(body), createOnly: true});
      } catch (cause) {
        // A file too large to log is still undone when this operation fails;
        // only a crash in between leaves it as written.
        if (!(cause instanceof BackendFailure && cause.code === "file_too_large")) throw cause;
      }
    }
    this.undo.push(entry);
  }

  /** Forgets the entry of a change that did not happen, so the log describes
   * only writes that landed. */
  private async unrecord(entry: UndoEntry | null): Promise<void> {
    if (entry === null || this.undo[this.undo.length - 1] !== entry) return;
    this.undo.pop();
    try {
      await this.call("remove", {relativePath: this.logPath(this.undo.length), mustExist: false});
    } catch (cause) {
      throw fileError(cause);
    }
  }

  private logPath(index: number): string {
    return sourcePath(`${LOG_PREFIX}${index}.json`);
  }

  private async readLog(index: number): Promise<UndoLog | null> {
    try {
      const result = await this.call("readText", {relativePath: this.logPath(index)});
      if (!isObject(result) || typeof result.content !== "string") throw new BackendFailure("storage_error", "工作区撤销记录读取返回格式无效。");
      const value = JSON.parse(result.content) as JsonValue;
      if (!isRecord(value) || typeof value.id !== "string" || typeof value.path !== "string") throw new BackendFailure("storage_error", "工作区撤销记录无效。");
      return {
        id: value.id,
        path: value.path,
        previous: typeof value.previous === "string" ? value.previous : null,
        written: typeof value.written === "string" ? value.written : null,
      };
    } catch (cause) {
      if (cause instanceof BackendFailure && cause.code === "not_found") return null;
      throw fileError(cause);
    }
  }

  /** Restores a logged file, only while it still holds what was written; a
   * file changed since is left alone. A removed file has no hash. */
  private async restore(entry: UndoEntry): Promise<void> {
    try {
      const actual = (await this.statFile(entry.path, true))?.sha256 ?? null;
      if (actual !== entry.written) return;
      if (entry.previous === null) {
        await this.call("remove", {relativePath: sourcePath(entry.path), mustExist: true, kind: "file"});
      } else {
        await this.call("writeText", {
          relativePath: sourcePath(entry.path), content: entry.previous, ...(entry.written === null ? {} : {expectedSha256: entry.written}),
        });
      }
    } catch (cause) {
      throw fileError(cause);
    }
  }

  /** Undoes every write of a failed operation; its SQL rolls back with it. */
  async compensate(): Promise<void> {
    for (const entry of [...this.undo].reverse()) await this.restore(entry);
    await this.clearLogs(this.undo.length);
  }

  private async clearLogs(count: number): Promise<void> {
    try {
      for (let index = 0; index < count; index += 1) {
        await this.call("remove", {relativePath: this.logPath(index), mustExist: false});
      }
    } catch (cause) {
      throw fileError(cause);
    }
  }

  /** Stores, with the operation's SQL, that the logged writes belong to it. */
  async markApplied(): Promise<void> {
    const marker: AppliedMarker = {kind: "files-applied", id: this.id};
    await this.context.write("project-file-writes-marker", [textParam(this.manuscriptId), textParam(JSON.stringify(marker))]);
  }

  /** Settles what an earlier bibliography operation left behind. It runs first
   * in every write operation, so none builds on a half-applied one. */
  async recover(): Promise<void> {
    const pending = await this.context.read("project-pending-citation-writes", [textParam(this.manuscriptId)]);
    if (pending.length > 1) throw new WritingError("Storage", new Error("书目写入日志存在重复记录。"));
    const payload = pending.length === 0 ? null : rowText(pending[0]!, 0, "citation key writes");
    const marker = appliedMarker(payload);
    const logs: UndoLog[] = [];
    for (let index = 0; index < LOG_LIMIT; index += 1) {
      const log = await this.readLog(index);
      if (log === null) break;
      logs.push(log);
    }
    if (logs.length > 0) {
      // The marker commits together with the SQL of the operation that wrote
      // the logs. Another marker, or none, means that transaction rolled back.
      if (marker?.id !== logs[0]!.id) {
        for (const log of [...logs].reverse()) await this.restore(log);
      }
      await this.clearLogs(logs.length);
    }
    if (payload === null) return;
    if (marker === null) await this.replayJournal(payload);
    await this.context.write("project-clear-citation-writes", [textParam(this.manuscriptId)]);
  }

  /** A journal row of the split runtime: the TeX files of a citation-key
   * migration whose key changes had committed. Their writes are finished. */
  private async replayJournal(payload: string): Promise<void> {
    let writes: JsonValue;
    try {
      writes = JSON.parse(payload) as JsonValue;
    } catch (cause) {
      throw new WritingError("Json", cause);
    }
    if (!Array.isArray(writes)) throw new WritingError("Json", new Error("引用键写入日志无效。"));
    for (const value of writes) {
      if (!isRecord(value) || typeof value.path !== "string" || typeof value.content !== "string" || !(value.previous === null || typeof value.previous === "string")) {
        throw new WritingError("Json", new Error("引用键写入日志无效。"));
      }
      const target = sha256(value.content);
      const actual = (await this.read(value.path)).sha256;
      if (actual !== target) {
        if (actual !== value.previous) throw new WritingError("FileConflict");
        await this.save(value.path, value.content, value.previous);
      }
      await indexFile(this.context, this.manuscriptId, value.path, "tex", value.content, target);
    }
  }
}
