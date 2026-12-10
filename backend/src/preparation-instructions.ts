/** The workspace instruction layers, configuration and skills of a writing submission's
 * manuscript, read through the workspace file primitives and classified exactly as the
 * host's own materialization classified them (plan 5.18, fourth step, seventh slice).
 *
 * The behaviors are the host's: the instruction walk authorizes the workspace root against
 * the trust Core keeps, reads one candidate instruction document per scope with a per-file
 * and a cumulative budget, and hashes the bytes it read; the configuration layers are one
 * `.research-assistant/agent.toml` per scope directory — sixty-four KiB at most, schema
 * version one, and a workspace or directory layer may not carry profiles or features; the
 * resolution runs per root-to-directory chain, siblings never bleed; the skill catalog is
 * discovered under `.agents/skills` to depth eight with hidden folders filtered and entry
 * and description budgets, each document parsed strictly (anchors, aliases, merge keys and
 * unknown tags never register), and the selected skills' prompts are the loaded bodies with
 * the read-only suffix. The user layer of the resolution chain is the host's to freeze (it
 * lives in the host's configuration directory); it arrives in the preparation's host facts.
 *
 * A failure is reported with the class the host's own classification gave the same error:
 * an unauthorized workspace is `conflict`, a scope, budget or encoding problem is
 * `invalid`, anything else is `unavailable`. */
import {createHash} from "node:crypto";
import {parse as parseToml} from "smol-toml";
import {parseDocument as parseYamlDocument, isAlias, isMap, isSeq, isScalar, type YAMLMap, type YAMLSeq} from "yaml";
import {instructions as agentInstructions, config as agentConfig, skills as agentSkills} from "@research-assistant/agent-core";

const {candidateFilenames, assembleInstructions} = agentInstructions;
const {DEFAULT_INSTRUCTION_BYTES, resolveInstructionConfig, validateSnapshots} = agentConfig;
const {validateSkillDescriptor, acceptLoadedSkill} = agentSkills;
const {selectExplicit} = agentSkills.selection;
/** The host compares strings by code points over the code points of the string. */
const compareRustStrings = (left: string, right: string): number => {
  const a = [...left], b = [...right];
  for (let index = 0; index < Math.min(a.length, b.length); index++) {
    const difference = (a[index]?.codePointAt(0) ?? 0) - (b[index]?.codePointAt(0) ?? 0);
    if (difference !== 0) return difference;
  }
  return a.length - b.length;
};

export const MAX_INSTRUCTION_BYTES = 8n * 1024n * 1024n;
const MAX_CONFIG_BYTES = 64n * 1024n;
const MAX_SKILL_BYTES = 1024n * 1024n;
const MAX_PROMPT_BYTES = 1024n * 1024n;
export type LayerClass = "conflict" | "invalid" | "unavailable";
/** A failure of the layering, with the cause the host's classification names. */
export class LayerError extends Error {
  constructor(readonly kind: LayerClass, readonly cause_: string) {super("the workspace instructions could not be materialized");}
}
const unauthorized = (): LayerError => new LayerError("conflict", "workspace_instructions_unauthorized");
const scopeInvalid = (): LayerError => new LayerError("invalid", "workspace_instructions_scope_invalid");
const budget = (): LayerError => new LayerError("invalid", "workspace_instructions_budget_exceeded");
const unavailable = (): LayerError => new LayerError("unavailable", "workspace_instructions_unavailable");

/** The workspace file primitives, bound to the manuscript's adopted root. */
export interface WorkspaceFs {
  identity(relativePath: string): Promise<{readonly canonicalPath: string; readonly device: string; readonly inode: string}>;
  /** The text and the digest of the bytes, exactly as they are on disk; a missing path is null. */
  readText(relativePath: string): Promise<{readonly content: string; readonly sha256: string; readonly byteSize: number} | null>;
  /** The entries of a directory: files and directories, hidden ones included. */
  list(relativePath: string): Promise<readonly {readonly relativePath: string; readonly kind: "file" | "directory"}[]>;
}
export function workspaceFs(context: {callParticipant(participant: string, action: string, payload: never): Promise<unknown>}, manuscript: string): WorkspaceFs {
  const call = async <T>(action: string, relativePath: string): Promise<T> => {
    const answer = await context.callParticipant("core.workspace-files", action, {adoptedRoot: MANUSCRIPT_ROOT, scope: manuscript, ...(relativePath === "" ? {} : {relativePath})} as never);
    return answer as T;
  };
  return {
    async identity(relativePath) {
      const stated = await call<{canonicalPath: string; device: string; inode: string}>("identity", relativePath);
      return {canonicalPath: stated.canonicalPath, device: stated.device, inode: stated.inode};
    },
    async readText(relativePath) {
      try {
        const file = await call<{content: string; sha256: string; byteSize: number}>("readText", relativePath);
        return {content: file.content, sha256: file.sha256, byteSize: file.byteSize};
      } catch (cause) {
        if (isObject(cause) && (cause as {code?: unknown}).code === "not_found") return null;
        throw unavailable();
      }
    },
    async list(relativePath) {
      try {
        const listed = await call<{entries: readonly {relativePath: string; kind: string}[]}>("list", relativePath);
        return listed.entries.map(entry => ({relativePath: entry.relativePath, kind: entry.kind === "directory" ? "directory" : "file"}));
      } catch {throw unavailable();}
    },
  };
}
function isObject(value: unknown): value is {readonly [key: string]: unknown} {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
const MANUSCRIPT_ROOT = "manuscripts";

/** The trust Core keeps for the workspace, as `readInstructionTrust` states it. */
export interface TrustState {readonly granted: boolean; readonly canonicalPath: string; readonly device: string; readonly inode: string}
/** One configuration layer of the resolution chain. */
export interface Layer {readonly origin: {readonly tier: string; readonly source_id: string; readonly revision: string}; readonly instructions: {readonly max_bytes: bigint | null; readonly fallback_filenames: readonly string[] | null}}
/** A configuration layer as the wire states it — its origin and its instruction patch, every
 * integer a JSON number — read into the layer's own integers. The user layer arrives this
 * way, as Core states it beside the request. */
export function layerOf(value: unknown, refused: () => never): Layer {
  if (!isObject(value) || !isObject(value.origin) || !isObject(value.instructions)) throw refused();
  const origin = value.origin as {tier?: unknown; source_id?: unknown; revision?: unknown}, instructions = value.instructions as {max_bytes?: unknown; fallback_filenames?: unknown};
  if (typeof origin.tier !== "string" || typeof origin.source_id !== "string" || typeof origin.revision !== "string") throw refused();
  const stated = {origin: {tier: origin.tier, source_id: origin.source_id, revision: origin.revision}}, names = namesOf(instructions.fallback_filenames), maxBytes = instructions.max_bytes;
  if (maxBytes === null || maxBytes === undefined) return {origin: stated.origin, instructions: {max_bytes: null, fallback_filenames: names}};
  if (typeof maxBytes === "bigint" || typeof maxBytes === "number" && Number.isSafeInteger(maxBytes) || typeof maxBytes === "string" && /^-?(?:0|[1-9][0-9]*)$/u.test(maxBytes)) {
    return {origin: stated.origin, instructions: {max_bytes: BigInt(maxBytes), fallback_filenames: names}};
  }
  throw refused();
}
const namesOf = (value: unknown): readonly string[] | null => Array.isArray(value) ? value.filter((name): name is string => typeof name === "string") : null;
/** The configuration snapshots as the backend's wire carries them: plain JSON, whose
 * integers are numbers. The layering keeps byte bounds as integers of its own; every bound
 * the configuration accepts is far below 2^53, so a number states it exactly. */
export function wireSnapshots(snapshots: readonly {environment_id: string; layers: readonly Layer[]}[]): unknown[] {
  return snapshots.map(snapshot => ({environment_id: snapshot.environment_id,
    layers: snapshot.layers.map(layer => ({origin: {...layer.origin}, instructions: {max_bytes: layer.instructions.max_bytes === null ? null : Number(layer.instructions.max_bytes),
      fallback_filenames: layer.instructions.fallback_filenames === null ? null : [...layer.instructions.fallback_filenames]}}))}));
}
/** What the layering produces, as the record's package-side parts. */
export interface WorkspaceParts {
  readonly instructions: readonly {readonly origin: {readonly tier: string; readonly source_id: string; readonly revision: string}; readonly text: string}[];
  readonly instructionConfigs: readonly unknown[];
  readonly skills: readonly {readonly descriptor: {readonly identity: {readonly environment_id: string; readonly source_id: string; readonly revision: string}; readonly name: string; readonly description: string; readonly allow_implicit_invocation: boolean}; readonly explicit: boolean}[];
  readonly skillInstructions: readonly {readonly identity: {readonly environment_id: string; readonly source_id: string; readonly revision: string}; readonly name: string; readonly contents: string}[];
}
const trim = (value: string): string => value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, "");
const joinRelative = (directory: string, name: string): string => directory === "" ? name : `${directory}/${name}`;
const scopeOf = (document: {readonly scope_id: string}): string => document.scope_id === "." ? "" : document.scope_id.split("/").filter(part => part !== "" && part !== ".").join("/");
const normalized = (value: string): string => value.split("/").filter(part => part !== "" && part !== ".").join("/");
const parentOf = (value: string): string => {const parts = normalized(value).split("/"); parts.pop(); return parts.join("/");};

/** One strictly parsed YAML document; tags, anchors, aliases and merge keys never register. */
function parseYaml(text: string): unknown {
  if (Buffer.byteLength(text) > 65536) throw budget();
  let document;
  try {document = parseYamlDocument(text, {strict: true, uniqueKeys: true, version: "1.2", merge: false, intAsBigInt: true});}
  catch {throw scopeInvalid();}
  if (document.errors.length) throw scopeInvalid();
  let nodes = 0, events = 0, scalarBytes = 0;
  const tags = new Set(["tag:yaml.org,2002:str", "tag:yaml.org,2002:bool", "tag:yaml.org,2002:int", "tag:yaml.org,2002:float", "tag:yaml.org,2002:null", "tag:yaml.org,2002:map", "tag:yaml.org,2002:seq"]);
  const visit = (node: unknown, depth: number): void => {
    if (node === null || node === undefined) return;
    if (++nodes > 2048 || ++events > 8192 || depth > 16 || isAlias(node)) throw scopeInvalid();
    const item = node as YAMLMap | YAMLSeq | {anchor?: string; tag?: string};
    if ((item as {anchor?: string}).anchor || (item as {tag?: string}).tag && !tags.has((item as {tag?: string}).tag!)) throw scopeInvalid();
    if (isMap(item)) {for (const pair of item.items) {if (isScalar(pair.key) && pair.key.value === "<<") throw scopeInvalid(); visit(pair.key, depth + 1); visit(pair.value, depth + 1);} events++;}
    else if (isSeq(item)) {for (const value of item.items) visit(value, depth + 1); events++;}
    else if (isScalar(item)) {scalarBytes += Buffer.byteLength(String(item.value ?? "")); if (scalarBytes > 65536) throw scopeInvalid();}
  };
  visit(document.contents, 0);
  return document.toJS({intAsBigInt: true});
}

/** One SKILL.md document: the descriptor with the identity of the bytes read, and the body. */
function parseSkillDocument(environment: string, source: string, defaultName: string, content: string, digest: string): {descriptor: agentSkills.SkillDescriptor; body: string} {
  if (Buffer.byteLength(content, "utf8") > 1024 * 1024) throw budget();
  const text = content;
  const lines = text.match(/[^\n]*\n|[^\n]+$/gu) ?? [], first = lines[0];
  if (first === undefined || trim(first) !== "---") throw scopeInvalid();
  const start = first.length;
  let offset = start, end: number | undefined, bodyStart: number | undefined;
  for (const line of lines.slice(1)) {
    if (Buffer.byteLength(text.slice(start, offset)) > 65536) throw budget();
    if (trim(line) === "---") {end = offset; bodyStart = offset + line.length; break;}
    offset += line.length;
  }
  if (end === undefined || bodyStart === undefined) throw scopeInvalid();
  if (Buffer.byteLength(text.slice(start, end)) > 65536) throw budget();
  const metadata = parseYaml(text.slice(start, end));
  if (!isObject(metadata) || typeof metadata.description !== "string" || metadata.name !== undefined && metadata.name !== null && typeof metadata.name !== "string") throw scopeInvalid();
  const singleLine = (value: string) => trim(value).split(/\p{White_Space}+/u).join(" ");
  const name = typeof metadata.name === "string" ? singleLine(metadata.name) : "";
  const identity = {environment_id: environment, source_id: source, revision: digest};
  const descriptor = {identity, name: name !== "" ? name : singleLine(defaultName), description: singleLine(metadata.description), allow_implicit_invocation: true};
  try {validateSkillDescriptor(descriptor);} catch {throw scopeInvalid();}
  const body = text.slice(bodyStart);
  if (trim(body) === "" || body.includes("\0")) throw scopeInvalid();
  return {descriptor, body};
}

/** The `agents/openai.yaml` policy participates in the exact selected-skill revision. */
function applyPolicy(parsed: {descriptor: agentSkills.SkillDescriptor; body: string}, policyText: string): void {
  if (Buffer.byteLength(policyText, "utf8") > 65536) throw budget();
  const metadata = parseYaml(policyText);
  if (metadata === null || !isObject(metadata) || Array.isArray(metadata)) throw scopeInvalid();
  const policy = (metadata as {policy?: unknown}).policy;
  let allow = true;
  if (policy !== undefined && policy !== null) {
    if (!isObject(policy) || Array.isArray(policy)) throw scopeInvalid();
    const value = (policy as {allow_implicit_invocation?: unknown}).allow_implicit_invocation;
    if (value !== undefined && value !== null) {
      if (typeof value !== "boolean") throw scopeInvalid();
      allow = value;
    }
  }
  const length = Buffer.alloc(8);
  length.writeBigUInt64BE(BigInt(Buffer.byteLength(policyText, "utf8")));
  const revision = createHash("sha256").update("research-assistant:skill-with-policy:v1\0").update(parsed.descriptor.identity.revision).update(length).update(Buffer.from(policyText, "utf8")).digest("hex");
  parsed.descriptor = {...parsed.descriptor, allow_implicit_invocation: allow, identity: {...parsed.descriptor.identity, revision}};
  parsed.body = parsed.body;
}

/** One discovered skill document: the descriptor, with the `agents/openai.yaml` policy
 * applied when the folder carries one, and the loaded body with its identity. */
async function readSkillDocument(fs: WorkspaceFs, source: string, environment: string): Promise<{descriptor: agentSkills.SkillDescriptor; body: string} | null> {
  const folder = parentOf(source);
  const skill = await fs.readText(source);
  if (skill === null) throw new LayerError("invalid", "workspace_instructions_scope_invalid");
  if (BigInt(skill.byteSize) > MAX_SKILL_BYTES) throw budget();
  const defaultName = folder.split("/").filter(part => part !== "").at(-1) ?? "";
  const parsed = parseSkillDocument(environment, source, defaultName, skill.content, skill.sha256);
  const policyPath = joinRelative(joinRelative(folder, "agents"), "openai.yaml");
  const policy = await fs.readText(policyPath);
  if (policy !== null) applyPolicy(parsed, policy.content);
  return parsed;
}
/** The skill catalog under the workspace's `.agents/skills`, discovered as the host's walk
 * discovers it: depth at most eight, hidden folders filtered, twenty thousand entries and
 * five hundred folders at most, two hundred fifty-six skills and a megabyte of description
 * at most, and one that cannot be parsed is simply not a skill. */
export async function discoverSkills(fs: WorkspaceFs, environment: string): Promise<{skills: agentSkills.SkillDescriptor[]}> {
  const skills: agentSkills.SkillDescriptor[] = [];
  let descriptionBytes = 0n;
  const folders: string[] = [".agents/skills"];
  let entries = 20000, directories = 512;
  while (folders.length > 0) {
    const folder = folders.shift()!;
    const depth = folder === ".agents/skills" ? 0 : folder.split("/").length - 2;
    if (depth >= 8) continue;
    for (const entry of await fs.list(folder)) {
      if (entries === 0) throw budget();
      entries--;
      if (entry.relativePath.split("/").at(-1)!.startsWith(".")) continue;
      const child = joinRelative(folder, entry.relativePath.split("/").at(-1)!);
      if (entry.kind !== "directory") continue;
      if (directories === 0) throw budget();
      directories--;
      const source = joinRelative(child, "SKILL.md");
      if (Buffer.byteLength(source) > 1024) throw scopeInvalid();
      let parsed: {descriptor: agentSkills.SkillDescriptor; body: string} | null = null;
      try {parsed = await readSkillDocument(fs, source, environment);}
      catch (cause) {
        if (cause instanceof LayerError && cause.cause_ === "workspace_instructions_scope_invalid" && (await fs.readText(source)) === null) continue;
        if (cause instanceof LayerError && cause.kind !== "unavailable") continue;
        throw cause;
      }
      if (parsed !== null) {
        if (skills.length === 256 || descriptionBytes + BigInt(Buffer.byteLength(parsed.descriptor.description)) > 1024n * 1024n) throw budget();
        descriptionBytes += BigInt(Buffer.byteLength(parsed.descriptor.description));
        skills.push(parsed.descriptor);
      }
      if (folders.length < 4096) folders.push(child);
    }
  }
  return {skills};
}

/** The prompts of the skills the user named explicitly: each loaded body with the read-only
 * suffix, within a megabyte overall, reauthorized against the workspace root. */
export async function loadSkillPrompts(fs: WorkspaceFs, skills: readonly {readonly descriptor: agentSkills.SkillDescriptor; readonly explicit: boolean}[]): Promise<WorkspaceParts["skillInstructions"]> {
  const prompts: {identity: {environment_id: string; source_id: string; revision: string}; name: string; contents: string}[] = [];
  let remaining = MAX_PROMPT_BYTES;
  for (const skill of skills.filter(skill => skill.explicit)) {
    const source = skill.descriptor.identity.source_id;
    const skillText = await fs.readText(source);
    if (skillText === null) throw scopeInvalid();
    if (BigInt(skillText.byteSize) > MAX_SKILL_BYTES) throw budget();
    const folder = parentOf(source);
    const defaultName = folder.split("/").filter(part => part !== "").at(-1) ?? "";
    const parsed = parseSkillDocument(skill.descriptor.identity.environment_id, source, defaultName, skillText.content, skillText.sha256);
    const policy = await fs.readText(joinRelative(joinRelative(folder, "agents"), "openai.yaml"));
    if (policy !== null) applyPolicy(parsed, policy.content);
    const accepted = acceptLoadedSkill(skill.descriptor, {identity: {...parsed.descriptor.identity}, body: parsed.body}, skill.explicit, remaining);
    const contents = `${accepted.body}\n\nRead-only skill package, when shell is authorized: ../skills/${createHash("sha256").update(`${accepted.identity.environment_id}/${accepted.identity.source_id}/${accepted.identity.revision}`).digest("hex")}. Run scripts only through the registered shell tools. Report missing dependencies; do not install them implicitly.`;
    const bytes = BigInt(Buffer.byteLength(contents));
    if (bytes > remaining) throw budget();
    remaining -= bytes;
    prompts.push({identity: {...accepted.identity}, name: skill.descriptor.name, contents});
  }
  return prompts;
}

/** One workspace configuration layer: the `.research-assistant/agent.toml` of a scope
 * directory, sixty-four KiB at most, schema version one; a workspace or directory layer
 * may not carry profiles or features. */
async function readConfigLayer(fs: WorkspaceFs, relative: string, tier: "workspace" | "directory"): Promise<Layer | null> {
  const document = await fs.readText(relative);
  if (document === null) return null;
  if (BigInt(document.byteSize) > MAX_CONFIG_BYTES) throw budget();
  let parsed: {schema_version?: unknown; instructions?: {max_bytes?: unknown; fallback_filenames?: unknown}; profiles?: unknown; features?: {remote_compaction_v2?: unknown}};
  try {
    parsed = parseToml(document.content) as typeof parsed;
  } catch {throw scopeInvalid();}
  if (parsed.schema_version !== 1) throw scopeInvalid();
  const instructions = parsed.instructions ?? {};
  if (!isObject(instructions)) throw scopeInvalid();
  const maxBytes = (instructions as {max_bytes?: unknown}).max_bytes;
  const fallbacks = (instructions as {fallback_filenames?: unknown}).fallback_filenames;
  const patch = {
    max_bytes: maxBytes === undefined || maxBytes === null ? null : typeof maxBytes === "bigint" ? maxBytes : BigInt(maxBytes as number | string),
    fallback_filenames: fallbacks === undefined || fallbacks === null ? null : (Array.isArray(fallbacks) ? fallbacks : null),
  };
  const profiles = parsed.profiles, features = parsed.features;
  if (profiles !== undefined && profiles !== null && Object.keys(profiles as object).length !== 0
    || features !== undefined && features !== null && (features as {remote_compaction_v2?: unknown}).remote_compaction_v2 !== null && (features as {remote_compaction_v2?: unknown}).remote_compaction_v2 !== undefined) throw scopeInvalid();
  try {resolveInstructionConfig([{origin: {tier: "user", source_id: relative, revision: document.sha256}, instructions: patch}]);}
  catch {throw scopeInvalid();}
  return {origin: {tier, source_id: relative, revision: document.sha256}, instructions: patch};
}

/** The instruction documents of the scopes: one candidate per directory, the first name
 * that exists wins, each read within the per-file limit and the walk's cumulative one. */
async function instructionDocuments(fs: WorkspaceFs, scopes: readonly string[], environment: string, fallbacks: (scope: string) => readonly string[]): Promise<{environment_id: string; scope_id: string; source_id: string; revision: string; text: string}[]> {
  const documents: {environment_id: string; scope_id: string; source_id: string; revision: string; text: string}[] = [];
  let remaining = MAX_INSTRUCTION_BYTES;
  const directories: string[] = [""];
  for (const scope of scopes) {
    const parts = scope.split("/").filter(part => part !== "");
    let current = "";
    for (const part of parts) {current = current === "" ? part : `${current}/${part}`; if (!directories.includes(current)) directories.push(current);}
  }
  for (const directory of directories) {
    const scope = directory;
    let names: string[];
    try {names = candidateFilenames(fallbacks(scope));} catch {throw scopeInvalid();}
    for (const name of names) {
      const path = directory === "" ? name : joinRelative(directory, name);
      const document = await fs.readText(path);
      if (document === null) continue;
      if (BigInt(document.byteSize) > BigInt(remaining)) throw budget();
      const bytes = Buffer.byteLength(document.content, "utf8");
      if (bytes > remaining) throw budget();
      remaining -= BigInt(bytes);
      documents.push({environment_id: environment, scope_id: scope === "" ? "." : scope, source_id: path, revision: document.sha256, text: document.content});
      break;
    }
  }
  return documents;
}

/** The workspace layering of a trusted manuscript: the configuration layers and the
 * resolved settings per root-to-directory chain, the instruction documents assembled
 * within their budgets, and the workspace skill catalog. The user layer of the chain and
 * the session and turn overrides arrive with the preparation: the user layer is the host's
 * to freeze, the overrides the request's own. */
export async function materializeWorkspaceInstructions(
  fs: WorkspaceFs,
  rootIdentity: {readonly canonicalPath: string; readonly device: string; readonly inode: string},
  trust: TrustState,
  host: {readonly userLayer?: Layer | null},
  sources: readonly {readonly resourceId: string}[],
  userText: string,
  overrides: readonly [{readonly max_bytes: bigint | null; readonly fallback_filenames: readonly string[] | null} | null, {readonly max_bytes: bigint | null; readonly fallback_filenames: readonly string[] | null} | null],
  manuscript: string,
): Promise<WorkspaceParts> {
  if (!trust.granted || trust.canonicalPath !== rootIdentity.canonicalPath || trust.device !== rootIdentity.device || trust.inode !== rootIdentity.inode) throw unauthorized();
  const overrideLayers: Layer[] = [];
  const tiers = ["session", "turn"] as const;
  for (const [index, patch] of overrides.entries()) {
    if (patch === null) continue;
    overrideLayers.push({origin: {tier: tiers[index]!, source_id: tiers[index] === "session" ? "submission:session" : "submission:turn", revision: createHash("sha256").update(canonicalJson(patch)).digest("hex")}, instructions: patch});
  }
  const scopes: string[] = [];
  for (const source of sources) {const scope = parentOf(source.resourceId); if (!scopes.includes(scope)) scopes.push(scope);}
  scopes.sort(compareRustStrings);
  const orderedDirectories: string[] = [""];
  for (const scope of scopes) {const parts = scope.split("/").filter(part => part !== ""); let current = ""; for (const part of parts) {current = current === "" ? part : `${current}/${part}`; if (!orderedDirectories.includes(current)) orderedDirectories.push(current);}}
  orderedDirectories.sort((left, right) => left.split("/").length + Number(left !== "") - right.split("/").length - Number(right !== "") || compareRustStrings(left, right));
  const environmentId = "manuscript:" + manuscript;
  const configLayers: Layer[] = [];
  for (const [index, directory] of orderedDirectories.entries()) {
    const layer = await readConfigLayer(fs, joinRelative(directory, ".research-assistant/agent.toml"), index === 0 ? "workspace" : "directory");
    if (layer !== null) configLayers.push(layer);
  }
  const layers: Layer[] = [{origin: {tier: "application", source_id: "builtin:instructions", revision: "1"}, instructions: {max_bytes: DEFAULT_INSTRUCTION_BYTES, fallback_filenames: []}}];
  const user = host.userLayer ?? null;
  if (user !== null) layers.push(user);
  const snapshots: {environment_id: string; layers: Layer[]}[] = [], configs = new Map<string, ReturnType<typeof resolveInstructionConfig>>();
  for (const directory of orderedDirectories) {
    const chain = chainFor(directory, layers, configLayers, overrideLayers);
    let config;
    try {config = resolveInstructionConfig(chain as never);} catch {throw scopeInvalid();}
    configs.set(directory, config);
    snapshots.push({environment_id: directory === "" ? environmentId : environmentId + "/directory:" + directory, layers: [...chain]});
  }
  try {validateSnapshots(snapshots as never);} catch {throw budget();}
  const documents = await instructionDocuments(fs, scopes, environmentId, scope => {
    const config = configs.get(normalized(scope));
    if (config === undefined) throw scopeInvalid();
    return config.fallback_filenames.value;
  });
  let remaining = [...configs.values()].reduce((maximum, config) => config.max_bytes.value > maximum ? config.max_bytes.value : maximum, 0n);
  const consumed: [string, bigint][] = [], assembled: unknown[] = [];
  for (const document of documents) {
    const scope = scopeOf(document), config = configs.get(scope);
    if (config === undefined) throw scopeInvalid();
    const ancestorBytes = consumed.filter(([ancestor]) => startsWith(scope, ancestor)).reduce((total, [, bytes]) => total + bytes, 0n);
    const available = config.max_bytes.value > ancestorBytes ? config.max_bytes.value - ancestorBytes : 0n;
    const budgetHere = available < remaining ? available : remaining, originalBytes = BigInt(Buffer.byteLength(document.text));
    let fragments;
    try {fragments = assembleInstructions([document], budgetHere);} catch {throw scopeInvalid();}
    const spent = originalBytes < budgetHere ? originalBytes : budgetHere;
    remaining = remaining > spent ? remaining - spent : 0n;
    consumed.push([scope, originalBytes]);
    assembled.push(...fragments as unknown[]);
  }
  const catalog = await discoverSkills(fs, environmentId);
  const selectedSkills = catalog.skills.length === 0 ? [] : selectExplicit(catalog.skills, userText);
  const skillPrompts = await loadSkillPrompts(fs, selectedSkills);
  return {
    instructions: assembled as WorkspaceParts["instructions"],
    instructionConfigs: snapshots,
    skills: selectedSkills.map(skill => ({descriptor: skill.descriptor, explicit: skill.explicit})),
    skillInstructions: skillPrompts,
  };
}
/** The directory a configuration layer was read from, as its origin names it. */
const configLayerDirectory = (layer: Layer): string => layer.origin.source_id.split("/").slice(0, -1).join("/");
const startsWith = (scope: string, ancestor: string): boolean => scope === ancestor || (ancestor === "" ? true : scope.startsWith(ancestor + "/"));
/** The resolution chain of one directory: the builtin and user layers, then every
 * configuration layer of an ancestor of the directory, then the session and turn overrides. */
function chainFor(directory: string, layers: readonly Layer[], configLayers: readonly Layer[], overrides: readonly Layer[]): readonly Layer[] {
  return [...layers, ...configLayers.filter(layer => startsWith(directory, configLayerDirectory(layer))), ...overrides];
}
/** The canonical JSON of a value, as the identity revisions hash it. */
function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(item => canonicalJson(item)).join(",")}]`;
  const entries = Object.entries(value).filter(([, item]) => item !== undefined).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
}
