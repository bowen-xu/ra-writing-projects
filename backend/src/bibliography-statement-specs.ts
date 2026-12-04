/** The reviewed `project-bibliography-*` SQL resources and the citation-write
 * journal, declared for the bibliography operations. Core verifies the
 * parameter count, the column count and each result value against these
 * specs, so a column is nullable exactly where its statement can return null. */

import type {StatementFieldSpec, StatementSpec} from "./statement-specs.ts";

const text: StatementFieldSpec = {dataType: "text", nullable: false};
const nullableText: StatementFieldSpec = {dataType: "text", nullable: true};
const integer: StatementFieldSpec = {dataType: "integer", nullable: false};

const BINDING_COLUMNS: readonly StatementFieldSpec[] = [text, text, text, text, text, text, text];

const read = (id: string, parameters: readonly StatementFieldSpec[], columns: readonly StatementFieldSpec[]): StatementSpec =>
  ({id, path: `data/${id}.v1.sql`, access: "read", parameters, columns});
const write = (id: string, parameters: readonly StatementFieldSpec[]): StatementSpec =>
  ({id, path: `data/${id}.v1.sql`, access: "write", parameters, columns: []});
const manuscript = [text];
const entry = [text, text];

export const WRITING_BIBLIOGRAPHY_STATEMENTS: readonly StatementSpec[] = [
  read("project-bibliography-adoption-bound-keys", manuscript, [text]),
  read("project-bibliography-adoption-known", manuscript, [text]),
  read("project-bibliography-adoption-occupied", manuscript, [text]),
  read("project-bibliography-adoption-registered", entry, [integer]),
  write("project-bibliography-adoption-insert-file", [text, text, text, text, text]),
  write("project-bibliography-adoption-insert-entry", [text, text, text, text, text, text, text, nullableText, nullableText]),
  write("project-bibliography-adoption-insert-member", [text, text, text]),

  read("project-bibliography-binding", entry, BINDING_COLUMNS),
  write("project-bibliography-bind-insert", [text, text, text, text]),
  write("project-bibliography-update-binding", [text, text, text]),
  read("project-bibliography-pinned-key", entry, [text]),
  read("project-bibliography-keys", manuscript, [text]),
  read("project-bibliography-retained-imports", manuscript, [text, text]),
  write("project-bibliography-remove-key", entry),

  read("project-bibliography-entry-rows", manuscript, [text, text, text, text, text, text, nullableText]),
  read("project-bibliography-entry-support", manuscript, [text]),
  read("project-bibliography-entry-members", entry, [text]),
  read("project-bibliography-entry-base", entry, [text]),
  read("project-bibliography-entry-library-snapshot", manuscript, [nullableText]),
  read("project-bibliography-linked-entry", entry, [text, text]),
  read("project-bibliography-edit-row", entry, [text, text, nullableText]),
  write("project-bibliography-edit", [text, text, text]),
  write("project-bibliography-link-entry", [text, text, text, text, text]),

  read("project-bibliography-registered", manuscript, [text]),
  write("project-bibliography-register-first", [text, text, text, text]),
  read("project-bibliography-projection-files", manuscript, [text, text, text]),
  read("project-bibliography-projection-hashes", manuscript, [text, text]),
  read("project-bibliography-projection-entries", entry, [text]),
  write("project-bibliography-projection-record", [text, text, text]),
  read("project-bibliography-supplemental-entries", manuscript, [text, text]),
  read("project-bibliography-supplemental-members", entry, [text]),
  read("project-bibliography-supplemental-support", entry, [text]),
  write("project-bibliography-record-status", [text, nullableText, text, text]),

  read("project-bibliography-proof-files", manuscript, [text, text, text]),
  read("project-bibliography-proof-entries", manuscript, [text, text, text, text, text, text, nullableText, nullableText]),
  read("project-bibliography-proof-members", manuscript, [text, text]),
  read("project-bibliography-proof-bindings", manuscript, [text, text, text, text]),

  read("project-bibliography-rekey-bindings-records", manuscript, [text, text, text]),
  read("project-bibliography-rekey-entries-records", manuscript, [text, text, text]),
  write("project-bibliography-rekey-bindings-temporary", entry.concat([text])),
  write("project-bibliography-rekey-bindings-update", entry.concat([text, text])),
  write("project-bibliography-rekey-entries-temporary", entry.concat([text])),
  write("project-bibliography-rekey-entries-update", entry.concat([text, text])),
  write("project-bibliography-rekey-base", [text, text, text]),
  write("project-bibliography-rekey-checkpoint-update", [text, text, text]),

  read("project-citation-search-keys", manuscript, [text, nullableText, nullableText, text]),
  read("project-pending-citation-writes", manuscript, [text]),
  write("project-clear-citation-writes", manuscript),
  write("project-file-writes-marker", entry),
];
