/** Shared harness of the writing backend acceptance runs: an isolated Core
 * profile with the built plugin packages and no native operation service, so
 * every operation must run inside the package's own PluginBackend. Data is
 * synthetic and lives under a fresh directory in `/tmp`. */
import assert from 'node:assert/strict';
import {cp, mkdir, mkdtemp, readFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import type {CommandContext} from '../../../../ra-workbench/services/core/src/app/command-context.mts';
import {NodeApplicationHandle} from '../../../../ra-workbench/services/core/src/runtime/app-handle.mts';
import {RuntimeEvents} from '../../../../ra-workbench/services/core/src/runtime-events.mts';
import {AppStore} from '../../../../ra-workbench/services/core/src/storage/app-store.mts';
import {AppStorePorts} from '../../../../ra-workbench/services/core/src/storage/ports.mts';
import {sources} from '../../../../ra-workbench/services/core/src/app/core-sources.mts';
import {attachPluginData, attachWritingContext, configure, DIRECTORY_VARIABLE, type RuntimePluginPlatform} from '../../../../ra-workbench/services/core/src/app/runtime-plugins.mts';
import {RuntimePluginCatalog} from '../../../../ra-workbench/services/core/src/runtime-plugins/index.mts';
import type {PluginData} from '../../../../ra-workbench/services/core/src/plugin-data/declaration.mts';
import {PluginDataService} from '../../../../ra-workbench/services/core/src/plugin-data/service.mts';
import {dispatchPluginOperation} from '../../../../ra-workbench/services/core/src/runtime-plugins/host-operations/index.mts';
import {openNoteProjectionRuntime} from '../../../../ra-workbench/services/core/src/notes/catalog/node-runtime.mts';

export const pluginsRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
export const writingRoot = path.join(pluginsRoot, 'ra-writing-projects');
export const uuid = (digit: string): string => `${digit.repeat(8)}-0000-4000-8000-${digit.repeat(12)}`;
export const at = '2026-12-01T00:00:00.000Z';

export function buildCommandContext(root: string, catalog: RuntimePluginCatalog, dataService: PluginDataService): CommandContext {
  const unavailable = (): never => {throw new Error('TEST_UNEXPECTED_PHYSICAL_PORT');};
  const application = new NodeApplicationHandle({
    identifier: 'com.bowenxu.research-assistant',
    version: '0.8.0',
    isDebugBuild: false,
    usesDevelopmentData: false,
    paths: {
      data: path.join(root, 'data'),
      configuration: path.join(root, 'configuration'),
      cache: path.join(root, 'cache'),
      home: root,
      resources: path.join(root, 'resources'),
      development: root,
    },
    runtimeEvents: new RuntimeEvents(() => undefined),
  });
  application.manage('RuntimePluginCatalog', catalog);
  application.manage('PluginDataService', dataService);
  // Intentionally do NOT register PluginNativeOperationService so every call
  // MUST execute inside the package's own PluginBackend via PluginDataService.
  return {
    application,
    webview: {
      resources: {entries: () => new Map<number, object>().entries(), add: unavailable, get: unavailable, take: unavailable},
      windowResources: {entries: () => new Map<number, object>().entries(), add: unavailable, get: unavailable, take: unavailable},
    } as unknown as CommandContext['webview'],
    attachments: {revealItemsInDirectory: unavailable},
    updates: {check: unavailable, emit: unavailable, restart: unavailable},
    dictionary: {get: unavailable},
    download: {downloadDirectory: unavailable},
    noteExport: {assetResolver: unavailable},
    compile: {agentCompileSynctex: unavailable},
    confirmQuit: unavailable,
  };
}

export type OpReply =
  | {readonly ok: true; readonly value: unknown}
  | {readonly ok: false; readonly error: Record<string, unknown>};

/** Dispatches one operation the way the Workbench gateway does. */
export async function callOp(
  context: CommandContext,
  packageKey: string,
  operation: string,
  payload: Readonly<Record<string, unknown>> = {},
  requestId?: string,
  capability = 'writing.project-files',
): Promise<OpReply> {
  const reply = await dispatchPluginOperation(
    context,
    `wire-${operation}-${requestId ?? 'read'}`,
    Buffer.from(JSON.stringify({packageKey, capability, operation, payload, ...(requestId === undefined ? {} : {requestId})})),
  );
  if (reply.ok) {
    assert.equal(reply.result.kind, 'json');
    return {ok: true, value: JSON.parse(Buffer.from(reply.result.bytes).toString('utf8')) as unknown};
  }
  if (reply.error.kind === 'declared') {
    return {ok: false, error: JSON.parse(Buffer.from(reply.error.bytes).toString('utf8')) as Record<string, unknown>};
  }
  throw new Error(`Unexpected runtime error for ${operation}: ${JSON.stringify(reply.error)}`);
}

/** Copies a plugin's last built package into the profile's plugin directory. */
export async function installBuiltPlugin(packagesDir: string, projectRoot: string, pluginId: string): Promise<void> {
  const pointer = JSON.parse(await readFile(path.join(projectRoot, 'artifacts/plugin/latest.json'), 'utf8')) as {package: string};
  const builtPackage = path.resolve(projectRoot, 'artifacts/plugin', pointer.package);
  const manifest = JSON.parse(await readFile(path.join(builtPackage, 'manifest.json'), 'utf8')) as {formatVersion: number};
  assert.equal(manifest.formatVersion, 3, `${pluginId} package format`);
  await cp(builtPackage, path.join(packagesDir, pluginId), {recursive: true});
}

export interface Profile {
  readonly root: string;
  readonly packagesDir: string;
  readonly packageKey: string;
  readonly installed: readonly {readonly packageKey: string; readonly pluginId: string}[];
}

/** A fresh profile directory with the built writing package, optionally
 * beside the built literature package. */
export async function createProfile(options: {readonly withLiterature?: boolean} = {}): Promise<Profile> {
  const root = await mkdtemp(path.join('/tmp', 'ra-writing-backend-'));
  await mkdir(path.join(root, 'packages'), {recursive: true});
  const packagesDir = path.join(root, 'packages');
  await installBuiltPlugin(packagesDir, writingRoot, 'writing_projects');
  if (options.withLiterature === true) {
    await installBuiltPlugin(packagesDir, path.join(pluginsRoot, 'ra-literature-library'), 'literature_library');
  }
  const listing = await (await discover(packagesDir)).listing;
  const installed = (options.withLiterature === true ? ['literature_library', 'writing_projects'] : ['writing_projects']).map(pluginId => {
    const found = listing.packages.find(item => item.manifest !== null && typeof item.manifest === 'object'
      && 'id' in item.manifest && item.manifest.id === pluginId);
    assert.ok(found, `${pluginId} package discovered`);
    return {packageKey: found.packageKey, pluginId};
  });
  const writing = installed.find(item => item.pluginId === 'writing_projects');
  assert.ok(writing, 'writing_projects package key');
  return {root, packagesDir, packageKey: writing.packageKey, installed};
}

/** A fresh catalog over the profile's packages. A closed runtime disposes
 * the catalog it was opened with, so every open discovers again. */
async function discover(packagesDir: string): Promise<{readonly catalog: RuntimePluginCatalog; readonly listing: Awaited<ReturnType<RuntimePluginCatalog['discover']>>}> {
  const catalog = new RuntimePluginCatalog(packagesDir).withNativeWritingPreview(true);
  return {catalog, listing: await catalog.discover()};
}

export interface Runtime {
  readonly profile: Profile;
  readonly catalog: RuntimePluginCatalog;
  /** The writing package's content-addressed key. */
  readonly packageKey: string;
  readonly dataService: PluginDataService;
  /** What the composition reported about the packages; empty when nothing was composed or reported. */
  readonly reports: readonly string[];
  readonly store: AppStore;
  readonly context: CommandContext;
  /** Shuts the store and the plugin backends down. The profile stays. */
  close(): Promise<void>;
}

/** The platform every composition of these runs uses: its scheme handler is registered and
 * never asked anything; what it reports is collected for the run to inspect. */
function platformOf(root: string, reports: string[]): RuntimePluginPlatform {
  return {protocol: {handle() {}}, resourceDirectory: async () => path.join(root, 'resources'),
    appDataDirectory: async () => path.join(root, 'data'), resolveAsset: async () => null, configuredHeaders: undefined,
    report(message: string) {reports.push(message);}} as unknown as RuntimePluginPlatform;
}

/** Opens the profile's store and plugin data service. Opening the same profile again is a
 * cold reopen. With `compose`, the store is opened as the application composes it at start:
 * `configure`, then what `attachPluginData` composes from the built packages (their data,
 * Agent tools, context sources and kinds of submission), then the writing context
 * `attachWritingContext` binds over the packages. */
export async function openProfile(profile: Profile, options: {readonly compose?: boolean} = {}): Promise<Runtime> {
  const {root} = profile;
  await mkdir(path.join(root, 'data'), {recursive: true});
  const reports: string[] = [];
  if (options.compose === true) {
    const prior = process.env[DIRECTORY_VARIABLE];
    process.env[DIRECTORY_VARIABLE] = profile.packagesDir;
    const app = configure(platformOf(root, reports)), projection = await openNoteProjectionRuntime();
    let opened: AppStore | undefined;
    const release = async () => {
      await app.pluginData.shutdown().catch(() => undefined); await opened?.sharedAgentConnection().close().catch(() => undefined);
      await app.literatureTrace.shutdown().catch(() => undefined); await app.nativePreview.shutdown().catch(() => undefined); projection.close();
      await app.catalog[Symbol.asyncDispose]().catch(() => undefined);
      if (prior === undefined) delete process.env[DIRECTORY_VARIABLE]; else process.env[DIRECTORY_VARIABLE] = prior;
    };
    try {
      const attached = await attachPluginData(app, {...sources(), noteProjectionRuntime: projection});
      opened = await AppStore.openWithPaths(
        {dataDirectory: path.join(root, 'data'), agentConfigurationDirectory: path.join(root, 'configuration')},
        AppStorePorts.withEvents(new RuntimeEvents(() => {}), attached),
      );
      app.pluginData.attach(opened);
      const store = await attachWritingContext(app, opened), dataService = app.pluginData, catalog = app.catalog;
      for (const pkg of profile.installed) {
        const schema = store.pluginSchema(pkg.pluginId);
        assert.equal(schema?.kind, 'ready', schema?.kind === 'refused' ? `${schema.error.code}: ${JSON.stringify(schema.error.details)}` : 'ready');
      }
      return {
        profile, catalog, packageKey: profile.packageKey, dataService, store, reports, context: buildCommandContext(root, catalog, dataService),
        close: release,
      };
    } catch (cause) {await release(); throw cause;}
  }
  const {catalog} = await discover(profile.packagesDir);
  const dataService = new PluginDataService(catalog);
  const declarations: PluginData[] = [];
  for (const pkg of profile.installed) {
    const declaration = await dataService.declaration(pkg.packageKey);
    assert.ok(declaration, `${pkg.pluginId} plugin data declaration loaded`);
    declarations.push(declaration);
  }
  const projection = await openNoteProjectionRuntime();
  const store = await AppStore.openWithPaths(
    {dataDirectory: path.join(root, 'data'), agentConfigurationDirectory: path.join(root, 'configuration')},
    AppStorePorts.withEvents(new RuntimeEvents(() => {}), {...sources(), noteProjectionRuntime: projection, pluginData: declarations}),
  );
  dataService.attach(store);
  for (const pkg of profile.installed) {
    const schema = store.pluginSchema(pkg.pluginId);
    assert.equal(schema?.kind, 'ready', schema?.kind === 'refused' ? `${schema.error.code}: ${JSON.stringify(schema.error.details)}` : 'ready');
  }
  return {
    profile, catalog, packageKey: profile.packageKey, dataService, store, reports, context: buildCommandContext(root, catalog, dataService),
    close: async () => {
      await dataService.shutdown();
      await store.sharedAgentConnection().close();
      await projection.close();
      // The staged writing preview session belongs to the catalog; without
      // this its owner lock stays open until garbage collection.
      await catalog[Symbol.asyncDispose]();
    },
  };
}
