import {isRecoveryFileName} from "@research-assistant/agent-api/workspace";
import type {DataRows} from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/data.js";
import type {ContextText} from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/agent-shapes.js";

export class InvalidRelativePath extends Error {
  readonly code = "InvalidRelativePath";
  constructor() {
    super("invalid source-relative path");
    this.name = "InvalidRelativePath";
  }
}

export function validateRelativePath(value: string): string {
  if (value === "" || /[\ud800-\udfff]/u.test(value) || new TextEncoder().encode(value).length > 1024
    || value.includes("\0") || value.includes("\\") || value.startsWith("/")
    || value.endsWith("/") || value === "." || value.startsWith("./")) {
    throw new InvalidRelativePath();
  }
  for (const segment of value.split("/")) {
    if (segment === "" || segment === ".") continue;
    const stem = (segment.split(".")[0] ?? segment).replace(/[A-Z]/gu, ch => ch.toLowerCase());
    if (segment === ".." || segment.endsWith(" ") || segment.endsWith(".") || isRecoveryFileName(segment)
      || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?![\s\S])/u.test(stem)) {
      throw new InvalidRelativePath();
    }
  }
  return value;
}

export interface Manuscript {
  readonly id: string;
  readonly projectId: string;
  readonly title: string;
  readonly rootPath: string;
  readonly status: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ManuscriptFile {
  readonly manuscriptId: string;
  readonly relativePath: string;
  readonly kind: string;
  readonly sizeBytes: bigint;
  readonly sha256: string;
  readonly modifiedAt: string;
}

export type Decision =
  | {readonly kind: "files"; readonly files: readonly ManuscriptFile[]}
  | {readonly kind: "context"; readonly decision: ContextDecision}
  | {readonly kind: "rejected"; readonly reason: string};

export interface WritingContextBuffer {
  readonly revision: string;
  readonly text: string;
}

export interface WritingContextSelection {
  readonly startUtf16: bigint;
  readonly endUtf16: bigint;
}

export interface WritingContextFile {
  readonly relativePath: string;
  readonly expectedDiskSha256: string;
  readonly buffer: WritingContextBuffer | null;
  readonly selection: WritingContextSelection | null;
}

export interface WritingContextRequest {
  readonly manuscriptId: string;
  readonly files: readonly WritingContextFile[];
}

export type WritingContextError = "invalidInput" | "conflict" | "unavailable" | "budget";

export type ContextInput =
  | {readonly phase: "validate"; readonly request: WritingContextRequest}
  | {readonly phase: "currentFile"; readonly manuscriptId: string; readonly relativePath: string; readonly rows: DataRows}
  | {readonly phase: "project"; readonly manuscriptId: string; readonly rows: DataRows}
  | {readonly phase: "registered"; readonly relativePath: string; readonly files: readonly ManuscriptFile[]}
  | {readonly phase: "materialize"; readonly manuscriptId: string; readonly file: WritingContextFile; readonly disk: string; readonly diskHash: string; readonly usedBytes: bigint};

export type ContextDecision =
  | {readonly phase: "validated"}
  | {readonly phase: "currentFile"; readonly request: WritingContextRequest}
  | {readonly phase: "projectAccepted"}
  | {readonly phase: "registered"}
  | {readonly phase: "materialized"; readonly source: ContextText; readonly usedBytes: bigint}
  | {readonly phase: "rejected"; readonly reason: WritingContextError};
