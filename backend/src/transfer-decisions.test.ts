import {describe, expect, it} from "vitest";
import {BackendFailure} from "@research-assistant/workbench-backend-sdk/plugin-backend";
import {WritingError} from "./writing-error.ts";
import {
  DOCUMENT_MAPPING_MESSAGE,
  RESOURCE_FILE_LIMIT,
  duplicateTitleDecision,
  normalizeResourcesDecision,
  previewCandidatesDecision,
  resourceSourceDecision,
  rootCandidatesDecision,
  selectRootDecision,
  transferRejected,
} from "./transfer-decisions.ts";

/** The decisions the writing host made for imports, duplicates and resource
 * uploads. They read only what they are given; Core brings the files in. */

const entry = (key: string, fields = "title = {A study},\n  year = {2019}"): string => `@article{${key},\n  ${fields}\n}\n`;

/** The refusal a decision throws, as the failure Core reports. */
function refusal(run: () => unknown): BackendFailure {
  try {
    run();
  } catch (cause) {
    if (cause instanceof BackendFailure) return cause;
    throw cause;
  }
  throw new Error("expected a refusal");
}

const ROOT_REFUSAL = "invalid_input";

describe("transfer decisions", () => {
  it("marks a duplicate's title and keeps it within what a manuscript accepts", () => {
    expect(duplicateTitleDecision("Draft")).toBe("Draft（副本）");
    expect([...duplicateTitleDecision("稿".repeat(200))]).toHaveLength(179);
  });

  it("offers the files of a directory an import could start from, up to the original limit", () => {
    const files = ["a.tex", "b.bib", "c.pdf", "d.PNG", "e.bst", "f.sty", "g.cls", "h.aux", "readme.txt"];
    expect(previewCandidatesDecision(files)).toEqual(["a.tex", "b.bib", "e.bst", "f.sty", "g.cls"]);
    expect(previewCandidatesDecision(Array.from({length: 200}, (_, index) => `ch${index}.tex`))).toHaveLength(128);
    expect(RESOURCE_FILE_LIMIT).toBe(256);
  });

  it("finds the TeX files that declare a document class, main.tex first", () => {
    const heads: Readonly<Record<string, string>> = {
      "intro.tex": "\\documentclass{article}",
      "main.tex": "% the paper\n\\documentclass{book}",
      "paper.TEX": "\\Documentclass{article}",
      "refs.tex": "\\input{intro}",
    };
    const files = ["refs.tex", "paper.TEX", "intro.tex", "main.tex", "notes.bib"];
    expect(rootCandidatesDecision(files, file => heads[file] ?? "")).toEqual(["main.tex", "intro.tex"]);
    expect(rootCandidatesDecision(files, () => "")).toEqual([]);
  });

  it("takes the requested root only when it is a candidate", () => {
    expect(selectRootDecision(["intro.tex", "main.tex"], null)).toBe("main.tex");
    expect(selectRootDecision(["paper.tex", "intro.tex"], null)).toBe("paper.tex");
    expect(selectRootDecision(["paper.tex", "intro.tex"], " intro.tex ")).toBe("intro.tex");
    expect(refusal(() => selectRootDecision([], null))).toMatchObject({code: ROOT_REFUSAL, message: "稿件根文件候选为空"});
    expect(refusal(() => selectRootDecision(["paper.tex"], "other.tex"))).toMatchObject({code: ROOT_REFUSAL, message: "稿件根文件不存在"});
    expect(refusal(() => selectRootDecision(["paper.tex"], "../paper.tex")).message).toBe("稿件根文件路径无效");
    expect(refusal(() => selectRootDecision(["paper.tex"], "")).message).toBe("稿件根文件路径无效");
  });

  it("frees the keys an import brings in that the manuscript already uses, and lower-cases the others", () => {
    const sources: (readonly [string, string])[] = [["extra.bib", `${entry("Smith2019")}\n${entry("alpha2019")}`]];
    const plan = normalizeResourcesDecision(sources, ["alpha2019"]);
    expect(plan.mapping).toEqual({Smith2019: "smith2019", alpha2019: "alpha20192"});
    // Only the rename that no existing key forced needs the documents to come along.
    expect(plan.documentMapping).toEqual({Smith2019: "smith2019"});
    expect(plan.files).toHaveLength(1);
    const [path, text] = plan.files[0]!;
    expect(path).toBe("extra.bib");
    expect(text).toContain("@article{smith2019,");
    expect(text).toContain("@article{alpha20192,");
    expect(text).toContain("title = {A study}");
  });

  it("names an invalid key by a digest and keeps the entries that refer to it in step", () => {
    const sources: (readonly [string, string])[] = [["extra.bib", `@misc{2020survey,\n  title = {Survey}\n}\n\n@article{Beta2020,\n  title = {Beta},\n  crossref = {2020survey}\n}\n`]];
    const plan = normalizeResourcesDecision(sources, []);
    expect(plan.mapping["2020survey"]).toMatch(/^reference[0-9a-f]{12}$/u);
    expect(plan.mapping["Beta2020"]).toBe("beta2020");
    expect(plan.files[0]![1]).toContain(`crossref = {${plan.mapping["2020survey"]}}`);
    expect(plan.files[0]![1]).toContain("@article{beta2020,");
  });

  it("refuses keys it cannot read once, instead of importing half a bibliography", () => {
    const sources: (readonly [string, string])[] = [["extra.bib", `${entry("same")}\n${entry("same")}`]];
    expect(() => normalizeResourcesDecision(sources, [])).toThrow(WritingError);
    expect(() => normalizeResourcesDecision(sources, [])).toThrow("BibTeX 导入未完成：duplicate BibTeX key: same");
    expect(() => normalizeResourcesDecision([["extra.bib", "@article{broken,\n  title = {A}\n"]], []))
      .toThrow("BibTeX 导入未完成：BibTeX parser returned no entry");
  });

  it("lets only a project import rename the keys an existing document cites", () => {
    const document = "As shown by \\citep[p.~3]{Smith2019, other} and \\nocite{*}.\n";
    // A rename no existing document names leaves it as it is, spacing included.
    expect(resourceSourceDecision(document, {smith2019: "smith20192"}, true)).toBe(document);
    expect(resourceSourceDecision("\\cite{a, b}\n", {smith2019: "smith20192"}, true)).toBe("\\cite{a, b}\n");
    expect(resourceSourceDecision(document, {Smith2019: "smith20192"}, false)).toContain("\\citep[p.~3]{smith20192,other}");
    expect(() => resourceSourceDecision(document, {Smith2019: "smith20192"}, true))
      .toThrow(`BibTeX 导入未完成：${DOCUMENT_MAPPING_MESSAGE}`);
  });

  it("reports a refused transfer with the code and message it always had", () => {
    const refused = transferRejected("file_too_large", "ZIP 归档检查失败：归档文件超过大小限制。");
    expect(refused).toBeInstanceOf(BackendFailure);
    expect(refused).toMatchObject({code: "file_too_large", message: "ZIP 归档检查失败：归档文件超过大小限制。"});
  });
});
