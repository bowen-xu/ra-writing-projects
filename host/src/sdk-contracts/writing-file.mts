/** Migrated from packages/workbench-native-sdk/src/writing_file.rs at 864a8e559bad8324e60bd030f61c1c7e3c06fc43. */
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {SerdeResult, Serde, Shape} from '@research-assistant/workbench-backend-sdk/serde';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {type NoteDocument, NoteDocumentSerde} from "@research-assistant/workbench-backend-sdk/note-document";
import {type SaveFileRequest, SaveFileRequestSerde} from './writing-project.mts';
import {type Rejection, RejectionSerde} from './writing-project.mts';
import {type MetadataDecision, MetadataDecisionSerde} from './writing-project/operations.mts';
import {type Manuscript, ManuscriptSerde} from './writing-project.mts';

export interface PreparedWritingNote {
  readonly "noteId": string;
  readonly "document": NoteDocument;
}

export const PreparedWritingNoteSerde: Serde<PreparedWritingNote> = defineSerde<PreparedWritingNote>({kind:'struct',denyUnknown:true,fields:{
  "noteId": {shape: {kind: 'string'}},
  "document": {shape: {kind: 'ref', resolve: () => NoteDocumentSerde.shape}}
}});

export type WritingNotePreparation =
  {readonly "kind": "ignored"}
  | {readonly "kind": "invalid"; readonly "cause": string}
  | {readonly "kind": "document"; readonly "note": PreparedWritingNote};

export const WritingNotePreparationSerde: Serde<WritingNotePreparation> = defineSerde<WritingNotePreparation>({kind:'enum',tag:"kind",variants:[
{name:"ignored",shape:{kind:'unit'},unit:true},
{name:"invalid",shape:{kind:'struct',denyUnknown:true,fields:{
  "cause": {shape: {kind: 'string'}}
}}},
{name:"document",shape:{kind:'struct',denyUnknown:true,fields:{
  "note": {shape: {kind: 'ref', resolve: () => PreparedWritingNoteSerde.shape}}
}}}
]});

export interface FileSavePreparation {
  readonly "request": SaveFileRequest;
  readonly "fileKind": string;
  readonly "note": WritingNotePreparation;
}

export const FileSavePreparationSerde: Serde<FileSavePreparation> = defineSerde<FileSavePreparation>({kind:'struct',denyUnknown:true,fields:{
  "request": {shape: {kind: 'ref', resolve: () => SaveFileRequestSerde.shape}},
  "fileKind": {shape: {kind: 'string'}},
  "note": {shape: {kind: 'ref', resolve: () => WritingNotePreparationSerde.shape}}
}});

export type WritingNoteCatalogProjection =
  {readonly "kind": "ignored"}
  | {readonly "kind": "invalid"; readonly "cause": string}
  | {readonly "kind": "ready"; readonly "noteId": string; readonly "text": string; readonly "foldedText": string};

export const WritingNoteCatalogProjectionSerde: Serde<WritingNoteCatalogProjection> = defineSerde<WritingNoteCatalogProjection>({kind:'enum',tag:"kind",variants:[
{name:"ignored",shape:{kind:'unit'},unit:true},
{name:"invalid",shape:{kind:'struct',denyUnknown:true,fields:{
  "cause": {shape: {kind: 'string'}}
}}},
{name:"ready",shape:{kind:'struct',denyUnknown:true,fields:{
  "noteId": {shape: {kind: 'string'}},
  "text": {shape: {kind: 'string'}},
  "foldedText": {shape: {kind: 'string'}}
}}}
]});

export interface FileSavePlan {
  readonly "preparation": FileSavePreparation;
  readonly "catalog": WritingNoteCatalogProjection;
  readonly "duplicateIdentityCause": string;
}

export const FileSavePlanSerde: Serde<FileSavePlan> = defineSerde<FileSavePlan>({kind:'struct',denyUnknown:true,fields:{
  "preparation": {shape: {kind: 'ref', resolve: () => FileSavePreparationSerde.shape}},
  "catalog": {shape: {kind: 'ref', resolve: () => WritingNoteCatalogProjectionSerde.shape}},
  "duplicateIdentityCause": {shape: {kind: 'string'}}
}});

export type FileChangeRequest =
  {readonly "kind": "rename"; readonly "manuscriptId": string; readonly "fromPath": string; readonly "toPath": string}
  | {readonly "kind": "delete"; readonly "manuscriptId": string; readonly "relativePath": string};

export const FileChangeRequestSerde: Serde<FileChangeRequest> = defineSerde<FileChangeRequest>({kind:'enum',tag:"kind",variants:[
{name:"rename",shape:{kind:'struct',denyUnknown:true,fields:{
  "manuscriptId": {shape: {kind: 'string'}},
  "fromPath": {shape: {kind: 'string'}},
  "toPath": {shape: {kind: 'string'}}
}}},
{name:"delete",shape:{kind:'struct',denyUnknown:true,fields:{
  "manuscriptId": {shape: {kind: 'string'}},
  "relativePath": {shape: {kind: 'string'}}
}}}
]});

export type FileChangeAction =
  {readonly "kind": "rename"; readonly "touchDestination": boolean; readonly "onUnindexed": Rejection; readonly "rootMetadata": (MetadataDecision | null)}
  | {readonly "kind": "delete"};

export const FileChangeActionSerde: Serde<FileChangeAction> = defineSerde<FileChangeAction>({kind:'enum',tag:"kind",variants:[
{name:"rename",shape:{kind:'struct',denyUnknown:true,fields:{
  "touchDestination": {shape: {kind: 'bool'}},
  "onUnindexed": {shape: {kind: 'ref', resolve: () => RejectionSerde.shape}},
  "rootMetadata": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => MetadataDecisionSerde.shape}}, required: true}
}}},
{name:"delete",shape:{kind:'unit'},unit:true}
]});

export interface FileChangePlan {
  readonly "request": FileChangeRequest;
  readonly "manuscript": Manuscript;
  readonly "action": FileChangeAction;
}

export const FileChangePlanSerde: Serde<FileChangePlan> = defineSerde<FileChangePlan>({kind:'struct',denyUnknown:true,fields:{
  "request": {shape: {kind: 'ref', resolve: () => FileChangeRequestSerde.shape}},
  "manuscript": {shape: {kind: 'ref', resolve: () => ManuscriptSerde.shape}},
  "action": {shape: {kind: 'ref', resolve: () => FileChangeActionSerde.shape}}
}});

export interface AgentFilePolicy {
  readonly "relativePath": string;
  readonly "fileKind": string;
  readonly "editable": boolean;
}

export const AgentFilePolicySerde: Serde<AgentFilePolicy> = defineSerde<AgentFilePolicy>({kind:'struct',denyUnknown:true,fields:{
  "relativePath": {shape: {kind: 'string'}},
  "fileKind": {shape: {kind: 'string'}},
  "editable": {shape: {kind: 'bool'}}
}});

export interface FileKindPolicyV1 {
  readonly "formatVersion": number;
  readonly "kinds": Readonly<Record<string, string>>;
  readonly "textKinds": readonly (string)[];
  readonly "fallbackKind": string;
}

export const FileKindPolicyV1Serde: Serde<FileKindPolicyV1> = defineSerde<FileKindPolicyV1>({kind:'struct',denyUnknown:true,fields:{
  "formatVersion": {shape: {kind: 'u32'}},
  "kinds": {shape: {kind: 'map', item: {kind: 'string'}}},
  "textKinds": {shape: {kind: 'array', item: {kind: 'string'}}},
  "fallbackKind": {shape: {kind: 'string'}}
}});


export function fileChangeRequestManuscriptId(value: FileChangeRequest): string { return value.manuscriptId; }
export function fileKindPolicyKind(policy: FileKindPolicyV1, relativePath: string): string {
  const parts = relativePath.split('/').filter(part => part !== '' && part !== '.');
  const name = parts.at(-1) ?? '';
  const dot = name.lastIndexOf('.');
  const extension = dot > 0 ? name.slice(dot + 1).replace(/[A-Z]/gu, value => value.toLowerCase()) : '';
  return policy.kinds[extension] ?? policy.fallbackKind;
}
export function fileKindPolicyIsTextPath(policy: FileKindPolicyV1, relativePath: string): boolean {
  return policy.textKinds.includes(fileKindPolicyKind(policy, relativePath));
}
