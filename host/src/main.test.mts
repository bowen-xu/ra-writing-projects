import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {mkdtemp, rm} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {test, type TestContext} from "node:test";
import {pathToFileURL} from "node:url";

// The unpacked SDK archive carries no dependencies of its own; the builder
// installs them. Source runs resolve them from the sibling SDK checkout.
const sdkRoot = pathToFileURL(path.join(import.meta.dirname, "../../../../ra-workbench-sdk/")).href;
const resolveSdkDependencies = `data:text/javascript,${encodeURIComponent(`import {registerHooks} from "node:module";
registerHooks({resolve(specifier, context, next) {
  const owner = /\\/\\.dependencies\\/sdk\\/web\\/([^/]+)\\//u.exec(context.parentURL ?? "")?.[1];
  if (owner === undefined || specifier.startsWith(".") || specifier.includes(":")) return next(specifier, context);
  return next(specifier, {...context, parentURL: ${JSON.stringify(sdkRoot)} + "packages/" + owner + "/package.json"});
}});`)}`;
const identity = {protocolVersion: 2, pluginId: "writing_projects", packageKey: "a".repeat(64), instanceId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"};

/** The actual standalone host. Its stdin stays open, as Core keeps it open
 * while a request is in flight. */
async function startHost(t: TestContext) {
  const root = await mkdtemp(path.join(os.tmpdir(), "writing-host-process-"));
  const child = spawn(process.execPath, ["--experimental-strip-types", "--import", resolveSdkDependencies, path.join(import.meta.dirname, "main.mts"), "--project-files-v2"], {cwd: root, stdio: ["pipe", "pipe", "pipe"]});
  const exited = new Promise<number | null>(resolve => {child.once("exit", code => {resolve(code);});});
  t.after(async () => {if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); await exited; await rm(root, {recursive: true, force: true});});
  let output = "", stderr = "";
  child.stderr.on("data", (chunk: Buffer) => {stderr += chunk.toString("utf8");});
  const firstKind = new Promise<string>(resolve => {
    child.stdout.on("data", (chunk: Buffer) => {output += chunk.toString("utf8"); const end = output.indexOf("\n"); if (end >= 0) resolve((JSON.parse(output.slice(0, end)) as {body: {kind: string}}).body.kind);});
  });
  const send = (requestId: string, body: unknown) => {child.stdin.write(`${JSON.stringify({...identity, requestId, body})}\n`);};
  send("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", {kind: "initialize"});
  assert.equal(await Promise.race([firstKind, exited.then(code => `exit ${code}: ${stderr}`)]), "initialized");
  return {send, exited, stderr: () => stderr};
}

test("standalone writing host terminates after a failed request instead of holding it open", {timeout: 20_000}, async t => {
  const host = await startHost(t), requestId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  host.send(requestId, {kind: "projects", operation: "listProjects", snapshot: {relativeHandle: `project-input-${requestId}.json`, byteSize: 1, sha256: "0".repeat(64),
    packageKey: identity.packageKey, instanceId: identity.instanceId, requestId}});
  assert.equal(await host.exited, 2); assert.notEqual(host.stderr(), "");
});

test("standalone writing host shuts down normally", {timeout: 20_000}, async t => {
  const host = await startHost(t);
  host.send("dddddddd-dddd-4ddd-8ddd-dddddddddddd", {kind: "shutdown"});
  assert.equal(await host.exited, 0); assert.equal(host.stderr().replaceAll(/\(node:\d+\) ExperimentalWarning[^\n]*\n|\(Use `node[^\n]*\n/gu, ""), "");
});
