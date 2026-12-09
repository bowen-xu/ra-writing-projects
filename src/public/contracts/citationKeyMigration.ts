/** Public domain contract. No platform adapter or UI implementation imports. */
import type { CitationKeyAssignment, ManuscriptFileContent, WritingCheckpointRecord } from "../../domain/writing/index";

export interface CitationKeyMigration {
  readonly assignments: readonly CitationKeyAssignment[];
  readonly files: readonly ManuscriptFileContent[];
  readonly checkpoints: readonly WritingCheckpointRecord[];
}
