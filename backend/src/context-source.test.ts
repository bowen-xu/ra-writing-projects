import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import path from "node:path";
import {describe, expect, it} from "vitest";
import {BackendFailure, type DataValue, type JsonValue, type OperationContext} from "@research-assistant/workbench-backend-sdk/plugin-backend";
import {createWritingContextSourceHandler} from "./context-source.ts";
import {CHECK_CONTEXT_MEMBER_OWNER, INVENTORY_CONTEXT_GROUP, LABEL_CONTEXT_RESOURCE, READ_CONTEXT_SOURCE, LIST_CONTEXT_MANUSCRIPTS, SEARCH_CONTEXT_FILES, WRITING_AGENT, WRITING_BACKEND_OPERATIONS, WRITING_PROJECT_FILES_CAPABILITY} from "./operation-specs.ts";
import {WRITING_STATEMENTS} from "./statement-specs.ts";

const root = path.resolve(import.meta.dirname, "..");
const sha = (value: string) => createHash("sha256").update(value).digest("hex");
const text = (value: string): DataValue => ({kind: "text", value});
const integer = (value: bigint): DataValue => ({kind: "integer", value});
const ID = "11111111-1111-4111-8111-111111111111";
const BODY = "\\documentclass{article}\nZephyr rises over the ridge.\n";

function manuscript(status = "active"): readonly DataValue[] {
  return [text(ID), text("__standalone_writing__"), text("Paper"), text("main.tex"), text(status), text("2026-12-01T00:00:00.000Z"), text("2026-12-02T00:00:00.000Z")];
}
function file(pathname = "main.tex", kind = "tex", digest = sha(BODY), body = BODY): readonly DataValue[] {
  return [text(ID), text(pathname), text(kind), integer(BigInt(Buffer.byteLength(body))), text(digest), text("2026-12-02T00:00:00.000Z")];
}

interface Rows {
  readonly current?: readonly (readonly DataValue[])[];
  readonly project?: readonly (readonly DataValue[])[];
  readonly files?: readonly (readonly DataValue[])[];
}
/** One read of `main.tex` over the rows and the disk file the test supplies. */
const REQUEST: JsonValue = {kind: "manuscriptFile", resourceId: ID, path: "main.tex"};
function setup(rows: Rows = {}, disk: string | Error = BODY, request: JsonValue = REQUEST) {
  const asked: string[] = [];
  const context: OperationContext = {
    operation: READ_CONTEXT_SOURCE,
    access: "read",
    payload: {request},
    async read(statement) {
      asked.push(statement);
      if (statement === "project-context-current-file") return [...(rows.current ?? [[text(sha(BODY))]])];
      if (statement === "project-get") return [...(rows.project ?? [manuscript()])];
      if (statement === "project-files") return [...(rows.files ?? [file()])];
      throw new Error(`unexpected statement ${statement}`);
    },
    async write() {throw new Error("a read must not write");},
    async notifyDelete() {throw new Error("a read must not notify a delete");},
    async callParticipant(participant, action, request) {
      asked.push(`${participant}.${action}`);
      expect([participant, action, request]).toEqual(["core.workspace-files", "readText", {adoptedRoot: "manuscripts", scope: ID, relativePath: "source/main.tex"}]);
      if (disk instanceof Error) throw disk;
      return {content: disk, sha256: sha(disk)};
    },
  };
  return {context, asked, read: () => createWritingContextSourceHandler()[READ_CONTEXT_SOURCE]!(context)};
}

/** The read ends with the failure the package declares for it. */
async function refused(read: Promise<unknown>, code: string): Promise<void> {
  let cause: unknown;
  await read.then(() => undefined, (error: unknown) => {cause = error;});
  expect(cause).toBeInstanceOf(BackendFailure);
  expect((cause as BackendFailure).code).toBe(code);
}

describe("the context source of a manuscript file", () => {
  it("is declared as one read operation over one statement that selects the registered digest", () => {
    expect(WRITING_BACKEND_OPERATIONS.filter(op => op.name === READ_CONTEXT_SOURCE)).toEqual([
      {name: READ_CONTEXT_SOURCE, capability: WRITING_PROJECT_FILES_CAPABILITY, access: "read"},
    ]);
    expect(WRITING_STATEMENTS.filter(statement => statement.id === "project-context-current-file")).toEqual([
      {id: "project-context-current-file", path: "data/project-context-current-file.v1.sql", access: "read",
        parameters: [{dataType: "text", nullable: false}, {dataType: "text", nullable: false}], columns: [{dataType: "text", nullable: false}]},
    ]);
    expect(readFileSync(path.join(root, "data/project-context-current-file.v1.sql"), "utf8")).toBe(
      "select sha256 from manuscript_files where manuscript_id=?1 and relative_path=?2 and file_kind in ('tex','bib','style')");
    // The package declares the kinds of context source it answers: the file's
    // content read and the search question over the files, and the directory
    // question over whole manuscripts.
    expect(WRITING_AGENT.contextSources).toEqual([
      {kind: "manuscriptFile", operation: READ_CONTEXT_SOURCE, search: SEARCH_CONTEXT_FILES, label: LABEL_CONTEXT_RESOURCE},
      {kind: "manuscript", directory: LIST_CONTEXT_MANUSCRIPTS, search: SEARCH_CONTEXT_FILES, label: LABEL_CONTEXT_RESOURCE, inventory: INVENTORY_CONTEXT_GROUP, memberOwner: CHECK_CONTEXT_MEMBER_OWNER},
    ]);
  });

  it("states the file as it is on disk, with the identity and revision the Agent context has always used", async () => {
    const {read, asked} = setup();
    expect(await read()).toEqual({
      sourceId: `writing:${sha(`${ID}/main.tex`)}`, kind: "manuscript", resourceId: "main.tex", revision: `sha256:${sha(BODY)}`,
      anchor: JSON.stringify({manuscriptId: ID, diskSha256: sha(BODY), bufferRevision: null, startUtf16: null, endUtf16: null}), text: BODY,
    });
    // The registered digest, the project, its files, then the file itself.
    expect(asked).toEqual(["project-context-current-file", "project-get", "project-files", "core.workspace-files.readText"]);
  });

  it("refuses a file that changed behind the registered digest, and one nobody registered", async () => {
    await refused(setup({current: [[text(sha("an older save"))]]}).read(), "conflict");
    await refused(setup({current: []}).read(), "unavailable");
    await refused(setup({files: []}).read(), "unavailable");
    // The digest is registered, but not as a file a context can read.
    await refused(setup({files: [file("main.tex", "image")]}).read(), "unavailable");
  });

  it("refuses a file of a manuscript that is not active, or missing", async () => {
    await refused(setup({project: [manuscript("archived")]}).read(), "unavailable");
    await refused(setup({project: []}).read(), "unavailable");
  });

  it("refuses a file it cannot read from disk, or that is over the budget of one context", async () => {
    await refused(setup({}, new Error("not_found")).read(), "unavailable");
    const large = "x".repeat(8 * 1024 * 1024 + 1), digest = sha(large);
    await refused(setup({current: [[text(digest)]], files: [file("main.tex", "tex", digest, large)]}, large).read(), "budget");
  });

  it("refuses a source of another kind, or a request it cannot read, before it touches the file", async () => {
    const other = setup({}, BODY, {kind: "note", resourceId: ID});
    await refused(other.read(), "unavailable");
    expect(other.asked).toEqual([]);
    await refused(setup({}, BODY, {kind: "manuscriptFile", resourceId: ID}).read(), "invalid_input");
  });
});

describe("context group inventory", () => {
  it("returns the ordered text paths of the requested manuscript", async () => {
    const asked: string[] = [];
    const context: OperationContext = {
      operation: INVENTORY_CONTEXT_GROUP, access: "read", payload: {request: {question: "inventory", kind: "manuscript", resourceId: ID}},
      async read(statement, args) {asked.push(`${statement} ${JSON.stringify(args)}`); return [[text("chapters/main.tex")], [text("refs.bib")]];},
      async write() {throw new Error("read must not write");}, async notifyDelete() {throw new Error("read must not delete");},
      async callParticipant() {throw new Error("read needs no participant");},
    };
    const handler = createWritingContextSourceHandler()[INVENTORY_CONTEXT_GROUP]!;
    expect(await handler(context)).toEqual({kind: "manuscript", resourceId: ID, members: [
      {id: "chapters/main.tex", label: "chapters/main.tex"}, {id: "refs.bib", label: "refs.bib"},
    ]});
    expect(asked).toEqual([`project-context-text-paths ${JSON.stringify([text(ID)])}`]);
    const hostFilesAsked: string[] = [];
    const hostFilesContext: OperationContext = {
      ...context,
      payload: {request: {question: "inventory", kind: "manuscript", resourceId: ID, hostFiles: true}},
      async read(statement, args) {
        hostFilesAsked.push(`${statement} ${JSON.stringify(args)}`);
        return [file("chapters/main.tex", "tex", "a".repeat(64)), file("figure.png", "image", "b".repeat(64))];
      },
    };
    expect(await handler(hostFilesContext)).toEqual({
      kind: "manuscript",
      resourceId: ID,
      files: [
        {relativePath: "chapters/main.tex", kind: "tex", sha256: "a".repeat(64)},
        {relativePath: "figure.png", kind: "image", sha256: "b".repeat(64)},
      ],
    });
    expect(hostFilesAsked).toEqual([`project-files ${JSON.stringify([text(ID)])}`]);
    await refused(handler({...context, payload: {request: {question: "inventory", kind: "paperGroup", resourceId: ID}}}), "invalid_input");
  });
});

describe("context resource labels", () => {
  it("returns the same identity and distinguishes an absent registered file", async () => {
    const asked: string[] = [];
    const resource = {kind: "manuscriptFile", resourceId: ID, path: "main.tex"};
    const context: OperationContext = {
      operation: LABEL_CONTEXT_RESOURCE, access: "read", payload: {request: {question: "label", resource}},
      async read(statement, args) {asked.push(`${statement} ${JSON.stringify(args)}`); return [[text("main.tex")]];},
      async write() {throw new Error("read must not write");}, async notifyDelete() {throw new Error("read must not delete");},
      async callParticipant() {throw new Error("read needs no participant");},
    };
    const handler = createWritingContextSourceHandler()[LABEL_CONTEXT_RESOURCE]!;
    expect(await handler(context)).toEqual({resource, label: "main.tex"});
    expect(asked).toEqual([`project-context-file-label ${JSON.stringify([text(ID), text("main.tex")])}`]);
    expect(await handler({...context, async read() {return [];}})).toEqual({resource, label: null});
  });
});

describe("context member owner", () => {
  it("accepts valid text, bibliography, and style paths and rejects non-text or invalid paths", async () => {
    const handler = createWritingContextSourceHandler()[CHECK_CONTEXT_MEMBER_OWNER]!;
    const makeContext = (payload: JsonValue): OperationContext => ({
      operation: CHECK_CONTEXT_MEMBER_OWNER, access: "read", payload,
      async read() {throw new Error("memberOwner needs no SQL");},
      async write() {throw new Error("read must not write");},
      async notifyDelete() {throw new Error("read must not delete");},
      async callParticipant() {throw new Error("read needs no participant");},
    });
    expect(await handler(makeContext({request: {question: "memberOwner", kind: "manuscript", resourceId: ID, memberId: "chapters/intro.tex"}})))
      .toEqual({kind: "manuscript", resourceId: ID, memberId: "chapters/intro.tex", allowed: true});
    expect(await handler(makeContext({request: {question: "memberOwner", kind: "manuscript", resourceId: ID, memberId: "refs.bib"}})))
      .toEqual({kind: "manuscript", resourceId: ID, memberId: "refs.bib", allowed: true});
    expect(await handler(makeContext({request: {question: "memberOwner", kind: "manuscript", resourceId: ID, memberId: "figure.png"}})))
      .toEqual({kind: "manuscript", resourceId: ID, memberId: "figure.png", allowed: false});
    expect(await handler(makeContext({request: {question: "memberOwner", kind: "manuscript", resourceId: ID, memberId: "../escape.tex"}})))
      .toEqual({kind: "manuscript", resourceId: ID, memberId: "../escape.tex", allowed: false});
    await refused(handler(makeContext({request: {question: "memberOwner", kind: "paperGroup", resourceId: ID, memberId: "main.tex"}})), "invalid_input");
  });
});

describe("the context resource search over the manuscript files", () => {
  /** One search over the rows the test supplies; nothing else may be asked of Core. */
  function search(request: JsonValue, rows: readonly (readonly DataValue[])[] = []) {
    const asked: string[] = [];
    const context: OperationContext = {
      operation: SEARCH_CONTEXT_FILES,
      access: "read",
      payload: {request},
      async read(statement, args) {
        asked.push(`${statement} ${JSON.stringify(args)}`);
        return statement === "project-context-file-search" ? [...rows] : [];
      },
      async write() {throw new Error("a read must not write");},
      async notifyDelete() {throw new Error("a read must not notify a delete");},
      async callParticipant() {throw new Error("the search asks no participant");},
    };
    return {asked, read: () => createWritingContextSourceHandler()[SEARCH_CONTEXT_FILES]!(context)};
  }
  const row = (id: string, path: string, title: string): readonly DataValue[] => [text(id), text(path), text(title)];
  const REQUEST: JsonValue = {question: "search", kind: "manuscriptFile", query: "main"};

  it("is declared as one read operation over one statement, the search the Workbench ran over the same tables", () => {
    expect(WRITING_BACKEND_OPERATIONS.filter(op => op.name === SEARCH_CONTEXT_FILES)).toEqual([
      {name: SEARCH_CONTEXT_FILES, capability: WRITING_PROJECT_FILES_CAPABILITY, access: "read"},
    ]);
    const column = {dataType: "text", nullable: false};
    expect(WRITING_STATEMENTS.filter(statement => statement.id === "project-context-file-search")).toEqual([
      {id: "project-context-file-search", path: "data/project-context-file-search.v1.sql", access: "read", parameters: [column], columns: [column, column, column]},
    ]);
    expect(readFileSync(path.join(root, "data/project-context-file-search.v1.sql"), "utf8")).toBe(
      "select m.id, f.relative_path, m.title\n" +
      "         from manuscripts m join manuscript_files f on f.manuscript_id=m.id\n" +
      "         where m.status='active' and f.file_kind in ('tex','bib','style')\n" +
      "           and instr(lower(m.title||' '||f.relative_path),lower(?1))>0\n" +
      "         order by m.updated_at desc,f.relative_path limit 60\n");
  });

  it("answers with each file as the context names it, in the statement's order, with the label the search always gave", async () => {
    const {read, asked} = search(REQUEST, [row(ID, "chapters/main.tex", "Paper"), row(ID, "main.tex", "Paper")]);
    expect(await read()).toEqual({candidates: [
      {resource: {kind: "manuscriptFile", resourceId: ID, path: "chapters/main.tex"}, label: "Paper · chapters/main.tex"},
      {resource: {kind: "manuscriptFile", resourceId: ID, path: "main.tex"}, label: "Paper · main.tex"},
    ]});
    // The query is the statement's one bound parameter.
    expect(asked).toEqual(['project-context-file-search [{"kind":"text","value":"main"}]']);
  });

  it("answers with no candidate when no file matches", async () => {
    expect(await search(REQUEST).read()).toEqual({candidates: []});
  });

  it("answers manuscript group catalog search with each active manuscript and its ordered text parts", async () => {
    const asked: string[] = [];
    const context: OperationContext = {
      operation: SEARCH_CONTEXT_FILES,
      access: "read",
      payload: {request: {question: "search", kind: "manuscript", query: "Needle"}},
      async read(statement, args) {
        asked.push(`${statement} ${JSON.stringify(args)}`);
        if (statement === "project-context-catalog") return [[text(ID), text("Needle Project")]];
        if (statement === "project-context-text-paths") return [[text("chapters/main.tex")], [text("refs.bib")]];
        return [];
      },
      async write() {throw new Error("a read must not write");},
      async notifyDelete() {throw new Error("a read must not notify a delete");},
      async callParticipant() {throw new Error("the search asks no participant");},
    };
    const handler = createWritingContextSourceHandler()[SEARCH_CONTEXT_FILES]!;
    expect(await handler(context)).toEqual({
      candidates: [{
        label: "Needle Project",
        resource: {
          kind: "manuscript",
          resourceId: ID,
          newMemberAccess: "readWrite",
          groupAccess: "readWrite",
          parts: [
            {resource: {kind: "manuscriptFile", resourceId: ID, path: "chapters/main.tex"}, label: "chapters/main.tex", selected: true, access: "readWrite"},
            {resource: {kind: "manuscriptFile", resourceId: ID, path: "refs.bib"}, label: "refs.bib", selected: true, access: "readWrite"},
          ],
        },
      }],
    });
    expect(asked).toEqual([
      'project-context-catalog [{"kind":"text","value":"Needle"}]',
      `project-context-text-paths ${JSON.stringify([text(ID)])}`,
    ]);
  });

  it("refuses another question or kind, a query it cannot read, and one over the bound, before it reads", async () => {
    // Another question, or a question about another kind: not this package's to answer.
    const others: readonly JsonValue[] = [{question: "search", kind: "paper", query: "x"}, {question: "search", query: "x"}, {question: "list"}, {question: "title", id: ID}];
    for (const request of others) {
      const {read, asked} = search(request);
      await refused(read(), "unavailable");
      expect(asked).toEqual([]);
    }
    // A query that is not text.
    const unreadable: readonly JsonValue[] = [{question: "search", kind: "manuscriptFile", query: 7}, {question: "search", kind: "manuscriptFile"}];
    for (const request of unreadable) {
      const {read, asked} = search(request);
      await refused(read(), "invalid_input");
      expect(asked).toEqual([]);
    }
    const {read, asked} = search({question: "search", kind: "manuscriptFile", query: "x".repeat(513)});
    await refused(read(), "invalid_input");
    expect(asked).toEqual([]);
  });
});
