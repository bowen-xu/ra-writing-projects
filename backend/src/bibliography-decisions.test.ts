import {createHash} from "node:crypto";
import {describe, expect, it} from "vitest";
import {parseBibtex} from "../../src/domain/bibliography/citation.ts";
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/plugin-backend";
import {
  bindKeyDecision,
  matchLibraryDecision,
  removeKeysDecision,
  rekeyCanonicalDecision,
  rekeyCheckpointDecision,
  rekeyMappingDecision,
  rekeySourceDecision,
  selectUpdateDecision,
  updateDecision,
  validateDraftDecision,
} from "./bibliography-decisions.ts";
import type {ProjectBibliographyEntry} from "./bibliography-types.ts";
import {WritingError} from "./writing-error.ts";

const sha = (content: string): string => createHash("sha256").update(content).digest("hex");
const ALPHA = "@article{alpha2020,\n  author = {Ada Lovelace},\n  title = {Alpha},\n  journal = {Journal},\n  year = {2020}\n}";
const BETA = "@book{beta-2001,\n  author = {Bob Builder},\n  title = {Beta},\n  publisher = {Press},\n  year = {2001}\n}";

/** The code a rejection is reported with; anything else is a test failure. */
function rejection(run: () => unknown): string {
  try {
    run();
  } catch (cause) {
    if (cause instanceof WritingError) return cause.code();
    throw cause;
  }
  throw new Error("expected a rejection");
}

/** The draft an entry's reader holds: parsed from the whole text of every
 * entry, so its `rawBibtex` is that text rather than the entry's own. */
function currentDraft(text: string, key: string): JsonValue {
  const draft = parseBibtex(text).find(item => item.bibtexKey === key);
  if (draft === undefined) throw new Error(`no draft for ${key}`);
  return {...draft, bibtexKey: key} as unknown as JsonValue;
}

function entry(id: string, key: string, libraryItemId: string | null = null): ProjectBibliographyEntry {
  const text = `@misc{${key},\n  title = {${id}}\n}`;
  return {
    id, manuscriptId: "ms-1", citationKey: key, baseKey: null, originalKey: key, originalBibtex: text, bibtexEntry: text,
    imported: {}, current: {}, libraryItemId, libraryItem: null, paths: ["refs.bib"],
  };
}

describe("entry edit decision", () => {
  it("renders the edited entry from its own text, not from the whole parsed file", () => {
    const whole = `% Imported bibliography\n${ALPHA}\n\n${BETA}\n`;
    const next = updateDecision("alpha2020", ALPHA, null, ALPHA, currentDraft(whole, "alpha2020"), {title: "Alpha Revised"});
    const parsed = parseBibtex(next);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.bibtexKey).toBe("alpha2020");
    expect(parsed[0]?.title).toBe("Alpha Revised");
    // `publisher` belongs to the other entry of the parsed file.
    expect(next).not.toContain("publisher");
    expect(next.trimEnd().endsWith("}")).toBe(true);
  });

  it("keeps the fields of the edited entry that the renderer does not know", () => {
    const raw = "@misc{delta2022,\n  author = {Ann Author},\n  title = {Delta},\n  note = {keep me},\n  keywords = {a {b} c}\n}";
    const next = updateDecision("delta2022", raw, null, raw, currentDraft(raw, "delta2022"), {title: "Delta Revised"});
    // The renderer closes its last field with a comma, which is not repeated.
    expect(next).toContain("title = {Delta {Revised}},note={keep me},keywords={a {b} c}}");
    expect(parseBibtex(next)[0]?.title).toBe("Delta Revised");
  });

  it("rejects a linked entry, a stale text and a draft without a title", () => {
    const selected = currentDraft(ALPHA, "alpha2020");
    expect(rejection(() => updateDecision("alpha2020", ALPHA, "item-1", ALPHA, selected, {title: "Again"}))).toBe("managed_bibliography");
    expect(rejection(() => updateDecision("alpha2020", ALPHA, null, `${ALPHA}\n`, selected, {title: "Again"}))).toBe("file_conflict");
    expect(rejection(() => validateDraftDecision({title: "   "}))).toBe("invalid_bibtex_entry");
    expect(rejection(() => validateDraftDecision({title: 7}))).toBe("invalid_bibtex_entry");
  });

  it("changes only the fields that differ, and needs the library for a linked entry", () => {
    const listed = [{...entry("e-1", "alpha2020"), current: {title: "Alpha", issuedYear: 2020, itemType: "journalArticle"}}];
    expect(selectUpdateDecision("e-1", listed, {title: "Alpha Revised", issuedYear: 2020, itemType: "journalArticle"}, false))
      .toEqual({selected: {title: "Alpha", issuedYear: 2020, itemType: "journalArticle"}, patch: {title: "Alpha Revised"}});
    expect(rejection(() => selectUpdateDecision("missing", listed, {title: "T"}, false))).toBe("invalid_bibtex_entry");
    expect(rejection(() => selectUpdateDecision("e-1", [entry("e-1", "alpha2020", "item-1")], {title: "T"}, false))).toBe("literature_citations_unavailable");
  });
});

describe("citation-key migration decisions", () => {
  const entries = [entry("e-alpha", "alpha2020"), entry("e-beta", "beta-2001")];

  it("rewrites the cite commands of a source", () => {
    expect(rekeySourceDecision("A~\\cite{beta-2001} and \\cite[p.~3]{beta-2001, other}\\nocite{*}", {"beta-2001": "gamma2001"}))
      .toBe("A~\\cite{gamma2001} and \\cite[p.~3]{gamma2001,other}\\nocite{*}");
  });

  it("moves the key of the entry itself and of the keys its text names", () => {
    const moved = rekeyCanonicalDecision("beta-2001", BETA, {"beta-2001": "gamma2001"});
    expect(moved.key).toBe("gamma2001");
    expect(parseBibtex(moved.text)[0]?.bibtexKey).toBe("gamma2001");
    const crossref = rekeyCanonicalDecision("alpha2020", "@article{alpha2020,\n  title = {T},\n  crossref = {beta-2001}\n}", {"beta-2001": "gamma2001"});
    expect(crossref).toEqual({key: "alpha2020", text: "@article{alpha2020,\n  title = {T},\n  crossref = {gamma2001}\n}"});
    expect(rekeyCanonicalDecision("alpha2020", ALPHA, {}).text).toBe(ALPHA);
  });

  it("maps every assignment and lets two entries swap keys", () => {
    const swap = [
      {referenceId: "e-alpha", baseKey: "alpha", from: "alpha2020", to: "beta-2001"},
      {referenceId: "e-beta", baseKey: "beta", from: "beta-2001", to: "alpha2020"},
    ];
    expect(rekeyMappingDecision(swap, entries)).toEqual({"alpha2020": "beta-2001", "beta-2001": "alpha2020"});
    expect(rekeyMappingDecision([{referenceId: "e-alpha", baseKey: "alpha", from: "alpha2020", to: "alpha2020"}], entries)).toEqual({});
  });

  it("rejects an unknown entry, a stale source key and an occupied or malformed target", () => {
    const one = (to: string) => [{referenceId: "e-alpha", baseKey: "alpha", from: "alpha2020", to}];
    expect(rejection(() => rekeyMappingDecision([{referenceId: "missing", baseKey: "x", from: "alpha2020", to: "again2020"}], entries))).toBe("citation_source_not_found");
    expect(rejection(() => rekeyMappingDecision([{referenceId: "e-alpha", baseKey: "alpha", from: "other", to: "again2020"}], entries))).toBe("checkpoint_conflict");
    expect(rejection(() => rekeyMappingDecision(one("beta-2001"), entries))).toBe("invalid_bibtex_entry");
    expect(rejection(() => rekeyMappingDecision(one("not a key"), entries))).toBe("invalid_bibtex_entry");
    expect(rejection(() => rekeyMappingDecision([...one("again2020"), {referenceId: "e-beta", baseKey: "beta", from: "beta-2001", to: "again2020"}], entries))).toBe("invalid_bibtex_entry");
  });

  it("moves a document checkpoint with its source, unless a save is pending or it no longer describes the file", () => {
    const text = "Intro \\cite{beta-2001}.\n";
    const record = {version: 3n, wire: {
      schemaVersion: 1, manuscriptId: "ms-1", relativePath: "main.tex", version: 3, savedVersion: 2, content: text,
      reviewBaseline: "Compare \\cite{beta-2001}.", savedSha256: sha(text), operations: [], saveIntent: null, editorReceipt: null,
    } as Readonly<Record<string, JsonValue>>};
    const input = {manuscriptId: "ms-1", relativePath: "main.tex", text, actualSha256: sha(text), next: "Intro \\cite{gamma2001}.\n", mapping: {"beta-2001": "gamma2001"}};
    expect(rekeyCheckpointDecision({...input, record: null})).toBeNull();
    const moved = rekeyCheckpointDecision({...input, record});
    expect(moved).toMatchObject({version: 4, savedVersion: 4, content: "Intro \\cite{gamma2001}.\n", reviewBaseline: "Compare \\cite{gamma2001}.", savedSha256: sha("Intro \\cite{gamma2001}.\n")});
    const pending = {version: 3n, wire: {...record.wire, saveIntent: {operationId: "op-1", version: 3, expectedSha256: sha("a"), targetSha256: sha("b")}} as Readonly<Record<string, JsonValue>>};
    expect(rejection(() => rekeyCheckpointDecision({...input, record: pending}))).toBe("checkpoint_conflict");
    expect(rejection(() => rekeyCheckpointDecision({...input, text: `${text}% edited`, record}))).toBe("checkpoint_conflict");
    expect(rejection(() => rekeyCheckpointDecision({...input, record: {version: 3n, wire: {...record.wire, relativePath: "other.tex"} as Readonly<Record<string, JsonValue>>}}))).toBe("invalid_input");
    // A source that cites no moved key leaves its checkpoint alone.
    expect(rekeyCheckpointDecision({...input, next: text, mapping: {}, record})).toBeNull();
  });
});

describe("binding, matching and cleanup decisions", () => {
  it("takes the pinned, requested or imported key, in that order, and the first free suffix", () => {
    expect(bindKeyDecision("Ada2020", null, null, [])).toBe("ada2020");
    expect(bindKeyDecision("ada2020", "imported", "pinned", [])).toBe("pinned");
    expect(bindKeyDecision(null, "imported", null, [])).toBe("imported");
    expect(bindKeyDecision("not a key", "also not a key", null, [])).toBe("reference");
    expect(bindKeyDecision("ada2020", null, null, ["Ada2020", "ada20202"])).toBe("ada20203");
  });

  it("removes the imported keys no source cites", () => {
    expect(removeKeysDecision(["a", "b", "c"], ["b", "unknown"])).toEqual(["a", "c"]);
  });

  const item = (id: string, title: string, issuedYear: number | null, familyName: string, doi = ""): JsonValue =>
    ({id, title, issuedYear, doi, creators: [{familyName, givenName: "A.", literalName: "", role: "author"}]}) as unknown as JsonValue;
  const draftRecord = {title: "Alpha: A Study", issuedYear: 2020, doi: "", creators: [{familyName: "Lovelace", givenName: "Ada"}]};
  const draft = draftRecord as unknown as JsonValue;

  it("matches one library item by DOI, or by title, year and first author", () => {
    expect(matchLibraryDecision("10.1/x", draft, true, [item("i-1", "Another title", 1999, "Other", "10.1/X")])).toEqual({some: item("i-1", "Another title", 1999, "Other", "10.1/X")});
    expect(matchLibraryDecision("", draft, false, [item("i-1", "ALPHA a study", 2020, "Lovelace")])).toEqual({some: item("i-1", "ALPHA a study", 2020, "Lovelace")});
    expect(matchLibraryDecision("", draft, false, [item("i-1", "Alpha: A Study", 2021, "Lovelace")])).toBeNull();
    expect(matchLibraryDecision("", draft, false, [item("i-1", "Alpha: A Study", 2020, "Lovelace"), item("i-2", "Alpha A Study", 2020, "lovelace")])).toBeNull();
    expect(matchLibraryDecision("", {...draftRecord, creators: []} as unknown as JsonValue, false, [item("i-1", "Alpha: A Study", 2020, "Lovelace")])).toBeNull();
  });
});
