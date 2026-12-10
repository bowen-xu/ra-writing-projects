/** Finite writing-preview protocol v1, ported from SDK 864a8e5 protocol.rs. */
import type {IntegerCompatible} from '@research-assistant/workbench-backend-sdk/integers';
import {toU64} from '@research-assistant/workbench-backend-sdk/integers';
import {decodeSerdeJson, encodeTypedJson, jsonWireSize} from '@research-assistant/workbench-backend-sdk/serde-json';
import {decodeRequestShape, decodeResponseShape, encodeRequestShape, encodeResponseShape} from './protocol-shape.mts';
import {validateRelativePath} from './resource-path.mts';

export const PROTOCOL_VERSION = 1;
/** The v1 preview envelope keeps its deployed identity for compatibility. */
export const PLUGIN_ID = 'writing_projects';
export const CAPABILITY_ID = 'writing.import-preview';
export const MAX_FRAME_BYTES = 64 * 1024 * 1024;
export const MAX_ERROR_BYTES = 16 * 1024;

interface Envelope {
  readonly protocolVersion: number;
  readonly pluginId: string;
  readonly packageKey: string;
  readonly instanceId: string;
  readonly requestId: string;
}

export type RequestBody = {readonly kind: 'initialize'}
  | {readonly kind: 'previewImport'; readonly sourcePath: string}
  | {readonly kind: 'shutdown'};
export interface Request extends Envelope {readonly body: RequestBody}
export type ResponseBody = {readonly kind: 'initialized'; readonly capability: string; readonly version: number}
  | {readonly kind: 'previewImportResult'; readonly outcome: PreviewOutcome}
  | {readonly kind: 'shutdownComplete'};
export interface Response extends Envelope {readonly body: ResponseBody}
export type PreviewErrorCode = 'invalid_input' | 'unsafe_path' | 'file_too_large' | 'storage_error';
export interface PreviewFailure {readonly code: PreviewErrorCode; readonly message: string}
export interface ImportPreview {
  readonly fileCount: bigint;
  readonly byteSize: bigint;
  readonly rootCandidates: readonly string[];
}
export type PreviewOutcome = {readonly status: 'success'; readonly preview: ImportPreview}
  | {readonly status: 'failure'; readonly error: PreviewFailure};

const MESSAGES = {
  FrameBudget: 'native plugin frame exceeds its byte budget',
  InvalidFrame: 'invalid native plugin JSON frame',
  InvalidEnvelope: 'invalid native plugin envelope',
  ResponseMismatch: 'native plugin response does not match its request',
  ErrorBudget: 'native plugin error exceeds its byte budget',
  InvalidPreview: 'native plugin preview exceeds the established result limits',
} as const;
export type ProtocolErrorCode = keyof typeof MESSAGES;
export class ProtocolError extends Error {
  readonly code: ProtocolErrorCode;
  constructor(code: ProtocolErrorCode) {
    super(MESSAGES[code]);
    this.name = 'ProtocolError';
    this.code = code;
  }
}

/** Copy the full identity. Validation remains the receiving host's responsibility. */
export function responseForRequest(request: Request, body: ResponseBody): Response {
  const {protocolVersion, pluginId, packageKey, instanceId, requestId} = request;
  return {protocolVersion, pluginId, packageKey, instanceId, requestId, body};
}

/** Original envelope-only validation; lifecycle ordering stays in the host. */
export function validateRequest(request: Request): void {validateEnvelope(request);}

export function validateResponse(response: IntegerCompatible<Response>): void {
  validateEnvelope(response);
  if (response.body.kind === 'initialized') {
    if (response.body.capability !== CAPABILITY_ID || response.body.version !== PROTOCOL_VERSION) {
      throw new ProtocolError('InvalidEnvelope');
    }
  } else if (response.body.kind === 'previewImportResult') {
    const outcome = response.body.outcome;
    if (outcome.status === 'failure') {
      if (new TextEncoder().encode(outcome.error.message).length > MAX_ERROR_BYTES) {
        throw new ProtocolError('ErrorBudget');
      }
    } else {
      const preview = outcome.preview;
      const fileCount = toU64(preview.fileCount);
      if (fileCount > 10_000n || toU64(preview.byteSize) > 512n * 1024n * 1024n
        || BigInt(preview.rootCandidates.length) > fileCount) throw new ProtocolError('InvalidPreview');
      try {for (const candidate of preview.rootCandidates) validateRelativePath(candidate);}
      catch {throw new ProtocolError('InvalidPreview');}
    }
  }
}

export function validateResponseForRequest(response: Response, request: Request): void {
  validateRequest(request);
  validateResponse(response);
  const fields = ['protocolVersion', 'pluginId', 'packageKey', 'instanceId', 'requestId'] as const;
  const expected = {initialize: 'initialized', previewImport: 'previewImportResult', shutdown: 'shutdownComplete'};
  if (fields.some((field) => response[field] !== request[field])
    || response.body.kind !== expected[request.body.kind]) throw new ProtocolError('ResponseMismatch');
}

export function decodeRequest(bytes: Uint8Array): Request {
  const request = decodeFrame(bytes, decodeRequestShape);
  validateRequest(request);
  return request;
}

export function decodeResponse(bytes: Uint8Array): Response {
  const response = decodeFrame(bytes, decodeResponseShape);
  validateResponse(response);
  return response;
}

export function encodeRequest(request: Request): Uint8Array {
  validateRequest(request);
  return encodeFrame(() => encodeRequestShape(request));
}

export function encodeResponse(response: IntegerCompatible<Response>): Uint8Array {
  validateResponse(response);
  return encodeFrame(() => encodeResponseShape(response));
}

function validateEnvelope(envelope: Envelope): void {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
  if (envelope.protocolVersion !== PROTOCOL_VERSION || envelope.pluginId !== PLUGIN_ID
    || envelope.packageKey.length !== 64 || !/^[0-9a-f]{64}$/u.test(envelope.packageKey)
    || envelope.instanceId.length !== 36 || !uuid.test(envelope.instanceId)
    || envelope.requestId.length !== 36 || !uuid.test(envelope.requestId)) {
    throw new ProtocolError('InvalidEnvelope');
  }
}

function decodeFrame<T>(bytes: Uint8Array, shape: (value: unknown) => T): T {
  if (bytes.length === 0 || bytes.length >= MAX_FRAME_BYTES) throw new ProtocolError('FrameBudget');
  if (bytes.includes(10) || bytes.includes(13)) throw new ProtocolError('InvalidFrame');
  try {return shape(decodeSerdeJson(bytes));}
  catch {throw new ProtocolError('InvalidFrame');}
}

function encodeFrame(shape: () => unknown): Uint8Array {
  let payload: Uint8Array;
  try {
    const value = shape();
    // Preserve the original bounded writer before allocating encoded output.
    if (jsonWireSize(value, MAX_FRAME_BYTES) >= MAX_FRAME_BYTES) throw new ProtocolError('FrameBudget');
    payload = encodeTypedJson(value);
  } catch (error) {
    if (error instanceof ProtocolError) throw error;
    throw new ProtocolError('InvalidFrame');
  }
  if (payload.length >= MAX_FRAME_BYTES) throw new ProtocolError('FrameBudget');
  const frame = new Uint8Array(payload.length + 1);
  frame.set(payload);
  frame[payload.length] = 10;
  return frame;
}


export {PreviewOutcomeSerde,ImportPreviewSerde,PreviewFailureSerde,PreviewErrorCodeSerde} from './protocol-serde.mts';

export {RequestSerde, RequestBodySerde, ResponseSerde, ResponseBodySerde} from './protocol-serde.mts';
