/** Migrated from packages/workbench-native-sdk/src/writing_context.rs at 864a8e559bad8324e60bd030f61c1c7e3c06fc43. */
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {SerdeResult, Serde, Shape} from '@research-assistant/workbench-backend-sdk/serde';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {type DataRows, DataRowsSerde} from '@research-assistant/workbench-backend-sdk/data';
import {type ManuscriptFile, ManuscriptFileSerde} from './writing-project.mts';
import {type ContextText, ContextTextSerde} from '@research-assistant/workbench-backend-sdk/agent-shapes';

export interface WritingContextRequest {
  readonly "manuscriptId": string;
  readonly "files": readonly (WritingContextFile)[];
}

export const WritingContextRequestSerde: Serde<WritingContextRequest> = defineSerde<WritingContextRequest>({kind:'struct',denyUnknown:true,fields:{
  "manuscriptId": {shape: {kind: 'uuid'}},
  "files": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => WritingContextFileSerde.shape}}}
}});

export interface WritingContextFile {
  readonly "relativePath": string;
  readonly "expectedDiskSha256": string;
  readonly "buffer": (WritingContextBuffer | null);
  readonly "selection": (WritingContextSelection | null);
}

export const WritingContextFileSerde: Serde<WritingContextFile> = defineSerde<WritingContextFile>({kind:'struct',denyUnknown:true,fields:{
  "relativePath": {shape: {kind: 'string'}},
  "expectedDiskSha256": {shape: {kind: 'string'}},
  "buffer": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => WritingContextBufferSerde.shape}}},
  "selection": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => WritingContextSelectionSerde.shape}}}
}});

export interface WritingContextBuffer {
  readonly "revision": string;
  readonly "text": string;
}

export const WritingContextBufferSerde: Serde<WritingContextBuffer> = defineSerde<WritingContextBuffer>({kind:'struct',denyUnknown:true,fields:{
  "revision": {shape: {kind: 'uuid'}},
  "text": {shape: {kind: 'string'}}
}});

export interface WritingContextSelection {
  readonly "startUtf16": bigint;
  readonly "endUtf16": bigint;
}

export const WritingContextSelectionSerde: Serde<WritingContextSelection> = defineSerde<WritingContextSelection>({kind:'struct',denyUnknown:true,fields:{
  "startUtf16": {shape: {kind: 'usize'}},
  "endUtf16": {shape: {kind: 'usize'}}
}});

export type WritingContextError =
  "invalidInput"
  | "conflict"
  | "unavailable"
  | "budget";

export const WritingContextErrorSerde: Serde<WritingContextError> = defineSerde<WritingContextError>({kind:'enum',variants:[
{name:"invalidInput",shape:{kind:'unit'},unit:true},
{name:"conflict",shape:{kind:'unit'},unit:true},
{name:"unavailable",shape:{kind:'unit'},unit:true},
{name:"budget",shape:{kind:'unit'},unit:true}
]});

export type ContextInput =
  {readonly "phase": "validate"; readonly "request": WritingContextRequest}
  | {readonly "phase": "currentFile"; readonly "manuscriptId": string; readonly "relativePath": string; readonly "rows": DataRows}
  | {readonly "phase": "project"; readonly "manuscriptId": string; readonly "rows": DataRows}
  | {readonly "phase": "registered"; readonly "relativePath": string; readonly "files": readonly (ManuscriptFile)[]}
  | {readonly "phase": "materialize"; readonly "manuscriptId": string; readonly "file": WritingContextFile; readonly "disk": string; readonly "diskHash": string; readonly "usedBytes": bigint};

export const ContextInputSerde: Serde<ContextInput> = defineSerde<ContextInput>({kind:'enum',tag:"phase",variants:[
{name:"validate",shape:{kind:'struct',denyUnknown:true,fields:{
  "request": {shape: {kind: 'ref', resolve: () => WritingContextRequestSerde.shape}}
}}},
{name:"currentFile",shape:{kind:'struct',denyUnknown:true,fields:{
  "manuscriptId": {shape: {kind: 'uuid'}},
  "relativePath": {shape: {kind: 'string'}},
  "rows": {shape: {kind: 'ref', resolve: () => DataRowsSerde.shape}}
}}},
{name:"project",shape:{kind:'struct',denyUnknown:true,fields:{
  "manuscriptId": {shape: {kind: 'uuid'}},
  "rows": {shape: {kind: 'ref', resolve: () => DataRowsSerde.shape}}
}}},
{name:"registered",shape:{kind:'struct',denyUnknown:true,fields:{
  "relativePath": {shape: {kind: 'string'}},
  "files": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => ManuscriptFileSerde.shape}}}
}}},
{name:"materialize",shape:{kind:'struct',denyUnknown:true,fields:{
  "manuscriptId": {shape: {kind: 'uuid'}},
  "file": {shape: {kind: 'ref', resolve: () => WritingContextFileSerde.shape}},
  "disk": {shape: {kind: 'string'}},
  "diskHash": {shape: {kind: 'string'}},
  "usedBytes": {shape: {kind: 'usize'}}
}}}
]});

export type ContextDecision =
  {readonly "phase": "validated"; }
  | {readonly "phase": "currentFile"; readonly "request": WritingContextRequest}
  | {readonly "phase": "projectAccepted"; }
  | {readonly "phase": "registered"; }
  | {readonly "phase": "materialized"; readonly "source": ContextText; readonly "usedBytes": bigint}
  | {readonly "phase": "rejected"; readonly "reason": WritingContextError};

export const ContextDecisionSerde: Serde<ContextDecision> = defineSerde<ContextDecision>({kind:'enum',tag:"phase",variants:[
{name:"validated",shape:{kind:'struct',denyUnknown:true,fields:{

}}},
{name:"currentFile",shape:{kind:'struct',denyUnknown:true,fields:{
  "request": {shape: {kind: 'ref', resolve: () => WritingContextRequestSerde.shape}}
}}},
{name:"projectAccepted",shape:{kind:'struct',denyUnknown:true,fields:{

}}},
{name:"registered",shape:{kind:'struct',denyUnknown:true,fields:{

}}},
{name:"materialized",shape:{kind:'struct',denyUnknown:true,fields:{
  "source": {shape: {kind: 'ref', resolve: () => ContextTextSerde.shape}},
  "usedBytes": {shape: {kind: 'usize'}}
}}},
{name:"rejected",shape:{kind:'struct',denyUnknown:true,fields:{
  "reason": {shape: {kind: 'ref', resolve: () => WritingContextErrorSerde.shape}}
}}}
]});


/** Original thiserror Display messages, without platform ownership. */
export function writingContextErrorMessage(value:WritingContextError):string{
 if(value==="invalidInput")return "invalid writing context selection";
 if(value==="conflict")return "writing context changed; refresh its snapshot";
 if(value==="unavailable")return "writing context source unavailable";
 if(value==="budget")return "writing context exceeds its budget";
 throw new Error('invalid WritingContextError');
}
