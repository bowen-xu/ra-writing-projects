import {getWritingGateway} from "./public/writingGateway";
import type {WritingGateway} from "./public/writingGateway";

type WritingNoteCatalog = NonNullable<WritingGateway["noteCatalog"]>;

/** Activation publishes only these methods. Resolve the plugin's own gateway
 * on invocation, never through the optional capability lookup or storage setup. */
export function createWritingNoteCatalogCapability(): WritingNoteCatalog {
  let dispatching = false;
  const unavailable = (operation: keyof WritingNoteCatalog) => Object.assign(
    new Error("writing_note_catalog_unavailable：写作目录尚未接入；原资料已保留。"),
    {code: "writing_note_catalog_unavailable", capability: "writing.note-catalog", operation},
  );
  async function forward<T>(operation: keyof WritingNoteCatalog, invoke: (catalog: WritingNoteCatalog) => Promise<T>): Promise<T> {
    if (dispatching) throw unavailable(operation);
    dispatching = true;
    try {
      const catalog = getWritingGateway().noteCatalog;
      if (!catalog || catalog === service) throw unavailable(operation);
      // Do not await here: guard synchronous self-routing, not concurrent reads
      // or already accepted work. Cancellation and settlement stay with the owner.
      return invoke(catalog);
    } finally {
      dispatching = false;
    }
  }
  const service: WritingNoteCatalog = {
    prepareWritingNoteCatalog: options => forward("prepareWritingNoteCatalog", catalog => catalog.prepareWritingNoteCatalog(options)),
    queryWritingNoteCatalog: query => forward("queryWritingNoteCatalog", catalog => catalog.queryWritingNoteCatalog(query)),
  };
  return service;
}
