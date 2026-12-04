import {BackendFailure} from "@research-assistant/workbench-backend-sdk/plugin-backend";
import {validateRelativePath} from "@research-assistant/workbench-backend-sdk/resource-path";
import {citesAnyKey, parseImportedFiles, rewriteCitationKeys} from "./bibliography-bibtex.ts";
import {bibliographyError} from "./writing-error.ts";

/** The transfer decisions the writing host made: what an import preview
 * reports, which root an imported project takes, how a duplicate is titled,
 * and how bibliography resources are normalized to free citation keys. Core
 * brings the files in; these decisions only read what it reports. */

export const RESOURCE_FILE_LIMIT = 256;

const PREVIEW_CANDIDATE = /\.(?:tex|bib|bst|sty|cls)$/iu;

export type TransferCode = "invalid_input" | "file_too_large" | "unsafe_path" | "storage_error";

/** A refused transfer, with the code and message it always had. */
export function transferRejected(code: TransferCode, message: string): BackendFailure {
  return new BackendFailure(code, message);
}

/** The first 175 characters of the title, marked as a copy. */
export function duplicateTitleDecision(title: string): string {
  return `${[...title].slice(0, 175).join("")}（副本）`;
}

/** The files of an imported directory an import preview offers as roots. */
export function previewCandidatesDecision(files: readonly string[]): readonly string[] {
  return files.filter(file => PREVIEW_CANDIDATE.test(file)).slice(0, 128);
}

const rootOrder = (a: string, b: string): number => a === "main.tex" ? -1 : b === "main.tex" ? 1 : a.localeCompare(b);

/** The `.tex` files that declare a document class, `main.tex` first. */
export function rootCandidatesDecision(files: readonly string[], headOf: (relativePath: string) => string): readonly string[] {
  return files.filter(relative => relative.toLowerCase().endsWith(".tex") && headOf(relative).includes("\\documentclass")).sort(rootOrder);
}

/** The root of an imported project: the requested candidate, else
 * `main.tex`, else the first one found. */
export function selectRootDecision(candidates: readonly string[], requested: string | null): string {
  if (candidates.length === 0) throw transferRejected("invalid_input", "稿件根文件候选为空");
  if (requested !== null) {
    const trimmed = requested.trim();
    try {
      validateRelativePath(trimmed);
    } catch {
      throw transferRejected("invalid_input", "稿件根文件路径无效");
    }
    if (!candidates.includes(trimmed)) throw transferRejected("invalid_input", "稿件根文件不存在");
    return trimmed;
  }
  return candidates.includes("main.tex") ? "main.tex" : candidates[0]!;
}

export interface ResourcePlan {
  /** Each imported `.bib` file with its keys replaced, as `[path, text]`. */
  readonly files: readonly (readonly [string, string])[];
  /** Every renamed citation key, old to new. */
  readonly mapping: Readonly<Record<string, string>>;
  /** The renames that were not forced by a key the manuscript already has. */
  readonly documentMapping: Readonly<Record<string, string>>;
}

/** Imported `.bib` files whose keys are invalid or already taken get free
 * keys. A rename that no existing key forced means the sources that cite it
 * have to come in the same import. */
export function normalizeResourcesDecision(sources: readonly (readonly [string, string])[], occupied: readonly string[]): ResourcePlan {
  try {
    const parsed = parseImportedFiles(sources, null, occupied, true);
    const mapping: Record<string, string> = {};
    for (const file of parsed) {
      for (const entry of file.entries) if (entry.key !== entry.originalKey) mapping[entry.originalKey] = entry.key;
    }
    const taken = new Set(occupied);
    const documentMapping = Object.fromEntries(Object.entries(mapping).filter(([old]) => !taken.has(old)));
    const files = parsed.map(file => [file.path, `${file.support}\n${file.entries.map(entry => entry.normalized).join("\n\n")}\n`] as const);
    return {files, mapping, documentMapping};
  } catch (cause) {
    throw bibliographyError({kind: "bibliographyImport", cause: cause instanceof Error ? cause.message : String(cause)});
  }
}

export const DOCUMENT_MAPPING_MESSAGE = "现有正文使用了需要规范化的引用键。请通过项目导入同时迁移正文；本次资源未导入。";

/** A TeX source with its citation keys mapped. An existing source may not
 * cite a key that has to change: its keys are only renamed by a project
 * import. A source that cites none is returned as it is. */
export function resourceSourceDecision(source: string, mapping: Readonly<Record<string, string>>, existing: boolean): string {
  if (!citesAnyKey(source, Object.keys(mapping))) return source;
  if (existing) throw bibliographyError({kind: "bibliographyImport", cause: DOCUMENT_MAPPING_MESSAGE});
  return rewriteCitationKeys(source, mapping);
}
