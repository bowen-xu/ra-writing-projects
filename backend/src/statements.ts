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

export const WRITING_PROJECT_FILES_CAPABILITY = "writing.project-files";

const text: StatementFieldSpec = {dataType: "text", nullable: false};
const nullableText: StatementFieldSpec = {dataType: "text", nullable: true};
const integer: StatementFieldSpec = {dataType: "integer", nullable: false};
const nullableInteger: StatementFieldSpec = {dataType: "integer", nullable: true};

const MANUSCRIPT_COLUMNS: readonly StatementFieldSpec[] = [text, text, text, text, text, text, text];
const SESSION_COLUMNS: readonly StatementFieldSpec[] = [text, text, nullableText, text, text, text];
const DRAFT_COLUMNS: readonly StatementFieldSpec[] = [text, text, text, text, text];
const CITATION_BINDING_COLUMNS: readonly StatementFieldSpec[] = [text, text, text, text, text, text, text];

export const WRITING_ADOPTED_TABLES: readonly string[] = [
  "citation_bindings",
  "managed_bibliographies",
  "manuscript_bibliography_entries",
  "manuscript_bibliography_files",
  "manuscript_bibliography_members",
  "manuscript_citation_key_bases",
  "manuscript_citation_key_writes",
  "manuscript_compile_artifacts",
  "manuscript_compile_diagnostics",
  "manuscript_compile_runs",
  "manuscript_files",
  "manuscript_recovery_drafts",
  "manuscripts",
  "writing_agent_delivery_proofs",
  "writing_agent_delivery_results",
  "writing_agent_delivery_tool_calls",
  "writing_agent_file_deliveries",
  "writing_agent_workspace_generations",
  "writing_document_checkpoints",
  "writing_note_catalog",
  "writing_note_catalog_body",
  "writing_note_catalog_body_search",
  "writing_note_catalog_body_search_config",
  "writing_note_catalog_body_search_data",
  "writing_note_catalog_body_search_docsize",
  "writing_note_catalog_body_search_idx",
  "writing_note_catalog_counts",
  "writing_note_catalog_metadata_search",
  "writing_note_catalog_metadata_search_config",
  "writing_note_catalog_metadata_search_data",
  "writing_note_catalog_metadata_search_docsize",
  "writing_note_catalog_metadata_search_idx",
  "writing_note_catalog_state",
  "writing_sessions",
];

export const WRITING_FOREIGN_KEY_TARGETS: readonly string[] = [
  "agent_execution_workspaces",
  "agent_submissions",
  "content_objects",
  "research_projects",
];

export const WRITING_TRIGGERS: readonly string[] = [
  "citation_binding_source_removed",
  "writing_agent_delivery_proofs_immutable",
  "writing_agent_delivery_proofs_no_delete",
  "writing_agent_delivery_results_immutable",
  "writing_agent_delivery_results_no_delete",
  "writing_agent_delivery_tool_calls_immutable",
  "writing_agent_delivery_tool_calls_no_delete",
  "writing_agent_workspace_generation_identity_immutable",
  "writing_agent_workspace_generation_state_guard",
  "writing_note_catalog_body_generation_delete",
  "writing_note_catalog_body_generation_insert",
  "writing_note_catalog_body_generation_update",
  "writing_note_catalog_body_search_delete",
  "writing_note_catalog_body_search_insert",
  "writing_note_catalog_body_search_update",
  "writing_note_catalog_counts_delete",
  "writing_note_catalog_counts_insert",
  "writing_note_catalog_counts_update",
  "writing_note_catalog_generation_delete",
  "writing_note_catalog_generation_insert",
  "writing_note_catalog_generation_update",
  "writing_note_catalog_search_delete",
  "writing_note_catalog_search_insert",
  "writing_note_catalog_search_update",
];

// writing_note_catalog_file_values and the three writing_note_catalog_{file,manuscript}_*
// triggers call Core's ra_* collation/folding SQL functions (migration 0201); Core's
// transitive hostTrigger authorization allows them without exposing internal Core views in reads.
export const WRITING_VIEWS: readonly string[] = [];

export const WRITING_READS: readonly string[] = [];

export const WRITING_PARTICIPANTS: readonly string[] = [
  "core.content-objects",
  "core.external-files",
  "core.notes",
  "core.process",
  "core.projects",
  "core.workspace-files",
];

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
];

export const WRITING_BACKEND_OPERATIONS: readonly OperationSpec[] = [
  {name: "list_runtime_manuscripts", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "read"},
  {name: "get_runtime_manuscript", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "read"},
  {name: "create_runtime_manuscript", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "write"},
  {name: "update_runtime_manuscript", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "write"},
  {name: "archive_runtime_manuscript", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "write"},
  {name: "restore_runtime_manuscript", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "write"},
  {name: "delete_runtime_manuscript", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "write"},
  {name: "list_runtime_manuscript_files", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "read"},
  {name: "read_runtime_manuscript_file", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "read"},
  {name: "save_runtime_manuscript_file", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "write"},
  {name: "create_runtime_manuscript_file", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "write"},
  {name: "rename_runtime_manuscript_file", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "write"},
  {name: "delete_runtime_manuscript_file", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "write"},
  {name: "list_runtime_manuscript_directories", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "read"},
  {name: "create_runtime_manuscript_directory", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "write"},
  {name: "rename_runtime_manuscript_directory", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "write"},
  {name: "delete_runtime_manuscript_directory", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "write"},
  {name: "get_runtime_writing_session", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "read"},
  {name: "save_runtime_writing_session", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "write"},
  {name: "list_runtime_manuscript_recovery_drafts", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "read"},
  {name: "save_runtime_manuscript_recovery_draft", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "write"},
  {name: "clear_runtime_manuscript_recovery_draft", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "write"},
  {name: "list_runtime_writing_document_checkpoints", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "read"},
  {name: "save_runtime_writing_document_checkpoint", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "write"},
  {name: "list_runtime_manuscript_citation_bindings", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "read"},
  {name: "get_runtime_manuscript_bibliography_status", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "read"},
  {name: "detect_runtime_latex_toolchain", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "read"},
  {name: "start_runtime_manuscript_compile", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "write"},
  {name: "get_runtime_manuscript_compile_run", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "read"},
  {name: "get_latest_runtime_manuscript_compile_run", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "read"},
  {name: "get_latest_pdf_runtime_manuscript_compile_run", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "read"},
  {name: "is_runtime_manuscript_compile_current", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "read"},
  {name: "read_runtime_manuscript_compile_pdf", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "read"},
  {name: "cancel_runtime_manuscript_compile", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "write"},
  {name: "forward_runtime_manuscript_synctex", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "read"},
  {name: "inverse_runtime_manuscript_synctex", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "read"},
  {name: "import_runtime_writing_note_asset", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "write"},
  {name: "read_runtime_writing_note_asset", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "read"},
  {name: "export_runtime_writing_note_asset", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "read"},
  {name: "export_runtime_manuscript_pdf", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "read"},
  {name: "export_runtime_manuscript_source", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "read"},
  {name: "prepare_runtime_writing_note_catalog", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "write"},
  {name: "query_runtime_writing_note_catalog", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "read"},
];

export const WRITING_ON_DELETE = [
  {
    entity: "source.item",
    statements: [
      "source-delete-detach-citation-bindings",
      "source-delete-detach-bibliography-entries",
    ],
  },
] as const;

export const WRITING_PLUGIN_DATA = {
  adopts: WRITING_ADOPTED_TABLES,
  foreignKeyTargets: WRITING_FOREIGN_KEY_TARGETS,
  triggers: WRITING_TRIGGERS,
  views: WRITING_VIEWS,
  reads: WRITING_READS,
  participants: WRITING_PARTICIPANTS,
  migrations: [] as readonly {readonly version: number; readonly path: string}[],
  statements: WRITING_STATEMENTS,
  operations: WRITING_BACKEND_OPERATIONS,
  onDelete: WRITING_ON_DELETE,
} as const;
