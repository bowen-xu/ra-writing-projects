import type {LiteratureDraft, LiteratureItem, LiteratureMetadataPatch} from "../../domain/bibliography/literature";
import {getOptionalCapability} from "@research-assistant/workbench-sdk/domain-capabilities";

/** The writing plugin consumes this versioned citation capability when a provider is available. */
export interface LiteratureInteroperability {
  list(query?: string): Promise<readonly LiteratureItem[]>;
  get(id: string): Promise<LiteratureItem>;
  save(draft: LiteratureDraft): Promise<LiteratureItem>;
  updateMetadataField(itemId: string, patch: LiteratureMetadataPatch): Promise<LiteratureItem>;
}
export function getOptionalLiteratureGateway(): LiteratureInteroperability | undefined {
  return getOptionalCapability<LiteratureInteroperability>("source.citations", 1);
}
