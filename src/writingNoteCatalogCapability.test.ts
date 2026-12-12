import {beforeEach, describe, expect, it, vi} from "vitest";
import type {NoteIndexItem} from "@research-assistant/core/notes";
import type {PluginActivationContext, PluginCapabilityContribution} from "@research-assistant/workbench-sdk/activation";
import type {NoteCatalogSourceProvider} from "@research-assistant/workbench-sdk/domain-capabilities";
import type {WritingGateway} from "./public/writingGateway";
import type {WritingNoteCatalogGateway, WritingNoteCatalogPage} from "./features/writing/storage/writingCatalogCodecs";
import {activate, configuration, writingProjectsManifest} from "./index";
import {createWritingNoteCatalogCapability} from "./writingNoteCatalogCapability";

const state = vi.hoisted(() => ({
  resolve: vi.fn<() => WritingGateway>(),
  navigateSource: vi.fn<(href: string) => Promise<undefined>>(async () => undefined),
}));
vi.mock("./features/writing/gateway/browserWritingGateway", () => ({
  get browserWritingGateway(): WritingGateway { return state.resolve(); },
}));
vi.mock("@research-assistant/workbench-sdk/source-navigation", () => ({
  navigateSource: (href: string) => state.navigateSource(href),
}));
// Keep production activation and gateway selection; the three UI roles are not mounted here.
vi.mock("./public/workspace", () => ({WritingWorkspace: () => null}));
vi.mock("./public/fileRuntime", () => ({WritingFileRuntimeProvider: () => null}));
vi.mock("./public/conversationSession", () => ({WritingConversationSession: () => null, WritingBoundConversationSession: () => null}));

const query = {category: "all", view: "recent", limit: 20} as const;
const sampleItem: NoteIndexItem = {
  id: 'writing:["ms/1","note-1"]',
  title: "Draft note",
  snippet: "snippet",
  category: "dependent",
  owner: {kind: "manuscript", id: "ms/1", label: "Paper A"},
  updatedAt: "2026-12-12T00:00:00.000Z",
  status: "active",
  isFavorite: false,
  target: {kind: "workspace", resourceId: "ms/1", path: "notes/ch 1/intro.ranote"},
};
const page: WritingNoteCatalogPage = {
  items: [sampleItem],
  revision: 7,
  pendingCount: 2,
  errorCount: 1,
  issues: [{manuscriptId: "ms/1", path: "notes/broken.ranote", cause: "invalid_json"}],
};
const expectedExternalPage = {
  items: [sampleItem],
  revision: 7,
  pendingCount: 2,
  errorCount: 1,
  issues: [{sourceId: "ms/1", path: "notes/broken.ranote", cause: "invalid_json"}],
};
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
  state.navigateSource.mockReset().mockResolvedValue(undefined);
});

describe("note.catalog-sources activation", () => {
  it("registers an actual finite lazy service alongside the existing three production roles", async () => {
    const port = catalog();
    state.resolve.mockReturnValue(source(port));
    const capabilityDisposers = new Map<string, ReturnType<typeof vi.fn>>();
    const provideCapability = vi.fn<(contribution: PluginCapabilityContribution) => {dispose(): void}>(contribution => {
      const disposeCapability = vi.fn();
      capabilityDisposers.set(contribution.id, disposeCapability);
      return {dispose: disposeCapability};
    });
    const dispose = vi.fn(async () => {}), registerView = vi.fn<PluginActivationContext["registerView"]>(() => ({open: vi.fn(async () => {}), dispose}));
    const cleanup: (() => void | Promise<void>)[] = [];
    const context: PluginActivationContext = {
      pluginId: "writing_projects", apiVersion: 1,
      transport: {packageKey: undefined, request: vi.fn(), prepareSettlement: vi.fn(), isActive: () => false, onClose: () => () => undefined},
      provideCapability, registerView, onDispose: callback => {cleanup.push(callback);},
    };
    activate(context);
    expect(provideCapability).toHaveBeenCalledTimes(2);
    const contribution = provideCapability.mock.calls.find(([value]) => value.id === "note.catalog-sources")?.[0];
    expect(contribution).toMatchObject({id: "note.catalog-sources", version: 1});
    expect(Object.keys(contribution?.service ?? {}).sort()).toEqual(["open", "prepare", "query", "subscribe"]);
    const sources = provideCapability.mock.calls.find(([value]) => value.id === "project.sources")?.[0];
    expect(sources).toMatchObject({id: "project.sources", version: 1});
    expect(Object.keys(sources?.service ?? {}).sort()).toEqual(["listFiles", "listProjects"]);
    expect(registerView).toHaveBeenCalledWith(expect.objectContaining({id: "writing", editor: {
      Runtime: expect.any(Function), Session: expect.any(Function),
    }}));
    const registered = registerView.mock.calls[0]?.[0];
    expect(registered?.writing).toBeUndefined();
    expect(registered?.sessions).toEqual([{kind: "manuscript", Session: expect.any(Function)}]);
    expect(registered?.sessionOwner?.Runtime).toBe(registered?.editor?.Runtime);
    expect(state.resolve).not.toHaveBeenCalled();
    if (!contribution) throw new Error("capability not registered");
    const service = contribution.service as NoteCatalogSourceProvider;
    await expect(service.query(query)).resolves.toEqual(expectedExternalPage);
    await expect(service.prepare?.()).resolves.toBe(preparation);
    expect(port.queryWritingNoteCatalog).toHaveBeenCalledExactlyOnceWith(query);
    if (!sources) throw new Error("source capability not registered");
    const project = projectSource();
    state.resolve.mockReturnValue(project);
    await expect((sources.service as {listProjects(): Promise<unknown>}).listProjects()).resolves.toEqual([{id: "project-1", title: "Project"}]);
    await expect((sources.service as {listFiles(id: string): Promise<unknown>}).listFiles("project-1")).resolves.toEqual([{relativePath: "main.tex", kind: "tex"}]);
    expect(project.listManuscripts).toHaveBeenCalledOnce();
    expect(project.listFiles).toHaveBeenCalledExactlyOnceWith("project-1");
    for (const release of cleanup) await release();
    expect(dispose).toHaveBeenCalledOnce();
    expect(capabilityDisposers.get("note.catalog-sources")).toHaveBeenCalledOnce();
    expect(capabilityDisposers.get("project.sources")).toHaveBeenCalledOnce();
  });

  it("declares display text, note.catalog-sources capability, and settings addresses", () => {
    expect(writingProjectsManifest).toMatchObject({
      displayName: "写作项目",
      description: expect.any(String),
      activationEvents: expect.arrayContaining(["onCapability:note.catalog-sources"]),
      provides: expect.arrayContaining([{id: "note.catalog-sources", version: 1}]),
    });
    expect(writingProjectsManifest.activationEvents).not.toContain("onCapability:writing.note-catalog");
    expect(configuration.legacyStorage).toEqual({outlineVisible: {
      application: "research-assistant:workspace.v1:writing-outline",
      resourcePrefix: "research-assistant:workspace.v1:writing-outline:",
    }});
    expect(configuration.settings[0]).toMatchObject({key: "outlineVisible", defaultValue: true, scopes: ["application", "resource"]});
  });
});

describe("note.catalog-sources provider behavior", () => {
  it("forwards query and preparation options and adapts issues and legacy targets", async () => {
    const port = catalog(), service = createWritingNoteCatalogCapability();
    state.resolve.mockReturnValue(source(port));
    const options = {scope: "archived", retryErrors: true} as const;
    await expect(service.query(query)).resolves.toEqual(expectedExternalPage);
    await expect(service.prepare?.(options)).resolves.toBe(preparation);
    await expect(service.prepare?.()).resolves.toBe(preparation);
    expect(port.queryWritingNoteCatalog).toHaveBeenCalledExactlyOnceWith(query);
    expect(port.queryWritingNoteCatalog.mock.calls[0]?.[0]).toBe(query);
    expect(port.prepareWritingNoteCatalog.mock.calls[0]?.[0]).toBe(options);
    expect(port.prepareWritingNoteCatalog).toHaveBeenLastCalledWith(undefined);

    port.queryWritingNoteCatalog.mockResolvedValueOnce({
      ...page,
      nextCursor: "cursor-1",
      items: [{
        ...sampleItem,
        target: {kind: "writing", manuscriptId: "ms/1", path: "notes/ch 1/intro.ranote"} as unknown as NoteIndexItem["target"],
      }],
    });
    await expect(service.query(query)).resolves.toEqual({...expectedExternalPage, nextCursor: "cursor-1"});
  });

  it("opens writing notes through source://writings navigation and rejects non-workspace targets", async () => {
    const service = createWritingNoteCatalogCapability();
    await service.open(sampleItem);
    expect(state.navigateSource).toHaveBeenCalledExactlyOnceWith("source://writings/ms%2F1/notes/ch%201/intro.ranote");
    await expect(service.open({...sampleItem, target: {kind: "page", pageId: "p-1" as never}}))
      .rejects.toMatchObject({code: "invalid_input", capability: "note.catalog-sources", operation: "open"});
  });

  it("subscribes to writing-notes-changed events and stops after unsubscribe", () => {
    const target = new EventTarget();
    vi.stubGlobal("window", target);
    try {
      const service = createWritingNoteCatalogCapability();
      const listener = vi.fn();
      const unsubscribe = service.subscribe?.(listener);
      expect(typeof unsubscribe).toBe("function");
      target.dispatchEvent(new Event("research-assistant:writing-notes-changed"));
      expect(listener).toHaveBeenCalledTimes(1);
      if (typeof unsubscribe === "function") unsubscribe();
      target.dispatchEvent(new Event("research-assistant:writing-notes-changed"));
      expect(listener).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("rejects missing catalogs explicitly without querying another capability or initializing storage", async () => {
    const service = createWritingNoteCatalogCapability();
    for (const [operation, pending] of [
      ["query", service.query(query)],
      ["prepare", service.prepare!()],
    ] as const) await expect(pending).rejects.toMatchObject({code: "writing_note_catalog_unavailable", capability: "note.catalog-sources", operation});
    expect(state.resolve).toHaveBeenCalledTimes(2);
  });

  it("preserves original query, preparation, cancellation and synchronous selection failures", async () => {
    const port = catalog(), service = createWritingNoteCatalogCapability();
    state.resolve.mockReturnValue(source(port));
    const conflict = Object.assign(new Error("note_catalog_changed"), {code: "revision_conflict", currentRevision: 19, status: 409, requestId: "synthetic-query"});
    port.queryWritingNoteCatalog.mockRejectedValueOnce(conflict);
    await expect(service.query(query)).rejects.toBe(conflict);
    const failure = Object.assign(new Error("preparation failed"), {code: "storage_error", operationId: "synthetic-preparation"});
    port.prepareWritingNoteCatalog.mockRejectedValueOnce(failure);
    await expect(service.prepare?.({retryErrors: true})).rejects.toBe(failure);
    const aborted = new DOMException("synthetic cancellation", "AbortError");
    port.queryWritingNoteCatalog.mockRejectedValueOnce(aborted);
    port.prepareWritingNoteCatalog.mockRejectedValueOnce(aborted);
    await expect(service.query(query)).rejects.toBe(aborted);
    await expect(service.prepare?.()).rejects.toBe(aborted);
    const selection = Object.assign(new Error("writing_gateway_unavailable"), {code: "writing_gateway_unavailable"});
    state.resolve.mockImplementationOnce(() => {throw selection;});
    await expect(service.query(query)).rejects.toBe(selection);
    // A synchronous failure must not leave the reentry guard locked.
    await expect(service.query(query)).resolves.toEqual(expectedExternalPage);
  });

  it("rejects both direct and wrapped self-routing instead of recursing", async () => {
    const service = createWritingNoteCatalogCapability();
    state.resolve.mockReturnValue(source(service as unknown as WritingNoteCatalogGateway));
    await expect(service.query(query)).rejects.toMatchObject({code: "writing_note_catalog_unavailable"});
    const wrapped: WritingNoteCatalogGateway = {
      queryWritingNoteCatalog: async value => service.query(value) as unknown as WritingNoteCatalogPage,
      prepareWritingNoteCatalog: async value => service.prepare!(value),
    };
    state.resolve.mockReturnValue(source(wrapped));
    await expect(service.query(query)).rejects.toMatchObject({code: "writing_note_catalog_unavailable"});
    await expect(service.prepare?.()).rejects.toMatchObject({code: "writing_note_catalog_unavailable"});
    expect(state.resolve).toHaveBeenCalledTimes(3);
  });

  it("does not serialize or redirect accepted reads and preparation when the selected owner changes", async () => {
    const first = catalog(), second = catalog(), service = createWritingNoteCatalogCapability();
    let finish: (value: WritingNoteCatalogPage) => void = () => {throw new Error("read not started");};
    first.queryWritingNoteCatalog.mockImplementationOnce(() => new Promise(resolve => {finish = resolve;}));
    state.resolve.mockReturnValue(source(first));
    const pending = service.query(query);
    await expect(service.prepare?.()).resolves.toBe(preparation);
    state.resolve.mockReturnValue(source(second));
    await expect(service.query(query)).resolves.toEqual(expectedExternalPage);
    finish(page);
    await expect(pending).resolves.toEqual(expectedExternalPage);
    expect(first.queryWritingNoteCatalog).toHaveBeenCalledOnce();
    expect(second.queryWritingNoteCatalog).toHaveBeenCalledOnce();
  });
});
