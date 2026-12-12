import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import path from "node:path";
import {RuntimePluginCatalog} from "../../../../ra-workbench/services/core/src/runtime-plugins/index.mts";
import {resolveRuntimePluginDiscovery, createRuntimePluginLoader} from "../../../../ra-workbench/apps/web/src/core/runtime/plugins/loader.ts";
import {desktopCoreCapabilities} from "../../../../ra-workbench/apps/web/src/app/coreCapabilities.ts";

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

const catalogRoot = path.join(workbench, ".tmp/stages-4-7-composition-acceptance", "plugins");
const {mkdir, cp, rm} = await import("node:fs/promises");
await rm(catalogRoot, {recursive: true, force: true});
await mkdir(catalogRoot, {recursive: true});
for (const [id, directory] of Object.entries(pluginRoots)) await cp(await latestPackage(directory), path.join(catalogRoot, id), {recursive: true});

const catalog = new RuntimePluginCatalog(catalogRoot);
try {
  const listing = await catalog.discover();
  assert.deepEqual(new Set(listing.packages.map(({manifest}) => manifest.id)), new Set(Object.keys(pluginRoots)));
  const discovered = {packages: listing.packages.map(({packageKey, manifest}) => ({
    packageKey,
    // The Electron command transport returns ordinary JSON numbers; Core's
    // internal JsonValue uses BigInt for the same integer tokens.
    manifest: toTransportJson(manifest),
  }))};
  const resolution = resolveRuntimePluginDiscovery(discovered, desktopCoreCapabilities);
  const resolvedIds = resolution.packages.map(({manifest}) => manifest.id);
  assert.deepEqual(new Set(resolvedIds), new Set(["literature_library", "writing_projects", "note_manager"]));
  assert.ok(resolvedIds.indexOf("literature_library") < resolvedIds.indexOf("writing_projects"));
  assert.equal(resolution.unavailableOptional.length, 0);
  assert.ok(resolution.bindings.some(binding => binding.pluginId === "writing_projects" && binding.capabilityId === "source.citations"));
  const writingManifest = resolution.packages.find(({manifest}) => manifest.id === "writing_projects")?.manifest;
  assert.ok(writingManifest?.provides?.some(capability => capability.id === "note.catalog-sources" && capability.version === 1));
  assert.ok(writingManifest?.activationEvents?.includes("onCapability:note.catalog-sources"));

  // The writing plugin must remain usable when the optional literature
  // provider is absent. Exercise the same production resolver/loader path
  // with a catalog containing only the writing package; the missing provider
  // becomes an explicit diagnostic and never blocks Core capabilities or
  // module loading.
  const writingOnly = {packages: discovered.packages.filter(item => item.manifest.id === "writing_projects")};
  const writingOnlyResolution = resolveRuntimePluginDiscovery(writingOnly, desktopCoreCapabilities);
  assert.deepEqual(writingOnlyResolution.packages.map(({manifest}) => manifest.id), ["writing_projects"]);
  assert.ok(writingOnlyResolution.unavailableOptional.some(diagnostic =>
    diagnostic.code === "plugin_dependency_missing" && diagnostic.pluginId === "writing_projects" && diagnostic.dependencyId === "literature_library"));
  assert.ok(writingOnlyResolution.unavailableOptional.some(diagnostic =>
    diagnostic.code === "plugin_capability_missing" && diagnostic.pluginId === "writing_projects" && diagnostic.capabilityId === "source.citations"));
  const writingOnlyImports: string[] = [];
  const writingOnlyLoader = createRuntimePluginLoader({
    gateway: {discover: async () => writingOnly},
    coreCapabilities: desktopCoreCapabilities,
    importModule: async entryUrl => {writingOnlyImports.push(entryUrl); return {activate() {}, deactivate() {}};},
  });
  const writingOnlyLoaded = await writingOnlyLoader.load();
  assert.deepEqual(writingOnlyLoaded.plugins.map(plugin => plugin.manifest.id), ["writing_projects"]);
  assert.equal(writingOnlyImports.length, 1);
  assert.ok(writingOnlyLoaded.unavailableOptional.some(diagnostic =>
    diagnostic.code === "plugin_capability_missing" && diagnostic.capabilityId === "source.citations"));

  const imports: string[] = [];
  const loader = createRuntimePluginLoader({
    gateway: {discover: async () => discovered},
    coreCapabilities: desktopCoreCapabilities,
    importModule: async entryUrl => {imports.push(entryUrl); return {activate() {}};},
  });
  const loaded = await loader.load();
  const loadedIds = loaded.plugins.map(plugin => plugin.manifest.id);
  assert.deepEqual(new Set(loadedIds), new Set(["literature_library", "writing_projects", "note_manager"]));
  assert.ok(loadedIds.indexOf("literature_library") < loadedIds.indexOf("writing_projects"));
  assert.equal(imports.length, 3);
  for (const plugin of loaded.plugins) {
    const parsed = new URL(plugin.entryUrl);
    assert.equal(parsed.protocol, "ra-workbench:");
    assert.equal(parsed.hostname, "app");
    const prefix = `/plugins/${plugin.packageKey}/`;
    assert.ok(parsed.pathname.startsWith(prefix));
    const relative = parsed.pathname.slice(prefix.length);
    const resource = await catalog.resource(plugin.packageKey!, relative);
    assert.ok(resource.bytes.byteLength > 0);
    for (const style of plugin.styles) {
      const styleUrl = new URL(style);
      assert.equal(styleUrl.protocol, "ra-workbench:");
      assert.ok(styleUrl.pathname.startsWith(prefix));
      assert.ok((await catalog.resource(plugin.packageKey!, styleUrl.pathname.slice(prefix.length))).bytes.byteLength > 0);
    }
  }
  console.log(JSON.stringify({status: "passed", packages: loaded.plugins.map(({manifest, packageKey}) => ({id: manifest.id, packageKey})),
    activationOrder: loaded.plugins.map(({manifest}) => manifest.id), bindings: loaded.bindings.length, unavailableOptional: loaded.unavailableOptional.length,
    coreResourceOrigin: "ra-workbench://app"}));
} finally {
  await catalog[Symbol.asyncDispose]();
}

function toTransportJson(value: unknown): unknown {
  if (typeof value === "bigint") return Number(value);
  if (Array.isArray(value)) return value.map(toTransportJson);
  if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, toTransportJson(item)]));
  return value;
}
