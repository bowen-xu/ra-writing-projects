import type {NoteIndexItem} from "@research-assistant/core/notes";
import type {
  ExternalNoteCatalogPage,
  NoteCatalogSourceProvider,
} from "@research-assistant/workbench-sdk/domain-capabilities";
import {navigateSource} from "@research-assistant/workbench-sdk/source-navigation";
import {getWritingGateway} from "./public/writingGateway";
import type {WritingGateway} from "./public/writingGateway";
import type {WritingNoteCatalogPage} from "./features/writing/storage/writingCatalogCodecs";

type WritingNoteCatalog = NonNullable<WritingGateway["noteCatalog"]>;

const WRITING_NOTES_CHANGED_EVENT = "research-assistant:writing-notes-changed";

function normalizeCatalogItem(item: NoteIndexItem): NoteIndexItem {
  const rawTarget = item.target as NoteIndexItem["target"] | {readonly kind: "writing"; readonly manuscriptId: string; readonly path: string};
  if (rawTarget.kind === "writing") {
    return {
      ...item,
      target: {kind: "workspace", resourceId: rawTarget.manuscriptId, path: rawTarget.path},
    };
  }
  return item;
}

function toExternalCatalogPage(page: WritingNoteCatalogPage): ExternalNoteCatalogPage {
  return {
    items: page.items.map(normalizeCatalogItem),
    revision: page.revision,
    pendingCount: page.pendingCount,
    errorCount: page.errorCount,
    issues: page.issues.map(issue => ({
      sourceId: issue.manuscriptId,
      path: issue.path,
      cause: issue.cause,
    })),
    ...(page.nextCursor === undefined ? {} : {nextCursor: page.nextCursor}),
  };
}

/** Activation publishes only these methods. Resolve the plugin's own gateway
 * on invocation, never through the optional capability lookup or storage setup. */
export function createWritingNoteCatalogCapability(): NoteCatalogSourceProvider {
  let dispatching = false;
  const unavailable = (operation: keyof NoteCatalogSourceProvider) => Object.assign(
    new Error("writing_note_catalog_unavailable：写作目录尚未接入；原资料已保留。"),
    {code: "writing_note_catalog_unavailable", capability: "note.catalog-sources", operation},
  );
  async function forward<T>(operation: keyof NoteCatalogSourceProvider, invoke: (catalog: WritingNoteCatalog) => Promise<T>): Promise<T> {
    if (dispatching) throw unavailable(operation);
    dispatching = true;
    try {
      const catalog = getWritingGateway().noteCatalog;
      if (!catalog || (catalog as unknown) === service) throw unavailable(operation);
      // Do not await here: guard synchronous self-routing, not concurrent reads
      // or already accepted work. Cancellation and settlement stay with the owner.
      return invoke(catalog);
    } finally {
      dispatching = false;
    }
  }
  const service: NoteCatalogSourceProvider = {
    query: query => forward("query", catalog => catalog.queryWritingNoteCatalog(query).then(toExternalCatalogPage)),
    prepare: options => forward("prepare", catalog => catalog.prepareWritingNoteCatalog(options)),
    async open(item) {
      if (item.target.kind !== "workspace") {
        throw Object.assign(
          new Error("writing_note_catalog_target_invalid：不支持打开非写作工作区笔记目标。"),
          {code: "invalid_input", capability: "note.catalog-sources", operation: "open"},
        );
      }
      const href = `source://writings/${encodeURIComponent(item.target.resourceId)}/${item.target.path.split("/").map(encodeURIComponent).join("/")}`;
      await navigateSource(href);
    },
    subscribe(listener) {
      if (typeof window === "undefined") return () => {};
      const handler = () => { listener(); };
      window.addEventListener(WRITING_NOTES_CHANGED_EVENT, handler);
      return () => {
        window.removeEventListener(WRITING_NOTES_CHANGED_EVENT, handler);
      };
    },
  };
  return service;
}
