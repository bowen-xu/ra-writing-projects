import {BackendFailure} from "@research-assistant/workbench-backend-sdk/plugin-backend";

/** The original `writing_error` categories, messages and codes of the
 * bibliography workflows. An operation reports one as the `BackendFailure`
 * its gateway already maps, with the same code and message as before. */
const MESSAGES = {
  ProjectNotFound: "研究项目不存在",
  ManuscriptNotFound: "稿件不存在",
  ManuscriptMustBeArchived: "请先归档稿件，再永久删除",
  InvalidManuscript: "稿件信息无效",
  InvalidManuscriptId: "稿件标识无效",
  InvalidPath: "稿件路径无效",
  FileNotFound: "稿件文件不存在",
  FileConflict: "文件已在其他位置被修改，请重新载入后再保存",
  InvalidCheckpoint: "写作文件检查点格式无效",
  CheckpointConflict: "写作文件检查点已变化，请重新核对当前版本",
  FileTooLarge: "文本文件超过 8 MiB 限制",
  UnsupportedEncoding: "第一版只支持 UTF-8 文本文件",
  SymlinkNotAllowed: "稿件工程不允许符号链接",
  CompileAlreadyRunning: "该稿件已有编译任务正在运行",
  CitationSourceNotFound: "引用来源不存在或已移入回收站",
  LiteratureUnavailable: "literature_citations_unavailable：当前未装配文献管理插件；原引用与稿内书目已保留",
  InvalidBibtexEntry: "Citation.js 必须提供单个有效 BibTeX entry",
  BibliographyConflict: "受管 references.bib 已被手工修改，请先选择恢复生成版本或转为用户文件",
} as const;
const PREFIX = {
  Database: "写作数据库操作失败：",
  Json: "写作状态序列化失败：",
  Io: "稿件文件操作失败：",
  ManagedBibliography: "BibTeX 文件由参考文献管理器维护，不能直接编辑：",
  BibliographyImport: "BibTeX 导入未完成：",
} as const;
const CODE = {
  ProjectNotFound: "not_found", ManuscriptNotFound: "not_found", FileNotFound: "not_found",
  InvalidManuscript: "invalid_input", ManuscriptMustBeArchived: "invalid_input", InvalidManuscriptId: "invalid_input",
  InvalidPath: "invalid_input", InvalidCheckpoint: "invalid_input",
  FileConflict: "file_conflict", CheckpointConflict: "checkpoint_conflict", FileTooLarge: "file_too_large",
  UnsupportedEncoding: "unsupported_encoding", SymlinkNotAllowed: "unsafe_path", CompileAlreadyRunning: "compile_already_running",
  CitationSourceNotFound: "citation_source_not_found", LiteratureUnavailable: "literature_citations_unavailable",
  InvalidBibtexEntry: "invalid_bibtex_entry", BibliographyConflict: "bibliography_conflict",
  ManagedBibliography: "managed_bibliography", BibliographyImport: "bibliography_import",
  Database: "storage_error", Json: "storage_error", Io: "storage_error",
} as const;

/** The kinds that come from a failed workspace file request. */
export type FileErrorKind =
  | "Io" | "InvalidManuscriptId" | "InvalidPath" | "FileNotFound" | "FileConflict" | "FileTooLarge" | "UnsupportedEncoding" | "SymlinkNotAllowed";
export type WritingErrorKind = keyof typeof MESSAGES | keyof typeof PREFIX | FileErrorKind | "Storage";

export class WritingError extends Error {
  constructor(readonly kind: WritingErrorKind, readonly original?: unknown) {
    const cause = original instanceof Error ? original.message : String(original);
    super(
      kind === "Storage" || kind === "Io" ? cause
        : kind in PREFIX ? `${PREFIX[kind as keyof typeof PREFIX]}${cause}`
        : MESSAGES[kind as keyof typeof MESSAGES],
      original === undefined ? undefined : {cause: original},
    );
    this.name = "WritingError";
  }

  code(): string {
    if (this.kind === "Storage") {
      return (this.original as {kind?: string} | undefined)?.kind === "QueryWorker" ? "db_query_worker_failed" : "storage_error";
    }
    return CODE[this.kind];
  }

  failure(): BackendFailure {
    return new BackendFailure(this.code(), this.message);
  }
}

const FILE_KIND: Readonly<Record<string, FileErrorKind>> = {
  not_found: "FileNotFound",
  file_conflict: "FileConflict",
  invalid_input: "InvalidPath",
  file_too_large: "FileTooLarge",
  unsupported_encoding: "UnsupportedEncoding",
  unsafe_path: "SymlinkNotAllowed",
};

/** A rejected workspace file request as the original text-file error. */
export function fileError(cause: unknown): WritingError {
  if (!(cause instanceof BackendFailure)) throw cause;
  return new WritingError(FILE_KIND[cause.code] ?? "Io", cause);
}

export type BibliographyRejection =
  | {readonly kind: "invalidPath"}
  | {readonly kind: "invalidBibtexEntry"}
  | {readonly kind: "bibliographyImport"; readonly cause: string};

/** The original `from_bibliography_error`: a publication, adoption or entry rejection. */
export function bibliographyError(reason: BibliographyRejection): WritingError {
  switch (reason.kind) {
    case "invalidPath": return new WritingError("InvalidPath");
    case "invalidBibtexEntry": return new WritingError("InvalidBibtexEntry");
    default: return new WritingError("BibliographyImport", reason.cause);
  }
}

export type MutationRejection =
  | {readonly kind: "invalidManuscript"}
  | {readonly kind: "bibliography"; readonly cause: BibliographyRejection}
  | {readonly kind: "managedBibliography"; readonly cause: string}
  | {readonly kind: "fileConflict"}
  | {readonly kind: "citationSourceNotFound"}
  | {readonly kind: "literatureUnavailable"};

/** The original `from_bibliography`: a mutation rejection. */
export function mutationRejection(reason: MutationRejection): WritingError {
  switch (reason.kind) {
    case "invalidManuscript": return new WritingError("InvalidManuscript");
    case "bibliography": return bibliographyError(reason.cause);
    case "managedBibliography": return new WritingError("ManagedBibliography", reason.cause);
    case "fileConflict": return new WritingError("FileConflict");
    case "citationSourceNotFound": return new WritingError("CitationSourceNotFound");
    case "literatureUnavailable": return new WritingError("LiteratureUnavailable");
  }
}

export type RekeyRejection =
  | {readonly kind: "bibliography"; readonly cause: BibliographyRejection}
  | {readonly kind: "project"; readonly cause: ProjectRejection}
  | {readonly kind: "citationSourceNotFound"};

export type ProjectRejection =
  | "projectNotFound" | "manuscriptNotFound" | "fileNotFound" | "manuscriptMustBeArchived" | "invalidManuscript"
  | "invalidManuscriptId" | "invalidPath" | "invalidCheckpoint" | "checkpointConflict" | "fileTooLarge" | "compileAlreadyRunning";

const PROJECT_KIND = {
  projectNotFound: "ProjectNotFound", manuscriptNotFound: "ManuscriptNotFound", fileNotFound: "FileNotFound",
  manuscriptMustBeArchived: "ManuscriptMustBeArchived", invalidManuscript: "InvalidManuscript", invalidManuscriptId: "InvalidManuscriptId",
  invalidPath: "InvalidPath", invalidCheckpoint: "InvalidCheckpoint", checkpointConflict: "CheckpointConflict",
  fileTooLarge: "FileTooLarge", compileAlreadyRunning: "CompileAlreadyRunning",
} as const satisfies Record<ProjectRejection, WritingErrorKind>;

/** The original `from_rekey`: a citation-key migration rejection. */
export function rekeyRejection(reason: RekeyRejection): WritingError {
  if (reason.kind === "citationSourceNotFound") return new WritingError("CitationSourceNotFound");
  if (reason.kind === "bibliography") return bibliographyError(reason.cause);
  return new WritingError(PROJECT_KIND[reason.cause]);
}

/** A decision answered with another kind than its caller asked for. In the
 * original split runtime this was `plugin_host_response_mismatch`; the
 * decisions now run in this process, so it only marks a programming error. */
export function bibliographyMismatch(): BackendFailure {
  return new BackendFailure("storage_error", "写作书目结果与实际阶段不匹配。");
}
