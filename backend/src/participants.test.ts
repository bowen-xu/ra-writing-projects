import {readdirSync, readFileSync} from "node:fs";
import path from "node:path";
import {describe, expect, it} from "vitest";
import {WRITING_PARTICIPANTS} from "./plugin-data.ts";

// Core refuses a participant a package has not declared when the backend calls it, at the
// call: the unit tests of an operation supply their own participant and say nothing about
// the declaration. This holds the names in the backend's own sources and the declaration
// equal, so no operation names a participant the package does not declare.

const sources = import.meta.dirname;
const DECLARATION = "plugin-data.ts";

/** Every `core.<name>` the backend's sources name as a string literal, by the files naming it. */
function named(): ReadonlyMap<string, readonly string[]> {
  const found = new Map<string, string[]>();
  for (const entry of readdirSync(sources, {withFileTypes: true})) {
    if (!entry.isFile() || !entry.name.endsWith(".ts") || entry.name.endsWith(".test.ts")) continue;
    for (const match of readFileSync(path.join(sources, entry.name), "utf8").matchAll(/(['"`])(core\.[a-z-]+)\1/gu)) {
      const files = found.get(match[2]!) ?? [];
      files.push(entry.name);
      found.set(match[2]!, files);
    }
  }
  return found;
}

describe("the participants the writing backend names", () => {
  const names = named();

  it("are each declared by the package's data", () => {
    const undeclared = [...names].filter(([name]) => !WRITING_PARTICIPANTS.includes(name))
      .map(([name, files]) => `${name}, named by ${files.join(", ")}`);
    expect(undeclared).toEqual([]);
  });

  it("are each named outside the declaration: no participant is declared that nothing calls", () => {
    const unused = WRITING_PARTICIPANTS.filter(name => (names.get(name) ?? []).every(file => file === DECLARATION));
    expect(unused).toEqual([]);
  });

  it("include the records and the receipt of a session's submission, which the preparation settles", () => {
    expect(names.get("core.agent-sessions")).toContain("prepare-writing-submission.ts");
    expect(WRITING_PARTICIPANTS).toContain("core.agent-sessions");
  });
});
