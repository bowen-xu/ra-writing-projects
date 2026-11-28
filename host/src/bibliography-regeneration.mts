import type {PublicationInput} from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/writing-bibliography.js";

export type RegenerationDecision = ReturnType<typeof bibliographyRegenerationDecision>;

export function bibliographyRegenerationDecision(input: Extract<PublicationInput, {readonly kind: "regeneration"}>): {
  readonly kind: "bibliographyPublication";
  readonly decision: {readonly kind: "regeneration"; readonly plan: {readonly kind: "unchanged"} | {readonly kind: "conflict"; readonly expected: string | null} | {readonly kind: "register"}};
} {
  const expected = input.previous.relativePath === input.target ? input.previous.contentHash : null;
  const unchanged = input.bindingsEmpty && input.supplementalEmpty && input.original === null;
  // A missing physical references.bib is represented by null. Optional
  // chaining would turn it into undefined and falsely report a fresh
  // manuscript as a hand-edited conflict when the expected hash is null.
  const actual = input.original === null ? null : input.original[1];
  const plan = unchanged ? {kind: "unchanged" as const} : !input.force && actual !== expected ? {kind: "conflict" as const, expected} : {kind: "register" as const};
  return {kind: "bibliographyPublication", decision: {kind: "regeneration", plan}};
}
