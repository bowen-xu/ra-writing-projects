import type {JsonValue} from "@research-assistant/workbench-backend-sdk/plugin-backend";

/** The records the bibliography operations exchange, in the shape of the
 * public `writing-bibliography` contract the gateway already decodes. */

/** A library item that exists (`some`) or no match (`null`). */
export type LibraryOption = {readonly some: JsonValue} | null;

export interface ImportedRecord {
  readonly id: string;
  readonly citationKey: string;
  readonly originalKey: string;
  readonly originalBibtex: string;
  readonly bibtexEntry: string;
  readonly importedJson: string;
  readonly libraryItemId: string | null;
}

export interface ProjectBibliographyEntry {
  readonly id: string;
  readonly manuscriptId: string;
  readonly citationKey: string;
  readonly baseKey: string | null;
  readonly originalKey: string;
  readonly originalBibtex: string;
  readonly bibtexEntry: string;
  readonly imported: JsonValue;
  readonly current: JsonValue;
  readonly libraryItemId: string | null;
  readonly libraryItem: LibraryOption;
  readonly paths: readonly string[];
}

/** One item of the literature catalog as its bibliography search returns it. */
export interface CitationSearchHit {
  readonly literatureItemId: string;
  readonly title: string;
  readonly issuedYear: number | null;
  readonly containerTitle: string;
  readonly importedKey: string;
  readonly firstAuthor: string;
  readonly hasPdf: boolean;
  readonly hasEvidence: boolean;
  readonly citationKey: string | null;
}

export interface CitationCandidate extends CitationSearchHit {
  readonly warnings: readonly string[];
}

export interface Assignment {
  readonly referenceId: string;
  readonly baseKey: string;
  readonly from: string;
  readonly to: string;
}

/** A file rewrite prepared for a citation-key migration. */
export interface CitationKeyWrite {
  readonly path: string;
  readonly previous: string | null;
  readonly content: string;
}

export interface CitationKeyMigration {
  readonly assignments: readonly Assignment[];
  readonly files: readonly {readonly relativePath: string; readonly sha256: string; readonly content: string}[];
  readonly checkpoints: readonly {readonly revision: number; readonly checkpoint: JsonValue}[];
}
