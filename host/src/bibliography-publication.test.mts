import assert from "node:assert/strict";
import test from "node:test";
import {bibliographyRegenerationDecision} from "./bibliography-regeneration.mts";
import type {BibliographyStatus} from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/writing-project.js";
import type {PublicationInput} from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/writing-bibliography.js";

const status = (contentHash: string | null): BibliographyStatus => ({relativePath: "references.bib", contentHash, generatedAt: null, status: "ready", warnings: []});
const input = (overrides: Partial<Extract<PublicationInput, {readonly kind: "regeneration"}>> = {}): Extract<PublicationInput, {readonly kind: "regeneration"}> => ({
  kind: "regeneration", target: "references.bib", previous: status(null), bindingsEmpty: false, supplementalEmpty: true, original: null, force: false, ...overrides,
});

test("fresh managed bibliography registers when the physical file is absent", () => {
  assert.deepEqual(bibliographyRegenerationDecision(input()).decision, {kind: "regeneration", plan: {kind: "register"}});
});

test("an empty fresh bibliography remains unchanged without bindings", () => {
  assert.deepEqual(bibliographyRegenerationDecision(input({bindingsEmpty: true})).decision, {kind: "regeneration", plan: {kind: "unchanged"}});
});

test("an existing physical hash still detects a manual edit", () => {
  assert.deepEqual(bibliographyRegenerationDecision(input({original: ["references.bib", "edited"]})).decision,
    {kind: "regeneration", plan: {kind: "conflict", expected: null}});
});
