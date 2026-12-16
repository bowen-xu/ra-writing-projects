export type WritingRecoveryScenario = "discovery" | "acknowledgement" | "application" | "stale";

const WRITING_RECOVERY_SCENARIOS: ReadonlySet<string> = new Set([
  "discovery",
  "acknowledgement",
  "application",
  "stale",
]);

export function readWritingRecoveryScenario(search: string): WritingRecoveryScenario | undefined {
  const value = new URLSearchParams(search).get("writingRecovery");
  return value !== null && WRITING_RECOVERY_SCENARIOS.has(value)
    ? (value as WritingRecoveryScenario)
    : undefined;
}
