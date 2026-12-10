/** Migrated from packages/workbench-native-sdk/src/writing_project.rs at 864a8e559bad8324e60bd030f61c1c7e3c06fc43. */
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {SerdeResult, Serde, Shape} from '@research-assistant/workbench-backend-sdk/serde';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';

export const STANDALONE_PROJECT_ID = "__standalone_writing__";

export interface ManuscriptDraft {
  readonly "projectId": (string | null);
  readonly "title": string;
  readonly "rootPath": (string | null);
}

export const ManuscriptDraftSerde: Serde<ManuscriptDraft> = defineSerde<ManuscriptDraft>({kind:'struct',denyUnknown:false,fields:{
  "projectId": {shape: {kind: 'option', item: {kind: 'string'}}},
  "title": {shape: {kind: 'string'}},
  "rootPath": {shape: {kind: 'option', item: {kind: 'string'}}}
}});

export interface Manuscript {
  readonly "id": string;
  readonly "projectId": string;
  readonly "title": string;
  readonly "rootPath": string;
  readonly "status": string;
  readonly "createdAt": string;
  readonly "updatedAt": string;
}

export const ManuscriptSerde: Serde<Manuscript> = defineSerde<Manuscript>({kind:'struct',denyUnknown:false,fields:{
  "id": {shape: {kind: 'string'}},
  "projectId": {shape: {kind: 'string'}},
  "title": {shape: {kind: 'string'}},
  "rootPath": {shape: {kind: 'string'}},
  "status": {shape: {kind: 'string'}},
  "createdAt": {shape: {kind: 'string'}},
  "updatedAt": {shape: {kind: 'string'}}
}});

export interface ManuscriptFile {
  readonly "manuscriptId": string;
  readonly "relativePath": string;
  readonly "kind": string;
  readonly "sizeBytes": bigint;
  readonly "sha256": string;
  readonly "modifiedAt": string;
}

export const ManuscriptFileSerde: Serde<ManuscriptFile> = defineSerde<ManuscriptFile>({kind:'struct',denyUnknown:false,fields:{
  "manuscriptId": {shape: {kind: 'string'}},
  "relativePath": {shape: {kind: 'string'}},
  "kind": {shape: {kind: 'string'}},
  "sizeBytes": {shape: {kind: 'i64'}},
  "sha256": {shape: {kind: 'string'}},
  "modifiedAt": {shape: {kind: 'string'}}
}});

export interface ManuscriptFileContent {
  readonly "relativePath": string;
  readonly "content": string;
  readonly "sha256": string;
}

export const ManuscriptFileContentSerde: Serde<ManuscriptFileContent> = defineSerde<ManuscriptFileContent>({kind:'struct',denyUnknown:false,fields:{
  "relativePath": {shape: {kind: 'string'}},
  "content": {shape: {kind: 'string'}},
  "sha256": {shape: {kind: 'string'}}
}});

export interface HostResourceFile {
  readonly "relativePath": string;
  readonly "kind": string;
  readonly "sha256": string;
}

export const HostResourceFileSerde: Serde<HostResourceFile> = defineSerde<HostResourceFile>({kind:'struct',denyUnknown:true,fields:{
  "relativePath": {shape: {kind: 'string'}},
  "kind": {shape: {kind: 'string'}},
  "sha256": {shape: {kind: 'string'}}
}});

export interface CitationBinding {
  readonly "manuscriptId": string;
  readonly "literatureItemId": string;
  readonly "citationKey": string;
  readonly "bibtexEntry": string;
  readonly "state": string;
  readonly "pinnedAt": string;
  readonly "updatedAt": string;
}

export const CitationBindingSerde: Serde<CitationBinding> = defineSerde<CitationBinding>({kind:'struct',denyUnknown:false,fields:{
  "manuscriptId": {shape: {kind: 'string'}},
  "literatureItemId": {shape: {kind: 'string'}},
  "citationKey": {shape: {kind: 'string'}},
  "bibtexEntry": {shape: {kind: 'string'}},
  "state": {shape: {kind: 'string'}},
  "pinnedAt": {shape: {kind: 'string'}},
  "updatedAt": {shape: {kind: 'string'}}
}});

export interface BibliographyStatus {
  readonly "relativePath": string;
  readonly "contentHash": (string | null);
  readonly "generatedAt": (string | null);
  readonly "status": string;
  readonly "warnings": readonly (string)[];
}

export const BibliographyStatusSerde: Serde<BibliographyStatus> = defineSerde<BibliographyStatus>({kind:'struct',denyUnknown:false,fields:{
  "relativePath": {shape: {kind: 'string'}},
  "contentHash": {shape: {kind: 'option', item: {kind: 'string'}}},
  "generatedAt": {shape: {kind: 'option', item: {kind: 'string'}}},
  "status": {shape: {kind: 'string'}},
  "warnings": {shape: {kind: 'array', item: {kind: 'string'}}}
}});

export type CitationMetadataKind =
  "bindings"
  | "bibliographyStatus";

export const CitationMetadataKindSerde: Serde<CitationMetadataKind> = defineSerde<CitationMetadataKind>({kind:'enum',variants:[
{name:"bindings",shape:{kind:'unit'},unit:true},
{name:"bibliographyStatus",shape:{kind:'unit'},unit:true}
]});

export interface ManuscriptDirectory {
  readonly "relativePath": string;
}

export const ManuscriptDirectorySerde: Serde<ManuscriptDirectory> = defineSerde<ManuscriptDirectory>({kind:'struct',denyUnknown:false,fields:{
  "relativePath": {shape: {kind: 'string'}}
}});

export interface SaveFileRequest {
  readonly "manuscriptId": string;
  readonly "relativePath": string;
  readonly "content": string;
  readonly "expectedSha256": (string | null);
}

export const SaveFileRequestSerde: Serde<SaveFileRequest> = defineSerde<SaveFileRequest>({kind:'struct',denyUnknown:false,fields:{
  "manuscriptId": {shape: {kind: 'string'}},
  "relativePath": {shape: {kind: 'string'}},
  "content": {shape: {kind: 'string'}},
  "expectedSha256": {shape: {kind: 'option', item: {kind: 'string'}}}
}});

export interface WritingSessionDraft {
  readonly "manuscriptId": string;
  readonly "openPaths": readonly (string)[];
  readonly "activePath": (string | null);
  readonly "cursorState": JsonValue;
  readonly "layoutState": JsonValue;
}

export const WritingSessionDraftSerde: Serde<WritingSessionDraft> = defineSerde<WritingSessionDraft>({kind:'struct',denyUnknown:false,fields:{
  "manuscriptId": {shape: {kind: 'string'}},
  "openPaths": {shape: {kind: 'array', item: {kind: 'string'}}},
  "activePath": {shape: {kind: 'option', item: {kind: 'string'}}},
  "cursorState": {shape: {kind: 'json'}},
  "layoutState": {shape: {kind: 'json'}}
}});

export interface WritingSession {
  readonly "manuscriptId": string;
  readonly "openPaths": readonly (string)[];
  readonly "activePath": (string | null);
  readonly "cursorState": JsonValue;
  readonly "layoutState": JsonValue;
  readonly "updatedAt": string;
}

export const WritingSessionSerde: Serde<WritingSession> = defineSerde<WritingSession>({kind:'struct',denyUnknown:false,fields:{
  "manuscriptId": {shape: {kind: 'string'}},
  "openPaths": {shape: {kind: 'array', item: {kind: 'string'}}},
  "activePath": {shape: {kind: 'option', item: {kind: 'string'}}},
  "cursorState": {shape: {kind: 'json'}},
  "layoutState": {shape: {kind: 'json'}},
  "updatedAt": {shape: {kind: 'string'}}
}});

export interface RecoveryDraftInput {
  readonly "manuscriptId": string;
  readonly "relativePath": string;
  readonly "baseSha256": string;
  readonly "content": string;
}

export const RecoveryDraftInputSerde: Serde<RecoveryDraftInput> = defineSerde<RecoveryDraftInput>({kind:'struct',denyUnknown:false,fields:{
  "manuscriptId": {shape: {kind: 'string'}},
  "relativePath": {shape: {kind: 'string'}},
  "baseSha256": {shape: {kind: 'string'}},
  "content": {shape: {kind: 'string'}}
}});

export interface RecoveryDraft {
  readonly "manuscriptId": string;
  readonly "relativePath": string;
  readonly "baseSha256": string;
  readonly "content": string;
  readonly "updatedAt": string;
}

export const RecoveryDraftSerde: Serde<RecoveryDraft> = defineSerde<RecoveryDraft>({kind:'struct',denyUnknown:false,fields:{
  "manuscriptId": {shape: {kind: 'string'}},
  "relativePath": {shape: {kind: 'string'}},
  "baseSha256": {shape: {kind: 'string'}},
  "content": {shape: {kind: 'string'}},
  "updatedAt": {shape: {kind: 'string'}}
}});

export interface UpdateManuscriptRequest {
  readonly "manuscriptId": string;
  readonly "title": (string | null);
  readonly "rootPath": (string | null);
}

export const UpdateManuscriptRequestSerde: Serde<UpdateManuscriptRequest> = defineSerde<UpdateManuscriptRequest>({kind:'struct',denyUnknown:false,fields:{
  "manuscriptId": {shape: {kind: 'string'}},
  "title": {shape: {kind: 'option', item: {kind: 'string'}}},
  "rootPath": {shape: {kind: 'option', item: {kind: 'string'}}}
}});

export interface ManuscriptResourceImportResult {
  readonly "importedPaths": readonly (string)[];
  readonly "byteSize": bigint;
}

export const ManuscriptResourceImportResultSerde: Serde<ManuscriptResourceImportResult> = defineSerde<ManuscriptResourceImportResult>({kind:'struct',denyUnknown:false,fields:{
  "importedPaths": {shape: {kind: 'array', item: {kind: 'string'}}},
  "byteSize": {shape: {kind: 'u64'}}
}});

export interface ManuscriptTransferResult {
  readonly "manuscript": Manuscript;
  readonly "fileCount": bigint;
  readonly "rootCandidates": readonly (string)[];
}

export const ManuscriptTransferResultSerde: Serde<ManuscriptTransferResult> = defineSerde<ManuscriptTransferResult>({kind:'struct',denyUnknown:false,fields:{
  "manuscript": {shape: {kind: 'ref', resolve: () => ManuscriptSerde.shape}},
  "fileCount": {shape: {kind: 'usize'}},
  "rootCandidates": {shape: {kind: 'array', item: {kind: 'string'}}}
}});

export interface ManuscriptExportResult {
  readonly "destinationPath": string;
  readonly "fileCount": bigint;
  readonly "byteSize": bigint;
}

export const ManuscriptExportResultSerde: Serde<ManuscriptExportResult> = defineSerde<ManuscriptExportResult>({kind:'struct',denyUnknown:false,fields:{
  "destinationPath": {shape: {kind: 'string'}},
  "fileCount": {shape: {kind: 'usize'}},
  "byteSize": {shape: {kind: 'u64'}}
}});

export type {CitationKeyRecovery} from './writing-project/operations.mts';
export {CitationKeyRecoverySerde} from './writing-project/operations.mts';
export type {CitationKeyWrite} from './writing-project/operations.mts';
export {CitationKeyWriteSerde} from './writing-project/operations.mts';
export type {CreationPlan} from './writing-project/operations.mts';
export {CreationPlanSerde} from './writing-project/operations.mts';
export type {Decision} from './writing-project/operations.mts';
export {DecisionSerde} from './writing-project/operations.mts';
export type {InitialTemplate} from './writing-project/operations.mts';
export {InitialTemplateSerde} from './writing-project/operations.mts';
export type {Input} from './writing-project/operations.mts';
export {InputSerde} from './writing-project/operations.mts';
export type {Metadata} from './writing-project/operations.mts';
export {MetadataSerde} from './writing-project/operations.mts';
export type {MetadataDecision} from './writing-project/operations.mts';
export {MetadataDecisionSerde} from './writing-project/operations.mts';
export type {Operation} from './writing-project/operations.mts';
export {OperationSerde} from './writing-project/operations.mts';
export type {Output} from './writing-project/operations.mts';
export {OutputSerde} from './writing-project/operations.mts';
export type {ProjectScope} from './writing-project/operations.mts';
export {ProjectScopeSerde} from './writing-project/operations.mts';
export type {RecoveryRetention} from './writing-project/operations.mts';
export {RecoveryRetentionSerde} from './writing-project/operations.mts';
export type {Rejection} from './writing-project/operations.mts';
export {RejectionSerde} from './writing-project/operations.mts';

export {inputOperation, rejectionCode, rejectionMessage} from './writing-project/operations.mts';
