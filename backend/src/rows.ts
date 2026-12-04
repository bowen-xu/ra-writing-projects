import {
  BackendFailure,
  type DataValue,
  type JsonValue,
} from "@research-assistant/workbench-backend-sdk/plugin-backend";

export type Row = readonly DataValue[];

export function isRecord(value: JsonValue | undefined): value is {readonly [key: string]: JsonValue} {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function requireObject(value: JsonValue | undefined, message: string): {readonly [key: string]: JsonValue} {
  if (!isRecord(value)) throw new BackendFailure("invalid_input", message);
  return value;
}

export function requireString(record: {readonly [key: string]: JsonValue}, field: string, message: string): string {
  const value = record[field];
  if (typeof value !== "string") throw new BackendFailure("invalid_input", message);
  return value;
}

export function requireOptionalString(
  record: {readonly [key: string]: JsonValue},
  field: string,
  message: string,
): string | null {
  const value = record[field];
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new BackendFailure("invalid_input", message);
  return value;
}

export function requireStringArray(
  record: {readonly [key: string]: JsonValue},
  field: string,
  message: string,
): readonly string[] {
  const value = record[field];
  if (!Array.isArray(value) || value.some(item => typeof item !== "string")) {
    throw new BackendFailure("invalid_input", message);
  }
  return value as readonly string[];
}

export function requireJsonField(
  record: {readonly [key: string]: JsonValue},
  field: string,
  message: string,
): JsonValue {
  if (!Object.hasOwn(record, field)) throw new BackendFailure("invalid_input", message);
  return record[field]!;
}

export function textParam(value: string): DataValue {
  return {kind: "text", value};
}

export function optionalTextParam(value: string | null): DataValue {
  return value === null ? {kind: "null", value: null} : {kind: "text", value};
}

export function integerParam(value: bigint): DataValue {
  return {kind: "integer", value};
}

export function optionalIntegerParam(value: bigint | null): DataValue {
  return value === null ? {kind: "null", value: null} : {kind: "integer", value};
}

export function manuscriptNotFound(): BackendFailure {
  return new BackendFailure("not_found", "稿件不存在");
}

export function invalidManuscript(): BackendFailure {
  return new BackendFailure("invalid_input", "稿件信息无效");
}

export function invalidPath(): BackendFailure {
  return new BackendFailure("invalid_input", "稿件路径无效");
}

export function compileRunNotFound(): BackendFailure {
  return new BackendFailure("compile_run_not_found", "编译任务不存在");
}

function rowStorageError(detail: string): BackendFailure {
  return new BackendFailure("storage_error", `写作数据库行格式无效：${detail}`);
}

export function rowText(row: Row, index: number, group: string): string {
  const value = row[index];
  if (value?.kind !== "text") throw rowStorageError(`${group}[${index}] requires text`);
  return value.value;
}

export function rowOptionalText(row: Row, index: number, group: string): string | null {
  const value = row[index];
  if (value?.kind === "null") return null;
  if (value?.kind !== "text") throw rowStorageError(`${group}[${index}] requires text or null`);
  return value.value;
}

export function rowSafeNumber(row: Row, index: number, group: string): number {
  const value = row[index];
  if (value?.kind !== "integer") throw rowStorageError(`${group}[${index}] requires integer`);
  if (value.value < BigInt(Number.MIN_SAFE_INTEGER) || value.value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw rowStorageError(`${group}[${index}] integer exceeds JS safe range`);
  }
  return Number(value.value);
}

export function rowOptionalSafeNumber(row: Row, index: number, group: string): number | null {
  const value = row[index];
  if (value?.kind === "null") return null;
  return rowSafeNumber(row, index, group);
}

export function rowOptionalI32(row: Row, index: number, group: string): number | null {
  const value = row[index];
  if (value?.kind === "null") return null;
  if (value?.kind !== "integer") throw rowStorageError(`${group}[${index}] requires integer or null`);
  if (value.value < -2147483648n || value.value > 2147483647n) {
    throw rowStorageError(`${group}[${index}] i32 out of range`);
  }
  return Number(value.value);
}

/** One manuscript row as the handlers return it. */
export type ManuscriptRecord = {
  readonly id: string;
  readonly projectId: string;
  readonly title: string;
  readonly rootPath: string;
  readonly status: string;
  readonly createdAt: string;
  readonly updatedAt: string;
};

export function decodeManuscript(row: Row, expectedId?: string): ManuscriptRecord {
  if (row.length !== 7) throw rowStorageError("manuscript row column count");
  const id = rowText(row, 0, "manuscript");
  if (expectedId !== undefined && id !== expectedId) throw rowStorageError("manuscript identity mismatch");
  return {
    id,
    projectId: rowText(row, 1, "manuscript"),
    title: rowText(row, 2, "manuscript"),
    rootPath: rowText(row, 3, "manuscript"),
    status: rowText(row, 4, "manuscript"),
    createdAt: rowText(row, 5, "manuscript"),
    updatedAt: rowText(row, 6, "manuscript"),
  };
}

/** One writing-session row as the handlers return it. */
export type SessionRecord = {
  readonly manuscriptId: string;
  readonly openPaths: readonly string[];
  readonly activePath: string | null;
  readonly cursorState: JsonValue;
  readonly layoutState: JsonValue;
  readonly updatedAt: string;
};

export function decodeSession(row: Row, expectedId: string): SessionRecord {
  if (row.length !== 6) throw rowStorageError("session row column count");
  const manuscriptId = rowText(row, 0, "session");
  if (manuscriptId !== expectedId) throw rowStorageError("session manuscript mismatch");
  try {
    const openPaths = JSON.parse(rowText(row, 1, "session")) as JsonValue;
    if (!Array.isArray(openPaths) || openPaths.some(item => typeof item !== "string")) {
      throw rowStorageError("session open_paths_json must be string array");
    }
    return {
      manuscriptId,
      openPaths,
      activePath: rowOptionalText(row, 2, "session"),
      cursorState: JSON.parse(rowText(row, 3, "session")) as JsonValue,
      layoutState: JSON.parse(rowText(row, 4, "session")) as JsonValue,
      updatedAt: rowText(row, 5, "session"),
    };
  } catch (cause) {
    if (cause instanceof BackendFailure) throw cause;
    throw rowStorageError(`session JSON invalid: ${String(cause)}`);
  }
}

export function decodeRecoveryDraft(row: Row, expectedId: string): {readonly [key: string]: JsonValue} {
  if (row.length !== 5) throw rowStorageError("recovery draft row column count");
  const manuscriptId = rowText(row, 0, "recovery draft");
  if (manuscriptId !== expectedId) throw rowStorageError("recovery draft manuscript mismatch");
  return {
    manuscriptId,
    relativePath: rowText(row, 1, "recovery draft"),
    baseSha256: rowText(row, 2, "recovery draft"),
    content: rowText(row, 3, "recovery draft"),
    updatedAt: rowText(row, 4, "recovery draft"),
  };
}

export function decodeCitationBinding(row: Row, expectedId: string): {readonly [key: string]: JsonValue} {
  if (row.length !== 7) throw rowStorageError("citation binding row column count");
  const manuscriptId = rowText(row, 0, "citation binding");
  if (manuscriptId !== expectedId) throw rowStorageError("citation binding manuscript mismatch");
  return {
    manuscriptId,
    literatureItemId: rowText(row, 1, "citation binding"),
    citationKey: rowText(row, 2, "citation binding"),
    bibtexEntry: rowText(row, 3, "citation binding"),
    state: rowText(row, 4, "citation binding"),
    pinnedAt: rowText(row, 5, "citation binding"),
    updatedAt: rowText(row, 6, "citation binding"),
  };
}

export function decodeBibliographyStatus(rows: readonly Row[]): {readonly [key: string]: JsonValue} {
  if (rows.length > 1) throw rowStorageError("bibliography status has multiple rows");
  const row = rows[0];
  if (row === undefined) {
    return {
      relativePath: "references.bib",
      contentHash: null,
      generatedAt: null,
      status: "ready",
      warnings: [],
    };
  }
  if (row.length !== 4) throw rowStorageError("bibliography status row column count");
  return {
    relativePath: rowText(row, 0, "bibliography status"),
    contentHash: rowOptionalText(row, 1, "bibliography status"),
    generatedAt: rowOptionalText(row, 2, "bibliography status"),
    status: rowText(row, 3, "bibliography status"),
    warnings: [],
  };
}

export function decodeCompileRun(
  runRow: Row,
  diagnosticRows: readonly Row[],
  artifactRows: readonly Row[],
): {readonly [key: string]: JsonValue} {
  if (runRow.length !== 8) throw rowStorageError("compile run row column count");
  const rawStatus = rowText(runRow, 3, "compile run");
  return {
    id: rowText(runRow, 0, "compile run"),
    manuscriptId: rowText(runRow, 1, "compile run"),
    engine: rowText(runRow, 2, "compile run"),
    status: rawStatus === "timed_out" ? "timedOut" : rawStatus,
    diagnostics: diagnosticRows.map(row => {
      if (row.length !== 5) throw rowStorageError("compile diagnostic row column count");
      return {
        severity: rowText(row, 0, "compile diagnostic"),
        message: rowText(row, 1, "compile diagnostic"),
        file: rowOptionalText(row, 2, "compile diagnostic"),
        line: rowOptionalSafeNumber(row, 3, "compile diagnostic"),
        column: rowOptionalSafeNumber(row, 4, "compile diagnostic"),
      };
    }),
    artifacts: artifactRows.map(row => {
      if (row.length !== 3) throw rowStorageError("compile artifact row column count");
      return {
        kind: rowText(row, 0, "compile artifact"),
        byteSize: rowSafeNumber(row, 1, "compile artifact"),
        contentHash: rowOptionalText(row, 2, "compile artifact"),
      };
    }),
    rawOutput: rowText(runRow, 4, "compile run"),
    exitCode: rowOptionalI32(runRow, 5, "compile run"),
    startedAt: rowOptionalText(runRow, 6, "compile run"),
    finishedAt: rowOptionalText(runRow, 7, "compile run"),
  };
}
