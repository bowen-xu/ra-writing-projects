import {describe, expect, it} from "vitest";
import {config, instructions, skills} from "@research-assistant/agent-core";

describe("the shared Agent lifecycle helpers the backend consumes", () => {
  it("are importable and behave as the host's own", () => {
    expect(instructions.candidateFilenames(["AGENTS.md"])).toContain("AGENTS.md");
    const resolved = config.resolveInstructionConfig([{origin: {tier: "session", source_id: "s", revision: "r"}, instructions: {max_bytes: 1000n, fallback_filenames: null}}]);
    expect(resolved.max_bytes.value).toBe(1000n);
    expect(skills.selection.selectInputs([], "text", []).length).toBe(0);
  });
});
