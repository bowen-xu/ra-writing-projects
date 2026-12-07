import assert from "node:assert/strict";
import {mkdtemp, mkdir, readFile, rm, writeFile} from "node:fs/promises";
import {spawnSync} from "node:child_process";
import path from "node:path";
import {tmpdir} from "node:os";
import {test} from "node:test";

const builder = "scripts/build-writing-projects-plugin.mjs";

test("the writing plugin delegates to the TypeScript frontend artifact builder", async () => {
  const source = await readFile(builder, "utf8");
  assert.match(source, /buildFrontendPlugin\(\{/u);
  assert.match(source, /backendEntry:\s*"backend\/src\/main\.ts"/u);
  assert.match(source, /pluginData:\s*WRITING_PLUGIN_DATA/u);
  assert.doesNotMatch(source, /build-writing-native-plugin|cargo|rustc/u);
});

test("the writing builder rejects unknown flags before starting a build", () => {
  const result = spawnSync(process.execPath, [builder, "--online"], {encoding: "utf8"});
  assert.equal(result.status, 1);
  assert.match(`${result.stdout}${result.stderr}`, /Usage: node scripts\/build-writing-projects-plugin\.mjs \[--offline\] \[--project-files\]/u);
});

test("a clean checkout can install SDK artifacts before installing plugin dependencies", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "ra-writing-sdk-bootstrap-"));
  const project = path.join(root, "project"), artifacts = path.join(root, "artifacts");
  try {
    await mkdir(path.join(project, "scripts"), {recursive: true});
    await mkdir(artifacts);
    await writeFile(path.join(project, "scripts/install-sdk.mjs"), await readFile(new URL("./install-sdk.mjs", import.meta.url)));
    await writeFile(path.join(artifacts, "install-sdk.mts"), "console.log('artifact installer ran');\n");
    const run = (...args) => spawnSync(process.execPath, [path.join(project, "scripts/install-sdk.mjs"), artifacts, ...args],
      {cwd: project, encoding: "utf8"});
    const prepared = run("--artifacts-only");
    assert.equal(prepared.status, 0, prepared.stdout + prepared.stderr);
    assert.match(prepared.stdout, /artifact installer ran/u);
    const missing = run();
    assert.notEqual(missing.status, 0);
    assert.match(missing.stderr, /plugin_build_dependency_missing: run pnpm install --frozen-lockfile/u);
    await writeFile(path.join(artifacts, "install-sdk.mts"), "process.exit(23);\n");
    const failed = run("--artifacts-only");
    assert.equal(failed.status, 23);
    assert.doesNotMatch(failed.stderr, /plugin_build_dependency_missing/u);
  } finally {await rm(root, {recursive: true, force: true});}
});
