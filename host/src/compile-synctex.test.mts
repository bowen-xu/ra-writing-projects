import assert from "node:assert/strict";
import {test} from "node:test";
import {parseInverseCandidates} from "./compile-synctex.mts";

test("SyncTeX inverse candidates map unknown negative columns to null", () => {
  assert.deepEqual(parseInverseCandidates(`Input:main.bbl\nInput:sections/introduction.tex\nLine:1\nColumn:-1\n`), {
    items: [{input: "sections/introduction.tex", line: 1, column: null}], generatedInput: true,
  });
});
