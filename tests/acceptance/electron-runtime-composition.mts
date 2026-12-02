import assert from "node:assert/strict";
import {createServer, type Server} from "node:net";
import {execFileSync} from "node:child_process";
import {cp, mkdir, mkdtemp, readFile, writeFile} from "node:fs/promises";
import path from "node:path";
import {fileURLToPath, pathToFileURL} from "node:url";
import {startElectronDevelopment, type DevelopmentEvent} from "../../../../ra-workbench/scripts/electron-development.mts";
import {RuntimePluginCatalog} from "../../../../ra-workbench/services/core/src/runtime-plugins/index.mts";

const root = path.resolve(import.meta.dirname, "../../../..");
const workbench = path.join(root, "ra-workbench");
const pluginRoots = {
  literature_library: path.join(root, "plugins/ra-literature-library"),
  note_manager: path.join(root, "plugins/ra-note-manager"),
  writing_projects: path.join(root, "plugins/ra-writing-projects"),
} as const;

async function latestPackage(pluginRoot: string): Promise<string> {
  const latest = JSON.parse(await readFile(path.join(pluginRoot, "artifacts/plugin/latest.json"), "utf8")) as {package: string};
  assert.match(latest.package, /^[0-9a-f]{64}\/package$/u);
  return path.join(pluginRoot, "artifacts/plugin", latest.package);
}

async function freePort(): Promise<number> {
  const server: Server = createServer();
  await new Promise<void>((resolve, reject) => {server.once("error", reject); server.listen(0, "127.0.0.1", () => resolve());});
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const port = address.port;
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return port;
}

const compositionDirectory = await mkdtemp(path.join(workbench, ".tmp/stages-4-7-electron-plugin-composition-"));
const noteExportDirectory = path.join(compositionDirectory, "note-export-target");
await mkdir(noteExportDirectory, {recursive: true});
execFileSync(process.execPath, ["scripts/build-core-runtime.mts"], {cwd: workbench, stdio: "inherit"});

const profile = await mkdtemp(path.join(compositionDirectory, "profile-"));
const pluginDirectory = path.join(profile, "plugins");
await mkdir(pluginDirectory, {recursive: true});
const managedSources = Object.fromEntries(await Promise.all(Object.entries(pluginRoots).map(async ([id, pluginRoot]) => [id, await latestPackage(pluginRoot)]))) as Record<string, string>;
// Seed the literature package before Core starts so the normal production
// attachNoteTrace path owns semantic-index and browser-capture capabilities.
await cp(managedSources.literature_library!, path.join(pluginDirectory, "literature_library"), {recursive: true});
const swapSource = path.join(profile, "writing-projects-swap");
await cp(managedSources.writing_projects!, swapSource, {recursive: true});
await writeFile(path.join(swapSource, "entry.js"), `${await readFile(path.join(swapSource, "entry.js"), "utf8")}\n`);
const initialization = {
  identifier: "com.bowenxu.research-assistant.dev", version: "0.8.0", isDebugBuild: false, usesDevelopmentData: true,
  paths: {data: path.join(profile, "data"), configuration: path.join(profile, "configuration"), cache: path.join(profile, "cache"), home: path.join(profile, "home"), resources: workbench, development: profile},
};
await writeFile(path.join(profile, "core-initialization.json"), JSON.stringify(initialization));
const preparation = path.join(profile, "prepare.mjs");
await writeFile(preparation, `
  import {readFile} from 'node:fs/promises';
  import {BootstrapResources} from ${JSON.stringify(pathToFileURL(path.join(workbench, "services/core/lib/src/app/bootstrap-resources.mjs")).href)};
  import {sources} from ${JSON.stringify(pathToFileURL(path.join(workbench, "services/core/lib/src/app/core-sources.mjs")).href)};
  import {RuntimeEvents} from ${JSON.stringify(pathToFileURL(path.join(workbench, "services/core/lib/src/runtime-events.mjs")).href)};
  const options=JSON.parse(await readFile(${JSON.stringify(path.join(profile, "core-initialization.json"))},'utf8'));
  const application={...options,appDataDirectory:()=>options.paths.data,appConfigurationDirectory:()=>options.paths.configuration,runtimeEvents:new RuntimeEvents(()=>undefined)};
  await using resources=new BootstrapResources();const store=await resources.openStore(application,sources()),database=await store.connection();
  try{await database.raw.run('update docling_settings set enabled=0 where id=1');}finally{await database.close();}
`);
execFileSync(process.execPath, ["--no-experimental-strip-types", preparation], {cwd: workbench, stdio: "inherit", env: {...process.env, RESEARCH_ASSISTANT_DEVELOPMENT_DATA_DIRECTORY: initialization.paths.data, RESEARCH_ASSISTANT_RUNTIME_PLUGIN_DIRECTORY: pluginDirectory}});

const events: DevelopmentEvent[] = [];
let owner = await startElectronDevelopment({root: workbench, profile, port: await freePort(), verify: true, onEvent: event => events.push(event)});
let closed = false;
try {
  const deadline = performance.now() + 90_000;
  while (events.every(event => event.kind !== "ready") && performance.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
  assert.ok(events.some(event => event.kind === "ready"), "Electron development process did not report ready");
  const status = await owner.verify("status");
  assert.equal((status as {mode: string}).mode, "desktop");
  // Literature is seeded before Core starts so its semantic-index capability
  // owns the first attach. Re-copying the same package after ready only
  // changes its directory metadata and makes the runtime watcher request a
  // restart, masking the independent note/writing probes below.
  for (const [id, pluginRoot] of Object.entries(pluginRoots)) {
    if (id === "literature_library") continue;
    await cp(await latestPackage(pluginRoot), path.join(pluginDirectory, id), {recursive: true});
  }
  const probes = await owner.verify("probe-runtime-plugin") as {id: string; status?: number; imported?: boolean; error?: string}[];
  assert.equal(probes.length, 3);
  assert.ok(probes.every(probe => probe.status === 200 && probe.imported === true), JSON.stringify(probes));
  await owner.verify("load-runtime-plugins");
  const notePreferences = await owner.verify("note-preferences", undefined, {mode: "set"}) as {
    mode: string; scope: string; explorerOpen: unknown; fullIndex: unknown; persisted: boolean;
  };
  assert.equal(notePreferences.mode, "independent");
  assert.equal(notePreferences.scope, "favorites");
  assert.equal(notePreferences.persisted, true);
  const writingCompile = await owner.verify("writing-compile") as {status: string; pdfBytes: number; forwardPage: number; inversePath: string; inverseLine: number};
  assert.equal(writingCompile.status, "succeeded");
  assert.ok(writingCompile.pdfBytes > 5);
  assert.equal(writingCompile.inversePath, "sections/introduction.tex");
  assert.equal(writingCompile.inverseLine, 1);
  const writingAgent = await owner.verify("writing-agent-bound") as {conversationId: string; proof: string; status: string; metadata: string};
  assert.match(writingAgent.conversationId, /^[a-f0-9-]{36}$/u);
  assert.equal(writingAgent.proof, "agent.conversation.create_bound");
  assert.equal(writingAgent.status, "committed");
  assert.equal(writingAgent.metadata, writingAgent.conversationId);
  const writingAgentCancellation = await owner.verify("writing-agent-history-cancel") as {conversationId: string; resourceId: number; cancelled: boolean; watermark: number};
  assert.match(writingAgentCancellation.conversationId, /^[a-f0-9-]{36}$/u);
  assert.ok(Number.isInteger(writingAgentCancellation.resourceId) && writingAgentCancellation.resourceId >= 0);
  assert.equal(writingAgentCancellation.cancelled, true);
  assert.equal(writingAgentCancellation.watermark, 0);
  const writingHbs = await owner.verify("writing-hbs-commit") as {pageId: string; versionBefore: number; versionAfter: number; receipt: boolean};
  assert.match(writingHbs.pageId, /^[a-f0-9-]{36}$/u);
  assert.equal(writingHbs.versionAfter, writingHbs.versionBefore + 1);
  assert.equal(writingHbs.receipt, true);
  const writingFailure = await owner.verify("writing-compile-failure") as {status: string; diagnosticCount: number; artifactKinds: string[]};
  assert.equal(writingFailure.status, "failed");
  assert.ok(writingFailure.diagnosticCount > 0);
  const literature = await owner.verify("literature-catalog") as {packageKey: string; itemId: string; listed: boolean; fetched: boolean; trashed: boolean; restored: boolean};
  assert.match(literature.packageKey, /^[a-f0-9]{64}$/u);
  assert.match(literature.itemId, /^[a-f0-9-]{36}$/u);
  assert.deepEqual({listed: literature.listed, fetched: literature.fetched, trashed: literature.trashed, restored: literature.restored},
    {listed: true, fetched: true, trashed: true, restored: true});
  const writingBibliography = await owner.verify("writing-bibliography-link", undefined, {packageKey: literature.packageKey, itemId: literature.itemId}) as {manuscriptId: string; literatureItemId: string; citationKey: string; linked: boolean; entryCount: number};
  assert.match(writingBibliography.manuscriptId, /^[a-f0-9-]{36}$/u);
  assert.equal(writingBibliography.literatureItemId, literature.itemId);
  assert.ok(writingBibliography.citationKey.length > 0);
  assert.equal(writingBibliography.linked, true);
  assert.ok(writingBibliography.entryCount >= 1);
  const writingNoteCatalog = await owner.verify("writing-note-catalog") as {manuscriptId: string; noteId: string; processedCount: number; pendingCount: number; errorCount: number; itemId: string; title: string; snippet: string; linked: boolean};
  assert.match(writingNoteCatalog.manuscriptId, /^[a-f0-9-]{36}$/u);
  assert.match(writingNoteCatalog.noteId, /^[a-f0-9-]{36}$/u);
  assert.ok(writingNoteCatalog.processedCount >= 0);
  assert.equal(writingNoteCatalog.pendingCount, 0);
  assert.equal(writingNoteCatalog.errorCount, 0);
  assert.equal(writingNoteCatalog.linked, true);
  assert.ok(writingNoteCatalog.title.length > 0);
  // Let the note workspace finish its first effect subscription before the
  // lifecycle probe publishes the optional-provider removal event.
  await new Promise(resolve => setTimeout(resolve, 250));
  const noteMissingWriting = await owner.verify("note-missing-writing") as {
    pageId: string; coreNoteRetained: boolean; coreNoteVisible: boolean;
    writingMissingDiagnostic: string; writingRestored: boolean;
  };
  assert.match(noteMissingWriting.pageId, /^[a-f0-9-]{36}$/u);
  assert.equal(noteMissingWriting.coreNoteRetained, true);
  assert.equal(noteMissingWriting.coreNoteVisible, true);
  assert.match(noteMissingWriting.writingMissingDiagnostic, /writing_note_catalog_unavailable/u);
  assert.equal(noteMissingWriting.writingRestored, true);
  const literatureChain = await owner.verify("literature-runtime-chain") as {
    agent: {conversationId: string; watermark: number; eventCount: number};
    docling: {state: string};
    semantic: {available: boolean; spaceCount: number; runningJobCount: number; reconciliationRequired: boolean};
    browser: {available: boolean; endpoint: string};
  };
  assert.match(literatureChain.agent.conversationId, /^[a-f0-9-]{36}$/u);
  assert.equal(literatureChain.agent.watermark, 0);
  assert.equal(literatureChain.agent.eventCount, 0);
  assert.equal(typeof literatureChain.docling.state, "string");
  assert.equal(typeof literatureChain.semantic.available, "boolean");
  assert.ok(Number.isInteger(literatureChain.semantic.spaceCount));
  assert.ok(Number.isInteger(literatureChain.semantic.runningJobCount));
  assert.equal(typeof literatureChain.semantic.reconciliationRequired, "boolean");
  assert.match(literatureChain.browser.endpoint, /^http:\/\/127\.0\.0\.1:/u);
  assert.equal(literatureChain.browser.available, true);
  assert.equal(literatureChain.semantic.available, true);
  const runtime = await owner.verify("runtime-plugins") as {labels: string[]; runtimePluginStyles: number};
  assert.ok(runtime.labels.includes("文献"));
  assert.ok(runtime.labels.includes("笔记"));
  assert.ok(runtime.labels.includes("写作"));
  assert.equal(runtime.runtimePluginStyles, 3);
  const liveLiterature = await owner.verify("literature-read", undefined, {packageKey: literature.packageKey, itemId: literature.itemId}) as {packageKey: string; itemId: string; title: string};
  assert.equal(liveLiterature.packageKey, literature.packageKey);
  assert.equal(liveLiterature.itemId, literature.itemId);
  assert.equal(liveLiterature.title, "Synthetic Electron Literature");
  const note = await owner.verify("note-transfer", undefined, {targetDirectory: noteExportDirectory}) as {pageId: string; favorite: boolean; exported: {folderName: string; fileCount: number; assetCount: number}};
  assert.match(note.pageId, /^[a-f0-9-]{36}$/u);
  assert.equal(note.favorite, true);
  assert.deepEqual(note.exported, {folderName: "synthetic-note-export", fileCount: 2, assetCount: 0});
  await owner.verify("deactivate-runtime-plugins", undefined, {pluginIds: ["writing_projects", "note_manager", "literature_library"]});
  const managed = await owner.verify("manage-runtime-plugins", undefined, {sources: managedSources, swapSource, togglePluginId: "note_manager", swapPluginId: "writing_projects"}) as {
    installed: readonly {id: string; packageKey: string}[];
    snapshots: readonly {stage: string; [key: string]: unknown}[];
  };
  assert.deepEqual(managed.installed.map(item => item.id).sort(), ["literature_library", "note_manager", "writing_projects"]);
  assert.deepEqual(managed.snapshots.map(item => item.stage), ["empty", "installed", "disabled", "enabled", "swapped", "uninstalled", "restored", "activated"]);
  const writingRecords = await owner.verify("writing-records-create") as {
    packageKey: string; manuscriptId: string; assetId: string; baseSha256: string;
    sessionPath: string; recoveryPath: string;
  };
  assert.match(writingRecords.packageKey, /^[a-f0-9]{64}$/u);
  assert.match(writingRecords.manuscriptId, /^[a-f0-9-]{36}$/u);
  assert.match(writingRecords.assetId, /^[a-f0-9-]{36}$/u);
  assert.match(writingRecords.baseSha256, /^[a-f0-9]{64}$/u);
  assert.equal(writingRecords.sessionPath, "main.tex");
  assert.equal(writingRecords.recoveryPath, "main.tex");
  await owner.close();
  closed = true;
  const freshCatalog = new RuntimePluginCatalog(pluginDirectory);
  await freshCatalog.attachManagedRoot(path.join(profile, "data/plugins"));
  const freshListing = await freshCatalog.discover();
  await freshCatalog[Symbol.asyncDispose]();
  const freshIds = freshListing.packages.map(item => (item.manifest as {id?: unknown}).id).sort();
  assert.deepEqual(freshIds, ["literature_library", "note_manager", "writing_projects"]);
  const freshWriting = freshListing.packages.find(item => (item.manifest as {id?: unknown}).id === "writing_projects");
  const swapped = managed.snapshots.find(item => item.stage === "swapped");
  assert.equal(freshWriting?.packageKey, swapped?.current);
  // macOS releases Electron's per-profile single-instance lock just after the
  // child exit event; allow that OS handoff before reopening the same profile.
  await new Promise(resolve => setTimeout(resolve, 500));
  const reopenedEvents: DevelopmentEvent[] = [];
  const reopenedOwner = await startElectronDevelopment({root: workbench, profile, port: await freePort(), verify: true,
    onEvent: event => reopenedEvents.push(event)});
  try {
    const deadline = performance.now() + 90_000;
    while (reopenedEvents.every(event => event.kind !== "ready") && performance.now() < deadline)
      await new Promise(resolve => setTimeout(resolve, 50));
    assert.ok(reopenedEvents.some(event => event.kind === "ready"), "Electron cold-reopen process did not report ready");
    const reopenedStatus = await reopenedOwner.verify("status");
    assert.equal((reopenedStatus as {mode: string}).mode, "desktop");
    const reopenedRuntime = await reopenedOwner.verify("runtime-plugins") as {labels: string[]; runtimePluginStyles: number};
    assert.ok(reopenedRuntime.labels.includes("文献"));
    assert.ok(reopenedRuntime.labels.includes("笔记"));
    assert.ok(reopenedRuntime.labels.includes("写作"));
    assert.equal(reopenedRuntime.runtimePluginStyles, 3);
    const reopenedNotePreferences = await reopenedOwner.verify("note-preferences") as {
      mode: string; scope: string; explorerOpen: unknown; fullIndex: unknown; persisted: boolean;
    };
    assert.equal(reopenedNotePreferences.mode, "independent");
    assert.equal(reopenedNotePreferences.scope, "favorites");
    assert.equal(reopenedNotePreferences.persisted, true);
    const reopenedLiterature = await reopenedOwner.verify("literature-read", undefined, {packageKey: literature.packageKey, itemId: literature.itemId}) as {packageKey: string; itemId: string; title: string};
    assert.equal(reopenedLiterature.packageKey, literature.packageKey);
    assert.equal(reopenedLiterature.itemId, literature.itemId);
    assert.equal(reopenedLiterature.title, "Synthetic Electron Literature");
    await reopenedOwner.verify("load-runtime-plugins");
    const reopenedNote = await reopenedOwner.verify("read-note", String(note.pageId)) as {pageId: string; title: string};
    assert.equal(reopenedNote.pageId, note.pageId);
    assert.equal(reopenedNote.title, "Synthetic development restart note");
    const reopenedRecords = await reopenedOwner.verify("writing-records-read", undefined, writingRecords) as {
      packageKey: string; requestedPackageKey: string; manuscriptId: string; sessionRestored: boolean;
      assetRestored: boolean; recoveryRestored: boolean; assetBytes: number; recoveryPath: string;
    };
    assert.equal(reopenedRecords.manuscriptId, writingRecords.manuscriptId);
    assert.equal(reopenedRecords.requestedPackageKey, writingRecords.packageKey);
    assert.match(reopenedRecords.packageKey, /^[a-f0-9]{64}$/u);
    assert.equal(reopenedRecords.sessionRestored, true);
    assert.equal(reopenedRecords.assetRestored, true);
    assert.equal(reopenedRecords.recoveryRestored, true);
    assert.equal(reopenedRecords.assetBytes, 4);
    assert.equal(reopenedRecords.recoveryPath, "main.tex");
  } finally {
    await reopenedOwner.close();
  }
  const result = {status: "passed", runtimePluginViews: ["文献", "笔记", "写作"], runtimePluginStyles: runtime.runtimePluginStyles,
    literatureRuntimeChain: {preinstalledLiterature: true, agent: true, doclingStatus: literatureChain.docling.state, semanticStatus: literatureChain.semantic.available, browserStatus: literatureChain.browser.available},
    notePreferences: {mode: notePreferences.mode, scope: notePreferences.scope, coldReopenRestored: true},
    writingCompile: {status: writingCompile.status, pdfBytes: writingCompile.pdfBytes, forwardPage: writingCompile.forwardPage,
      inversePath: writingCompile.inversePath, inverseLine: writingCompile.inverseLine},
    coreCommandAfterActivation: true, noteTransfer: {listed: true, favorite: note.favorite, exported: note.exported}, noteMissingWriting: {coreNoteRetained: noteMissingWriting.coreNoteRetained, diagnostic: true, writingRestored: noteMissingWriting.writingRestored}, managedPluginLifecycle: managed.snapshots.map(item => item.stage), managedSelectionAfterRestart: true,
    reverseDependencyDeactivation: true, writingRecords: {sessionRestored: true, assetRestored: true, recoveryRestored: true},
    coldReopen: {runtimePluginViews: true, runtimePluginStyles: 3, noteRestored: true, literatureRestored: true, writingRecordsRestored: true},
    readyEvents: events.filter(event => event.kind === "ready").length + reopenedEvents.filter(event => event.kind === "ready").length};
  await writeFile(path.join(compositionDirectory, "result.json"), JSON.stringify(result, null, 2) + "\n");
  console.log(JSON.stringify(result));
} finally {
  if (!closed) {await owner.close(); closed = true;}
}
assert.equal(closed, true);
