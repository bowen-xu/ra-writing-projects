import { AgentSubmissionDecodeError } from "@research-assistant/core/agent";
import { decodeAgentCompileResult, type AgentCompileResult } from "../../../domain/writing";
import type { PluginTransport } from "@research-assistant/workbench-sdk/transport";

export interface AgentSynctexPdfLocation {
  readonly page: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface AgentSynctexSourceLocation {
  readonly relativePath: string;
  readonly line: number;
  readonly column: number | null;
}

export interface AgentCompileResultGateway {
  readPdf(result: AgentCompileResult): Promise<Uint8Array>;
  forwardSynctex(
    result: AgentCompileResult,
    relativePath: string,
    line: number,
    column: number,
  ): Promise<readonly AgentSynctexPdfLocation[]>;
  inverseSynctex(
    result: AgentCompileResult,
    page: number,
    x: number,
    y: number,
  ): Promise<readonly AgentSynctexSourceLocation[]>;
}

const CAPABILITY = "writing.project-files";

const unavailable = (): never => {
  throw new Error("Agent 编译结果只在桌面应用中可用");
};

const browserGateway: AgentCompileResultGateway = {
  async readPdf() { return unavailable(); },
  async forwardSynctex() { return unavailable(); },
  async inverseSynctex() { return unavailable(); },
};

function args(result: AgentCompileResult): Record<string, string> {
  return { resultId: result.resultId, ...result.identity };
}

function bytes(value: unknown): Uint8Array {
  if (!Array.isArray(value) || value.some((item) => !Number.isInteger(item) || item < 0 || item > 255)) {
    throw new AgentSubmissionDecodeError();
  }
  return new Uint8Array(value);
}

/** Reads only identity-bound, short-lived results through the writing plugin backend. */
export function createTransportAgentCompileResultGateway(
  transport: PluginTransport,
): AgentCompileResultGateway {
  const request = <T>(operation: string, payload: Readonly<Record<string, unknown>>): Promise<T> =>
    transport.request<T>({ capability: CAPABILITY, operation, payload });
  return {
    async readPdf(result) {
      const decoded = decodeAgentCompileResult(result);
      if (!decoded.retained || decoded.status !== "succeeded" || !decoded.artifacts.pdf) {
        throw new AgentSubmissionDecodeError();
      }
      return bytes(await request("read_runtime_agent_compile_pdf", args(decoded)));
    },
    async forwardSynctex(result, relativePath, line, column) {
      const decoded = decodeAgentCompileResult(result);
      if (!decoded.retained || decoded.status !== "succeeded" || !decoded.artifacts.synctex
        || !Number.isInteger(line) || line < 1 || !Number.isInteger(column) || column < 0
        || relativePath.trim() === "") {
        throw new AgentSubmissionDecodeError();
      }
      const value = await request("forward_runtime_agent_compile_synctex", {
        ...args(decoded),
        relativePath,
        line,
        column,
      });
      if (!Array.isArray(value)) throw new AgentSubmissionDecodeError();
      return value.map((item) => {
        if (typeof item !== "object" || item === null || Array.isArray(item)) throw new AgentSubmissionDecodeError();
        const row = item as Record<string, unknown>;
        if (!Number.isInteger(row.page) || (row.page as number) < 1
          || typeof row.x !== "number" || !Number.isFinite(row.x)
          || typeof row.y !== "number" || !Number.isFinite(row.y)
          || typeof row.width !== "number" || !Number.isFinite(row.width)
          || typeof row.height !== "number" || !Number.isFinite(row.height)) {
          throw new AgentSubmissionDecodeError();
        }
        return {
          page: row.page as number,
          x: row.x as number,
          y: row.y as number,
          width: row.width as number,
          height: row.height as number,
        };
      });
    },
    async inverseSynctex(result, page, x, y) {
      const decoded = decodeAgentCompileResult(result);
      if (!decoded.retained || decoded.status !== "succeeded" || !decoded.artifacts.synctex
        || !Number.isInteger(page) || page < 1 || !Number.isFinite(x) || !Number.isFinite(y)
        || x < 0 || y < 0) {
        throw new AgentSubmissionDecodeError();
      }
      const value = await request("inverse_runtime_agent_compile_synctex", {
        ...args(decoded),
        page,
        x,
        y,
      });
      if (!Array.isArray(value)) throw new AgentSubmissionDecodeError();
      return value.map((item) => {
        if (typeof item !== "object" || item === null || Array.isArray(item)) throw new AgentSubmissionDecodeError();
        const row = item as Record<string, unknown>;
        if (typeof row.relativePath !== "string" || row.relativePath.trim() === ""
          || !Number.isInteger(row.line) || (row.line as number) < 1
          || (row.column !== null && (!Number.isInteger(row.column) || (row.column as number) < 1))) {
          throw new AgentSubmissionDecodeError();
        }
        return {
          relativePath: row.relativePath,
          line: row.line as number,
          column: row.column as number | null,
        };
      });
    },
  };
}

let active: { readonly transport?: PluginTransport; readonly gateway: AgentCompileResultGateway } | undefined;

export function bindAgentCompileResultTransport(transport: PluginTransport): () => void {
  if (transport.packageKey === undefined) return () => undefined;
  const gateway = createTransportAgentCompileResultGateway(transport);
  const previous = active;
  active = { transport, gateway };
  return () => {
    if (active?.transport === transport) active = previous;
  };
}

export function bindAgentCompileResultGateway(gateway: AgentCompileResultGateway): () => void {
  const previous = active;
  active = { gateway };
  return () => {
    if (active?.gateway === gateway) active = previous;
  };
}

export function getAgentCompileResultGateway(): AgentCompileResultGateway {
  return active?.gateway ?? browserGateway;
}
