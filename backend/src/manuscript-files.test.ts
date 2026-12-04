import {createHash} from "node:crypto";
import {describe, expect, it} from "vitest";
import {BackendFailure, type DataValue, type JsonValue, type OperationContext} from "@research-assistant/workbench-backend-sdk/plugin-backend";
import {ManuscriptFiles} from "./manuscript-files.ts";
import {WritingError} from "./writing-error.ts";

/** Core commits an operation's SQL after its handler returns, while file
 * writes land at once. The bibliography operations log what they overwrite
 * beside it and record, in the same transaction as their SQL, that the writes
 * are theirs. These cases follow one manuscript across operations. */

const sha = (content: string): string => createHash("sha256").update(content).digest("hex");
const LOG = "source/.ra-tmp-bibliography-undo-";
const text = (value: string): DataValue => ({kind: "text", value});

/** The rows a statement sees and changes; it stands in for the database. */
interface Sql {
  /** `manuscript_citation_key_writes.payload_json`, or no row. */
  payload: string | null;
  readonly writes: {readonly statement: string; readonly args: readonly DataValue[]}[];
}

/** Core's `core.workspace-files` participant over one `source/` directory. */
function workspace() {
  const files = new Map<string, string>();
  const modifiedAt = "2026-12-01T00:00:00.000Z";
  const stat = (path: string): {exists: boolean; kind: string | null; byteSize: number; modifiedAt: string} => files.has(path)
    ? {exists: true, kind: "file", byteSize: files.get(path)!.length, modifiedAt}
    : {exists: false, kind: null, byteSize: 0, modifiedAt};
  const call = async (action: string, payload: Readonly<Record<string, JsonValue>>): Promise<JsonValue> => {
    const path = String(payload.relativePath);
    const current = files.get(path);
    switch (action) {
      case "stat":
        return current === undefined ? stat(path) : {...stat(path), ...(payload.withHash === true ? {sha256: sha(current)} : {})};
      case "readText":
        if (current === undefined) throw new BackendFailure("not_found", "not found");
        return {relativePath: path, content: current, sha256: sha(current), byteSize: current.length, modifiedAt};
      case "writeText": {
        const content = String(payload.content);
        if (payload.createOnly === true && current !== undefined) throw new BackendFailure("file_conflict", "exists");
        const expected = payload.expectedSha256;
        if (typeof expected === "string" && (current === undefined || sha(current) !== expected)) throw new BackendFailure("file_conflict", "changed");
        files.set(path, content);
        return {relativePath: path, sha256: sha(content), byteSize: content.length, modifiedAt};
      }
      case "remove":
        if (current === undefined) {
          if (payload.mustExist === true) throw new BackendFailure("not_found", "not found");
          return {removed: false};
        }
        files.delete(path);
        return {removed: true};
      default:
        throw new Error(`unexpected workspace action: ${action}`);
    }
  };
  const seed = (entries: Readonly<Record<string, string>>): void => {
    for (const [path, content] of Object.entries(entries)) files.set(`source/${path}`, content);
  };
  const logs = (): string[] => [...files.keys()].filter(path => path.startsWith(LOG)).sort();
  return {files, call, seed, logs};
}

/** One operation's context. The SQL state is shared, as the database is. */
function operation(ws: ReturnType<typeof workspace>, sql: Sql): OperationContext {
  return {
    operation: "rekey_runtime_manuscript_citations",
    access: "write",
    payload: {},
    async read(statement) {
      if (statement === "project-pending-citation-writes") return sql.payload === null ? [] : [[text(sql.payload)]];
      throw new Error(`unexpected read: ${statement}`);
    },
    async write(statement, args = []) {
      sql.writes.push({statement, args});
      if (statement === "project-clear-citation-writes") sql.payload = null;
      else if (statement === "project-file-writes-marker") sql.payload = String(args[1]?.kind === "text" ? args[1].value : "");
      return 0n;
    },
    async notifyDelete() {
      return 0n;
    },
    async callParticipant(participant, action, payload) {
      if (participant !== "core.workspace-files" || !payload || typeof payload !== "object" || Array.isArray(payload)) {
        throw new Error(`unexpected participant call: ${participant}.${action}`);
      }
      return ws.call(action, payload as Readonly<Record<string, JsonValue>>);
    },
  };
}

const fresh = (): Sql => ({payload: null, writes: []});

describe("manuscript file recovery", () => {
  it("logs what an operation overwrites and keeps it once its transaction committed", async () => {
    const ws = workspace();
    ws.seed({"references.bib": "old", "refs.bib": "refs"});
    const sql = fresh();
    const files = new ManuscriptFiles(operation(ws, sql), "ms-1");
    await files.save("references.bib", "published", null);
    await files.remove("refs.bib");
    expect(files.touched).toBe(true);
    expect(ws.files.get("source/references.bib")).toBe("published");
    expect(ws.files.has("source/refs.bib")).toBe(false);
    expect(ws.logs()).toEqual([`${LOG}0.json`, `${LOG}1.json`]);
    const first = JSON.parse(ws.files.get(`${LOG}0.json`)!) as {id: string; path: string; previous: string | null; written: string | null};
    expect(first).toEqual({id: expect.any(String), path: "references.bib", previous: "old", written: sha("published")});
    await files.markApplied();
    expect(JSON.parse(sql.payload!) as unknown).toEqual({kind: "files-applied", id: expect.any(String)});

    await new ManuscriptFiles(operation(ws, sql), "ms-1").recover();
    expect(ws.files.get("source/references.bib")).toBe("published");
    expect(ws.files.has("source/refs.bib")).toBe(false);
    expect(ws.logs()).toEqual([]);
    expect(sql.payload).toBeNull();
  });

  it("puts back what an operation wrote when its transaction did not commit", async () => {
    const ws = workspace();
    ws.seed({"references.bib": "old", "refs.bib": "refs", "chapter.tex": "chapter"});
    const sql = fresh();
    const files = new ManuscriptFiles(operation(ws, sql), "ms-1");
    await files.save("references.bib", "published", null);
    await files.save("chapter.tex", "rewritten", sha("chapter"));
    await files.remove("refs.bib");
    // The process ends here: nothing marks the writes and no compensation runs.
    expect(sql.payload).toBeNull();

    await new ManuscriptFiles(operation(ws, sql), "ms-1").recover();
    expect(ws.files.get("source/references.bib")).toBe("old");
    expect(ws.files.get("source/chapter.tex")).toBe("chapter");
    expect(ws.files.get("source/refs.bib")).toBe("refs");
    expect(ws.logs()).toEqual([]);
  });

  it("is not fooled by the marker of an earlier committed operation", async () => {
    const ws = workspace();
    ws.seed({"references.bib": "old"});
    const sql: Sql = {payload: JSON.stringify({kind: "files-applied", id: "earlier"}), writes: []};
    await new ManuscriptFiles(operation(ws, sql), "ms-1").save("references.bib", "published", null);

    await new ManuscriptFiles(operation(ws, sql), "ms-1").recover();
    expect(ws.files.get("source/references.bib")).toBe("old");
    expect(sql.payload).toBeNull();
  });

  it("leaves a file the user changed after the interrupted operation", async () => {
    const ws = workspace();
    ws.seed({"references.bib": "old"});
    const sql = fresh();
    await new ManuscriptFiles(operation(ws, sql), "ms-1").save("references.bib", "published", null);
    ws.files.set("source/references.bib", "user");

    await new ManuscriptFiles(operation(ws, sql), "ms-1").recover();
    expect(ws.files.get("source/references.bib")).toBe("user");
    expect(ws.logs()).toEqual([]);
  });

  it("undoes its own writes and removals when the operation fails", async () => {
    const ws = workspace();
    ws.seed({"references.bib": "old", "chapter.tex": "chapter", "refs.bib": "refs"});
    const sql = fresh();
    const files = new ManuscriptFiles(operation(ws, sql), "ms-1");
    await files.save("references.bib", "published", null);
    await files.save("chapter.tex", "rewritten", sha("chapter"));
    await files.remove("refs.bib");

    await files.compensate();
    expect(ws.files.get("source/references.bib")).toBe("old");
    expect(ws.files.get("source/chapter.tex")).toBe("chapter");
    expect(ws.files.get("source/refs.bib")).toBe("refs");
    expect(ws.logs()).toEqual([]);
  });

  it("writes only while the file still has the expected content", async () => {
    const ws = workspace();
    ws.seed({"chapter.tex": "chapter"});
    const files = new ManuscriptFiles(operation(ws, fresh()), "ms-1");
    const stale = files.save("chapter.tex", "rewritten", sha("another"));
    await expect(stale).rejects.toMatchObject({kind: "FileConflict"});
    expect(ws.files.get("source/chapter.tex")).toBe("chapter");
    expect(ws.logs()).toEqual([]);
  });

  it("finishes the journal the split runtime left for a committed key migration", async () => {
    const ws = workspace();
    ws.seed({"main.tex": "old", "second.tex": "moved"});
    const writes = [{path: "main.tex", previous: sha("old"), content: "moved"}, {path: "second.tex", previous: sha("before"), content: "moved"}];
    const sql: Sql = {payload: JSON.stringify(writes), writes: []};

    await new ManuscriptFiles(operation(ws, sql), "ms-1").recover();
    expect(ws.files.get("source/main.tex")).toBe("moved");
    // A file that already holds the target is only indexed again.
    expect(sql.writes.filter(write => write.statement === "project-file-upsert").map(write => write.args[1]))
      .toEqual([text("main.tex"), text("second.tex")]);
    expect(sql.payload).toBeNull();

    const conflict = workspace();
    conflict.seed({"main.tex": "neither"});
    const failing: Sql = {payload: JSON.stringify(writes.slice(0, 1)), writes: []};
    await expect(new ManuscriptFiles(operation(conflict, failing), "ms-1").recover()).rejects.toMatchObject({kind: "FileConflict"});
    expect(failing.payload).toBe(JSON.stringify(writes.slice(0, 1)));
  });

  it("fails closed on a journal it cannot read instead of dropping it", async () => {
    const ws = workspace();
    const sql: Sql = {payload: "{not json", writes: []};
    await expect(new ManuscriptFiles(operation(ws, sql), "ms-1").recover()).rejects.toBeInstanceOf(WritingError);
    expect(sql.payload).toBe("{not json");
  });

  it("removes a file another participant created when the operation fails, also after it was rewritten", async () => {
    const ws = workspace();
    ws.seed({"chapter.tex": "chapter"});
    const files = new ManuscriptFiles(operation(ws, fresh()), "ms-1");
    ws.files.set("source/extra.bib", "arrived");
    await files.recordCreated("extra.bib", sha("arrived"));
    await files.save("extra.bib", "normalized", sha("arrived"));
    await files.save("chapter.tex", "rewritten", null);
    expect(files.touched).toBe(true);
    expect(JSON.parse(ws.files.get(`${LOG}0.json`)!) as unknown).toEqual({id: expect.any(String), path: "extra.bib", previous: null, written: sha("normalized")});

    await files.compensate();
    expect(ws.files.has("source/extra.bib")).toBe(false);
    expect(ws.files.get("source/chapter.tex")).toBe("chapter");
    expect(ws.logs()).toEqual([]);
  });

  it("removes what an interrupted operation created once its transaction is found not committed", async () => {
    const ws = workspace();
    const files = new ManuscriptFiles(operation(ws, fresh()), "ms-1");
    ws.files.set("source/extra.bib", "arrived");
    await files.recordCreated("extra.bib", sha("arrived"));
    await files.save("extra.bib", "normalized", sha("arrived"));
    // The process ends here: nothing marks the writes and no compensation runs.

    await new ManuscriptFiles(operation(ws, fresh()), "ms-1").recover();
    expect(ws.files.has("source/extra.bib")).toBe(false);
    expect(ws.logs()).toEqual([]);
  });

  it("leaves no log for the directory of a manuscript the operation is still creating", async () => {
    const ws = workspace();
    const files = new ManuscriptFiles(operation(ws, fresh()), "ms-1", false);
    await files.save("main.tex", "imported", null);
    await files.save("main.tex", "normalized", null);
    await files.remove("main.tex");
    await files.recordCreated("extra.bib", sha("arrived"));
    expect(files.touched).toBe(false);
    expect(ws.logs()).toEqual([]);
    expect(ws.files.has("source/main.tex")).toBe(false);
    await files.compensate();
  });
});
