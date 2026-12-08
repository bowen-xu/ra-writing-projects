/** Resource materialization helpers for writing submission preparation:
 * - Editor file context with buffer/selection/expectedDiskSha256 via `contextDecision`
 * - Fixed & dynamic manuscript group validation, expansion, compaction, and grants
 * - Own-manuscript file materialization and other-manuscript resource grants
 * - Own-kind `context:` file mention resolution against assembled sources */
import {createHash} from "node:crypto";
import {BackendFailure, type DataValue, type JsonValue, type OperationContext} from "@research-assistant/workbench-backend-sdk/plugin-backend";
import {decodeJsonValue, encodeJsonValue, type JsonValue as WireJsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {ContextText} from "@research-assistant/workbench-backend-sdk/agent-shapes";
import type {WritingContextFile} from "@research-assistant/workbench-backend-sdk/writing-context";
import {contextDecision, filesDecision, readContextSource, type ContextRejection} from "../../host/src/context-source.mts";
import {rowText, textParam} from "./rows.ts";
import {MANUSCRIPT_ROOT, isObject, sourcePath} from "./workspace-files.ts";

export type Access = "readOnly" | "readWrite";
export interface ManuscriptPart {
  readonly resource: {readonly kind: "manuscriptFile"; readonly resourceId: string; readonly path: string};
  readonly label: string;
  readonly selected: boolean;
  readonly access: Access;
}
export interface ManuscriptGroup {
  readonly kind: "manuscript";
  readonly resourceId: string;
  readonly newMemberAccess: Access | null;
  readonly groupAccess: Access;
  readonly parts: readonly ManuscriptPart[];
}
export interface ManuscriptFileResource {
  readonly kind: "manuscriptFile";
  readonly resourceId: string;
  readonly path: string;
}
export interface Fence {readonly epoch: string; readonly sqlFence: string}
export type FailFn = (kind: "invalid" | "conflict" | "corrupt" | "unavailable", phase: string, cause: string, fence: Fence | null) => BackendFailure;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const isRecord = (value: JsonValue | undefined): value is {readonly [key: string]: JsonValue} =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const isAccess = (value: unknown): value is Access => value === "readOnly" || value === "readWrite";
const validPath = (value: string): boolean =>
  value.length > 0 && !value.startsWith("/") && !value.includes("\\") && !value.split("/").some(seg => seg === "" || seg === "." || seg === "..");

/** Canonical JSON matching Core's `encodeCanonicalJsonValue` for plain JSON values. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === "boolean" || typeof value === "number" || typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(item => canonicalJson(item)).join(",")}]`;
  if (typeof value === "object") {
    const entries = Object.entries(value as {[key: string]: unknown}).filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
  }
  throw new Error("the context carries a value the records cannot hold");
}

function rejectionFailure(rejection: ContextRejection, phase: string, fence: Fence | null, fail: FailFn): BackendFailure {
  return rejection === "conflict" ? fail("conflict", phase, "writing_context_changed", fence)
    : rejection === "budget" ? fail("invalid", phase, "writing_context_budget_exceeded", fence)
    : rejection === "invalidInput" ? fail("invalid", phase, "writing_context_invalid", fence)
    : fail("unavailable", phase, "writing_context_source_unavailable", fence);
}

/** Materializes the request's editor files with full buffer, selection, and disk hash checks. */
export async function materializeRequestedFiles(
  context: OperationContext, manuscriptId: string, files: readonly WritingContextFile[],
  phase: string, fence: Fence | null, fail: FailFn,
): Promise<ContextText[]> {
  if (files.length === 0) return [];
  const validated = contextDecision({phase: "validate", request: {manuscriptId, files: [...files]}});
  if (validated.kind !== "context" || validated.decision.phase === "rejected") {
    throw rejectionFailure(validated.kind === "context" && validated.decision.phase === "rejected" ? validated.decision.reason : "unavailable", phase, fence, fail);
  }
  let projectRows: readonly (readonly DataValue[])[], fileRows: readonly (readonly DataValue[])[];
  try {
    projectRows = await context.read("project-get", [textParam(manuscriptId)]);
    fileRows = await context.read("project-files", [textParam(manuscriptId)]);
  } catch {throw fail("unavailable", phase, "writing_context_source_unavailable", fence);}
  const project = contextDecision({phase: "project", manuscriptId, rows: {rows: projectRows}});
  if (project.kind !== "context" || project.decision.phase !== "projectAccepted") {
    throw rejectionFailure(project.kind === "context" && project.decision.phase === "rejected" ? project.decision.reason : "unavailable", phase, fence, fail);
  }
  const listed = filesDecision(manuscriptId, {rows: projectRows}, {rows: fileRows});
  if (listed.kind !== "files") throw fail("unavailable", phase, "writing_context_source_unavailable", fence);
  const sources: ContextText[] = [];
  let usedBytes = 0n;
  for (const file of files) {
    const registered = contextDecision({phase: "registered", relativePath: file.relativePath, files: listed.files.filter(entry => entry.relativePath === file.relativePath)});
    if (registered.kind !== "context" || registered.decision.phase !== "registered") {
      throw rejectionFailure(registered.kind === "context" && registered.decision.phase === "rejected" ? registered.decision.reason : "unavailable", phase, fence, fail);
    }
    let disk: {content: string; sha256: string};
    try {
      const read = await context.callParticipant("core.workspace-files", "readText", {
        adoptedRoot: MANUSCRIPT_ROOT, scope: manuscriptId, relativePath: sourcePath(file.relativePath),
      });
      if (!isObject(read) || typeof read.content !== "string" || typeof read.sha256 !== "string") throw new Error("invalid");
      disk = {content: read.content, sha256: read.sha256};
    } catch {throw fail("unavailable", phase, "writing_context_source_unavailable", fence);}
    const materialized = contextDecision({phase: "materialize", manuscriptId, file, disk: disk.content, diskHash: disk.sha256, usedBytes});
    if (materialized.kind !== "context" || materialized.decision.phase !== "materialized") {
      throw rejectionFailure(materialized.kind === "context" && materialized.decision.phase === "rejected" ? materialized.decision.reason : "unavailable", phase, fence, fail);
    }
    usedBytes = materialized.decision.usedBytes;
    sources.push(materialized.decision.source as unknown as ContextText);
  }
  return sources;
}

/** Validates and expands a manuscript group (`fixed` or `dynamic`) using `project-context-text-paths`. */
export async function expandManuscriptGroup(
  context: OperationContext, raw: JsonValue, phase: string, fence: Fence | null, fail: FailFn,
): Promise<{readonly group: ManuscriptGroup; readonly parts: readonly ManuscriptPart[]; readonly compact: ManuscriptGroup}> {
  if (!isRecord(raw) || raw.kind !== "manuscript" || typeof raw.resourceId !== "string" || !UUID_RE.test(raw.resourceId)
    || !(raw.groupAccess === undefined || raw.groupAccess === null || isAccess(raw.groupAccess))
    || !(raw.newMemberAccess === undefined || raw.newMemberAccess === null || isAccess(raw.newMemberAccess))
    || !Array.isArray(raw.parts)) {
    throw fail("invalid", phase, "writing_input_invalid", fence);
  }
  const id = raw.resourceId;
  const newMemberAccess: Access | null = raw.newMemberAccess === undefined ? null : raw.newMemberAccess;
  const groupAccess: Access = raw.groupAccess === undefined || raw.groupAccess === null ? "readWrite" : raw.groupAccess;
  if ((raw.parts.length === 0 && newMemberAccess === null) || raw.parts.length > 256) {
    throw fail("invalid", phase, "writing_input_invalid", fence);
  }
  let textPaths: string[];
  try {
    const rows = await context.read("project-context-text-paths", [textParam(id)]);
    textPaths = rows.map(row => rowText(row, 0, "manuscript text paths"));
  } catch {throw fail("unavailable", phase, "writing_context_source_unavailable", fence);}
  const allowed = new Set(textPaths);
  const seen = new Set<string>();
  const saved: ManuscriptPart[] = [];
  for (const entry of raw.parts) {
    if (!isRecord(entry) || typeof entry.selected !== "boolean" || !isAccess(entry.access)
      || typeof entry.label !== "string" || entry.label.trim() === "" || Buffer.byteLength(entry.label, "utf8") > 4096
      || !isRecord(entry.resource) || entry.resource.kind !== "manuscriptFile"
      || entry.resource.resourceId !== id || typeof entry.resource.path !== "string"
      || !validPath(entry.resource.path) || !allowed.has(entry.resource.path) || seen.has(entry.resource.path)) {
      throw fail("invalid", phase, "writing_input_invalid", fence);
    }
    seen.add(entry.resource.path);
    saved.push({
      resource: {kind: "manuscriptFile", resourceId: id, path: entry.resource.path},
      label: entry.label, selected: entry.selected, access: entry.access,
    });
  }
  const group: ManuscriptGroup = {kind: "manuscript", resourceId: id, newMemberAccess, groupAccess, parts: saved};
  const applyCeiling = (items: ManuscriptPart[]): ManuscriptPart[] =>
    groupAccess === "readOnly" ? items.map(item => ({...item, access: "readOnly"})) : items;
  let effective: ManuscriptPart[];
  if (newMemberAccess === null) {
    effective = applyCeiling(saved.map(part => ({...part, resource: {...part.resource}})));
  } else {
    const byPath = new Map(saved.map(part => [part.resource.path, part]));
    effective = applyCeiling(textPaths.map(path => {
      const previous = byPath.get(path);
      return previous !== undefined
        ? {resource: {kind: "manuscriptFile", resourceId: id, path}, label: path, selected: previous.selected, access: previous.access}
        : {resource: {kind: "manuscriptFile", resourceId: id, path}, label: path, selected: true, access: newMemberAccess};
    }));
  }
  const compact: ManuscriptGroup = newMemberAccess === null ? group : {
    ...group,
    parts: saved.filter(part => !part.selected || part.access !== newMemberAccess).map(part => ({...part, label: "权限覆盖"})),
  };
  return {group, parts: effective, compact};
}

/** Builds a `resourceGrant` ContextText matching Core's `resource-grants.mts`. */
export function buildManuscriptGrant(
  resource: ManuscriptGroup | ManuscriptFileResource, label: string,
  extraAnchor: Readonly<Record<string, WireJsonValue>> = {},
): ContextText {
  const encoded = canonicalJson(resource);
  const hash = createHash("sha256").update(encoded, "utf8").digest("hex");
  const access: Access = resource.kind === "manuscript"
    ? (resource.groupAccess === "readOnly" ? "readOnly" : (resource.newMemberAccess ?? "readOnly"))
    : "readOnly";
  const anchor: Record<string, WireJsonValue> = {
    content: "resourceGrant",
    resource: decodeJsonValue(Buffer.from(encoded, "utf8")),
    contextAccess: access,
    manuscriptId: resource.resourceId,
    ...(resource.kind === "manuscriptFile" ? {path: resource.path} : {}),
    ...extraAnchor,
  };
  return {
    sourceId: `resource:${hash}`,
    kind: "manuscript",
    resourceId: resource.kind === "manuscriptFile" ? resource.path : resource.resourceId,
    revision: `grant:${hash}`,
    anchor: Buffer.from(encodeJsonValue(anchor)).toString("utf8"),
    text: canonicalJson({
      content: "Available current resource; body not loaded.",
      label,
      readWith: "research_find_sources, research_list_sources, research_read_source, research_search_sources",
    }),
  };
}

/** Materializes a single current file of the bound manuscript (for `resources` selections). */
export async function materializeCurrentOwnFile(
  context: OperationContext, manuscriptId: string, relativePath: string,
): Promise<readonly ContextText[] | null> {
  if (!validPath(relativePath)) return null;
  const rows = (values: readonly (readonly DataValue[])[]) => ({rows: values});
  let read;
  try {
    read = await readContextSource({
      manuscriptId, relativePath,
      current: async () => rows(await context.read("project-context-current-file", [textParam(manuscriptId), textParam(relativePath)])),
      project: async () => rows(await context.read("project-get", [textParam(manuscriptId)])),
      files: async () => rows(await context.read("project-files", [textParam(manuscriptId)])),
      disk: async () => {
        const disk = await context.callParticipant("core.workspace-files", "readText", {
          adoptedRoot: MANUSCRIPT_ROOT, scope: manuscriptId, relativePath: sourcePath(relativePath),
        });
        if (!isObject(disk) || typeof disk.content !== "string" || typeof disk.sha256 !== "string") throw new Error("invalid");
        return [disk.content, disk.sha256];
      },
    });
  } catch {return null;}
  return read.ok ? read.sources as unknown as readonly ContextText[] : null;
}

/** Produces `resourceGrant`(s) for another manuscript or file (not the bound manuscript). */
export async function grantOtherManuscriptResource(
  context: OperationContext, raw: JsonValue, phase: string, fence: Fence | null, fail: FailFn,
): Promise<ContextText[]> {
  if (!isRecord(raw) || typeof raw.resourceId !== "string") throw fail("invalid", phase, "writing_input_invalid", fence);
  if (raw.kind === "manuscriptFile") {
    if (typeof raw.path !== "string" || !validPath(raw.path)) throw fail("invalid", phase, "writing_input_invalid", fence);
    const rows = await context.read("project-context-file-label", [textParam(raw.resourceId), textParam(raw.path)]);
    if (rows.length === 0) return [];
    const label = rowText(rows[0]!, 0, "manuscript file label");
    return [buildManuscriptGrant({kind: "manuscriptFile", resourceId: raw.resourceId, path: raw.path}, label, {supplementalContext: true})];
  }
  if (raw.kind === "manuscript") {
    const labelRows = await context.read("project-context-label", [textParam(raw.resourceId)]);
    if (labelRows.length === 0) return [];
    const title = rowText(labelRows[0]!, 0, "manuscript label");
    const expanded = await expandManuscriptGroup(context, raw, phase, fence, fail);
    if (expanded.group.newMemberAccess !== null) {
      return [buildManuscriptGrant(expanded.compact, title, {supplementalContext: true})];
    }
    const output: ContextText[] = [];
    for (const part of expanded.parts.filter(item => item.selected)) {
      const fileRows = await context.read("project-context-file-label", [textParam(part.resource.resourceId), textParam(part.resource.path)]);
      if (fileRows.length === 0) continue;
      const label = rowText(fileRows[0]!, 0, "manuscript file label");
      output.push(buildManuscriptGrant(part.resource, label, {
        contextAccess: part.access,
        contextOwner: {kind: "manuscript", resourceId: expanded.group.resourceId},
        supplementalContext: true,
      }));
    }
    return output;
  }
  return [];
}

function encodeAddress(segments: readonly string[]): string {
  return `source://${segments.map(seg => encodeURIComponent(seg)).join("/")}`;
}

/** Resolves `context:` file mentions targeting `manuscript` or `manuscriptFile` sources already in `sources`. */
export function resolveOwnMentions(
  userInput: readonly JsonValue[], sources: readonly ContextText[],
): {readonly userInput: JsonValue[]; readonly hasRemainingContextMentions: boolean} {
  let hasRemaining = false;
  const resolved = userInput.map(item => {
    if (!isRecord(item) || item.type !== "mention" || !isRecord(item.target)
      || item.target.kind !== "file" || typeof item.target.sourceId !== "string" || !item.target.sourceId.startsWith("context:")) {
      return item;
    }
    let parsed: JsonValue;
    try {parsed = JSON.parse(item.target.sourceId.slice(8)) as JsonValue;} catch {return item;}
    if (!isRecord(parsed)) {hasRemaining = true; return item;}
    if (parsed.kind === "manuscriptFile" && typeof parsed.resourceId === "string" && typeof parsed.path === "string" && validPath(parsed.path)) {
      const grantId = `resource:${createHash("sha256").update(canonicalJson({kind: "manuscriptFile", resourceId: parsed.resourceId, path: parsed.path}), "utf8").digest("hex")}`;
      const granted = sources.find(source => source.sourceId === grantId);
      if (granted !== undefined) {
        return {...item, target: {...item.target, sourceId: granted.sourceId, resourceId: granted.resourceId, sourceUrl: encodeAddress(["writings", parsed.resourceId, ...parsed.path.split("/")])}};
      }
      const writingId = `writing:${createHash("sha256").update(`${parsed.resourceId}/${parsed.path}`, "utf8").digest("hex")}`;
      const materialized = sources.find(source => source.sourceId === writingId);
      if (materialized !== undefined) {
        return {...item, target: {...item.target, sourceId: materialized.sourceId, resourceId: materialized.resourceId, sourceUrl: null}};
      }
      return item;
    }
    if (parsed.kind === "manuscript" && typeof parsed.resourceId === "string") {
      const candidates = [parsed];
      if (isAccess(parsed.newMemberAccess) && Array.isArray(parsed.parts)) {
        const compacted = parsed.parts
          .filter(part => isRecord(part) && (part.selected === false || part.access !== parsed.newMemberAccess))
          .map(part => ({...(part as Record<string, JsonValue>), label: "权限覆盖"}));
        candidates.push({...parsed, parts: compacted});
      }
      for (const candidate of candidates) {
        const compactId = `resource:${createHash("sha256").update(canonicalJson(candidate), "utf8").digest("hex")}`;
        const granted = sources.find(source => source.sourceId === compactId);
        if (granted !== undefined) {
          return {...item, target: {...item.target, sourceId: granted.sourceId, resourceId: granted.resourceId, sourceUrl: encodeAddress(["writings", parsed.resourceId])}};
        }
      }
      return item;
    }
    hasRemaining = true;
    return item;
  });
  return {userInput: resolved, hasRemainingContextMentions: hasRemaining};
}
