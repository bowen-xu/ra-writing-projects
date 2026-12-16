import type {PluginTransport} from "@research-assistant/workbench-sdk/transport";
import type {
  BibliographyEntryInput,
  BibliographyStatus,
  CitationBinding,
  CitationCandidate,
  CitationScope,
  CompileOptions,
  CompileRun,
  LatexEngine,
  LatexToolchainInfo,
  Manuscript,
  ManuscriptDirectory,
  ManuscriptDraft,
  ManuscriptExportResult,
  ManuscriptFile,
  ManuscriptFileContent,
  ManuscriptImportPreview,
  ManuscriptResourceImportResult,
  ManuscriptTransferResult,
  RecoveryDraft,
  RecoveryDraftInput,
  SaveManuscriptFileRequest,
  SynctexPdfLocation,
  SynctexSourceLocation,
  UpdateManuscriptRequest,
  WritingSession,
  WritingSessionDraft,
} from "../../../domain/writing/index";
import type {WritingGateway} from "./writingGateway";

const PROJECT_FILES = "writing.project-files";
const IMPORT_PREVIEW = "writing.import-preview";
const RUNTIME_OPERATIONS = {
  import_writing_note_asset: "import_runtime_writing_note_asset",
  read_writing_note_asset: "read_runtime_writing_note_asset",
  export_writing_note_asset: "export_runtime_writing_note_asset",
  import_manuscript_project: "import_runtime_manuscript_project",
  duplicate_manuscript: "duplicate_runtime_manuscript",
  export_manuscript_source: "export_runtime_manuscript_source",
  export_manuscript_pdf: "export_runtime_manuscript_pdf",
  import_manuscript_resources: "import_runtime_manuscript_resources",
  forward_manuscript_synctex: "forward_runtime_manuscript_synctex",
  inverse_manuscript_synctex: "inverse_runtime_manuscript_synctex",
  detect_latex_toolchain: "detect_runtime_latex_toolchain",
  start_manuscript_compile: "start_runtime_manuscript_compile",
  is_manuscript_compile_current: "is_runtime_manuscript_compile_current",
  read_manuscript_compile_pdf: "read_runtime_manuscript_compile_pdf",
  cancel_manuscript_compile: "cancel_runtime_manuscript_compile",
  get_manuscript_compile_run: "get_runtime_manuscript_compile_run",
  get_latest_manuscript_compile_run: "get_latest_runtime_manuscript_compile_run",
  get_latest_pdf_manuscript_compile_run: "get_latest_pdf_runtime_manuscript_compile_run",
  list_manuscripts: "list_runtime_manuscripts",
  create_manuscript: "create_runtime_manuscript",
  archive_manuscript: "archive_runtime_manuscript",
  restore_manuscript: "restore_runtime_manuscript",
  delete_manuscript: "delete_runtime_manuscript",
  update_manuscript: "update_runtime_manuscript",
  list_manuscript_files: "list_runtime_manuscript_files",
  regenerate_manuscript_bibliography: "restore_runtime_manuscript_bibliography",
  preserve_manuscript_bibliography_edits: "restore_runtime_manuscript_bibliography",
  list_manuscript_bibliography_entries: "list_runtime_manuscript_bibliography_entries",
  sync_manuscript_bibliography: "sync_runtime_manuscript_bibliography",
  rekey_manuscript_citations: "rekey_runtime_manuscript_citations",
  bind_manuscript_citation: "bind_runtime_manuscript_citation",
  search_manuscript_citations: "search_runtime_manuscript_citations",
  update_manuscript_bibliography_entry: "update_runtime_manuscript_bibliography_entry",
  link_manuscript_bibliography_entry: "link_runtime_manuscript_bibliography_entry",
  remove_unused_imported_bibliography_entries: "remove_unused_runtime_imported_bibliography_entries",
  list_manuscript_citation_bindings: "list_runtime_manuscript_citation_bindings",
  get_manuscript_bibliography_status: "get_runtime_manuscript_bibliography_status",
  read_manuscript_file: "read_runtime_manuscript_file",
  save_manuscript_file: "save_runtime_manuscript_file",
  create_manuscript_file: "create_runtime_manuscript_file",
  rename_manuscript_file: "rename_runtime_manuscript_file",
  delete_manuscript_file: "delete_runtime_manuscript_file",
  list_manuscript_directories: "list_runtime_manuscript_directories",
  create_manuscript_directory: "create_runtime_manuscript_directory",
  rename_manuscript_directory: "rename_runtime_manuscript_directory",
  delete_manuscript_directory: "delete_runtime_manuscript_directory",
  get_writing_session: "get_runtime_writing_session",
  save_writing_session: "save_runtime_writing_session",
  list_manuscript_recovery_drafts: "list_runtime_manuscript_recovery_drafts",
  save_manuscript_recovery_draft: "save_runtime_manuscript_recovery_draft",
  clear_manuscript_recovery_draft: "clear_runtime_manuscript_recovery_draft",
  query_writing_note_catalog: "query_runtime_writing_note_catalog",
  prepare_writing_note_catalog: "prepare_runtime_writing_note_catalog",
  save_writing_document_checkpoint: "save_runtime_writing_document_checkpoint",
  list_writing_document_checkpoints: "list_runtime_writing_document_checkpoints",
} as const;

/** The backend write operations reached through this gateway. Saving a document
 * checkpoint and importing a note asset have their own gateways. */
export const BACKEND_WRITE_OPERATIONS = new Set<string>([
  "create_runtime_manuscript",
  "update_runtime_manuscript",
  "archive_runtime_manuscript",
  "restore_runtime_manuscript",
  "delete_runtime_manuscript",
  "save_runtime_manuscript_file",
  "create_runtime_manuscript_file",
  "rename_runtime_manuscript_file",
  "delete_runtime_manuscript_file",
  "create_runtime_manuscript_directory",
  "rename_runtime_manuscript_directory",
  "delete_runtime_manuscript_directory",
  "save_runtime_writing_session",
  "save_runtime_manuscript_recovery_draft",
  "clear_runtime_manuscript_recovery_draft",
  "save_runtime_writing_document_checkpoint",
  "start_runtime_manuscript_compile",
  "cancel_runtime_manuscript_compile",
  "prepare_runtime_writing_note_catalog",
  "list_runtime_manuscript_bibliography_entries",
  "sync_runtime_manuscript_bibliography",
  "rekey_runtime_manuscript_citations",
  "bind_runtime_manuscript_citation",
  "update_runtime_manuscript_bibliography_entry",
  "link_runtime_manuscript_bibliography_entry",
  "remove_unused_runtime_imported_bibliography_entries",
  "restore_runtime_manuscript_bibliography",
  "import_runtime_manuscript_project",
  "duplicate_runtime_manuscript",
  "import_runtime_manuscript_resources",
]);

let requestCounter = 0;

function createWriteRequestId(operation: string): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  requestCounter += 1;
  return `${operation}-${Date.now()}-${requestCounter}`;
}

type Request = <T>(operation: string, payload?: Readonly<Record<string, unknown>>) => Promise<T>;

function requestFor(transport: PluginTransport, capability: string): Request {
  return <T>(operation: string, payload: Readonly<Record<string, unknown>> = {}) =>
    transport.request<T>({
      capability,
      operation,
      payload,
      ...(BACKEND_WRITE_OPERATIONS.has(operation) ? {requestId: createWriteRequestId(operation)} : {}),
    });
}

function runtimeOperation(operation: string): string {
  return RUNTIME_OPERATIONS[operation as keyof typeof RUNTIME_OPERATIONS] ?? operation;
}

type NativeCitationCandidate = Omit<CitationCandidate, "issuedYear" | "citationKey"> & {
  readonly issuedYear?: number | null;
  readonly citationKey?: string | null;
};

/** The writing package owns the method-to-operation mapping. Core only routes
 * these declared operations to the selected package host. */
export function createTransportWritingGateway(transport: PluginTransport): WritingGateway {
  const invoke: Request = <T>(operation: string, payload: Readonly<Record<string, unknown>> = {}) =>
    requestFor(transport, PROJECT_FILES)<T>(runtimeOperation(operation), payload);
  const preview = requestFor(transport, IMPORT_PREVIEW);
  type NoteCatalog = NonNullable<WritingGateway["noteCatalog"]>;
  return {
    noteCatalog: {
      async queryWritingNoteCatalog(query) {
        return invoke<Awaited<ReturnType<NoteCatalog["queryWritingNoteCatalog"]>>>("query_writing_note_catalog", {query});
      },
      async prepareWritingNoteCatalog(options) {
        return invoke<Awaited<ReturnType<NoteCatalog["prepareWritingNoteCatalog"]>>>("prepare_writing_note_catalog", {
          retryErrors: options?.retryErrors ?? false,
          ...(options?.scope === undefined ? {} : {scope: options.scope}),
        });
      },
    },
    listBibliographyEntries: (manuscriptId, includeUnusedAutomatic = false) =>
      invoke("list_manuscript_bibliography_entries", {manuscriptId, includeUnusedAutomatic}),
    removeUnusedImportedBibliographyEntries: manuscriptId =>
      invoke("remove_unused_imported_bibliography_entries", {manuscriptId}),
    linkBibliographyEntry: (manuscriptId, entryId, literatureItemId) =>
      invoke("link_manuscript_bibliography_entry", {manuscriptId, entryId, literatureItemId}),
    updateBibliographyEntry: (manuscriptId, entryId, expectedBibtex, draft) =>
      invoke("update_manuscript_bibliography_entry", {manuscriptId, entryId, expectedBibtex, draft}),
    supportsCompilation: true,
    duplicateManuscript: manuscriptId => invoke<Manuscript>("duplicate_manuscript", {manuscriptId}),
    listManuscripts: () => invoke<readonly Manuscript[]>("list_manuscripts"),
    createManuscript: (draft: ManuscriptDraft) => invoke<Manuscript>("create_manuscript", {draft}),
    archiveManuscript: manuscriptId => invoke<Manuscript>("archive_manuscript", {manuscriptId}),
    deleteManuscript: async manuscriptId => { await invoke("delete_manuscript", {manuscriptId}); },
    restoreManuscript: manuscriptId => invoke<Manuscript>("restore_manuscript", {manuscriptId}),
    updateManuscript: (request: UpdateManuscriptRequest) => invoke<Manuscript>("update_manuscript", {request}),
    listFiles: manuscriptId => invoke<readonly ManuscriptFile[]>("list_manuscript_files", {manuscriptId}),
    readFile: (manuscriptId, relativePath) => invoke<ManuscriptFileContent>("read_manuscript_file", {manuscriptId, relativePath}),
    saveFile: (request: SaveManuscriptFileRequest) => invoke<ManuscriptFileContent>("save_manuscript_file", {request}),
    createFile: (manuscriptId: string, relativePath: string, content = "") =>
      invoke<ManuscriptFileContent>("create_manuscript_file", {manuscriptId, relativePath, content}),
    renameFile: (manuscriptId: string, fromPath: string, toPath: string) =>
      invoke<Manuscript>("rename_manuscript_file", {manuscriptId, fromPath, toPath}),
    deleteFile: async (manuscriptId: string, relativePath: string) => {
      await invoke("delete_manuscript_file", {manuscriptId, relativePath});
    },
    listDirectories: (manuscriptId: string) => invoke<readonly ManuscriptDirectory[]>("list_manuscript_directories", {manuscriptId}),
    createDirectory: (manuscriptId: string, relativePath: string) =>
      invoke<ManuscriptDirectory>("create_manuscript_directory", {manuscriptId, relativePath}),
    renameDirectory: (manuscriptId: string, fromPath: string, toPath: string) =>
      invoke<Manuscript>("rename_manuscript_directory", {manuscriptId, fromPath, toPath}),
    deleteDirectory: async (manuscriptId: string, relativePath: string) => {
      await invoke("delete_manuscript_directory", {manuscriptId, relativePath});
    },
    importResources: (manuscriptId: string, destinationDirectory: string, sourcePaths: readonly string[]) =>
      invoke<ManuscriptResourceImportResult>("import_manuscript_resources", {manuscriptId, destinationDirectory, sourcePaths}),
    saveSession: async (draft: WritingSessionDraft) => { await invoke("save_writing_session", {draft}); },
    getSession: async (manuscriptId: string) => (await invoke<WritingSession | null>("get_writing_session", {manuscriptId})) ?? undefined,
    saveRecoveryDraft: (draft: RecoveryDraftInput) => invoke<RecoveryDraft>("save_manuscript_recovery_draft", {draft}),
    listRecoveryDrafts: (manuscriptId: string) => invoke<readonly RecoveryDraft[]>("list_manuscript_recovery_drafts", {manuscriptId}),
    clearRecoveryDraft: async (manuscriptId: string, relativePath: string) => {
      await invoke("clear_manuscript_recovery_draft", {manuscriptId, relativePath});
    },
    previewImport: (sourcePath: string) => preview<ManuscriptImportPreview>("preview_runtime_writing_project_import", {sourcePath}),
    importProject: (title: string, sourcePath: string, rootPath: string) =>
      invoke<ManuscriptTransferResult>("import_manuscript_project", {title, sourcePath, rootPath}),
    exportSource: (manuscriptId: string, destinationPath: string) =>
      invoke<ManuscriptExportResult>("export_manuscript_source", {manuscriptId, destinationPath, renameOnConflict: true}),
    exportPdf: (manuscriptId: string, destinationPath: string) =>
      invoke<ManuscriptExportResult>("export_manuscript_pdf", {manuscriptId, destinationPath, renameOnConflict: true}),
    forwardSynctex: (runId: string, relativePath: string, line: number, column: number) =>
      invoke<readonly SynctexPdfLocation[]>("forward_manuscript_synctex", {runId, relativePath, line, column}),
    inverseSynctex: (runId: string, page: number, x: number, y: number) =>
      invoke<readonly SynctexSourceLocation[]>("inverse_manuscript_synctex", {runId, page, x, y}),
    detectToolchain: () => invoke<LatexToolchainInfo>("detect_latex_toolchain"),
    startCompile: (manuscriptId: string, engine: LatexEngine, options?: CompileOptions) =>
      invoke<CompileRun>("start_manuscript_compile", {manuscriptId, engine, options}),
    getCompileRun: (runId: string) => invoke<CompileRun>("get_manuscript_compile_run", {runId}),
    getLatestCompileRun: async (manuscriptId: string) =>
      (await invoke<CompileRun | null>("get_latest_manuscript_compile_run", {manuscriptId})) ?? undefined,
    getLatestPdfCompileRun: async (manuscriptId: string) =>
      (await invoke<CompileRun | null>("get_latest_pdf_manuscript_compile_run", {manuscriptId})) ?? undefined,
    isCompileCurrent: (runId: string) => invoke<boolean>("is_manuscript_compile_current", {runId}),
    cancelCompile: async (runId: string) => { await invoke("cancel_manuscript_compile", {runId}); },
    readCompilePdf: async (runId: string) => {
      const value = await invoke<ArrayBuffer | Uint8Array | readonly number[]>("read_manuscript_compile_pdf", {runId});
      if (value instanceof Uint8Array) return value;
      if (value instanceof ArrayBuffer) return new Uint8Array(value);
      return Uint8Array.from(value);
    },
    searchCitations: async (manuscriptId: string, query: string, scope: CitationScope) => {
      const candidates = await invoke<readonly NativeCitationCandidate[]>("search_manuscript_citations", {manuscriptId, query, scope});
      return candidates.map(({issuedYear, citationKey, ...candidate}) => ({
        ...candidate,
        ...(issuedYear === null || issuedYear === undefined ? {} : {issuedYear}),
        ...(citationKey === null || citationKey === undefined ? {} : {citationKey}),
      }));
    },
    listCitationBindings: (manuscriptId: string) => invoke<readonly CitationBinding[]>("list_manuscript_citation_bindings", {manuscriptId}),
    bindCitation: (manuscriptId: string, entry: BibliographyEntryInput) =>
      invoke<CitationBinding>("bind_manuscript_citation", {manuscriptId, entry}),
    rekeyCitations: (manuscriptId, assignments) => invoke("rekey_manuscript_citations", {manuscriptId, assignments}),
    syncBibliography: (manuscriptId: string, entries: readonly BibliographyEntryInput[]) =>
      invoke<BibliographyStatus>("sync_manuscript_bibliography", {manuscriptId, entries}),
    getBibliographyStatus: (manuscriptId: string) => invoke<BibliographyStatus>("get_runtime_manuscript_bibliography_status", {manuscriptId}),
    regenerateBibliography: (manuscriptId: string) =>
      invoke<BibliographyStatus>("regenerate_manuscript_bibliography", {manuscriptId}),
    preserveBibliographyEdits: (manuscriptId: string) =>
      invoke<BibliographyStatus>("preserve_manuscript_bibliography_edits", {manuscriptId}),
  };
}
