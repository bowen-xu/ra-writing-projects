/** What this package adopts and declares under `data`: its tables, the Core
 * tables they reference, the triggers it owns, and the Core participants its
 * operations call. `statement-specs.ts` and `operation-specs.ts` hold the
 * statements and operations composed here. */

import {WRITING_STATEMENTS} from "./statement-specs.ts";
import {WRITING_BACKEND_OPERATIONS} from "./operation-specs.ts";

export const WRITING_ADOPTED_TABLES: readonly string[] = [
  "agent_git_workspaces",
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
// Every participant the backend names is declared here, and `participants.test.ts` holds
// the two lists equal. The preparation of a submission (`prepare-writing-submission.ts`)
// settles its records and receipt through `core.agent-sessions`; a backend that names a
// participant it does not declare is refused by Core at the call.
export const WRITING_PARTICIPANTS: readonly string[] = [
  "core.agent-sessions",
  "core.content-objects",
  "core.external-files",
  "core.notes",
  "core.plugin-operations",
  "core.process",
  "core.projects",
  "core.workspace-files",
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
