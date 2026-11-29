import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {spawnSync} from "node:child_process";
import {test} from "node:test";

const builder = "scripts/build-writing-projects-plugin.mjs";

test("the writing plugin delegates to the TypeScript frontend artifact builder", async () => {
  const source = await readFile(builder, "utf8");
  assert.match(source, /buildFrontendPlugin\("writing_projects"\)/u);
  assert.doesNotMatch(source, /build-writing-native-plugin|cargo|rustc/u);
});

test("the writing builder rejects unknown flags before starting a build", () => {
  const result = spawnSync(process.execPath, [builder, "--online"], {encoding: "utf8"});
  assert.equal(result.status, 1);
  assert.match(`${result.stdout}${result.stderr}`, /Usage: node scripts\/build-writing-projects-plugin\.mjs \[--offline\] \[--project-files\]/u);
});
