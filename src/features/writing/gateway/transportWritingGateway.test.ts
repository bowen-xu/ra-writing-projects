import {describe, expect, it, vi} from "vitest";
import type {PluginTransport, PluginTransportRequest} from "@research-assistant/workbench-sdk/transport";
import {createTransportWritingGateway} from "./transportWritingGateway";

function transport(request: PluginTransport["request"]): PluginTransport {
  return {
    packageKey: "a".repeat(64),
    request,
    prepareSettlement: vi.fn(),
    isActive: () => true,
    onClose: () => () => undefined,
  };
}

describe("writing transport gateway", () => {
  it("keeps the project operation mapping inside the writing plugin", async () => {
    const manuscript = {id: "project-1", title: "Project"};
    const requests: PluginTransportRequest[] = [];
    const request = vi.fn(async (input: PluginTransportRequest): Promise<unknown> => {
      requests.push(input);
      if (input.operation === "list_runtime_manuscripts") return [manuscript];
      if (input.operation === "read_runtime_manuscript_file") return {relativePath: "main.tex", content: "body", sha256: "hash"};
      if (input.operation === "read_runtime_manuscript_compile_pdf") return [0, 255, 42];
      return manuscript;
    }) as unknown as PluginTransport["request"];
    const gateway = createTransportWritingGateway(transport(request));

    await expect(gateway.listManuscripts()).resolves.toEqual([manuscript]);
    await expect(gateway.readFile("project-1", "main.tex")).resolves.toEqual({
      relativePath: "main.tex", content: "body", sha256: "hash",
    });
    await expect(gateway.readCompilePdf("run-1")).resolves.toEqual(new Uint8Array([0, 255, 42]));
    expect(requests.map(value => [value.capability, value.operation, value.payload])).toEqual([
      ["writing.project-files", "list_runtime_manuscripts", {}],
      ["writing.project-files", "read_runtime_manuscript_file", {manuscriptId: "project-1", relativePath: "main.tex"}],
      ["writing.project-files", "read_runtime_manuscript_compile_pdf", {runId: "run-1"}],
    ]);
  });

  it("uses the import-preview capability independently from project operations", async () => {
    const request = vi.fn(async (input: PluginTransportRequest): Promise<unknown> => {
      expect(input.capability).toBe("writing.import-preview");
      expect(input.operation).toBe("preview_runtime_writing_project_import");
      return {kind: "accepted", sourcePath: input.payload?.sourcePath};
    }) as unknown as PluginTransport["request"];
    const gateway = createTransportWritingGateway(transport(request));

    await expect(gateway.previewImport("/source/project.zip")).resolves.toEqual({
      kind: "accepted", sourcePath: "/source/project.zip",
    });
  });
});
