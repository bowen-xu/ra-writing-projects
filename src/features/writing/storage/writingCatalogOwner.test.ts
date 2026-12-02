import {expect,it,vi} from "vitest";
import {createWritingCatalogOwner} from "./writingCatalogOwner";

vi.mock("@research-assistant/workbench-sdk/note-catalog-storage", async importOriginal => ({
  ...await importOriginal<Record<string, unknown>>(),
  indexedPostingStore: "catalogPostingRows",
  validateNoteCatalogQuery(query: unknown): number {
    const value = query as {category?: unknown; view?: unknown; search?: unknown; limit?: unknown};
    if (!value || !["all", "independent", "dependent"].includes(String(value.category))
      || !["recent", "favorites", "archive", "trash"].includes(String(value.view))
      || typeof value.search !== "string")
      throw Object.assign(new Error("note_catalog_query_invalid"), {code: "invalid_input"});
    const limit = value.limit ?? 20;
    if (!Number.isInteger(limit) || (limit as number) < 1 || (limit as number) > 200)
      throw Object.assign(new Error("note_catalog_limit_invalid"), {code: "invalid_input"});
    return limit as number;
  },
}));

it("rejects invalid queries and preparation options before scheduling database work", async () => {
  const transaction = vi.fn(), owner = createWritingCatalogOwner({transaction} as unknown as IDBDatabase);
  for (const query of [{category:"all",view:"recent",limit:0},{category:"all",view:"recent",search:null},{category:"foreign",view:"recent"}])
    await expect(owner.queryWritingNoteCatalog(query as never)).rejects.toMatchObject({code:"invalid_input"});
  for (const options of [null,[],{retryErrors:"true"},{unexpected:true},{scope:"trashed"},{scope:null}])
    await expect(owner.prepareWritingNoteCatalog(options as never)).rejects.toMatchObject({code:"invalid_input"});
  expect(transaction).not.toHaveBeenCalled();
});
