import type {PluginTransport} from "@research-assistant/workbench-sdk/transport";
import {
  decodeWritingNoteCatalogPage,
  decodeWritingNoteCatalogPreparation,
  NotesGatewayError,
  type NotesErrorCode,
} from "@research-assistant/data/notes";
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
} from "@research-assistant/writing";
import type {WritingGateway} from "./writingGateway";

const PROJECT_FILES = "writing.project-files";
const IMPORT_PREVIEW = "writing.import-preview";

type Request = <T>(operation: string, payload?: Readonly<Record<string, unknown>>) => Promise<T>;

function requestFor(transport: PluginTransport, capability: string): Request {
  return <T>(operation: string, payload: Readonly<Record<string, unknown>> = {}) =>
    transport.request<T>({capability, operation, payload});
}

async function noteCommand(transport: PluginTransport, operation: string, payload: Readonly<Record<string, unknown>>): Promise<unknown> {
  try {
    return await requestFor(transport, PROJECT_FILES)(operation, payload);
  } catch (reason: unknown) {
    if (reason instanceof NotesGatewayError) throw reason;
    if (reason && typeof reason === "object") {
      const error = reason as {readonly code?: unknown; readonly message?: unknown; readonly currentRevision?: unknown};
      throw new NotesGatewayError(
        typeof error.code === "string" ? error.code as NotesErrorCode : "operation_unknown",
        typeof error.message === "string" ? error.message : reason instanceof Error ? reason.message : String(reason),
        Number.isSafeInteger(error.currentRevision) && (error.currentRevision as number) >= 0
          ? error.currentRevision as number : undefined,
      );
    }
    throw new NotesGatewayError("operation_unknown", String(reason));
  }
}

type NativeCitationCandidate = Omit<CitationCandidate, "issuedYear" | "citationKey"> & {
  readonly issuedYear?: number | null;
  readonly citationKey?: string | null;
};

/** The writing package owns the method-to-operation mapping. Core only routes
 * these declared operations to the selected package host. */
export function createTransportWritingGateway(transport: PluginTransport): WritingGateway {
  const invoke = requestFor(transport, PROJECT_FILES);
  const preview = requestFor(transport, IMPORT_PREVIEW);
  return {
    noteCatalog: {
      async queryWritingNoteCatalog(query) {
        return decodeWritingNoteCatalogPage(await noteCommand(transport, "query_writing_note_catalog", {query}), query.limit ?? 20);
      },
      async prepareWritingNoteCatalog(options) {
        return decodeWritingNoteCatalogPreparation(await noteCommand(transport, "prepare_writing_note_catalog", {
          retryErrors: options?.retryErrors ?? false,
          ...(options?.scope === undefined ? {} : {scope: options.scope}),
        }));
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
    previewImport: (sourcePath: string) => preview<ManuscriptImportPreview>("preview_import", {sourcePath}),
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
    readCompilePdf: async (runId: string) => new Uint8Array(await invoke<number[]>("read_manuscript_compile_pdf", {runId})),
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
