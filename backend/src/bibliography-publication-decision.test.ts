import {describe, expect, it} from "vitest";
import {contentDecision, MANAGED_HEADER, type PublicationFile} from "./bibliography-publication-decision.ts";

/** The content of a file the bibliography manager maintains. A manuscript
 * duplicated from one whose managed file was adopted again brings that file's
 * header along as support text; the published file still names itself once. */

const ENTRY = "@article{smith2019,\n  title = {A study},\n  year = {2019}\n}";

function published(support: string): string {
  const file: PublicationFile = {
    path: "refs.bib", target: "refs.bib", support, entries: [ENTRY], supplementalEntries: [], supplementalSupport: "",
    automatic: {importedKeys: ["smith2019"], retainedKeys: [], bindings: []},
  };
  const decision = contentDecision(file);
  if (decision.kind !== "content") throw new Error("the automatic entries were supplied");
  return decision.content;
}

describe("publication content", () => {
  it("starts with the managed header and keeps the support text of its sources", () => {
    expect(published("% Imported bibliography")).toBe(`${MANAGED_HEADER}\n% Imported bibliography\n${ENTRY}\n`);
    expect(published("")).toBe(`${MANAGED_HEADER}\n\n${ENTRY}\n`);
  });

  it("carries the header once for a file that was adopted again with it", () => {
    expect(published(MANAGED_HEADER)).toBe(`${MANAGED_HEADER}\n\n${ENTRY}\n`);
    expect(published(`${MANAGED_HEADER}\n${MANAGED_HEADER}\n\n% Imported bibliography`)).toBe(`${MANAGED_HEADER}\n% Imported bibliography\n${ENTRY}\n`);
  });
});
