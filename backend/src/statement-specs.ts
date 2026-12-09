/** The SQL statements this package declares for Core. Each spec names a
 * reviewed resource under `backend/data`, its access, and the parameters and
 * columns Core verifies when the statement is prepared. */

import {WRITING_BIBLIOGRAPHY_STATEMENTS} from "./bibliography-statement-specs.ts";

export interface StatementFieldSpec {
  readonly dataType: "integer" | "real" | "text" | "blob";
  readonly nullable: boolean;
}

export interface StatementSpec {
  readonly id: string;
  readonly path: string;
  readonly access: "read" | "write";
  readonly parameters: readonly StatementFieldSpec[];
  readonly columns: readonly StatementFieldSpec[];
}

export interface OperationSpec {
  readonly name: string;
  readonly capability: string;
  readonly access: "read" | "write";
}

const text: StatementFieldSpec = {dataType: "text", nullable: false};
const nullableText: StatementFieldSpec = {dataType: "text", nullable: true};
const integer: StatementFieldSpec = {dataType: "integer", nullable: false};
const nullableInteger: StatementFieldSpec = {dataType: "integer", nullable: true};

const MANUSCRIPT_COLUMNS: readonly StatementFieldSpec[] = [text, text, text, text, text, text, text];
const SESSION_COLUMNS: readonly StatementFieldSpec[] = [text, text, nullableText, text, text, text];
const DRAFT_COLUMNS: readonly StatementFieldSpec[] = [text, text, text, text, text];
const CITATION_BINDING_COLUMNS: readonly StatementFieldSpec[] = [text, text, text, text, text, text, text];

export const WRITING_STATEMENTS: readonly StatementSpec[] = [
  {
    id: "source-delete-detach-citation-bindings",
    path: "data/source-delete-detach-citation-bindings.v1.sql",
    access: "write",
    parameters: [text],
    columns: [],
  },
  {
    id: "source-delete-detach-bibliography-entries",
    path: "data/source-delete-detach-bibliography-entries.v1.sql",
    access: "write",
    parameters: [text],
    columns: [],
  },
  {
    id: "project-list",
    path: "data/project-list.v1.sql",
    access: "read",
    parameters: [],
    columns: MANUSCRIPT_COLUMNS,
  },
  {
    id: "project-get",
    path: "data/project-get.v1.sql",
    access: "read",
    parameters: [text],
    columns: MANUSCRIPT_COLUMNS,
  },
  {
    id: "project-archive",
    path: "data/project-archive.v1.sql",
    access: "write",
    parameters: [text],
    columns: [],
  },
  {
    id: "project-restore",
    path: "data/project-restore.v1.sql",
    access: "write",
    parameters: [text],
    columns: [],
  },
  {
    id: "project-session",
    path: "data/project-session.v1.sql",
    access: "read",
    parameters: [text],
    columns: SESSION_COLUMNS,
  },
  {
    id: "project-session-upsert",
    path: "data/project-session-upsert.v1.sql",
    access: "write",
    parameters: [text, text, nullableText, text, text],
    columns: [],
  },
  {
    id: "project-drafts",
    path: "data/project-drafts.v1.sql",
    access: "read",
    parameters: [text],
    columns: DRAFT_COLUMNS,
  },
  {
    id: "project-draft-get",
    path: "data/project-draft-get.v1.sql",
    access: "read",
    parameters: [text, text],
    columns: DRAFT_COLUMNS,
  },
  {
    id: "project-draft-upsert",
    path: "data/project-draft-upsert.v1.sql",
    access: "write",
    parameters: [text, text, text, text],
    columns: [],
  },
  {
    id: "project-draft-expire",
    path: "data/project-draft-expire.v1.sql",
    access: "write",
    parameters: [],
    columns: [],
  },
  {
    id: "project-draft-prune-manuscript",
    path: "data/project-draft-prune-manuscript.v1.sql",
    access: "write",
    parameters: [text, integer],
    columns: [],
  },
  {
    id: "project-draft-prune-global",
    path: "data/project-draft-prune-global.v1.sql",
    access: "write",
    parameters: [integer],
    columns: [],
  },
  {
    id: "project-draft-delete",
    path: "data/project-draft-delete.v1.sql",
    access: "write",
    parameters: [text, text],
    columns: [],
  },
  {
    id: "project-citation-bindings",
    path: "data/project-citation-bindings.v1.sql",
    access: "read",
    parameters: [text],
    columns: CITATION_BINDING_COLUMNS,
  },
  {
    id: "project-bibliography-status",
    path: "data/project-bibliography-status.v1.sql",
    access: "read",
    parameters: [text],
    columns: [text, nullableText, nullableText, text],
  },
  {
    id: "project-compile-get",
    path: "data/project-compile-get.v1.sql",
    access: "read",
    parameters: [text],
    columns: [text, text, text, text, text, nullableInteger, nullableText, nullableText],
  },
  {
    id: "project-compile-latest",
    path: "data/project-compile-latest.v1.sql",
    access: "read",
    parameters: [text],
    columns: [text],
  },
  {
    id: "project-compile-latest-pdf",
    path: "data/project-compile-latest-pdf.v1.sql",
    access: "read",
    parameters: [text],
    columns: [text],
  },
  {
    id: "project-compile-diagnostics",
    path: "data/project-compile-diagnostics.v1.sql",
    access: "read",
    parameters: [text],
    columns: [text, text, nullableText, nullableInteger, nullableInteger],
  },
  {
    id: "project-compile-artifacts",
    path: "data/project-compile-artifacts.v1.sql",
    access: "read",
    parameters: [text],
    columns: [text, integer, nullableText],
  },
  {
    id: "project-compile-cancel",
    path: "data/project-compile-cancel.v1.sql",
    access: "write",
    parameters: [text],
    columns: [],
  },
  {
    id: "project-files",
    path: "data/project-files.v1.sql",
    access: "read",
    parameters: [text],
    columns: [text, text, text, integer, text, text],
  },
  {
    id: "project-context-current-file",
    path: "data/project-context-current-file.v1.sql",
    access: "read",
    parameters: [text, text],
    columns: [text],
  },
  // Current resource labels for the context recommendation.
  {id: "project-context-label", path: "data/project-context-label.v1.sql", access: "read", parameters: [text], columns: [text]},
  {id: "project-context-file-label", path: "data/project-context-file-label.v1.sql", access: "read", parameters: [text, text], columns: [text]},
  {id: "project-context-catalog", path: "data/project-context-catalog.v1.sql", access: "read", parameters: [text], columns: [text, text]},
  {id: "project-context-text-paths", path: "data/project-context-text-paths.v1.sql", access: "read", parameters: [text], columns: [text]},
  // The context resource search's question (`context-source.ts`): the text,
  // bibliography and style files of the active manuscripts that match a query.
  {
    id: "project-context-file-search",
    path: "data/project-context-file-search.v1.sql",
    access: "read",
    parameters: [text],
    columns: [text, text, text],
  },
  {
    id: "project-checkpoint-paths",
    path: "data/project-checkpoint-paths.v1.sql",
    access: "read",
    parameters: [text],
    columns: [text],
  },
  {
    id: "project-checkpoint-read",
    path: "data/project-checkpoint-read.v1.sql",
    access: "read",
    parameters: [text, text],
    columns: [integer, text],
  },
  {
    id: "project-checkpoint-upsert",
    path: "data/project-checkpoint-upsert.v1.sql",
    access: "write",
    parameters: [text, text, integer, text],
    columns: [],
  },
  {
    id: "project-insert",
    path: "data/project-insert.v1.sql",
    access: "write",
    parameters: [text, text, text, text],
    columns: [],
  },
  {
    id: "project-update",
    path: "data/project-update.v1.sql",
    access: "write",
    parameters: [text, text, text],
    columns: [],
  },
  {
    id: "project-delete",
    path: "data/project-delete.v1.sql",
    access: "write",
    parameters: [text],
    columns: [],
  },
  {
    id: "project-active-compile",
    path: "data/project-active-compile.v1.sql",
    access: "read",
    parameters: [text],
    columns: [integer],
  },
  {
    id: "project-file-upsert",
    path: "data/project-file-upsert.v1.sql",
    access: "write",
    parameters: [text, text, text, integer, text],
    columns: [],
  },
  // The second parameter is a JSON array of `{relativePath, kind, byteSize, sha256}`;
  // an import registers its files in batches instead of one statement each.
  {
    id: "project-file-index-many",
    path: "data/project-file-index-many.v1.sql",
    access: "write",
    parameters: [text, text],
    columns: [],
  },
  {
    id: "project-file-rename",
    path: "data/project-file-rename.v1.sql",
    access: "write",
    parameters: [text, text, text],
    columns: [],
  },
  {
    id: "project-file-delete",
    path: "data/project-file-delete.v1.sql",
    access: "write",
    parameters: [text, text],
    columns: [],
  },
  {
    id: "project-touch",
    path: "data/project-touch.v1.sql",
    access: "write",
    parameters: [text],
    columns: [],
  },
  {
    id: "project-directory-draft-paths",
    path: "data/project-directory-draft-paths.v1.sql",
    access: "read",
    parameters: [text],
    columns: [text],
  },
  {
    id: "project-directory-draft-rename",
    path: "data/project-directory-draft-rename.v1.sql",
    access: "write",
    parameters: [text, text, text],
    columns: [],
  },
  {
    id: "project-compile-input-context",
    path: "data/project-compile-input-context.v1.sql",
    access: "read",
    parameters: [text],
    columns: [text, text],
  },
  {
    id: "project-note-ready",
    path: "data/project-note-ready.v1.sql",
    access: "write",
    parameters: [text, text, text],
    columns: [],
  },
  {
    id: "project-note-error",
    path: "data/project-note-error.v1.sql",
    access: "write",
    parameters: [text, text, text],
    columns: [],
  },
  {
    id: "project-note-body-upsert",
    path: "data/project-note-body-upsert.v1.sql",
    access: "write",
    parameters: [text, text, text, text],
    columns: [],
  },
  {
    id: "project-note-body-delete",
    path: "data/project-note-body-delete.v1.sql",
    access: "write",
    parameters: [text, text],
    columns: [],
  },
  {
    id: "project-compile-root",
    path: "data/project-compile-root.v1.sql",
    access: "read",
    parameters: [text],
    columns: [text],
  },
  {
    id: "project-compile-create",
    path: "data/project-compile-create.v1.sql",
    access: "write",
    parameters: [text, text, text, text],
    columns: [],
  },
  {
    id: "project-compile-running",
    path: "data/project-compile-running.v1.sql",
    access: "write",
    parameters: [text],
    columns: [],
  },
  {
    id: "project-compile-artifact-insert",
    path: "data/project-compile-artifact-insert.v1.sql",
    access: "write",
    parameters: [text, text, text, nullableText, nullableText, integer],
    columns: [],
  },
  {
    id: "project-compile-diagnostic-insert",
    path: "data/project-compile-diagnostic-insert.v1.sql",
    access: "write",
    parameters: [text, text, text, text, nullableText, nullableInteger, nullableInteger, integer],
    columns: [],
  },
  {
    id: "project-compile-finish",
    path: "data/project-compile-finish.v1.sql",
    access: "write",
    parameters: [text, text, text, text, text, nullableInteger],
    columns: [],
  },
  {
    id: "project-compile-last-success",
    path: "data/project-compile-last-success.v1.sql",
    access: "write",
    parameters: [text],
    columns: [],
  },
  {
    id: "project-compile-synctex-context",
    path: "data/project-compile-synctex-context.v1.sql",
    access: "read",
    parameters: [text],
    columns: [text, text, nullableText, nullableText],
  },
  {
    id: "project-note-prepare-retry",
    path: "data/project-note-prepare-retry.v1.sql",
    access: "write",
    parameters: [text, text],
    columns: [],
  },
  {
    id: "project-note-prepare-pending",
    path: "data/project-note-prepare-pending.v1.sql",
    access: "read",
    parameters: [text, text],
    columns: [text, text, text],
  },
  {
    id: "project-note-prepare-error",
    path: "data/project-note-prepare-error.v1.sql",
    access: "write",
    parameters: [text, text, text],
    columns: [],
  },
  {
    id: "project-note-prepare-external",
    path: "data/project-note-prepare-external.v1.sql",
    access: "write",
    parameters: [text, text],
    columns: [],
  },
  {
    id: "project-note-prepare-counts",
    path: "data/project-note-prepare-counts.v1.sql",
    access: "read",
    parameters: [text, text],
    columns: [integer, integer],
  },
  {
    id: "catalog-query-state-version",
    path: "data/catalog-query-state-version.v2.sql",
    access: "read",
    parameters: [],
    columns: [text, integer],
  },
  {
    id: "catalog-query-timestamp-status",
    path: "data/catalog-query-timestamp-status.v1.sql",
    access: "read",
    parameters: [text],
    columns: [text, text],
  },
  {
    id: "catalog-query-ready-all",
    path: "data/catalog-query-ready-all.v2.sql",
    access: "read",
    parameters: [text],
    columns: [text, text, text, text, text, text, text, text, text, text, integer, text, text],
  },
  {
    id: "catalog-query-counts-status",
    path: "data/catalog-query-counts-status.v1.sql",
    access: "read",
    parameters: [text],
    columns: [text, integer],
  },
  {
    id: "catalog-query-issues-status",
    path: "data/catalog-query-issues-status.v1.sql",
    access: "read",
    parameters: [text],
    columns: [text, text, text],
  },
  {
    id: "git-workspace-insert",
    path: "data/git-workspace-insert.v1.sql",
    access: "write",
    parameters: [text, text, text, text, text],
    columns: [],
  },
  {
    id: "git-workspace-get",
    path: "data/git-workspace-get.v1.sql",
    access: "read",
    parameters: [text, text],
    columns: [text, text, text, text, text, text],
  },
  {
    id: "git-workspace-list",
    path: "data/git-workspace-list.v1.sql",
    access: "read",
    parameters: [text],
    columns: [text, text, text, text, text, text],
  },
  {
    id: "git-workspace-mark-recovery",
    path: "data/git-workspace-mark-recovery.v1.sql",
    access: "write",
    parameters: [text],
    columns: [],
  },
  {
    id: "git-workspace-release",
    path: "data/git-workspace-release.v1.sql",
    access: "write",
    parameters: [text],
    columns: [],
  },
  {
    id: "git-workspace-count",
    path: "data/git-workspace-count.v1.sql",
    access: "read",
    parameters: [text],
    columns: [integer],
  },
  ...WRITING_BIBLIOGRAPHY_STATEMENTS,
];
