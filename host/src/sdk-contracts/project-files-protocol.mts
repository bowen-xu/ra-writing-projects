import * as wire from '@research-assistant/workbench-backend-sdk/wire';
import * as preview from './protocol.mts';
import {snapshotMatches} from '@research-assistant/workbench-backend-sdk/native-snapshot';
/** Migrated from the native project-file protocol at 864a8e559bad8324e60bd030f61c1c7e3c06fc43. */
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {SerdeResult, Serde, Shape} from '@research-assistant/workbench-backend-sdk/serde';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {type Operation, OperationSerde} from './writing-project/operations.mts';
import {type SnapshotRef, SnapshotRefSerde} from "@research-assistant/workbench-backend-sdk/native-snapshot";
import {type PreviewOutcome, PreviewOutcomeSerde} from "./protocol.mts";

export const PROTOCOL_VERSION = 2;

/** The v2 project envelope keeps its deployed identity for compatibility. */
export const PLUGIN_ID = "writing_projects";

export const CAPABILITY_ID = "writing.project-files";

export const CAPABILITY_VERSION = 1;

export const MAX_FRAME_BYTES = 64 * 1024 * 1024;

export const INPUT_FAILURE_CODE = "writing_project_input_invalid";

export type FailureKind =
  "inputInvalid"
  | "storedJson";

export const FailureKindSerde: Serde<FailureKind> = defineSerde<FailureKind>({kind:'enum',variants:[
{name:"inputInvalid",shape:{kind:'unit'},unit:true},
{name:"storedJson",shape:{kind:'unit'},unit:true}
]});

export interface Request {
  readonly "protocolVersion": number;
  readonly "pluginId": string;
  readonly "packageKey": string;
  readonly "instanceId": string;
  readonly "requestId": string;
  readonly "body": RequestBody;
}

export const RequestSerde: Serde<Request> = defineSerde<Request>({kind:'struct',denyUnknown:true,fields:{
  "protocolVersion": {shape: {kind: 'u32'}},
  "pluginId": {shape: {kind: 'string'}},
  "packageKey": {shape: {kind: 'string'}},
  "instanceId": {shape: {kind: 'string'}},
  "requestId": {shape: {kind: 'string'}},
  "body": {shape: {kind: 'ref', resolve: () => RequestBodySerde.shape}}
}});

export type RequestBody =
  {readonly "kind": "initialize"; }
  | {readonly "kind": "projects"; readonly "operation": Operation; readonly "snapshot": SnapshotRef}
  | {readonly "kind": "previewImport"; readonly "sourcePath": string}
  | {readonly "kind": "shutdown"; };

export const RequestBodySerde: Serde<RequestBody> = defineSerde<RequestBody>({kind:'enum',tag:"kind",variants:[
{name:"initialize",shape:{kind:'struct',denyUnknown:true,fields:{

}}},
{name:"projects",shape:{kind:'struct',denyUnknown:true,fields:{
  "operation": {shape: {kind: 'ref', resolve: () => OperationSerde.shape}},
  "snapshot": {shape: {kind: 'ref', resolve: () => SnapshotRefSerde.shape}}
}}},
{name:"previewImport",shape:{kind:'struct',denyUnknown:true,fields:{
  "sourcePath": {shape: {kind: 'string'}}
}}},
{name:"shutdown",shape:{kind:'struct',denyUnknown:true,fields:{

}}}
]});

export interface Response {
  readonly "protocolVersion": number;
  readonly "pluginId": string;
  readonly "packageKey": string;
  readonly "instanceId": string;
  readonly "requestId": string;
  readonly "body": ResponseBody;
}

export const ResponseSerde: Serde<Response> = defineSerde<Response>({kind:'struct',denyUnknown:true,fields:{
  "protocolVersion": {shape: {kind: 'u32'}},
  "pluginId": {shape: {kind: 'string'}},
  "packageKey": {shape: {kind: 'string'}},
  "instanceId": {shape: {kind: 'string'}},
  "requestId": {shape: {kind: 'string'}},
  "body": {shape: {kind: 'ref', resolve: () => ResponseBodySerde.shape}}
}});

export type ResponseBody =
  {readonly "kind": "initialized"; readonly "capability": string; readonly "version": number}
  | {readonly "kind": "projectResult"; readonly "payload": SnapshotRef}
  | {readonly "kind": "projectFailure"; readonly "failure": FailureKind; readonly "message": string}
  | {readonly "kind": "previewImportResult"; readonly "outcome": PreviewOutcome}
  | {readonly "kind": "shutdownComplete"; };

export const ResponseBodySerde: Serde<ResponseBody> = defineSerde<ResponseBody>({kind:'enum',tag:"kind",variants:[
{name:"initialized",shape:{kind:'struct',denyUnknown:true,fields:{
  "capability": {shape: {kind: 'string'}},
  "version": {shape: {kind: 'u32'}}
}}},
{name:"projectResult",shape:{kind:'struct',denyUnknown:true,fields:{
  "payload": {shape: {kind: 'ref', resolve: () => SnapshotRefSerde.shape}}
}}},
{name:"projectFailure",shape:{kind:'struct',denyUnknown:true,fields:{
  "failure": {shape: {kind: 'ref', resolve: () => FailureKindSerde.shape}},
  "message": {shape: {kind: 'string'}}
}}},
{name:"previewImportResult",shape:{kind:'struct',denyUnknown:true,fields:{
  "outcome": {shape: {kind: 'ref', resolve: () => PreviewOutcomeSerde.shape}}
}}},
{name:"shutdownComplete",shape:{kind:'struct',denyUnknown:true,fields:{

}}}
]});


export class ProtocolError extends Error {
 constructor(readonly code:'FrameBudget'|'InvalidFrame'|'InvalidEnvelope'|'ResponseMismatch'|'InvalidSnapshot'|'ErrorBudget'|'Preview',readonly original?:preview.ProtocolError){
  const messages={FrameBudget:'native plugin frame exceeds its byte budget',InvalidFrame:'invalid native plugin JSON frame',InvalidEnvelope:'invalid writing project plugin envelope',
   ResponseMismatch:'writing project plugin response does not match its request',InvalidSnapshot:'invalid request-bound writing project snapshot reference',ErrorBudget:'native plugin error exceeds its byte budget',Preview:original?.message??'invalid native plugin preview'};
  super(messages[code]);this.name='ProtocolError';
 }
}
export function inputHandle(requestId:string):string{return 'project-input-'+requestId+'.json';}
export function resultHandle(requestId:string):string{return 'project-result-'+requestId+'.json';}
export function inputReference(request:Request,byteSize:bigint,sha256:string):SnapshotRef{return {relativeHandle:inputHandle(request.requestId),byteSize,sha256,packageKey:request.packageKey,instanceId:request.instanceId,requestId:request.requestId};}
export function resultReference(request:Request,byteSize:bigint,sha256:string):SnapshotRef{return {...inputReference(request,byteSize,sha256),relativeHandle:resultHandle(request.requestId)};}
function identity(value:Request|Response):void{if(value.protocolVersion!==PROTOCOL_VERSION||value.pluginId!==PLUGIN_ID||!wire.validIdentity(value.packageKey,value.instanceId,value.requestId))throw new ProtocolError('InvalidEnvelope');}
export function validateRequest(value:Request):void{identity(value);if(value.body.kind==='projects'&&!snapshotMatches(value.body.snapshot,inputHandle(value.requestId),value.packageKey,value.instanceId,value.requestId))throw new ProtocolError('InvalidSnapshot');}
export function validateResponse(value:Response):void{
 identity(value);const body=value.body;
 if(body.kind==='initialized'&&(body.capability!==CAPABILITY_ID||body.version!==CAPABILITY_VERSION))throw new ProtocolError('InvalidEnvelope');
 if(body.kind==='projectResult'&&!snapshotMatches(body.payload,resultHandle(value.requestId),value.packageKey,value.instanceId,value.requestId))throw new ProtocolError('InvalidSnapshot');
 if(body.kind==='projectFailure'&&new TextEncoder().encode(body.message).length>preview.MAX_ERROR_BYTES)throw new ProtocolError('ErrorBudget');
 if(body.kind==='previewImportResult'){try{preview.validateResponse({...value,protocolVersion:preview.PROTOCOL_VERSION,body:{kind:'previewImportResult',outcome:body.outcome}});}catch(error){if(error instanceof preview.ProtocolError)throw new ProtocolError('Preview',error);throw error;}}
}
export function responseForRequest(value:Request,body:ResponseBody):Response{return {protocolVersion:value.protocolVersion,pluginId:value.pluginId,packageKey:value.packageKey,instanceId:value.instanceId,requestId:value.requestId,body};}
export function validateResponseForRequest(response:Response,request:Request):void{
 validateRequest(request);validateResponse(response);const pairs:Record<string,readonly string[]>={initialize:['initialized'],projects:['projectResult','projectFailure'],previewImport:['previewImportResult'],shutdown:['shutdownComplete']};
 if(['protocolVersion','pluginId','packageKey','instanceId','requestId'].some(field=>(response as unknown as Record<string,unknown>)[field]!==(request as unknown as Record<string,unknown>)[field])||!pairs[request.body.kind]?.includes(response.body.kind))throw new ProtocolError('ResponseMismatch');
}
function mapped<T>(call:()=>T):T{try{return call();}catch(error){if(error instanceof wire.WireError)throw new ProtocolError(error.code);throw error;}}
export function encodeRequest(value:Request):Uint8Array{validateRequest(value);return mapped(()=>wire.encode(value,MAX_FRAME_BYTES,RequestSerde));}
export function decodeRequest(bytes:Uint8Array):Request{const value=mapped(()=>wire.decode(bytes,MAX_FRAME_BYTES,RequestSerde));validateRequest(value);return value;}
export function encodeResponse(value:Response):Uint8Array{validateResponse(value);return mapped(()=>wire.encode(value,MAX_FRAME_BYTES,ResponseSerde));}
export function decodeResponse(bytes:Uint8Array):Response{const value=mapped(()=>wire.decode(bytes,MAX_FRAME_BYTES,ResponseSerde));validateResponse(value);return value;}


/** Original FailureKind::code. */
export function failureKindCode(value:FailureKind):string{return value==='inputInvalid'?INPUT_FAILURE_CODE:'storage_error';}
