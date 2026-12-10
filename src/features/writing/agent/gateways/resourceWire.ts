const RESOURCE_OBJECT_KINDS = new Set([
  "note",
  "note_page",
  "reading_note",
  "paper",
  "paperGroup",
  "paperNotes",
  "paperMetadata",
  "paperPortrait",
  "manuscript",
  "manuscriptFile",
  "retrieval",
  "userResource",
  "claim",
]);

const PASSTHROUGH_REQUEST_COMMANDS = new Set([
  "agent_read_workspace_instruction_trust",
  "agent_update_workspace_instruction_trust",
  "agent_read_pending_workspace_queue_preview",
]);

const PASSTHROUGH_RESPONSE_COMMANDS = new Set([
  "agent_read_workspace_instruction_trust",
  "agent_update_workspace_instruction_trust",
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function toCoreWorkspaceWire(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(toCoreWorkspaceWire);
  if (!isPlainObject(value)) return value;
  const result: Record<string, unknown> = {};
  const renameKey = Object.hasOwn(value, "manuscriptId") && !Object.hasOwn(value, "resourceId");
  for (const [key, item] of Object.entries(value)) {
    result[renameKey && key === "manuscriptId" ? "resourceId" : key] = toCoreWorkspaceWire(item);
  }
  return result;
}

function isOpaqueResourceObject(value: Record<string, unknown>): boolean {
  if (Object.hasOwn(value, "sourceId") && Object.hasOwn(value, "revision")) return true;
  if (Object.hasOwn(value, "targetKind")) return true;
  if (typeof value.kind === "string" && RESOURCE_OBJECT_KINDS.has(value.kind) && !Object.hasOwn(value, "schemaVersion")) return true;
  return false;
}

export function fromCoreWorkspaceWire(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(fromCoreWorkspaceWire);
  if (!isPlainObject(value)) return value;
  const result: Record<string, unknown> = {};
  const renameKey = Object.hasOwn(value, "resourceId")
    && !Object.hasOwn(value, "manuscriptId")
    && !isOpaqueResourceObject(value);
  for (const [key, item] of Object.entries(value)) {
    result[renameKey && key === "resourceId" ? "manuscriptId" : key] = fromCoreWorkspaceWire(item);
  }
  return result;
}

export function translateCoreWorkspaceArgs(command: string, args: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (args === undefined || PASSTHROUGH_REQUEST_COMMANDS.has(command)) return args;
  return toCoreWorkspaceWire(args) as Record<string, unknown>;
}

export function translateCoreWorkspaceResult<T>(command: string, result: T): T {
  if (PASSTHROUGH_RESPONSE_COMMANDS.has(command)) return result;
  return fromCoreWorkspaceWire(result) as T;
}

export function translateCoreWorkspaceError(command: string, error: unknown): unknown {
  if (PASSTHROUGH_RESPONSE_COMMANDS.has(command)) return error;
  if (isPlainObject(error)) return fromCoreWorkspaceWire(error);
  if (typeof error === "string" && error.startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(error);
      if (isPlainObject(parsed)) return JSON.stringify(fromCoreWorkspaceWire(parsed));
    } catch {
      return error;
    }
  }
  return error;
}
