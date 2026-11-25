import assert from "node:assert/strict";
import {test} from "node:test";
import {bibliographyProofDecision} from "./publication-proof.mts";
import type {PublicationProof} from "../../.dependencies/sdk/web/workbench-backend-sdk/lib/writing-bibliography.js";

const base: PublicationProof = {
  root: "/tmp/proj",
  files: [
    {manuscriptId: "id", relativePath: "main.tex", kind: "tex", sizeBytes: 1n, sha256: "a", modifiedAt: "now"},
    {manuscriptId: "id", relativePath: "refs.bib", kind: "bib", sizeBytes: 1n, sha256: "b", modifiedAt: "now"},
  ],
  rows: [[ ["a", null] ], [], [], []],
  stats: {kind: "unqueried"},
};

test("bibliography proof follows the original stat handshake and hash layout", () => {
  assert.deepEqual(bibliographyProofDecision(base), {kind: "needStats", paths: ["/tmp/proj", "main.tex"]});
  assert.deepEqual(bibliographyProofDecision({...base, stats: {kind: "missing"}}), {kind: "proof", fingerprint: null});
  assert.deepEqual(bibliographyProofDecision({...base, stats: {kind: "ready", values: [
    {path: "/tmp/proj", dev: 1n, ino: 2n, len: 3n, mtime: 4n, mtimeNsec: 5n, ctime: 6n, ctimeNsec: 7n},
    {path: "main.tex", dev: 1n, ino: 2n, len: 3n, mtime: 4n, mtimeNsec: 5n, ctime: 6n, ctimeNsec: 7n},
  ]}}), {kind: "proof", fingerprint: [
    227, 190, 194, 241, 36, 195, 241, 20, 182, 217, 124, 6, 209, 206, 82, 169,
    60, 77, 31, 153, 206, 20, 3, 237, 140, 141, 30, 21, 22, 184, 15, 181,
  ]});
  assert.deepEqual(bibliographyProofDecision({...base, stats: {kind: "ready", values: [
    {path: "main.tex", dev: 1n, ino: 2n, len: 3n, mtime: 4n, mtimeNsec: 5n, ctime: 6n, ctimeNsec: 7n},
    {path: "/tmp/proj", dev: 1n, ino: 2n, len: 3n, mtime: 4n, mtimeNsec: 5n, ctime: 6n, ctimeNsec: 7n},
  ]}}), {kind: "rejected", reason: {kind: "invalidPath"}});
});
