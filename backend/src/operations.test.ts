import {readFileSync} from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {describe, expect, it} from "vitest";
import {
  BackendFailure,
  type DataValue,
  type JsonValue,
  type OperationContext,
} from "@research-assistant/workbench-backend-sdk/plugin-backend";
import {createWritingBackendHandlers} from "./operations.ts";
import {WRITING_BACKEND_OPERATIONS} from "./operation-specs.ts";
import {WRITING_STATEMENTS} from "./statement-specs.ts";
import {decodeWritingNoteCatalogPage} from "../../src/features/writing/storage/writingCatalogCodecs.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

interface RecordedCall {
  readonly kind: "read" | "write";
  readonly statement: string;
  readonly args: readonly DataValue[];
}

function makeContext(options: {
  readonly operation: string;
  readonly access: "read" | "write";
  readonly payload: JsonValue;
  readonly reads?: Readonly<Record<string, readonly (readonly DataValue[])[] | ((args: readonly DataValue[]) => readonly (readonly DataValue[])[])>>;
  readonly writes?: Readonly<Record<string, bigint | ((args: readonly DataValue[]) => bigint)>>;
}) {
  const calls: RecordedCall[] = [];
  const context: OperationContext = {
    operation: options.operation,
    access: options.access,
    payload: options.payload,
    async read(statement, args = []) {
      calls.push({kind: "read", statement, args});
      const entry = options.reads?.[statement];
      if (entry === undefined) return [];
      return typeof entry === "function" ? entry(args) : entry;
    },
    async write(statement, args = []) {
      calls.push({kind: "write", statement, args});
      const entry = options.writes?.[statement];
      if (entry === undefined) return 0n;
      return typeof entry === "function" ? entry(args) : entry;
    },
    async notifyDelete() {
      return 0n;
    },
    async callParticipant(participant, action) {
      throw new Error(`unexpected participant call: ${participant}.${action}`);
    },
  };
  return {context, calls};
}

function text(value: string): DataValue {
  return {kind: "text", value};
}

function int(value: bigint): DataValue {
  return {kind: "integer", value};
}

const nil: DataValue = {kind: "null", value: null};

const manuscriptRow = (id = "ms-1", status = "active"): readonly DataValue[] => [
  text(id),
  text("proj-1"),
  text("Paper"),
  text("main.tex"),
  text(status),
  text("2026-12-01T00:00:00.000Z"),
  text("2026-12-02T00:00:00.000Z"),
];

describe("writing backend declaration and handlers", () => {
  const handlers = createWritingBackendHandlers();

  it("declares one handler for every backend operation and valid SQL files", () => {
    expect(Object.keys(handlers).sort()).toEqual(WRITING_BACKEND_OPERATIONS.map(item => item.name).sort());
    for (const statement of WRITING_STATEMENTS) {
      const sqlPath = path.join(root, "backend", statement.path);
      const sql = readFileSync(sqlPath, "utf8");
      const params = new Set(sql.match(/\?\d+/gu) ?? []);
      expect(params.size, `${statement.id} parameter count`).toBe(statement.parameters.length);
      if (statement.access === "write") {
        expect(statement.columns.length, `${statement.id} write columns`).toBe(0);
      } else {
        expect(statement.columns.length, `${statement.id} read columns`).toBeGreaterThan(0);
      }
    }
  });

  it("lists, reads, archives, and restores manuscripts", async () => {
    const listCtx = makeContext({
      operation: "list_runtime_manuscripts",
      access: "read",
      payload: {},
      reads: {"project-list": [manuscriptRow("ms-1"), manuscriptRow("ms-2", "archived")]},
    });
    const list = await handlers.list_runtime_manuscripts!(listCtx.context);
    expect(list).toHaveLength(2);
    expect((list as readonly {id: string}[])[1]?.id).toBe("ms-2");



    const missingCtx = makeContext({
      operation: "get_runtime_manuscript",
      access: "read",
      payload: {manuscriptId: "  missing  "},
      reads: {"project-get": []},
    });
    await expect(handlers.get_runtime_manuscript!(missingCtx.context)).rejects.toMatchObject({
      code: "not_found",
      message: "稿件不存在",
    });
    expect(missingCtx.calls[0]?.args).toEqual([text("missing")]);

    const archiveCtx = makeContext({
      operation: "archive_runtime_manuscript",
      access: "write",
      payload: {manuscriptId: " ms-1 "},
      writes: {"project-archive": 1n},
      reads: {"project-get": [manuscriptRow("ms-1", "archived")]},
    });
    await expect(handlers.archive_runtime_manuscript!(archiveCtx.context)).resolves.toMatchObject({
      id: "ms-1",
      status: "archived",
    });

    const missingRestore = makeContext({
      operation: "restore_runtime_manuscript",
      access: "write",
      payload: {manuscriptId: "missing"},
      writes: {"project-restore": 0n},
    });
    await expect(handlers.restore_runtime_manuscript!(missingRestore.context)).rejects.toMatchObject({
      code: "not_found",
    });
  });

    it("answers the context directory's questions with active identities and titles", async () => {
    const list = makeContext({
      operation: "list_context_manuscripts",
      access: "read",
      payload: {question: "list"},
      reads: {"project-list": [manuscriptRow("ms-1"), manuscriptRow("ms-2", "archived"), manuscriptRow("ms-3")]},
    });
    expect(await handlers.list_context_manuscripts!(list.context)).toEqual({
      directories: [{id: "ms-1", title: "Paper"}, {id: "ms-3", title: "Paper"}],
    });
    const title = makeContext({
      operation: "list_context_manuscripts",
      access: "read",
      payload: {question: "title", id: "ms-2"},
      reads: {"project-list": [manuscriptRow("ms-1"), manuscriptRow("ms-2", "archived")]},
    });
    expect(await handlers.list_context_manuscripts!(title.context)).toEqual({directories: []});
    const bound = makeContext({
      operation: "list_context_manuscripts",
      access: "read",
      payload: {question: "title", id: " ms-1 "},
      reads: {"project-list": [manuscriptRow("ms-1")]},
    });
    expect(await handlers.list_context_manuscripts!(bound.context)).toEqual({directories: [{id: "ms-1", title: "Paper"}]});
  });

  it("answers Core directory envelopes without returning unrelated active manuscripts", async () => {
    const selected = makeContext({operation: "list_context_manuscripts", access: "read",
      payload: {request: {question: "title", id: " ms-1 "}},
      reads: {"project-list": [manuscriptRow("ms-3"), manuscriptRow("ms-2", "archived"), manuscriptRow("ms-1")]}});
    expect(await handlers.list_context_manuscripts!(selected.context)).toEqual({directories: [{id: "ms-1", title: "Paper"}]});
    expect(selected.calls.map(call => [call.kind, call.statement])).toEqual([["read", "project-list"]]);
    const archived = makeContext({operation: "list_context_manuscripts", access: "read",
      payload: {request: {question: "title", id: "ms-2"}},
      reads: {"project-list": [manuscriptRow("ms-1"), manuscriptRow("ms-2", "archived")]}});
    expect(await handlers.list_context_manuscripts!(archived.context)).toEqual({directories: []});
  });

  it("rejects a malformed Core directory envelope before reading rows", async () => {
    const malformed = makeContext({operation: "list_context_manuscripts", access: "read", payload: {request: null}});
    await expect(handlers.list_context_manuscripts!(malformed.context)).rejects.toMatchObject({code: "invalid_input"});
    expect(malformed.calls).toEqual([]);
  });

  it("reads and validates writing sessions", async () => {
    const absent = makeContext({
      operation: "get_runtime_writing_session",
      access: "read",
      payload: {manuscriptId: "ms-1"},
      reads: {"project-get": [manuscriptRow("ms-1")], "project-session": []},
    });
    await expect(handlers.get_runtime_writing_session!(absent.context)).resolves.toBeNull();

    const present = makeContext({
      operation: "get_runtime_writing_session",
      access: "read",
      payload: {manuscriptId: "ms-1"},
      reads: {
        "project-get": [manuscriptRow("ms-1")],
        "project-session": [[text("ms-1"), text('["main.tex"]'), nil, text('{"line":1}'), text('{"pane":2}'), text("2026-12-03T00:00:00.000Z")]],
      },
    });
    await expect(handlers.get_runtime_writing_session!(present.context)).resolves.toEqual({
      manuscriptId: "ms-1",
      openPaths: ["main.tex"],
      activePath: null,
      cursorState: {line: 1},
      layoutState: {pane: 2},
      updatedAt: "2026-12-03T00:00:00.000Z",
    });

    const badPath = makeContext({
      operation: "save_runtime_writing_session",
      access: "write",
      payload: {draft: {manuscriptId: "ms-1", openPaths: ["../escape.tex"], activePath: null, cursorState: {}, layoutState: {}}},
    });
    await expect(handlers.save_runtime_writing_session!(badPath.context)).rejects.toMatchObject({
      code: "invalid_input",
      message: "稿件路径无效",
    });
    expect(badPath.calls).toHaveLength(0);

    const saveOk = makeContext({
      operation: "save_runtime_writing_session",
      access: "write",
      payload: {draft: {manuscriptId: "ms-1", openPaths: ["main.tex"], activePath: "main.tex", cursorState: {a: 1}, layoutState: {b: 2}}},
      writes: {"project-session-upsert": 1n},
    });
    await expect(handlers.save_runtime_writing_session!(saveOk.context)).resolves.toBeNull();
    expect(saveOk.calls[0]).toEqual({
      kind: "write",
      statement: "project-session-upsert",
      args: [text("ms-1"), text('["main.tex"]'), text("main.tex"), text('{"a":1}'), text('{"b":2}')],
    });
  });

  it("saves, prunes, lists, and clears recovery drafts with validation", async () => {
    const sha = "a".repeat(64);
    const saveCtx = makeContext({
      operation: "save_runtime_manuscript_recovery_draft",
      access: "write",
      payload: {draft: {manuscriptId: "ms-1", relativePath: "sections/intro.tex", baseSha256: sha, content: "hello"}},
      reads: {
        "project-get": [manuscriptRow("ms-1")],
        "project-draft-get": [[text("ms-1"), text("sections/intro.tex"), text(sha), text("hello"), text("2026-12-04T00:00:00.000Z")]],
      },
      writes: {
        "project-draft-upsert": 1n,
        "project-draft-expire": 0n,
        "project-draft-prune-manuscript": 0n,
        "project-draft-prune-global": 0n,
      },
    });
    await expect(handlers.save_runtime_manuscript_recovery_draft!(saveCtx.context)).resolves.toEqual({
      manuscriptId: "ms-1",
      relativePath: "sections/intro.tex",
      baseSha256: sha,
      content: "hello",
      updatedAt: "2026-12-04T00:00:00.000Z",
    });
    expect(saveCtx.calls.map(item => item.statement)).toEqual([
      "project-get",
      "project-draft-upsert",
      "project-draft-expire",
      "project-draft-prune-manuscript",
      "project-draft-prune-global",
      "project-draft-get",
    ]);
    expect(saveCtx.calls[3]?.args).toEqual([text("ms-1"), int(20n)]);
    expect(saveCtx.calls[4]?.args).toEqual([int(200n)]);

    const badSha = makeContext({
      operation: "save_runtime_manuscript_recovery_draft",
      access: "write",
      payload: {draft: {manuscriptId: "ms-1", relativePath: "main.tex", baseSha256: "short", content: "hello"}},
      reads: {"project-get": [manuscriptRow("ms-1")]},
    });
    await expect(handlers.save_runtime_manuscript_recovery_draft!(badSha.context)).rejects.toMatchObject({
      code: "invalid_input",
      message: "稿件信息无效",
    });

    const clearBad = makeContext({
      operation: "clear_runtime_manuscript_recovery_draft",
      access: "write",
      payload: {manuscriptId: "ms-1", relativePath: "/abs.tex"},
    });
    await expect(handlers.clear_runtime_manuscript_recovery_draft!(clearBad.context)).rejects.toBeInstanceOf(BackendFailure);
  });

  it("reads citation bindings, default bibliography status, and compile runs including timedOut mapping", async () => {
    const bibDefault = makeContext({
      operation: "get_runtime_manuscript_bibliography_status",
      access: "read",
      payload: {manuscriptId: "ms-1"},
      reads: {"project-get": [manuscriptRow("ms-1")], "project-bibliography-status": []},
    });
    await expect(handlers.get_runtime_manuscript_bibliography_status!(bibDefault.context)).resolves.toEqual({
      relativePath: "references.bib",
      contentHash: null,
      generatedAt: null,
      status: "ready",
      warnings: [],
    });

    const compileCtx = makeContext({
      operation: "get_runtime_manuscript_compile_run",
      access: "read",
      payload: {runId: "run-1"},
      reads: {
        "project-compile-get": [[text("run-1"), text("ms-1"), text("pdflatex"), text("timed_out"), text("log"), int(124n), text("t0"), text("t1")]],
        "project-compile-diagnostics": [[text("error"), text("boom"), text("main.tex"), int(12n), nil]],
        "project-compile-artifacts": [[text("pdf"), int(2048n), text("b".repeat(64))]],
      },
    });
    await expect(handlers.get_runtime_manuscript_compile_run!(compileCtx.context)).resolves.toEqual({
      id: "run-1",
      manuscriptId: "ms-1",
      engine: "pdflatex",
      status: "timedOut",
      diagnostics: [{severity: "error", message: "boom", file: "main.tex", line: 12, column: null}],
      artifacts: [{kind: "pdf", byteSize: 2048, contentHash: "b".repeat(64)}],
      rawOutput: "log",
      exitCode: 124,
      startedAt: "t0",
      finishedAt: "t1",
    });

    const missingRun = makeContext({
      operation: "get_runtime_manuscript_compile_run",
      access: "read",
      payload: {runId: "missing"},
      reads: {"project-compile-get": []},
    });
    await expect(handlers.get_runtime_manuscript_compile_run!(missingRun.context)).rejects.toMatchObject({
      code: "compile_run_not_found",
      message: "编译任务不存在",
    });

    const noLatest = makeContext({
      operation: "get_latest_runtime_manuscript_compile_run",
      access: "read",
      payload: {manuscriptId: "ms-1"},
      reads: {"project-compile-latest": []},
    });
    await expect(handlers.get_latest_runtime_manuscript_compile_run!(noLatest.context)).resolves.toBeNull();
  });

  it("omits nextCursor when writing note catalog has no next page and accepts live preparation scope", async () => {
    const orderVersions = {
      collationVersion: "icu4x-2.4.1/zh-CN/kn-primary/v1",
      timeVersion: "rfc3339-utc-ms-floor-v1",
    };
    const makeCatalogContext = (payload: JsonValue, extraReads: Readonly<Record<string, readonly (readonly DataValue[])[]>> = {}) => {
      const base = makeContext({
        operation: "query_runtime_writing_note_catalog",
        access: "read",
        payload,
        reads: {
          "catalog-query-state-version": [[text("writing-note-text/v1"), int(5n)]],
          "catalog-query-timestamp-status": [],
          "catalog-query-ready-all": [],
          "catalog-query-counts-status": [],
          "catalog-query-issues-status": [],
          ...extraReads,
        },
      });
      return {
        ...base.context,
        async callParticipant(participant: string, action: string) {
          if (participant === "core.notes" && action === "catalogOrderVersions") return orderVersions;
          throw new Error(`unexpected participant call: ${participant}.${action}`);
        },
      };
    };

    const emptyPage = await handlers.query_runtime_writing_note_catalog!(makeCatalogContext({
      query: {category: "all", view: "recent", limit: 20},
    }));
    expect(emptyPage).toEqual({items: [], revision: 5, pendingCount: 0, errorCount: 0, issues: []});
    expect(Object.hasOwn(emptyPage as Record<string, unknown>, "nextCursor")).toBe(false);
    expect(decodeWritingNoteCatalogPage(emptyPage, 20)).toEqual({items: [], revision: 5, pendingCount: 0, errorCount: 0, issues: []});

    const populatedPage = await handlers.query_runtime_writing_note_catalog!(makeCatalogContext({
      query: {category: "all", view: "recent", limit: 20},
    }, {
      "catalog-query-ready-all": [[
        text('writing:["ms-1","note-1"]'),
        text("Outline"),
        text("Paper A"),
        text("2026-12-12T00:00:00.000Z"),
        text("active"),
        text("ms-1"),
        text("notes/outline.ranote"),
        text("snippet"),
        text("outline paper a"),
        text("body"),
        int(1797033600000n),
        text("6f75746c696e65"),
        text("7061706572"),
      ]],
    }));
    expect(decodeWritingNoteCatalogPage(populatedPage, 20)).toEqual({
      items: [{
        id: 'writing:["ms-1","note-1"]',
        title: "Outline",
        snippet: "snippet",
        category: "dependent",
        owner: {kind: "manuscript", id: "ms-1", label: "Paper A"},
        updatedAt: "2026-12-12T00:00:00.000Z",
        status: "active",
        isFavorite: false,
        target: {kind: "workspace", resourceId: "ms-1", path: "notes/outline.ranote"},
      }],
      revision: 5,
      pendingCount: 0,
      errorCount: 0,
      issues: [],
    });

    const trashPage = await handlers.query_runtime_writing_note_catalog!(makeCatalogContext({
      query: {category: "all", view: "trash", limit: 20},
    }));
    expect(Object.hasOwn(trashPage as Record<string, unknown>, "nextCursor")).toBe(false);
    expect(decodeWritingNoteCatalogPage(trashPage, 20)).toEqual({items: [], revision: 5, pendingCount: 0, errorCount: 0, issues: []});

    const prepareCtx = makeContext({
      operation: "prepare_runtime_writing_note_catalog",
      access: "write",
      payload: {scope: "live", retryErrors: false},
      reads: {
        "project-note-prepare-pending": [],
        "project-note-prepare-counts": [[int(0n), int(0n)]],
      },
    });
    await expect(handlers.prepare_runtime_writing_note_catalog!(prepareCtx.context)).resolves.toEqual({
      processedCount: 0,
      pendingCount: 0,
      errorCount: 0,
    });
  });
});
