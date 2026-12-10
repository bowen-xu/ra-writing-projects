/** The operations this package's backend serves, each under the capability
 * that grants it. A write operation needs a request id from the gateway. */

import type {OperationSpec} from "./statement-specs.ts";
import {WRITING_PREAMBLE} from "./writing-preamble.ts";

export const WRITING_PROJECT_FILES_CAPABILITY = "writing.project-files";
/** The capability of the import preview alone: it reads a user's path and
 * reports what an import would bring in, without changing anything. */
export const WRITING_IMPORT_PREVIEW_CAPABILITY = "writing.import-preview";
/** The operation by which an Agent session reads a manuscript file (`context-source.ts`). */
export const READ_CONTEXT_SOURCE = "read_context_source";
/** The operation by which Core confirms the scope of a writing session (`session-kind.ts`). */
export const CHECK_WRITING_SCOPE = "check_writing_scope";
/** The operation answering the context directory's questions over the active
 * manuscripts (plan 6.5, first slice): the whole list, or one manuscript's
 * identity and title. Core asks it instead of reading the manuscript tables. */
export const LIST_CONTEXT_MANUSCRIPTS = "list_context_manuscripts";
/** The operation answering the context resource search's question over the files
 * of the active manuscripts (plan 6.5, second slice). Core asks it instead of
 * reading the manuscript tables, and keeps the candidates it returns. */
export const SEARCH_CONTEXT_FILES = "search_context_manuscript_files";
export const LABEL_CONTEXT_RESOURCE = "label_context_resource";
export const INVENTORY_CONTEXT_GROUP = "inventory_context_group";
export const CHECK_CONTEXT_MEMBER_OWNER = "check_context_member_owner";
/** The capability of the session operations: the preparation of a writing submission and
 * the lookup that tells whether one is prepared (`prepare-writing-submission.ts`). */
export const WRITING_SUBMISSIONS_CAPABILITY = "writing.submissions";
/** The operation by which this package prepares a writing submission in its own transaction. */
export const PREPARE_WRITING_SUBMISSION = "prepare_writing_submission";
/** The operation that tells whether a writing submission is prepared under a request. */
export const LOOKUP_WRITING_PREPARATION = "lookup_writing_preparation";
/** What this package offers Agent sessions: the current content of a manuscript file
 * named by a context, the candidates of a search over those files, and sessions
 * bound to one manuscript. Core checks both declarations with the package's data. */
export const READ_AGENT_COMPILE_DIAGNOSTICS = "read_runtime_agent_compile_diagnostics";
export const FORWARD_AGENT_FORMAL_SYNCTEX = "forward_runtime_agent_formal_synctex";
export const PLAN_WORKSPACE_COMPILE = "plan_runtime_workspace_compile";
export const PARSE_COMPILE_DIAGNOSTICS = "parse_runtime_compile_diagnostics";

export const WRITING_AGENT = {
  contextSources: [{kind: "manuscriptFile", operation: READ_CONTEXT_SOURCE, search: SEARCH_CONTEXT_FILES, label: LABEL_CONTEXT_RESOURCE},
    {kind: "manuscript", directory: LIST_CONTEXT_MANUSCRIPTS, search: SEARCH_CONTEXT_FILES, label: LABEL_CONTEXT_RESOURCE, inventory: INVENTORY_CONTEXT_GROUP, memberOwner: CHECK_CONTEXT_MEMBER_OWNER}],
  submissionKinds: [{
    kind: "manuscript",
    instructions: WRITING_PREAMBLE,
    check: CHECK_WRITING_SCOPE,
    prepare: PREPARE_WRITING_SUBMISSION,
    lookup: LOOKUP_WRITING_PREPARATION,
    tools: [
      {
        name: "read_compile_diagnostics",
        description: "Read the latest persisted LaTeX compile status, diagnostics, and artifact summary for the bound manuscript. This is read-only and never starts a compile. Raw compiler output is omitted unless requested and is capped at 12000 characters.",
        parameters: {type: "object", properties: {includeRawOutput: {type: "boolean"}}, additionalProperties: false},
        operation: READ_AGENT_COMPILE_DIAGNOSTICS,
      },
      {
        name: "forward_synctex",
        description: "Map a source file and line in the latest successful, current manuscript compile to PDF page coordinates using SyncTeX. This is read-only; stale source, missing SyncTeX, or no matching location is returned as a tool error.",
        parameters: {
          type: "object",
          properties: {
            relativePath: {type: "string", minLength: 1, maxLength: 4096},
            line: {type: "integer", minimum: 1, maximum: 10000000},
            column: {type: "integer", minimum: 0, maximum: 10000000},
          },
          required: ["relativePath", "line"],
          additionalProperties: false,
        },
        operation: FORWARD_AGENT_FORMAL_SYNCTEX,
      },
    ],
    workspaceBuild: {
      toolName: "compile_workspace",
      description: "Compile the approved offline writing copy with the installed LaTeX toolchain. The root path is relative to that copy; engine and compile flags are bounded. The live manuscript and its production compile history are never changed. Returns diagnostics and ephemeral PDF/SyncTeX availability after generated files are safely removed.",
      parameters: {
        type: "object",
        properties: {
          rootPath: {type: "string", minLength: 1, maxLength: 4096},
          engine: {type: "string", enum: ["pdflatex", "xelatex", "lualatex"]},
          draft: {type: "boolean"},
          stopOnFirstError: {type: "boolean"},
          fromScratch: {type: "boolean"},
        },
        required: ["rootPath", "engine"],
        additionalProperties: false,
      },
      planOperation: PLAN_WORKSPACE_COMPILE,
      parseOperation: PARSE_COMPILE_DIAGNOSTICS,
      artifactsRoot: "manuscripts",
      artifactsSubdir: "agent-compile-results",
      identityResourceKey: "manuscriptId",
    },
  }],
} as const;

export const WRITING_BACKEND_OPERATIONS: readonly OperationSpec[] = [
  {name: "list_runtime_manuscripts", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "read"},
  {name: CHECK_CONTEXT_MEMBER_OWNER, capability: WRITING_PROJECT_FILES_CAPABILITY, access: "read"},
  {name: "preview_runtime_writing_project_import", capability: WRITING_IMPORT_PREVIEW_CAPABILITY, access: "read"},
  {name: "import_runtime_manuscript_resources", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "write"},
  {name: "import_runtime_manuscript_project", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "write"},
  {name: "duplicate_runtime_manuscript", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "write"},
  {name: "get_runtime_manuscript", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "read"},
  {name: "create_runtime_manuscript", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "write"},
  {name: "update_runtime_manuscript", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "write"},
  {name: "archive_runtime_manuscript", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "write"},
  {name: "restore_runtime_manuscript", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "write"},
  {name: "delete_runtime_manuscript", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "write"},
  {name: "list_runtime_manuscript_files", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "read"},
  {name: "read_runtime_manuscript_file", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "read"},
  /** Read for Agent sessions over the package's declared context source; Core calls it directly. */
  {name: "read_context_source", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "read"},
  /** Read answering the context directory's questions; Core asks it instead of the manuscript tables. */
  {name: LIST_CONTEXT_MANUSCRIPTS, capability: WRITING_PROJECT_FILES_CAPABILITY, access: "read"},
  /** Read answering the current label of a resource in the context. */
  {name: LABEL_CONTEXT_RESOURCE, capability: WRITING_PROJECT_FILES_CAPABILITY, access: "read"},
  {name: INVENTORY_CONTEXT_GROUP, capability: WRITING_PROJECT_FILES_CAPABILITY, access: "read"},
  /** Read answering the context resource search's question over the manuscript files; Core asks it instead of the manuscript tables. */
  {name: SEARCH_CONTEXT_FILES, capability: WRITING_PROJECT_FILES_CAPABILITY, access: "read"},
  /** Read for Agent sessions bound to a manuscript; Core asks it before it binds a conversation and before a request. */
  {name: "check_writing_scope", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "read"},
  /** Read that tells whether a writing submission is prepared under a request (`prepare-writing-submission.ts`). */
  {name: LOOKUP_WRITING_PREPARATION, capability: WRITING_SUBMISSIONS_CAPABILITY, access: "read"},
  /** Write that prepares a writing submission in this package's own transaction. */
  {name: PREPARE_WRITING_SUBMISSION, capability: WRITING_SUBMISSIONS_CAPABILITY, access: "write"},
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
  {name: "read_runtime_agent_compile_pdf", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "read"},
  {name: "forward_runtime_agent_compile_synctex", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "read"},
  {name: "inverse_runtime_agent_compile_synctex", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "read"},
  {name: READ_AGENT_COMPILE_DIAGNOSTICS, capability: WRITING_PROJECT_FILES_CAPABILITY, access: "read"},
  {name: FORWARD_AGENT_FORMAL_SYNCTEX, capability: WRITING_PROJECT_FILES_CAPABILITY, access: "read"},
  {name: PLAN_WORKSPACE_COMPILE, capability: WRITING_PROJECT_FILES_CAPABILITY, access: "read"},
  {name: PARSE_COMPILE_DIAGNOSTICS, capability: WRITING_PROJECT_FILES_CAPABILITY, access: "read"},
  {name: "import_runtime_writing_note_asset", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "write"},
  {name: "read_runtime_writing_note_asset", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "read"},
  {name: "export_runtime_writing_note_asset", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "read"},
  {name: "export_runtime_manuscript_pdf", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "read"},
  {name: "export_runtime_manuscript_source", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "read"},
  {name: "prepare_runtime_writing_note_catalog", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "write"},
  {name: "query_runtime_writing_note_catalog", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "read"},
  {name: "list_runtime_manuscript_bibliography_entries", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "write"},
  {name: "sync_runtime_manuscript_bibliography", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "write"},
  {name: "rekey_runtime_manuscript_citations", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "write"},
  {name: "bind_runtime_manuscript_citation", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "write"},
  {name: "search_runtime_manuscript_citations", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "read"},
  {name: "update_runtime_manuscript_bibliography_entry", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "write"},
  {name: "link_runtime_manuscript_bibliography_entry", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "write"},
  {name: "remove_unused_runtime_imported_bibliography_entries", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "write"},
  {name: "restore_runtime_manuscript_bibliography", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "write"},
  {name: "initialize_runtime_manuscript_git_repository", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "write"},
  {name: "create_runtime_manuscript_git_version", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "write"},
  {name: "list_runtime_manuscript_git_versions", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "read"},
  {name: "list_runtime_manuscript_git_branches", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "read"},
  {name: "create_runtime_manuscript_git_branch", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "write"},
  {name: "delete_runtime_manuscript_git_branch", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "write"},
  {name: "diff_runtime_manuscript_git_versions", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "read"},
  {name: "read_runtime_manuscript_git_version_file", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "read"},
  {name: "latest_runtime_manuscript_git_restore_scope", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "read"},
  {name: "restore_runtime_manuscript_git_version", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "write"},
  {name: "create_runtime_git_worktree", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "write"},
  {name: "list_runtime_git_worktrees", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "write"},
  {name: "remove_runtime_git_worktree", capability: WRITING_PROJECT_FILES_CAPABILITY, access: "write"},
];