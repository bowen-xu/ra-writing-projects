import {randomUUID} from "node:crypto";
import path from "node:path";
import {
  BackendFailure,
  type JsonValue,
  type OperationContext,
  type OperationHandler,
} from "@research-assistant/workbench-backend-sdk/plugin-backend";
import {validateRelativePath, writingNoteAssetPath} from "@research-assistant/workbench-backend-sdk/resource-path";
import {parseInverseCandidates} from "../../host/src/compile-synctex.mts";
import {
  decodeCompileRun,
  integerParam,
  invalidPath,
  manuscriptNotFound,
  optionalIntegerParam,
  optionalTextParam,
  requireObject,
  requireString,
  rowOptionalText,
  rowSafeNumber,
  rowText,
  textParam,
} from "./rows.ts";

type JsonObject = {readonly [key: string]: JsonValue};

const MANUSCRIPT_ROOT = "manuscripts";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const AGENT_COMPILE_TTL_SECONDS = 3600;
const MAX_PDF_BYTES = 256 * 1024 * 1024;
const MAX_SYNCTEX_BYTES = 256 * 1024 * 1024;
const NOTE_ASSET_MAX_BYTES = 16 * 1024 * 1024;
const LATEX_TOOL_NAMES = ["latexmk", "pdflatex", "xelatex", "lualatex", "bibtex", "biber", "synctex", "kpsewhich"] as const;
const ENGINE_ARGS: Readonly<Record<string, string>> = {pdflatex: "-pdf", xelatex: "-xelatex", lualatex: "-lualatex"};
const ALLOWED_NOTE_ASSET_MIMES = new Set([
  "image/png", "image/jpeg", "image/gif", "image/webp", "application/pdf", "text/plain", "application/octet-stream",
]);
const IMAGE_EXTENSIONS: Readonly<Record<string, string>> = {
  "image/png": "png", "image/jpeg": "jpg", "image/jpg": "jpg", "image/gif": "gif", "image/webp": "webp",
};

function isObject(value: JsonValue | undefined): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function compileScopeFor(manuscriptId: string): string {
  return `compile-${manuscriptId}`;
}

function rootStem(rootPath: string): string {
  const stem = path.posix.basename(rootPath, path.posix.extname(rootPath));
  if (stem === "") throw invalidPath();
  return stem;
}

function noteImageDisplayName(assetId: string, mimeType: string): string | null {
  const mime = (mimeType.split(";")[0] ?? "").trim().toLowerCase();
  if (!mime.startsWith("image/")) return null;
  return `${assetId}.${IMAGE_EXTENSIONS[mime] ?? "bin"}`;
}

function compileDiagnostics(raw: string): {readonly severity: string; readonly message: string; readonly file: string | null; readonly line: bigint | null; readonly column: bigint | null}[] {
  const seen = new Set<string>();
  const output: {severity: string; message: string; file: string | null; line: bigint | null; column: bigint | null}[] = [];
  for (const line of raw.split(/\r?\n/u)) {
    const match = /^(.+?):(\d+):\s*(.+)$/u.exec(line.trim());
    if (!match) continue;
    const file = match[1]!.replace(/^\.\//u, "");
    try {validateRelativePath(file);} catch {continue;}
    const message = match[3]!.trim().slice(0, 1000);
    if (!message) continue;
    const severity = /warning/iu.test(message) ? "warning"
      : /error|undefined control sequence/iu.test(message) || message.startsWith("!") ? "error" : "info";
    const key = `${severity}\u0000${message}\u0000${file}\u0000${match[2]}`;
    if (seen.has(key)) continue;
    seen.add(key);
    output.push({severity, message, file, line: BigInt(match[2]!), column: null});
    if (output.length >= 500) break;
  }
  return output;
}

function parseForwardOutput(rawOutput: string): {readonly page: number; readonly x: number; readonly y: number; readonly width: number; readonly height: number}[] {
  const locations: {page: number; x: number; y: number; width: number; height: number}[] = [];
  let current: {page: number; x?: number; y?: number; width: number; height: number} | null = null;
  for (const line of rawOutput.split(/\r?\n/u)) {
    const [key, raw] = line.split(/:(.*)/u).map(value => value?.trim());
    if (key === "Page") {
      if (current?.x !== undefined && current.y !== undefined) {
        locations.push({page: current.page, x: current.x, y: current.y, width: current.width, height: current.height});
      }
      current = {page: Number(raw), width: 0, height: 0};
    } else if (current && key === "x") current.x = Number(raw);
    else if (current && key === "y") current.y = Number(raw);
    else if (current && key === "W") current.width = Number(raw);
    else if (current && key === "H") current.height = Number(raw);
  }
  if (current?.x !== undefined && current.y !== undefined) {
    locations.push({page: current.page, x: current.x, y: current.y, width: current.width, height: current.height});
  }
  return locations;
}

function resolveSnapshotInput(rawInput: string, knownFiles: ReadonlySet<string>): string | null {
  const normalized = rawInput.replaceAll("\\", "/");
  const parts = normalized.split("/").filter(part => part !== "" && part !== "." && part !== "..");
  for (let start = 0; start < parts.length; start += 1) {
    const candidate = parts.slice(start).join("/");
    if (knownFiles.has(candidate)) return candidate;
  }
  return null;
}

async function loadSynctexContext(context: OperationContext, runId: string) {
  const rows = await context.read("project-compile-synctex-context", [textParam(runId)]);
  const row = rows[0];
  if (row === undefined) throw new BackendFailure("synctex_unavailable", "该编译记录没有可用的 SyncTeX 索引。");
  const manuscriptId = rowText(row, 0, "synctex-context");
  const rootPath = rowText(row, 1, "synctex-context");
  const inputHash = rowOptionalText(row, 3, "synctex-context");
  if (inputHash === null) throw new BackendFailure("synctex_unavailable", "该编译记录缺少源码摘要，请重新编译。");
  const manifest = await context.callParticipant("core.workspace-files", "manifestHash", {
    adoptedRoot: MANUSCRIPT_ROOT, scope: manuscriptId, subpath: "source",
    excludeExtensions: [".ranote"], excludeDirectories: [".ranote-assets"],
  });
  if (!isObject(manifest) || manifest.sha256 !== inputHash) {
    throw new BackendFailure("synctex_unavailable", "稿件内容在最近一次编译后已变更，请重新编译后再同步定位。");
  }
  const stem = rootStem(rootPath);
  const scope = compileScopeFor(manuscriptId);
  const pdfRel = `${runId}/output/${stem}.pdf`;
  const synctexRel = `${runId}/output/${stem}.synctex.gz`;
  const [pdfStat, synctexStat] = await Promise.all([
    context.callParticipant("core.workspace-files", "stat", {scope, relativePath: pdfRel}),
    context.callParticipant("core.workspace-files", "stat", {scope, relativePath: synctexRel}),
  ]);
  if (!isObject(pdfStat) || pdfStat.exists !== true || pdfStat.kind !== "file"
    || !isObject(synctexStat) || synctexStat.exists !== true || synctexStat.kind !== "file") {
    throw new BackendFailure("synctex_unavailable", "编译缓存中的 PDF 或 SyncTeX 文件已不存在，请重新编译。");
  }
  return {manuscriptId, rootPath, stem, scope, pdfRel};
}

export function createWritingCompileHandlers(): Readonly<Record<string, OperationHandler>> {
  return {
    async start_runtime_manuscript_compile(context) {
      const record = requireObject(context.payload, "LaTeX 编译请求无效。");
      const manuscriptId = requireString(record, "manuscriptId", "稿件标识无效").trim();
      const engine = requireString(record, "engine", "LaTeX 引擎无效").trim();
      const engineArg = ENGINE_ARGS[engine];
      if (engineArg === undefined) {
        throw new BackendFailure("invalid_input", "LaTeX engine 只允许 pdflatex、xelatex 或 lualatex");
      }
      const rawOpts = isObject(record.options) ? record.options : {};
      const options = {
        stopOnFirstError: rawOpts.stopOnFirstError === true,
        draft: rawOpts.draft === true,
        fromScratch: rawOpts.fromScratch === true,
      };
      const rootRows = await context.read("project-compile-root", [textParam(manuscriptId)]);
      const rootRow = rootRows[0];
      if (rootRow === undefined) throw manuscriptNotFound();
      const rootPath = rowText(rootRow, 0, "compile-root");
      try {validateRelativePath(rootPath);} catch {throw invalidPath();}
      const activeRows = await context.read("project-active-compile", [textParam(manuscriptId)]);
      if (activeRows[0] !== undefined && rowSafeNumber(activeRows[0], 0, "active-compile") !== 0) {
        throw new BackendFailure("compile_already_running", "该稿件已有编译任务正在运行");
      }
      const probed = await context.callParticipant("core.process", "probeTools", {
        names: [...LATEX_TOOL_NAMES],
        versionFlags: {latexmk: "-v"},
      });
      if (!isObject(probed) || !Array.isArray(probed.tools) || typeof probed.checkedAt !== "string") {
        throw new BackendFailure("storage_error", "工具链探测返回格式无效。");
      }
      const tools = probed.tools as readonly {readonly name: string; readonly available: boolean}[];
      const hasTool = (name: string) => tools.some(t => t.name === name && t.available);
      const supportedEngines = (["pdflatex", "xelatex", "lualatex"] as const).filter(e => hasTool("latexmk") && hasTool(e));
      if (!supportedEngines.includes(engine as "pdflatex" | "xelatex" | "lualatex")) {
        throw new BackendFailure("toolchain_unavailable", "本机没有可用的 latexmk 与 LaTeX engine");
      }
      const toolchainInfo = {available: true, tools: probed.tools, supportedEngines, checkedAt: probed.checkedAt};
      const runId = randomUUID();
      const scope = compileScopeFor(manuscriptId);
      await context.write("project-compile-create", [textParam(runId), textParam(manuscriptId), textParam(engine), textParam(rootPath)]);
      await context.write("project-compile-running", [textParam(runId)]);

      const copied = await context.callParticipant("core.workspace-files", "copyScope", {
        adoptedRoot: MANUSCRIPT_ROOT, scope: manuscriptId, subpath: "source",
        targetScope: scope, targetSubpath: `${runId}/snapshot`,
        excludeExtensions: [".ranote"], excludeDirectories: [".ranote-assets"],
      });
      if (!isObject(copied) || typeof copied.sha256 !== "string") {
        throw new BackendFailure("storage_error", "编译快照创建失败。");
      }
      const inputHash = copied.sha256;
      const rootStat = await context.callParticipant("core.workspace-files", "stat", {
        scope, relativePath: `${runId}/snapshot/${rootPath}`,
      });
      if (!isObject(rootStat) || rootStat.exists !== true || rootStat.kind !== "file") {
        throw new BackendFailure("not_found", "稿件文件不存在");
      }
      await context.callParticipant("core.workspace-files", "createDirectory", {scope, relativePath: `${runId}/output`});

      const flags = [
        options.stopOnFirstError ? "-halt-on-error" : "-f",
        ...(options.draft ? ["-usepretex=\\PassOptionsToPackage{draft}{graphics}\\PassOptionsToPackage{draft}{graphicx}"] : []),
        ...(options.fromScratch ? ["-gg"] : []),
      ];
      const runResult = await context.callParticipant("core.process", "run", {
        program: "latexmk",
        scope,
        cwdRelative: `${runId}/snapshot`,
        pathVars: {OUTDIR: `${runId}/output`},
        isolatedTemp: true,
        offline: true,
        timeoutMs: 120_000,
        maxOutputBytes: 4 * 1024 * 1024,
        args: [
          "-norc", engineArg, "-interaction=nonstopmode", "-file-line-error",
          "-synctex=1", "-latexoption=-no-shell-escape", "-outdir=${pathVar:OUTDIR}", rootPath, ...flags,
        ],
      });
      if (!isObject(runResult)) throw new BackendFailure("compile_process_error", "LaTeX 编译进程返回无效结果。");
      const stdout = typeof runResult.stdout === "string" ? runResult.stdout : "";
      const stderr = typeof runResult.stderr === "string" ? runResult.stderr : "";
      const exitCode = typeof runResult.exitCode === "number" ? runResult.exitCode : null;
      const timedOut = runResult.timedOut === true;
      const cancelled = runResult.cancelled === true;
      const combined = stdout !== "" && stderr !== "" ? `${stdout}\n--- stderr ---\n${stderr}` : stdout !== "" ? stdout : stderr;
      const rawOutput = `Compile options: ${JSON.stringify(options)}\n${combined}`;
      const storedStatus = cancelled ? "cancelled" : timedOut ? "timed_out" : exitCode === 0 ? "succeeded" : "failed";
      const parsedDiags = compileDiagnostics(rawOutput);
      const diagnostics = storedStatus === "failed" && !parsedDiags.some(d => d.severity === "error")
        ? [...parsedDiags, {severity: "error", message: "LaTeX 编译失败，请查看原始日志", file: null, line: null, column: null}]
        : parsedDiags;

      const logWritten = await context.callParticipant("core.workspace-files", "writeText", {
        scope, relativePath: `${runId}/output/compile.log`, content: rawOutput,
      });
      const logByteSize = isObject(logWritten) && typeof logWritten.byteSize === "number" ? BigInt(logWritten.byteSize) : BigInt(Buffer.byteLength(rawOutput, "utf8"));
      await context.write("project-compile-artifact-insert", [
        textParam(randomUUID()), textParam(runId), textParam("log"),
        optionalTextParam(null), optionalTextParam(`${runId}/output/compile.log`), integerParam(logByteSize),
      ]);

      const stem = rootStem(rootPath);
      const pdfRel = `${runId}/output/${stem}.pdf`;
      const pdfStat = await context.callParticipant("core.workspace-files", "stat", {
        scope, relativePath: pdfRel, headBytes: 16, tailBytes: 1024,
      });
      if (isObject(pdfStat) && pdfStat.exists === true && pdfStat.kind === "file" && typeof pdfStat.byteSize === "number") {
        const head = typeof pdfStat.headBase64 === "string" ? Buffer.from(pdfStat.headBase64, "base64") : Buffer.alloc(0);
        const tail = typeof pdfStat.tailBase64 === "string" ? Buffer.from(pdfStat.tailBase64, "base64") : Buffer.alloc(0);
        const hasPdfHeader = head.subarray(0, 5).equals(Buffer.from("%PDF-"));
        const recoverable = storedStatus === "succeeded" ? hasPdfHeader : storedStatus === "failed" && hasPdfHeader && tail.includes(Buffer.from("%%EOF"));
        if (recoverable) {
          if (pdfStat.byteSize > MAX_PDF_BYTES) throw new BackendFailure("compile_process_error", "LaTeX 生成的 PDF 超过 256 MiB 限制");
          const imported = await context.callParticipant("core.content-objects", "importFromWorkspace", {
            scope, relativePath: pdfRel, mimeType: "application/pdf", maxBytes: MAX_PDF_BYTES,
          });
          if (!isObject(imported) || typeof imported.sha256 !== "string" || typeof imported.byteSize !== "number") {
            throw new BackendFailure("storage_error", "编译 PDF 导入内容对象存储失败。");
          }
          await context.write("project-compile-artifact-insert", [
            textParam(randomUUID()), textParam(runId), textParam("pdf"),
            optionalTextParam(imported.sha256), optionalTextParam(null), integerParam(BigInt(imported.byteSize)),
          ]);
        }
      }

      const synctexRel = `${runId}/output/${stem}.synctex.gz`;
      const synctexStat = await context.callParticipant("core.workspace-files", "stat", {scope, relativePath: synctexRel});
      if (isObject(synctexStat) && synctexStat.exists === true && synctexStat.kind === "file" && typeof synctexStat.byteSize === "number") {
        if (synctexStat.byteSize > MAX_SYNCTEX_BYTES) throw new BackendFailure("compile_process_error", "LaTeX 生成的 SyncTeX 数据超过 256 MiB 限制");
        await context.write("project-compile-artifact-insert", [
          textParam(randomUUID()), textParam(runId), textParam("synctex"),
          optionalTextParam(null), optionalTextParam(synctexRel), integerParam(BigInt(synctexStat.byteSize)),
        ]);
      }

      for (let idx = 0; idx < diagnostics.length; idx += 1) {
        const d = diagnostics[idx]!;
        await context.write("project-compile-diagnostic-insert", [
          textParam(randomUUID()), textParam(runId), textParam(d.severity), textParam(d.message),
          optionalTextParam(d.file), optionalIntegerParam(d.line), optionalIntegerParam(d.column), integerParam(BigInt(idx)),
        ]);
      }
      await context.write("project-compile-finish", [
        textParam(runId), textParam(storedStatus), textParam(inputHash),
        textParam(JSON.stringify(toolchainInfo)), textParam(rawOutput),
        optionalIntegerParam(exitCode === null ? null : BigInt(exitCode)),
      ]);
      if (storedStatus === "succeeded") {
        await context.write("project-compile-last-success", [textParam(runId)]);
      }
      const runRows = await context.read("project-compile-get", [textParam(runId)]);
      const diagRows = await context.read("project-compile-diagnostics", [textParam(runId)]);
      const artRows = await context.read("project-compile-artifacts", [textParam(runId)]);
      return decodeCompileRun(runRows[0]!, diagRows, artRows);
    },

    async forward_runtime_manuscript_synctex(context) {
      const record = requireObject(context.payload, "正向 SyncTeX 请求无效。");
      const runId = requireString(record, "runId", "编译任务标识无效").trim();
      const relativePath = requireString(record, "relativePath", "稿件路径无效").trim();
      const line = record.line;
      const column = record.column;
      if (!UUID_RE.test(runId) || typeof line !== "number" || !Number.isSafeInteger(line) || line <= 0
        || typeof column !== "number" || !Number.isSafeInteger(column) || column < 0) {
        throw invalidPath();
      }
      try {validateRelativePath(relativePath);} catch {throw invalidPath();}
      const ctx = await loadSynctexContext(context, runId);
      const srcStat = await context.callParticipant("core.workspace-files", "stat", {
        scope: ctx.scope, relativePath: `${runId}/snapshot/${relativePath}`,
      });
      if (!isObject(srcStat) || srcStat.exists !== true || srcStat.kind !== "file") {
        throw new BackendFailure("not_found", "稿件文件不存在");
      }
      const runResult = await context.callParticipant("core.process", "run", {
        program: "synctex",
        scope: ctx.scope,
        cwdRelative: `${runId}/output`,
        pathVars: {SNAPSHOT: `${runId}/snapshot`, PDF: ctx.pdfRel},
        isolatedTemp: true,
        offline: true,
        timeoutMs: 10_000,
        args: ["view", "-i", `${line}:${column}:\${pathVar:SNAPSHOT}/./${relativePath}`, "-o", "${pathVar:PDF}"],
      });
      if (!isObject(runResult) || runResult.exitCode !== 0) {
        throw new BackendFailure("synctex_no_result", "SyncTeX 没有找到对应位置");
      }
      const rawOutput = `${typeof runResult.stdout === "string" ? runResult.stdout : ""}\n${typeof runResult.stderr === "string" ? runResult.stderr : ""}`;
      const locations = parseForwardOutput(rawOutput);
      if (locations.length === 0) throw new BackendFailure("synctex_no_result", "SyncTeX 没有找到对应位置");
      return locations;
    },

    async inverse_runtime_manuscript_synctex(context) {
      const record = requireObject(context.payload, "反向 SyncTeX 请求无效。");
      const runId = requireString(record, "runId", "编译任务标识无效").trim();
      const page = record.page;
      const x = record.x;
      const y = record.y;
      if (!UUID_RE.test(runId) || typeof page !== "number" || !Number.isSafeInteger(page) || page <= 0
        || typeof x !== "number" || !Number.isFinite(x) || x < 0
        || typeof y !== "number" || !Number.isFinite(y) || y < 0) {
        throw invalidPath();
      }
      const ctx = await loadSynctexContext(context, runId);
      const runResult = await context.callParticipant("core.process", "run", {
        program: "synctex",
        scope: ctx.scope,
        cwdRelative: `${runId}/output`,
        pathVars: {PDF: ctx.pdfRel},
        isolatedTemp: true,
        offline: true,
        timeoutMs: 10_000,
        args: ["edit", "-o", `${page}:${x.toFixed(3)}:${y.toFixed(3)}:\${pathVar:PDF}`],
      });
      if (!isObject(runResult) || runResult.exitCode !== 0) {
        throw new BackendFailure("synctex_no_result", "SyncTeX 没有找到对应位置");
      }
      const rawOutput = `${typeof runResult.stdout === "string" ? runResult.stdout : ""}\n${typeof runResult.stderr === "string" ? runResult.stderr : ""}`;
      const candidates = parseInverseCandidates(rawOutput);
      const listed = await context.callParticipant("core.workspace-files", "list", {
        scope: ctx.scope, subpath: `${runId}/snapshot`,
      });
      const knownFiles = new Set<string>(
        isObject(listed) && Array.isArray(listed.entries)
          ? (listed.entries as readonly JsonValue[])
            .filter((e): e is JsonObject => isObject(e) && e.kind === "file" && typeof e.relativePath === "string")
            .map(e => String(e.relativePath))
          : [],
      );
      const locations: {readonly relativePath: string; readonly line: number; readonly column: number | null}[] = [];
      let invalidInput = false;
      for (const item of candidates.items) {
        const resolved = resolveSnapshotInput(item.input, knownFiles);
        if (resolved === null) {invalidInput = true; continue;}
        locations.push({relativePath: resolved, line: item.line, column: item.column !== null && item.column > 0 ? item.column : null});
      }
      if (locations.length === 0) {
        if (invalidInput && !candidates.generatedInput) throw invalidPath();
        throw new BackendFailure("synctex_no_result", "SyncTeX 没有找到对应位置");
      }
      return locations;
    },

    async import_runtime_writing_note_asset(context) {
      const record = requireObject(context.payload, "导入写作笔记附件请求无效。");
      const manuscriptId = requireString(record, "manuscriptId", "稿件标识无效").trim();
      const displayName = requireString(record, "displayName", "附件名称无效");
      const mimeType = requireString(record, "mimeType", "媒体类型无效");
      const rawBytes = record.bytes;
      if (!Array.isArray(rawBytes) || rawBytes.some(b => typeof b !== "number" || !Number.isInteger(b) || b < 0 || b > 255)) {
        throw new BackendFailure("invalid_input", "附件字节无效。");
      }
      if (rawBytes.length > NOTE_ASSET_MAX_BYTES) throw new BackendFailure("compile_process_error", "附件超过 16 MiB 限制");
      if (displayName.length === 0 || Buffer.byteLength(displayName, "utf8") > 1024 || /[/\\\u0000]/u.test(displayName)) {
        throw invalidPath();
      }
      if (!ALLOWED_NOTE_ASSET_MIMES.has(mimeType)) throw new BackendFailure("invalid_input", "稿件信息无效");
      const msRows = await context.read("project-get", [textParam(manuscriptId)]);
      if (msRows.length === 0) throw manuscriptNotFound();
      const assetId = randomUUID();
      let relative: string;
      try {relative = writingNoteAssetPath(assetId);} catch {throw invalidPath();}
      const bytes = Buffer.from(rawBytes as number[]);
      const written = await context.callParticipant("core.workspace-files", "writeBytes", {
        adoptedRoot: MANUSCRIPT_ROOT,
        scope: manuscriptId,
        relativePath: `source/${relative}`,
        bytesBase64: bytes.toString("base64"),
      });
      if (!isObject(written) || typeof written.sha256 !== "string") {
        throw new BackendFailure("storage_error", "写作笔记附件落盘失败。");
      }
      await context.write("project-file-upsert", [
        textParam(manuscriptId), textParam(relative), textParam("other"),
        integerParam(BigInt(bytes.byteLength)), textParam(written.sha256),
      ]);
      await context.write("project-touch", [textParam(manuscriptId)]);
      return {assetId, displayName: noteImageDisplayName(assetId, mimeType) ?? displayName, mimeType};
    },

    async read_runtime_writing_note_asset(context) {
      const record = requireObject(context.payload, "读取写作笔记附件请求无效。");
      const manuscriptId = requireString(record, "manuscriptId", "稿件标识无效").trim();
      const assetId = requireString(record, "assetId", "附件标识无效");
      const msRows = await context.read("project-get", [textParam(manuscriptId)]);
      if (msRows.length === 0) throw manuscriptNotFound();
      let relative: string;
      try {relative = writingNoteAssetPath(assetId);} catch {throw invalidPath();}
      const read = await context.callParticipant("core.workspace-files", "readBytes", {
        adoptedRoot: MANUSCRIPT_ROOT,
        scope: manuscriptId,
        relativePath: `source/${relative}`,
      });
      if (!isObject(read) || typeof read.bytesBase64 !== "string") {
        throw new BackendFailure("storage_error", "写作笔记附件读取失败。");
      }
      return Array.from(Buffer.from(read.bytesBase64, "base64"));
    },

    async read_runtime_agent_compile_pdf(context) {
      const record = requireObject(context.payload, "读取 Agent 编译 PDF 请求无效。");
      const verified = await verifyAgentCompileResult(context, record, ["pdf"]);
      let read: JsonValue;
      try {
        read = await context.callParticipant("core.workspace-files", "readBytes", {
          adoptedRoot: MANUSCRIPT_ROOT,
          scope: verified.manuscriptId,
          relativePath: `${verified.resultPrefix}/result.pdf`,
          maxBytes: MAX_PDF_BYTES,
        });
      } catch {
        throw new BackendFailure("compile_result_expired", "Agent 编译结果已过期或不存在。");
      }
      if (!isObject(read) || typeof read.bytesBase64 !== "string") {
        throw new BackendFailure("compile_result_expired", "Agent 编译结果读取失败。");
      }
      const bytes = Buffer.from(read.bytesBase64, "base64");
      if (!bytes.subarray(0, 5).equals(Buffer.from("%PDF-"))) {
        throw new BackendFailure("compile_result_invalid_pdf", "Agent 编译 PDF 内容无效。");
      }
      return Array.from(bytes);
    },

    async forward_runtime_agent_compile_synctex(context) {
      const record = requireObject(context.payload, "Agent 正向 SyncTeX 请求无效。");
      const verified = await verifyAgentCompileResult(context, record, ["pdf", "synctex"]);
      const relativePath = requireString(record, "relativePath", "稿件路径无效").trim();
      const line = record.line;
      const column = record.column;
      if (typeof line !== "number" || !Number.isSafeInteger(line) || line <= 0
        || typeof column !== "number" || !Number.isSafeInteger(column) || column < 0) {
        throw invalidPath();
      }
      try {validateRelativePath(relativePath);} catch {throw invalidPath();}
      const srcStat = await context.callParticipant("core.workspace-files", "stat", {
        adoptedRoot: MANUSCRIPT_ROOT,
        scope: verified.manuscriptId,
        relativePath: `${verified.resultPrefix}/source/${relativePath}`,
      });
      if (!isObject(srcStat) || srcStat.exists !== true || srcStat.kind !== "file") {
        throw new BackendFailure("not_found", "稿件源码快照文件不存在。");
      }
      const runResult = await context.callParticipant("core.process", "run", {
        program: "synctex",
        adoptedRoot: MANUSCRIPT_ROOT,
        scope: verified.manuscriptId,
        cwdRelative: verified.resultPrefix,
        pathVars: {SNAPSHOT: `${verified.resultPrefix}/source`, PDF: `${verified.resultPrefix}/result.pdf`},
        isolatedTemp: true,
        offline: true,
        timeoutMs: 10_000,
        args: ["view", "-i", `${line}:${column}:\${pathVar:SNAPSHOT}/./${relativePath}`, "-o", "${pathVar:PDF}"],
      });
      if (!isObject(runResult) || runResult.exitCode !== 0) {
        throw new BackendFailure("synctex_no_result", "SyncTeX 没有找到对应位置");
      }
      const rawOutput = `${typeof runResult.stdout === "string" ? runResult.stdout : ""}\n${typeof runResult.stderr === "string" ? runResult.stderr : ""}`;
      const locations = parseForwardOutput(rawOutput);
      if (locations.length === 0) throw new BackendFailure("synctex_no_result", "SyncTeX 没有找到对应位置");
      return locations;
    },

    async inverse_runtime_agent_compile_synctex(context) {
      const record = requireObject(context.payload, "Agent 反向 SyncTeX 请求无效。");
      const verified = await verifyAgentCompileResult(context, record, ["pdf", "synctex"]);
      const page = record.page;
      const x = record.x;
      const y = record.y;
      if (typeof page !== "number" || !Number.isSafeInteger(page) || page <= 0
        || typeof x !== "number" || !Number.isFinite(x) || x < 0
        || typeof y !== "number" || !Number.isFinite(y) || y < 0) {
        throw invalidPath();
      }
      const runResult = await context.callParticipant("core.process", "run", {
        program: "synctex",
        adoptedRoot: MANUSCRIPT_ROOT,
        scope: verified.manuscriptId,
        cwdRelative: verified.resultPrefix,
        pathVars: {PDF: `${verified.resultPrefix}/result.pdf`},
        isolatedTemp: true,
        offline: true,
        timeoutMs: 10_000,
        args: ["edit", "-o", `${page}:${x.toFixed(3)}:${y.toFixed(3)}:\${pathVar:PDF}`],
      });
      if (!isObject(runResult) || runResult.exitCode !== 0) {
        throw new BackendFailure("synctex_no_result", "SyncTeX 没有找到对应位置");
      }
      const rawOutput = `${typeof runResult.stdout === "string" ? runResult.stdout : ""}\n${typeof runResult.stderr === "string" ? runResult.stderr : ""}`;
      const candidates = parseInverseCandidates(rawOutput);
      const listed = await context.callParticipant("core.workspace-files", "list", {
        adoptedRoot: MANUSCRIPT_ROOT,
        scope: verified.manuscriptId,
        subpath: `${verified.resultPrefix}/source`,
      });
      const knownFiles = new Set<string>(
        isObject(listed) && Array.isArray(listed.entries)
          ? (listed.entries as readonly JsonValue[])
            .filter((e): e is JsonObject => isObject(e) && e.kind === "file" && typeof e.relativePath === "string")
            .map(e => String(e.relativePath))
          : [],
      );
      const locations: {readonly relativePath: string; readonly line: number; readonly column: number | null}[] = [];
      let invalidInput = false;
      for (const item of candidates.items) {
        const resolved = resolveSnapshotInput(item.input, knownFiles);
        if (resolved === null) {invalidInput = true; continue;}
        locations.push({relativePath: resolved, line: item.line, column: item.column !== null && item.column > 0 ? item.column : null});
      }
      if (locations.length === 0) {
        if (invalidInput && !candidates.generatedInput) throw invalidPath();
        throw new BackendFailure("synctex_no_result", "SyncTeX 没有找到对应位置");
      }
      return locations;
    },

    async read_runtime_agent_compile_diagnostics(context) {
      const record = requireObject(context.payload, "编译诊断读取请求无效。");
      const session = isObject(record.session) ? record.session : null;
      const args = isObject(record.arguments) ? record.arguments : {};
      const manuscriptId = session !== null && typeof session.resourceId === "string"
        ? session.resourceId.trim()
        : requireString(args, "manuscriptId", "稿件标识无效").trim();
      const includeRawOutput = args.includeRawOutput === true;
      const projectRows = await context.read("project-get", [textParam(manuscriptId)]);
      if (projectRows.length === 0) throw manuscriptNotFound();
      const runRows = await context.read("project-compile-latest", [textParam(manuscriptId)]);
      const latest = runRows[0];
      if (latest === undefined) return {status: "no_compile_run"};
      const runId = rowText(latest, 0, "compile-latest");
      const [fullRunRows, diagRows, artRows] = await Promise.all([
        context.read("project-compile-get", [textParam(runId)]),
        context.read("project-compile-diagnostics", [textParam(runId)]),
        context.read("project-compile-artifacts", [textParam(runId)]),
      ]);
      const fullRun = fullRunRows[0];
      if (fullRun === undefined) return {status: "no_compile_run"};
      const run = decodeCompileRun(fullRun, diagRows, artRows);
      const rawText = typeof run.rawOutput === "string" ? run.rawOutput : "";
      const chars = [...rawText];
      const tailed = chars.length <= 12000 ? rawText : `…${chars.slice(chars.length - 12000).join("")}`;
      return {
        status: run.status ?? null,
        runId: run.id ?? null,
        manuscriptId: run.manuscriptId ?? null,
        engine: run.engine ?? null,
        diagnostics: run.diagnostics ?? [],
        artifacts: run.artifacts ?? [],
        exitCode: run.exitCode ?? null,
        startedAt: run.startedAt ?? null,
        finishedAt: run.finishedAt ?? null,
        ...(includeRawOutput ? {rawOutput: tailed} : {}),
      };
    },

    async forward_runtime_agent_formal_synctex(context) {
      const record = requireObject(context.payload, "正向 SyncTeX 请求无效。");
      const session = isObject(record.session) ? record.session : null;
      const args = isObject(record.arguments) ? record.arguments : record;
      const manuscriptId = session !== null && typeof session.resourceId === "string"
        ? session.resourceId.trim()
        : requireString(args, "manuscriptId", "稿件标识无效").trim();
      const relativePath = requireString(args, "relativePath", "稿件路径无效").trim();
      const line = args.line;
      const column = args.column === undefined ? 0 : args.column;
      if (relativePath.includes("\0") || typeof line !== "number" || !Number.isSafeInteger(line) || line <= 0
        || typeof column !== "number" || !Number.isSafeInteger(column) || column < 0) {
        throw invalidPath();
      }
      try {validateRelativePath(relativePath);} catch {throw invalidPath();}
      const runRows = await context.read("project-compile-latest-pdf", [textParam(manuscriptId)]);
      const latest = runRows[0];
      if (latest === undefined) throw new BackendFailure("synctex_unavailable", "该稿件尚无成功的编译记录。");
      const runId = rowText(latest, 0, "compile-latest-pdf");
      const ctx = await loadSynctexContext(context, runId);
      const srcStat = await context.callParticipant("core.workspace-files", "stat", {
        scope: ctx.scope, relativePath: `${runId}/snapshot/${relativePath}`,
      });
      if (!isObject(srcStat) || srcStat.exists !== true || srcStat.kind !== "file") {
        throw new BackendFailure("not_found", "稿件文件不存在");
      }
      const runResult = await context.callParticipant("core.process", "run", {
        program: "synctex",
        scope: ctx.scope,
        cwdRelative: `${runId}/output`,
        pathVars: {SNAPSHOT: `${runId}/snapshot`, PDF: ctx.pdfRel},
        isolatedTemp: true,
        offline: true,
        timeoutMs: 10_000,
        args: ["view", "-i", `${line}:${column}:\${pathVar:SNAPSHOT}/./${relativePath}`, "-o", "${pathVar:PDF}"],
      });
      if (!isObject(runResult) || runResult.exitCode !== 0) {
        throw new BackendFailure("synctex_no_result", "SyncTeX 没有找到对应位置");
      }
      const rawOutput = `${typeof runResult.stdout === "string" ? runResult.stdout : ""}\n${typeof runResult.stderr === "string" ? runResult.stderr : ""}`;
      const locations = parseForwardOutput(rawOutput);
      if (locations.length === 0) throw new BackendFailure("synctex_no_result", "SyncTeX 没有找到对应位置");
      return locations;
    },

    async plan_runtime_workspace_compile(context) {
      const record = requireObject(context.payload, "工作区编译规划请求无效。");
      const args = isObject(record.arguments) ? record.arguments : requireObject(record.arguments, "编译参数无效。");
      const outputDirectory = requireString(record, "outputDirectory", "输出目录无效").trim();
      const rootPath = requireString(args, "rootPath", "根文件路径无效").trim();
      const engine = requireString(args, "engine", "LaTeX 引擎无效").trim();
      const engineArg = ENGINE_ARGS[engine];
      if (engineArg === undefined) throw new BackendFailure("invalid_engine", "LaTeX engine 只允许 pdflatex、xelatex 或 lualatex");
      if (Buffer.byteLength(rootPath) > 4096) throw invalidPath();
      try {validateRelativePath(rootPath);} catch {throw invalidPath();}
      const draft = args.draft === true;
      const stopOnFirstError = args.stopOnFirstError === true;
      const fromScratch = args.fromScratch === true;
      const probed = await context.callParticipant("core.process", "probeTools", {
        names: [...LATEX_TOOL_NAMES],
        versionFlags: {latexmk: "-v"},
      });
      if (!isObject(probed) || !Array.isArray(probed.tools)) {
        throw new BackendFailure("toolchain_unavailable", "本机没有可用的 latexmk 与 LaTeX engine");
      }
      const tools = probed.tools as readonly {readonly name: string; readonly available: boolean; readonly path?: string | null}[];
      const hasTool = (name: string) => tools.some(t => t.name === name && t.available);
      const latexmk = tools.find(t => t.name === "latexmk" && t.available && typeof t.path === "string");
      if (!latexmk?.path || !hasTool(engine)) {
        throw new BackendFailure("toolchain_unavailable", "本机没有可用的 latexmk 与 LaTeX engine");
      }
      const dirs: string[] = [];
      for (const tool of tools) {
        if (typeof tool.path === "string" && tool.path.length > 0) {
          const dir = path.posix.dirname(tool.path);
          if (!dirs.includes(dir)) dirs.push(dir);
        }
      }
      const readOnly = [...new Set([
        ...dirs.filter(d => !["/usr", "/bin", "/System"].some(base => d === base || d.startsWith(`${base}/`))),
        "/usr/local/texlive",
        "/Library",
        "/usr",
      ])];
      const flags = [
        stopOnFirstError ? "-halt-on-error" : "-f",
        ...(draft ? ["-latexoption=-draftmode"] : []),
        ...(fromScratch ? ["-g"] : []),
      ];
      return {
        rootPath,
        program: latexmk.path,
        arguments: [
          "-norc",
          engineArg,
          "-interaction=nonstopmode",
          "-file-line-error",
          "-synctex=1",
          "-latexoption=-no-shell-escape",
          `-outdir=${outputDirectory}`,
          `-auxdir=${outputDirectory}`,
          ...flags,
          rootPath,
        ],
        path: dirs.length > 0 ? dirs.join(":") : "/usr/bin:/bin",
        readOnly,
        outputArtifacts: [
          {field: "pdf", sourceSuffix: ".pdf", targetName: "result.pdf", magicPrefix: "%PDF-"},
          {field: "synctex", sourceSuffix: ".synctex.gz", targetName: "result.synctex.gz"},
        ],
      };
    },

    async parse_runtime_compile_diagnostics(context) {
      const record = requireObject(context.payload, "编译诊断解析请求无效。");
      const rawOutput = typeof record.rawOutput === "string" ? record.rawOutput : "";
      return compileDiagnostics(rawOutput).map(d => ({
        severity: d.severity,
        message: d.message,
        file: d.file,
        line: d.line === null ? null : Number(d.line),
        column: d.column === null ? null : Number(d.column),
      }));
    },
  };
}

function requireUuidField(record: JsonObject, key: string, code: string): string {
  const value = record[key];
  if (typeof value !== "string") throw new BackendFailure(code, `字段 ${key} 无效。`);
  const trimmed = value.trim();
  if (!UUID_RE.test(trimmed)) throw new BackendFailure(code, `字段 ${key} 不是有效的 UUID。`);
  return trimmed.toLowerCase();
}

async function verifyAgentCompileResult(
  context: OperationContext,
  record: JsonObject,
  requiredKinds: readonly ("pdf" | "synctex")[],
): Promise<{readonly manuscriptId: string; readonly resultId: string; readonly resultPrefix: string}> {
  const resultId = requireUuidField(record, "resultId", "invalid_result_id");
  const conversationId = requireUuidField(record, "conversationId", "invalid_identity");
  const requestId = requireUuidField(record, "requestId", "invalid_identity");
  const turnId = requireUuidField(record, "turnId", "invalid_identity");
  const contextSnapshotId = requireUuidField(record, "contextSnapshotId", "invalid_identity");
  const manuscriptId = requireUuidField(record, "manuscriptId", "invalid_identity");
  const leaseId = requireUuidField(record, "leaseId", "invalid_identity");
  const manifestHash = requireString(record, "manifestHash", "编译清单摘要无效").trim();
  const resultPrefix = `agent-compile-results/${resultId}`;
  let metadataRead: JsonValue;
  try {
    metadataRead = await context.callParticipant("core.workspace-files", "readText", {
      adoptedRoot: MANUSCRIPT_ROOT,
      scope: manuscriptId,
      relativePath: `${resultPrefix}/metadata.json`,
    });
  } catch {
    throw new BackendFailure("compile_result_expired", "Agent 编译结果已过期或不存在。");
  }
  if (!isObject(metadataRead) || typeof metadataRead.content !== "string") {
    throw new BackendFailure("compile_result_expired", "Agent 编译结果元数据不可读。");
  }
  let metadata: unknown;
  try {
    metadata = JSON.parse(metadataRead.content);
  } catch {
    throw new BackendFailure("compile_result_corrupt", "Agent 编译结果元数据损坏。");
  }
  if (metadata === null || typeof metadata !== "object" || Array.isArray(metadata)) {
    throw new BackendFailure("compile_result_corrupt", "Agent 编译结果元数据格式无效。");
  }
  const metaRecord = metadata as Record<string, unknown>;
  const savedIdentity = metaRecord.identity;
  if (typeof metaRecord.resultId !== "string" || metaRecord.resultId.toLowerCase() !== resultId
    || savedIdentity === null || typeof savedIdentity !== "object" || Array.isArray(savedIdentity)) {
    throw new BackendFailure("compile_result_identity_mismatch", "Agent 编译结果身份不匹配。");
  }
  const idRec = savedIdentity as Record<string, unknown>;
  const expected: readonly (readonly [string, string])[] = [
    ["conversationId", conversationId],
    ["requestId", requestId],
    ["turnId", turnId],
    ["contextSnapshotId", contextSnapshotId],
    ["manuscriptId", manuscriptId],
    ["leaseId", leaseId],
    ["manifestHash", manifestHash],
  ];
  for (const [key, value] of expected) {
    const actual = idRec[key];
    if (typeof actual !== "string" || actual.trim().toLowerCase() !== value.toLowerCase()) {
      throw new BackendFailure("compile_result_identity_mismatch", "Agent 编译结果身份不匹配。");
    }
  }
  const created = metaRecord.createdAtUnixSeconds;
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (typeof created !== "number" || !Number.isFinite(created) || created < 0
    || nowSeconds < created || nowSeconds - created >= AGENT_COMPILE_TTL_SECONDS) {
    throw new BackendFailure("compile_result_expired", "Agent 编译结果已过期。");
  }
  for (const kind of requiredKinds) {
    if (kind === "pdf" && metaRecord.pdf !== true) {
      throw new BackendFailure("compile_result_kind_mismatch", "Agent 编译结果缺少 PDF 产物。");
    }
    if (kind === "synctex" && metaRecord.synctex !== true) {
      throw new BackendFailure("compile_result_kind_mismatch", "Agent 编译结果缺少 SyncTeX 产物。");
    }
  }
  for (const kind of requiredKinds) {
    const fileName = kind === "pdf" ? "result.pdf" : "result.synctex.gz";
    const fileStat = await context.callParticipant("core.workspace-files", "stat", {
      adoptedRoot: MANUSCRIPT_ROOT,
      scope: manuscriptId,
      relativePath: `${resultPrefix}/${fileName}`,
    });
    if (!isObject(fileStat) || fileStat.exists !== true || fileStat.kind !== "file") {
      throw new BackendFailure("compile_result_expired", "Agent 编译产物已不存在。");
    }
  }
  return {manuscriptId, resultId, resultPrefix};
}
