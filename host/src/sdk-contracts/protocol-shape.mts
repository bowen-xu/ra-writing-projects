/** Serde field/tag mapping for the original finite preview v1 protocol. */
import type {IntegerCompatible} from '@research-assistant/workbench-backend-sdk/integers';
import {encodeU64, exactObject, readString, readStringArray, readU32, readU64} from '@research-assistant/workbench-backend-sdk/serde-json';
import type {PreviewErrorCode, PreviewOutcome, Request, RequestBody, Response, ResponseBody} from './protocol.mts';

const ENVELOPE = ['protocolVersion', 'pluginId', 'packageKey', 'instanceId', 'requestId', 'body'];
const ERROR_CODES: readonly PreviewErrorCode[] = ['invalid_input', 'unsafe_path', 'file_too_large', 'storage_error'];

export function decodeRequestShape(value: unknown): Request {
  const envelope = decodeEnvelope(value);
  const kind = kindOf(envelope.body);
  let body: RequestBody;
  switch (kind) {
    case 'initialize': exactObject(envelope.body, ['kind']); body = {kind}; break;
    case 'shutdown': exactObject(envelope.body, ['kind']); body = {kind}; break;
    case 'previewImport': {
      const item = exactObject(envelope.body, ['kind', 'sourcePath']);
      body = {kind, sourcePath: readString(item.sourcePath)};
      break;
    }
    default: throw new Error('invalid request kind');
  }
  return {...envelope, body};
}

export function decodeResponseShape(value: unknown): Response {
  const envelope = decodeEnvelope(value);
  const kind = kindOf(envelope.body);
  let body: ResponseBody;
  switch (kind) {
    case 'initialized': {
      const item = exactObject(envelope.body, ['kind', 'capability', 'version']);
      body = {kind, capability: readString(item.capability), version: readU32(item.version)};
      break;
    }
    case 'shutdownComplete': exactObject(envelope.body, ['kind']); body = {kind}; break;
    case 'previewImportResult': {
      const item = exactObject(envelope.body, ['kind', 'outcome']);
      body = {kind, outcome: decodeOutcome(item.outcome)};
      break;
    }
    default: throw new Error('invalid response kind');
  }
  return {...envelope, body};
}

function decodeEnvelope(value: unknown) {
  const item = exactObject(value, ENVELOPE);
  return {
    protocolVersion: readU32(item.protocolVersion),
    pluginId: readString(item.pluginId),
    packageKey: readString(item.packageKey),
    instanceId: readString(item.instanceId),
    requestId: readString(item.requestId),
    body: item.body,
  };
}

function kindOf(value: unknown): string {
  if (value === null || typeof value !== 'object' || !('kind' in value)) throw new Error('invalid kind');
  return readString(value.kind);
}

function decodeOutcome(value: unknown): PreviewOutcome {
  if (value === null || typeof value !== 'object' || !('status' in value)) throw new Error('invalid outcome');
  const status = readString(value.status);
  if (status === 'success') {
    const item = exactObject(value, ['status', 'preview']);
    const preview = exactObject(item.preview, ['fileCount', 'byteSize', 'rootCandidates']);
    return {status, preview: {fileCount: readU64(preview.fileCount), byteSize: readU64(preview.byteSize),
      rootCandidates: readStringArray(preview.rootCandidates)}};
  }
  if (status === 'failure') {
    const item = exactObject(value, ['status', 'error']);
    const error = exactObject(item.error, ['code', 'message']);
    const code = ERROR_CODES.find((candidate) => candidate === error.code);
    if (code === undefined) throw new Error('invalid error code');
    return {status, error: {code, message: readString(error.message)}};
  }
  throw new Error('invalid outcome');
}

/** Explicit construction preserves the original Rust struct declaration order. */
export function encodeRequestShape(request: Request): unknown {
  let body: RequestBody;
  switch (request.body.kind) {
    case 'initialize': body = {kind: 'initialize'}; break;
    case 'shutdown': body = {kind: 'shutdown'}; break;
    case 'previewImport': body = {kind: 'previewImport', sourcePath: readString(request.body.sourcePath)}; break;
  }
  return {...encodeEnvelope(request), body};
}

export function encodeResponseShape(response: IntegerCompatible<Response>): unknown {
  const input = response.body;
  let body: ResponseBody;
  switch (input.kind) {
    case 'initialized': body = {kind: input.kind, capability: readString(input.capability), version: input.version}; break;
    case 'shutdownComplete': body = {kind: input.kind}; break;
    case 'previewImportResult': {
      let outcome: PreviewOutcome;
      if (input.outcome.status === 'success') {
        const preview = input.outcome.preview;
        outcome = {status: 'success', preview: {fileCount: encodeU64(preview.fileCount),
          byteSize: encodeU64(preview.byteSize), rootCandidates: readStringArray(preview.rootCandidates)}};
      } else {
        const error = input.outcome.error;
        if (!ERROR_CODES.includes(error.code)) throw new Error('invalid error code');
        outcome = {status: 'failure', error: {code: error.code, message: readString(error.message)}};
      }
      body = {kind: input.kind, outcome};
      break;
    }
  }
  return {...encodeEnvelope(response), body};
}

function encodeEnvelope(value: Request | IntegerCompatible<Response>) {
  return {protocolVersion: value.protocolVersion, pluginId: readString(value.pluginId),
    packageKey: readString(value.packageKey), instanceId: readString(value.instanceId),
    requestId: readString(value.requestId)};
}
