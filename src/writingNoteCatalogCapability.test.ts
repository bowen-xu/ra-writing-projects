import {beforeEach, describe, expect, it, vi} from "vitest";
import type {PluginActivationContext, PluginCapabilityContribution} from "@research-assistant/workbench-sdk/activation";
import type {WritingGateway} from "./public/writingGateway";
import type {WritingNoteCatalogGateway} from "@research-assistant/data/notes";
import {activate, configuration, writingProjectsManifest} from "./index";
import {createWritingNoteCatalogCapability} from "./writingNoteCatalogCapability";

const state = vi.hoisted(() => ({resolve: vi.fn<() => WritingGateway>(), records: vi.fn()}));
vi.mock("./features/writing/gateway/browserWritingGateway", () => ({
  get browserWritingGateway(): WritingGateway { return state.resolve(); },
}));
vi.mock("@research-assistant/workbench-sdk/writing-storage", async importOriginal => ({
  ...await importOriginal<object>(), writingRecords: state.records,
}));
// Keep production activation and gateway selection; the three UI roles are not mounted here.
vi.mock("./public/workspace", () => ({WritingWorkspace: () => null}));
vi.mock("./public/fileRuntime", () => ({WritingFileRuntimeProvider: () => null}));
vi.mock("./public/conversationSession", () => ({WritingConversationSession: () => null}));

const query = {category: "all", view: "recent", limit: 20} as const;
const page = {items: [], revision: 7, pendingCount: 2, errorCount: 0, issues: []};
const preparation = {processedCount: 8, pendingCount: 2, errorCount: 0};
function source(catalog?: WritingNoteCatalogGateway): WritingGateway {
  return (catalog ? {noteCatalog: catalog} : {}) as WritingGateway;
}
function projectSource(): WritingGateway {
  return {
    listManuscripts: vi.fn(async () => [{id: "project-1", title: "Project"}]),
    listFiles: vi.fn(async () => [{relativePath: "main.tex", kind: "tex"}]),
  } as unknown as WritingGateway;
}
function catalog() {
  const port = {
    queryWritingNoteCatalog: vi.fn<WritingNoteCatalogGateway["queryWritingNoteCatalog"]>(async function (this: WritingNoteCatalogGateway) {
      expect(this).toBe(port); return page;
    }),
    prepareWritingNoteCatalog: vi.fn<WritingNoteCatalogGateway["prepareWritingNoteCatalog"]>(async function (this: WritingNoteCatalogGateway) {
      expect(this).toBe(port); return preparation;
    }),
  };
  return port;
}
beforeEach(() => {
  state.resolve.mockReset().mockReturnValue(source());
  state.records.mockReset().mockImplementation(() => {throw new Error("unexpected storage initialization");});
});

describe("writing.note-catalog activation", () => {
  it("registers an actual finite lazy service alongside the existing three production roles", async () => {
    const port = catalog();
    state.resolve.mockReturnValue(source(port));
    const provideCapability = vi.fn<(contribution: PluginCapabilityContribution) => {dispose(): void}>(() => ({dispose: vi.fn()}));
    const dispose = vi.fn(async () => {}), registerView = vi.fn(() => ({open: vi.fn(async () => {}), dispose}));
    const cleanup: (() => void | Promise<void>)[] = [];
    const context: PluginActivationContext = {
      pluginId: "writing_projects", apiVersion: 1,
      transport: {packageKey: undefined, request: vi.fn(), prepareSettlement: vi.fn(), isActive: () => false, onClose: () => () => undefined},
      provideCapability, registerView, onDispose: callback => {cleanup.push(callback);},
    };
    activate(context);
    expect(provideCapability).toHaveBeenCalledTimes(2);
    const contribution = provideCapability.mock.calls.find(([value]) => value.id === "writing.note-catalog")?.[0];
    expect(contribution).toMatchObject({id: "writing.note-catalog", version: 1});
    expect(Object.keys(contribution?.service ?? {}).sort()).toEqual(["prepareWritingNoteCatalog", "queryWritingNoteCatalog"]);
    const sources = provideCapability.mock.calls.find(([value]) => value.id === "project.sources")?.[0];
    expect(sources).toMatchObject({id: "project.sources", version: 1});
    expect(Object.keys(sources?.service ?? {}).sort()).toEqual(["listFiles", "listProjects"]);
    expect(registerView).toHaveBeenCalledWith(expect.objectContaining({id: "writing", writing: {
      Runtime: expect.any(Function), Session: expect.any(Function),
    }}));
    expect(state.resolve).not.toHaveBeenCalled();
    expect(state.records).not.toHaveBeenCalled();
    if (!contribution) throw new Error("capability not registered");
    const service = contribution.service as WritingNoteCatalogGateway;
    await expect(service.queryWritingNoteCatalog(query)).resolves.toBe(page);
    await expect(service.prepareWritingNoteCatalog()).resolves.toBe(preparation);
    expect(port.queryWritingNoteCatalog).toHaveBeenCalledExactlyOnceWith(query);
    expect(state.records).not.toHaveBeenCalled();
    if (!sources) throw new Error("source capability not registered");
    const project = projectSource();
    state.resolve.mockReturnValue(project);
    await expect((sources.service as {listProjects(): Promise<unknown>}).listProjects()).resolves.toEqual([{id: "project-1", title: "Project"}]);
    await expect((sources.service as {listFiles(id: string): Promise<unknown>}).listFiles("project-1")).resolves.toEqual([{relativePath: "main.tex", kind: "tex"}]);
    expect(project.listManuscripts).toHaveBeenCalledOnce();
    expect(project.listFiles).toHaveBeenCalledExactlyOnceWith("project-1");
    for (const release of cleanup) await release();
    expect(dispose).toHaveBeenCalledOnce();
  });

  it("declares display text and the exact existing application and resource settings addresses", () => {
    expect(writingProjectsManifest).toMatchObject({displayName: "写作项目", description: expect.any(String),
      provides: expect.arrayContaining([{id: "writing.note-catalog", version: 1}])});
    expect(configuration.legacyStorage).toEqual({outlineVisible: {
      application: "research-assistant:workspace.v1:writing-outline",
      resourcePrefix: "research-assistant:workspace.v1:writing-outline:",
    }});
    expect(configuration.settings[0]).toMatchObject({key: "outlineVisible", defaultValue: true, scopes: ["application", "resource"]});
  });
});

describe("writing.note-catalog forwarding", () => {
  it("forwards query, preparation scope and retry options unchanged to the plugin gateway", async () => {
    const port = catalog(), service = createWritingNoteCatalogCapability();
    state.resolve.mockReturnValue(source(port));
    const options = {scope: "archived", retryErrors: true} as const;
    await expect(service.queryWritingNoteCatalog(query)).resolves.toBe(page);
    await expect(service.prepareWritingNoteCatalog(options)).resolves.toBe(preparation);
    await expect(service.prepareWritingNoteCatalog()).resolves.toBe(preparation);
    expect(port.queryWritingNoteCatalog).toHaveBeenCalledExactlyOnceWith(query);
    expect(port.queryWritingNoteCatalog.mock.calls[0]?.[0]).toBe(query);
    expect(port.prepareWritingNoteCatalog.mock.calls[0]?.[0]).toBe(options);
    expect(port.prepareWritingNoteCatalog).toHaveBeenLastCalledWith(undefined);
    expect(state.records).not.toHaveBeenCalled();
  });

  it("rejects missing catalogs explicitly without querying another capability or initializing storage", async () => {
    const service = createWritingNoteCatalogCapability();
    for (const [operation, pending] of [
      ["queryWritingNoteCatalog", service.queryWritingNoteCatalog(query)],
      ["prepareWritingNoteCatalog", service.prepareWritingNoteCatalog()],
    ] as const) await expect(pending).rejects.toMatchObject({code: "writing_note_catalog_unavailable", capability: "writing.note-catalog", operation});
    expect(state.resolve).toHaveBeenCalledTimes(2);
    expect(state.records).not.toHaveBeenCalled();
  });

  it("preserves original query, preparation, cancellation and synchronous selection failures", async () => {
    const port = catalog(), service = createWritingNoteCatalogCapability();
    state.resolve.mockReturnValue(source(port));
    const conflict = Object.assign(new Error("note_catalog_changed"), {code: "revision_conflict", currentRevision: 19, status: 409, requestId: "synthetic-query"});
    port.queryWritingNoteCatalog.mockRejectedValueOnce(conflict);
    await expect(service.queryWritingNoteCatalog(query)).rejects.toBe(conflict);
    const failure = Object.assign(new Error("preparation failed"), {code: "storage_error", operationId: "synthetic-preparation"});
    port.prepareWritingNoteCatalog.mockRejectedValueOnce(failure);
    await expect(service.prepareWritingNoteCatalog({retryErrors: true})).rejects.toBe(failure);
    const aborted = new DOMException("synthetic cancellation", "AbortError");
    port.queryWritingNoteCatalog.mockRejectedValueOnce(aborted);
    port.prepareWritingNoteCatalog.mockRejectedValueOnce(aborted);
    await expect(service.queryWritingNoteCatalog(query)).rejects.toBe(aborted);
    await expect(service.prepareWritingNoteCatalog()).rejects.toBe(aborted);
    const selection = Object.assign(new Error("writing_gateway_unavailable"), {code: "writing_gateway_unavailable"});
    state.resolve.mockImplementationOnce(() => {throw selection;});
    await expect(service.queryWritingNoteCatalog(query)).rejects.toBe(selection);
    // A synchronous failure must not leave the reentry guard locked.
    await expect(service.queryWritingNoteCatalog(query)).resolves.toBe(page);
  });

  it("rejects both direct and wrapped self-routing instead of recursing", async () => {
    const service = createWritingNoteCatalogCapability();
    state.resolve.mockReturnValue(source(service));
    await expect(service.queryWritingNoteCatalog(query)).rejects.toMatchObject({code: "writing_note_catalog_unavailable"});
    const wrapped: WritingNoteCatalogGateway = {
      queryWritingNoteCatalog: async value => service.queryWritingNoteCatalog(value),
      prepareWritingNoteCatalog: async value => service.prepareWritingNoteCatalog(value),
    };
    state.resolve.mockReturnValue(source(wrapped));
    await expect(service.queryWritingNoteCatalog(query)).rejects.toMatchObject({code: "writing_note_catalog_unavailable"});
    await expect(service.prepareWritingNoteCatalog()).rejects.toMatchObject({code: "writing_note_catalog_unavailable"});
    expect(state.resolve).toHaveBeenCalledTimes(3);
  });

  it("does not serialize or redirect accepted reads and preparation when the selected owner changes", async () => {
    const first = catalog(), second = catalog(), service = createWritingNoteCatalogCapability();
    let finish: (value: typeof page) => void = () => {throw new Error("read not started");};
    first.queryWritingNoteCatalog.mockImplementationOnce(() => new Promise(resolve => {finish = resolve;}));
    state.resolve.mockReturnValue(source(first));
    const pending = service.queryWritingNoteCatalog(query);
    await expect(service.prepareWritingNoteCatalog()).resolves.toBe(preparation);
    state.resolve.mockReturnValue(source(second));
    await expect(service.queryWritingNoteCatalog(query)).resolves.toBe(page);
    finish(page);
    await expect(pending).resolves.toBe(page);
    expect(first.queryWritingNoteCatalog).toHaveBeenCalledOnce();
    expect(second.queryWritingNoteCatalog).toHaveBeenCalledOnce();
  });
});
