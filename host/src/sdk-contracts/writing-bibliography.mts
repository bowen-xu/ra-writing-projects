import type {JsonOption} from '@research-assistant/workbench-backend-sdk/binary-serde';
/** Migrated from packages/workbench-native-sdk/src/writing_bibliography.rs at 864a8e559bad8324e60bd030f61c1c7e3c06fc43. */
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {SerdeResult, Serde, Shape} from '@research-assistant/workbench-backend-sdk/serde';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {type CitationBinding, CitationBindingSerde} from './writing-project.mts';
import {type BibliographyError as EntryError, BibliographyErrorSerde as EntryErrorSerde} from './writing-bibliography.mts';
import {type ManuscriptFile, ManuscriptFileSerde} from './writing-project.mts';
import {type BibliographyStatus, BibliographyStatusSerde} from './writing-project.mts';

export type BibliographyError =
  {readonly "kind": "invalidPath"}
  | {readonly "kind": "invalidBibtexEntry"}
  | {readonly "kind": "bibliographyImport"; readonly "cause": string};

export const BibliographyErrorSerde: Serde<BibliographyError> = defineSerde<BibliographyError>({kind:'enum',tag:"kind",content:"cause",variants:[
{name:"invalidPath",shape:{kind:'unit'},unit:true},
{name:"invalidBibtexEntry",shape:{kind:'unit'},unit:true},
{name:"bibliographyImport",shape:{kind: 'string'}}
]});

export interface CitationCandidate {
  readonly "literatureItemId": string;
  readonly "title": string;
  readonly "firstAuthor": string;
  readonly "issuedYear": (number | null);
  readonly "containerTitle": string;
  readonly "importedKey": string;
  readonly "citationKey": (string | null);
  readonly "hasPdf": boolean;
  readonly "hasEvidence": boolean;
  readonly "warnings": readonly (string)[];
}

export const CitationCandidateSerde: Serde<CitationCandidate> = defineSerde<CitationCandidate>({kind:'struct',denyUnknown:true,fields:{
  "literatureItemId": {shape: {kind: 'string'}},
  "title": {shape: {kind: 'string'}},
  "firstAuthor": {shape: {kind: 'string'}},
  "issuedYear": {shape: {kind: 'option', item: {kind: 'i32'}}},
  "containerTitle": {shape: {kind: 'string'}},
  "importedKey": {shape: {kind: 'string'}},
  "citationKey": {shape: {kind: 'option', item: {kind: 'string'}}},
  "hasPdf": {shape: {kind: 'bool'}},
  "hasEvidence": {shape: {kind: 'bool'}},
  "warnings": {shape: {kind: 'array', item: {kind: 'string'}}}
}});

export interface BibliographyEntryInput {
  readonly "literatureItemId": string;
  readonly "requestedKey": (string | null);
  readonly "bibtexEntry": string;
}

export const BibliographyEntryInputSerde: Serde<BibliographyEntryInput> = defineSerde<BibliographyEntryInput>({kind:'struct',denyUnknown:false,fields:{
  "literatureItemId": {shape: {kind: 'string'}},
  "requestedKey": {shape: {kind: 'option', item: {kind: 'string'}}},
  "bibtexEntry": {shape: {kind: 'string'}}
}});

export interface ProjectBibliographyEntry {
  readonly "id": string;
  readonly "manuscriptId": string;
  readonly "citationKey": string;
  readonly "baseKey": (string | null);
  readonly "originalKey": string;
  readonly "originalBibtex": string;
  readonly "bibtexEntry": string;
  readonly "imported": JsonValue;
  readonly "current": JsonValue;
  readonly "libraryItemId": (string | null);
  readonly "libraryItem": JsonOption;
  readonly "paths": readonly (string)[];
}

export const ProjectBibliographyEntrySerde: Serde<ProjectBibliographyEntry> = defineSerde<ProjectBibliographyEntry>({kind:'struct',denyUnknown:true,fields:{
  "id": {shape: {kind: 'string'}},
  "manuscriptId": {shape: {kind: 'string'}},
  "citationKey": {shape: {kind: 'string'}},
  "baseKey": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "originalKey": {shape: {kind: 'string'}},
  "originalBibtex": {shape: {kind: 'string'}},
  "bibtexEntry": {shape: {kind: 'string'}},
  "imported": {shape: {kind: 'json'}},
  "current": {shape: {kind: 'json'}},
  "libraryItemId": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "libraryItem": {shape: {kind:'jsonOption',binaryTagged:false}, required: true},
  "paths": {shape: {kind: 'array', item: {kind: 'string'}}}
}});

export interface ImportedRecord {
  readonly "id": string;
  readonly "citationKey": string;
  readonly "originalKey": string;
  readonly "originalBibtex": string;
  readonly "bibtexEntry": string;
  readonly "importedJson": string;
  readonly "libraryItemId": (string | null);
}

export const ImportedRecordSerde: Serde<ImportedRecord> = defineSerde<ImportedRecord>({kind:'struct',denyUnknown:true,fields:{
  "id": {shape: {kind: 'string'}},
  "citationKey": {shape: {kind: 'string'}},
  "originalKey": {shape: {kind: 'string'}},
  "originalBibtex": {shape: {kind: 'string'}},
  "bibtexEntry": {shape: {kind: 'string'}},
  "importedJson": {shape: {kind: 'string'}},
  "libraryItemId": {shape: {kind: 'option', item: {kind: 'string'}}, required: true}
}});

export interface PreparedImported {
  readonly "manuscriptId": string;
  readonly "record": ImportedRecord;
  readonly "current": JsonOption;
}

export const PreparedImportedSerde: Serde<PreparedImported> = defineSerde<PreparedImported>({kind:'struct',denyUnknown:true,fields:{
  "manuscriptId": {shape: {kind: 'string'}},
  "record": {shape: {kind: 'ref', resolve: () => ImportedRecordSerde.shape}},
  "current": {shape: {kind:'jsonOption',binaryTagged:false}, required: true}
}});

export interface PreparedAutomatic {
  readonly "manuscriptId": string;
  readonly "referenceId": string;
  readonly "binding": CitationBinding;
  readonly "metadata": JsonValue;
  readonly "readLibrary": boolean;
}

export const PreparedAutomaticSerde: Serde<PreparedAutomatic> = defineSerde<PreparedAutomatic>({kind:'struct',denyUnknown:true,fields:{
  "manuscriptId": {shape: {kind: 'string'}},
  "referenceId": {shape: {kind: 'string'}},
  "binding": {shape: {kind: 'ref', resolve: () => CitationBindingSerde.shape}},
  "metadata": {shape: {kind: 'json'}},
  "readLibrary": {shape: {kind: 'bool'}}
}});

export type EntryInput =
  {readonly "kind": "prepareImported"; readonly "manuscriptId": string; readonly "rows": readonly (ImportedRecord)[]; readonly "support": string}
  | {readonly "kind": "finishImported"; readonly "entry": PreparedImported; readonly "imported": JsonValue; readonly "paths": readonly (string)[]; readonly "baseKey": (string | null); readonly "libraryItem": JsonOption}
  | {readonly "kind": "prepareAutomatic"; readonly "manuscriptId": string; readonly "binding": CitationBinding; readonly "occupiedKeys": readonly (string)[]}
  | {readonly "kind": "finishAutomatic"; readonly "entry": PreparedAutomatic; readonly "baseKey": (string | null); readonly "libraryItem": JsonOption};

export const EntryInputSerde: Serde<EntryInput> = defineSerde<EntryInput>({kind:'enum',tag:"kind",variants:[
{name:"prepareImported",shape:{kind:'struct',denyUnknown:true,fields:{
  "manuscriptId": {shape: {kind: 'string'}},
  "rows": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => ImportedRecordSerde.shape}}},
  "support": {shape: {kind: 'string'}}
}}},
{name:"finishImported",shape:{kind:'struct',denyUnknown:true,fields:{
  "entry": {shape: {kind: 'ref', resolve: () => PreparedImportedSerde.shape}},
  "imported": {shape: {kind: 'json'}},
  "paths": {shape: {kind: 'array', item: {kind: 'string'}}},
  "baseKey": {shape: {kind: 'option', item: {kind: 'string'}}, required: true},
  "libraryItem": {shape: {kind:'jsonOption',binaryTagged:false}, required: true}
}}},
{name:"prepareAutomatic",shape:{kind:'struct',denyUnknown:true,fields:{
  "manuscriptId": {shape: {kind: 'string'}},
  "binding": {shape: {kind: 'ref', resolve: () => CitationBindingSerde.shape}},
  "occupiedKeys": {shape: {kind: 'array', item: {kind: 'string'}}}
}}},
{name:"finishAutomatic",shape:{kind:'struct',denyUnknown:true,fields:{
  "entry": {shape: {kind: 'ref', resolve: () => PreparedAutomaticSerde.shape}},
  "baseKey": {shape: {kind: 'option', item: {kind: 'string'}}, required: true},
  "libraryItem": {shape: {kind:'jsonOption',binaryTagged:false}, required: true}
}}}
]});

export type EntryDecision =
  {readonly "kind": "importedPrepared"; readonly "entries": readonly (PreparedImported)[]}
  | {readonly "kind": "automaticPrepared"; readonly "entry": (PreparedAutomatic | null)}
  | {readonly "kind": "entry"; readonly "entry": ProjectBibliographyEntry}
  | {readonly "kind": "rejected"; readonly "reason": EntryError};

export const EntryDecisionSerde: Serde<EntryDecision> = defineSerde<EntryDecision>({kind:'enum',tag:"kind",variants:[
{name:"importedPrepared",shape:{kind:'struct',denyUnknown:true,fields:{
  "entries": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => PreparedImportedSerde.shape}}}
}}},
{name:"automaticPrepared",shape:{kind:'struct',denyUnknown:true,fields:{
  "entry": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => PreparedAutomaticSerde.shape}}, required: true}
}}},
{name:"entry",shape:{kind:'struct',denyUnknown:true,fields:{
  "entry": {shape: {kind: 'ref', resolve: () => ProjectBibliographyEntrySerde.shape}, required: true}
}}},
{name:"rejected",shape:{kind:'struct',denyUnknown:true,fields:{
  "reason": {shape: {kind: 'ref', resolve: () => EntryErrorSerde.shape}}
}}}
]});

export interface AutomaticProjection {
  readonly "importedKeys": readonly (string)[];
  readonly "retainedKeys": readonly (string)[];
  readonly "bindings": readonly (CitationBinding)[];
}

export const AutomaticProjectionSerde: Serde<AutomaticProjection> = defineSerde<AutomaticProjection>({kind:'struct',denyUnknown:true,fields:{
  "importedKeys": {shape: {kind: 'array', item: {kind: 'string'}}},
  "retainedKeys": {shape: {kind: 'array', item: {kind: 'string'}}},
  "bindings": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => CitationBindingSerde.shape}}}
}});

export interface SupplementalEntry {
  readonly "bibtexEntry": string;
  readonly "memberPaths": readonly (string)[];
}

export const SupplementalEntrySerde: Serde<SupplementalEntry> = defineSerde<SupplementalEntry>({kind:'struct',denyUnknown:true,fields:{
  "bibtexEntry": {shape: {kind: 'string'}},
  "memberPaths": {shape: {kind: 'array', item: {kind: 'string'}}}
}});

export interface SupplementalProjection {
  readonly "entries": readonly (string)[];
  readonly "supportPaths": readonly (string)[];
}

export const SupplementalProjectionSerde: Serde<SupplementalProjection> = defineSerde<SupplementalProjection>({kind:'struct',denyUnknown:true,fields:{
  "entries": {shape: {kind: 'array', item: {kind: 'string'}}},
  "supportPaths": {shape: {kind: 'array', item: {kind: 'string'}}}
}});

export interface PublicationFile {
  readonly "path": string;
  readonly "target": string;
  readonly "support": string;
  readonly "entries": readonly (string)[];
  readonly "supplementalEntries": readonly (string)[];
  readonly "supplementalSupport": string;
  readonly "automatic": (AutomaticProjection | null);
}

export const PublicationFileSerde: Serde<PublicationFile> = defineSerde<PublicationFile>({kind:'struct',denyUnknown:true,fields:{
  "path": {shape: {kind: 'string'}},
  "target": {shape: {kind: 'string'}},
  "support": {shape: {kind: 'string'}},
  "entries": {shape: {kind: 'array', item: {kind: 'string'}}},
  "supplementalEntries": {shape: {kind: 'array', item: {kind: 'string'}}},
  "supplementalSupport": {shape: {kind: 'string'}},
  "automatic": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => AutomaticProjectionSerde.shape}}, required: true}
}});

export interface PublicationContent {
  readonly "content": string;
  readonly "sha256": string;
}

export const PublicationContentSerde: Serde<PublicationContent> = defineSerde<PublicationContent>({kind:'struct',denyUnknown:true,fields:{
  "content": {shape: {kind: 'string'}},
  "sha256": {shape: {kind: 'string'}}
}});

export interface SourceStat {
  readonly "path": string;
  readonly "dev": bigint;
  readonly "ino": bigint;
  readonly "len": bigint;
  readonly "mtime": bigint;
  readonly "mtimeNsec": bigint;
  readonly "ctime": bigint;
  readonly "ctimeNsec": bigint;
}

export const SourceStatSerde: Serde<SourceStat> = defineSerde<SourceStat>({kind:'struct',denyUnknown:true,fields:{
  "path": {shape: {kind: 'string'}},
  "dev": {shape: {kind: 'u64'}},
  "ino": {shape: {kind: 'u64'}},
  "len": {shape: {kind: 'u64'}},
  "mtime": {shape: {kind: 'i64'}},
  "mtimeNsec": {shape: {kind: 'i64'}},
  "ctime": {shape: {kind: 'i64'}},
  "ctimeNsec": {shape: {kind: 'i64'}}
}});

export type SourceStats =
  {readonly "kind": "unqueried"}
  | {readonly "kind": "missing"}
  | {readonly "kind": "ready"; readonly "values": readonly (SourceStat)[]};

export const SourceStatsSerde: Serde<SourceStats> = defineSerde<SourceStats>({kind:'enum',tag:"kind",variants:[
{name:"unqueried",shape:{kind:'unit'},unit:true},
{name:"missing",shape:{kind:'unit'},unit:true},
{name:"ready",shape:{kind:'struct',denyUnknown:true,fields:{
  "values": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => SourceStatSerde.shape}}}
}}}
]});

export interface PublicationProof {
  readonly "root": string;
  readonly "files": readonly (ManuscriptFile)[];
  readonly "rows": readonly [readonly (readonly ((string | null))[])[], readonly (readonly ((string | null))[])[], readonly (readonly ((string | null))[])[], readonly (readonly ((string | null))[])[]];
  readonly "stats": SourceStats;
}

export const PublicationProofSerde: Serde<PublicationProof> = defineSerde<PublicationProof>({kind:'struct',denyUnknown:true,fields:{
  "root": {shape: {kind: 'string'}},
  "files": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => ManuscriptFileSerde.shape}}},
  "rows": {shape: {kind: 'tuple', items: [{kind: 'array', item: {kind: 'array', item: {kind: 'option', item: {kind: 'string'}}}}, {kind: 'array', item: {kind: 'array', item: {kind: 'option', item: {kind: 'string'}}}}, {kind: 'array', item: {kind: 'array', item: {kind: 'option', item: {kind: 'string'}}}}, {kind: 'array', item: {kind: 'array', item: {kind: 'option', item: {kind: 'string'}}}}]}},
  "stats": {shape: {kind: 'ref', resolve: () => SourceStatsSerde.shape}}
}});

export type RegenerationPlan =
  {readonly "kind": "unchanged"}
  | {readonly "kind": "conflict"; readonly "expected": (string | null)}
  | {readonly "kind": "register"};

export const RegenerationPlanSerde: Serde<RegenerationPlan> = defineSerde<RegenerationPlan>({kind:'enum',tag:"kind",variants:[
{name:"unchanged",shape:{kind:'unit'},unit:true},
{name:"conflict",shape:{kind:'struct',denyUnknown:true,fields:{
  "expected": {shape: {kind: 'option', item: {kind: 'string'}}, required: true}
}}},
{name:"register",shape:{kind:'unit'},unit:true}
]});

export type LegacyRecoveryPlan =
  {readonly "kind": "needIsFile"; readonly "path": string}
  | {readonly "kind": "needReferenceRead"; readonly "path": string}
  | {readonly "kind": "needExists"; readonly "path": string}
  | {readonly "kind": "ready"; readonly "force": boolean; readonly "userPath": (string | null)};

export const LegacyRecoveryPlanSerde: Serde<LegacyRecoveryPlan> = defineSerde<LegacyRecoveryPlan>({kind:'enum',tag:"kind",variants:[
{name:"needIsFile",shape:{kind:'struct',denyUnknown:true,fields:{
  "path": {shape: {kind: 'string'}}
}}},
{name:"needReferenceRead",shape:{kind:'struct',denyUnknown:true,fields:{
  "path": {shape: {kind: 'string'}}
}}},
{name:"needExists",shape:{kind:'struct',denyUnknown:true,fields:{
  "path": {shape: {kind: 'string'}}
}}},
{name:"ready",shape:{kind:'struct',denyUnknown:true,fields:{
  "force": {shape: {kind: 'bool'}},
  "userPath": {shape: {kind: 'option', item: {kind: 'string'}}, required: true}
}}}
]});

export type FileComparison =
  {readonly "kind": "current"}
  | {readonly "kind": "conflict"}
  | {readonly "kind": "write"; readonly "expected": (string | null)};

export const FileComparisonSerde: Serde<FileComparison> = defineSerde<FileComparison>({kind:'enum',tag:"kind",variants:[
{name:"current",shape:{kind:'unit'},unit:true},
{name:"conflict",shape:{kind:'unit'},unit:true},
{name:"write",shape:{kind:'struct',denyUnknown:true,fields:{
  "expected": {shape: {kind: 'option', item: {kind: 'string'}}, required: true}
}}}
]});

export type PublicationInput =
  {readonly "kind": "regeneration"; readonly "target": string; readonly "previous": BibliographyStatus; readonly "bindingsEmpty": boolean; readonly "supplementalEmpty": boolean; readonly "original": (readonly [string, string] | null); readonly "force": boolean}
  | {readonly "kind": "legacyRecovery"; readonly "registered": boolean; readonly "referenceIsFile": (boolean | null); readonly "referenceRead": boolean; readonly "probes": readonly (readonly [string, boolean])[]}
  | {readonly "kind": "proof"; readonly "input": PublicationProof}
  | {readonly "kind": "verify"; readonly "expected": string; readonly "actualSha256": (string | null)}
  | {readonly "kind": "supplemental"; readonly "declared": readonly (string)[]; readonly "registered": readonly (string)[]; readonly "entries": readonly (SupplementalEntry)[]}
  | {readonly "kind": "sourcePaths"; readonly "files": readonly (ManuscriptFile)[]; readonly "rootPath": string}
  | {readonly "kind": "declarations"; readonly "source": string; readonly "declared": readonly (string)[]}
  | {readonly "kind": "target"; readonly "declared": readonly (string)[]; readonly "registered": readonly (string)[]}
  | {readonly "kind": "retention"; readonly "sources": (readonly (string)[] | null); readonly "automatic": readonly (readonly [string, string])[]; readonly "imported": readonly (readonly [string, string])[]; readonly "preserveImported": boolean}
  | {readonly "kind": "content"; readonly "file": PublicationFile}
  | {readonly "kind": "compare"; readonly "previous": string; readonly "targetSha256": string; readonly "actualSha256": (string | null)};

export const PublicationInputSerde: Serde<PublicationInput> = defineSerde<PublicationInput>({kind:'enum',tag:"kind",variants:[
{name:"regeneration",shape:{kind:'struct',denyUnknown:true,fields:{
  "target": {shape: {kind: 'string'}},
  "previous": {shape: {kind: 'ref', resolve: () => BibliographyStatusSerde.shape}},
  "bindingsEmpty": {shape: {kind: 'bool'}},
  "supplementalEmpty": {shape: {kind: 'bool'}},
  "original": {shape: {kind: 'option', item: {kind: 'tuple', items: [{kind: 'string'}, {kind: 'string'}]}}, required: true},
  "force": {shape: {kind: 'bool'}}
}}},
{name:"legacyRecovery",shape:{kind:'struct',denyUnknown:true,fields:{
  "registered": {shape: {kind: 'bool'}},
  "referenceIsFile": {shape: {kind: 'option', item: {kind: 'bool'}}, required: true},
  "referenceRead": {shape: {kind: 'bool'}},
  "probes": {shape: {kind: 'array', item: {kind: 'tuple', items: [{kind: 'string'}, {kind: 'bool'}]}}}
}}},
{name:"proof",shape:{kind:'struct',denyUnknown:true,fields:{
  "input": {shape: {kind: 'ref', resolve: () => PublicationProofSerde.shape}}
}}},
{name:"verify",shape:{kind:'struct',denyUnknown:true,fields:{
  "expected": {shape: {kind: 'string'}},
  "actualSha256": {shape: {kind: 'option', item: {kind: 'string'}}, required: true}
}}},
{name:"supplemental",shape:{kind:'struct',denyUnknown:true,fields:{
  "declared": {shape: {kind: 'array', item: {kind: 'string'}}},
  "registered": {shape: {kind: 'array', item: {kind: 'string'}}},
  "entries": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => SupplementalEntrySerde.shape}}}
}}},
{name:"sourcePaths",shape:{kind:'struct',denyUnknown:true,fields:{
  "files": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => ManuscriptFileSerde.shape}}},
  "rootPath": {shape: {kind: 'string'}}
}}},
{name:"declarations",shape:{kind:'struct',denyUnknown:true,fields:{
  "source": {shape: {kind: 'string'}},
  "declared": {shape: {kind: 'array', item: {kind: 'string'}}}
}}},
{name:"target",shape:{kind:'struct',denyUnknown:true,fields:{
  "declared": {shape: {kind: 'array', item: {kind: 'string'}}},
  "registered": {shape: {kind: 'array', item: {kind: 'string'}}}
}}},
{name:"retention",shape:{kind:'struct',denyUnknown:true,fields:{
  "sources": {shape: {kind: 'option', item: {kind: 'array', item: {kind: 'string'}}}, required: true},
  "automatic": {shape: {kind: 'array', item: {kind: 'tuple', items: [{kind: 'string'}, {kind: 'string'}]}}},
  "imported": {shape: {kind: 'array', item: {kind: 'tuple', items: [{kind: 'string'}, {kind: 'string'}]}}},
  "preserveImported": {shape: {kind: 'bool'}}
}}},
{name:"content",shape:{kind:'struct',denyUnknown:true,fields:{
  "file": {shape: {kind: 'ref', resolve: () => PublicationFileSerde.shape}}
}}},
{name:"compare",shape:{kind:'struct',denyUnknown:true,fields:{
  "previous": {shape: {kind: 'string'}},
  "targetSha256": {shape: {kind: 'string'}},
  "actualSha256": {shape: {kind: 'option', item: {kind: 'string'}}, required: true}
}}}
]});

export type PublicationDecision =
  {readonly "kind": "regeneration"; readonly "plan": RegenerationPlan}
  | {readonly "kind": "legacyRecovery"; readonly "plan": LegacyRecoveryPlan}
  | {readonly "kind": "needStats"; readonly "paths": readonly (string)[]}
  | {readonly "kind": "proof"; readonly "fingerprint": (readonly [number, number, number, number, number, number, number, number, number, number, number, number, number, number, number, number, number, number, number, number, number, number, number, number, number, number, number, number, number, number, number, number] | null)}
  | {readonly "kind": "verified"; readonly "matches": boolean}
  | {readonly "kind": "supplemental"; readonly "projection": SupplementalProjection}
  | {readonly "kind": "sourcePaths"; readonly "paths": readonly (string)[]}
  | {readonly "kind": "declarations"; readonly "declared": readonly (string)[]}
  | {readonly "kind": "target"; readonly "declared": readonly (string)[]; readonly "target": string}
  | {readonly "kind": "needSources"}
  | {readonly "kind": "retained"; readonly "keys": readonly (string)[]}
  | {readonly "kind": "needAutomatic"}
  | {readonly "kind": "content"; readonly "content": PublicationContent}
  | {readonly "kind": "compared"; readonly "result": FileComparison}
  | {readonly "kind": "rejected"; readonly "reason": BibliographyError};

export const PublicationDecisionSerde: Serde<PublicationDecision> = defineSerde<PublicationDecision>({kind:'enum',tag:"kind",variants:[
{name:"regeneration",shape:{kind:'struct',denyUnknown:true,fields:{
  "plan": {shape: {kind: 'ref', resolve: () => RegenerationPlanSerde.shape}}
}}},
{name:"legacyRecovery",shape:{kind:'struct',denyUnknown:true,fields:{
  "plan": {shape: {kind: 'ref', resolve: () => LegacyRecoveryPlanSerde.shape}}
}}},
{name:"needStats",shape:{kind:'struct',denyUnknown:true,fields:{
  "paths": {shape: {kind: 'array', item: {kind: 'string'}}}
}}},
{name:"proof",shape:{kind:'struct',denyUnknown:true,fields:{
  "fingerprint": {shape: {kind: 'option', item: {kind: 'tuple', items: [{kind: 'u8'}, {kind: 'u8'}, {kind: 'u8'}, {kind: 'u8'}, {kind: 'u8'}, {kind: 'u8'}, {kind: 'u8'}, {kind: 'u8'}, {kind: 'u8'}, {kind: 'u8'}, {kind: 'u8'}, {kind: 'u8'}, {kind: 'u8'}, {kind: 'u8'}, {kind: 'u8'}, {kind: 'u8'}, {kind: 'u8'}, {kind: 'u8'}, {kind: 'u8'}, {kind: 'u8'}, {kind: 'u8'}, {kind: 'u8'}, {kind: 'u8'}, {kind: 'u8'}, {kind: 'u8'}, {kind: 'u8'}, {kind: 'u8'}, {kind: 'u8'}, {kind: 'u8'}, {kind: 'u8'}, {kind: 'u8'}, {kind: 'u8'}]}}, required: true}
}}},
{name:"verified",shape:{kind:'struct',denyUnknown:true,fields:{
  "matches": {shape: {kind: 'bool'}}
}}},
{name:"supplemental",shape:{kind:'struct',denyUnknown:true,fields:{
  "projection": {shape: {kind: 'ref', resolve: () => SupplementalProjectionSerde.shape}}
}}},
{name:"sourcePaths",shape:{kind:'struct',denyUnknown:true,fields:{
  "paths": {shape: {kind: 'array', item: {kind: 'string'}}}
}}},
{name:"declarations",shape:{kind:'struct',denyUnknown:true,fields:{
  "declared": {shape: {kind: 'array', item: {kind: 'string'}}}
}}},
{name:"target",shape:{kind:'struct',denyUnknown:true,fields:{
  "declared": {shape: {kind: 'array', item: {kind: 'string'}}},
  "target": {shape: {kind: 'string'}}
}}},
{name:"needSources",shape:{kind:'unit'},unit:true},
{name:"retained",shape:{kind:'struct',denyUnknown:true,fields:{
  "keys": {shape: {kind: 'array', item: {kind: 'string'}}}
}}},
{name:"needAutomatic",shape:{kind:'unit'},unit:true},
{name:"content",shape:{kind:'struct',denyUnknown:true,fields:{
  "content": {shape: {kind: 'ref', resolve: () => PublicationContentSerde.shape}}
}}},
{name:"compared",shape:{kind:'struct',denyUnknown:true,fields:{
  "result": {shape: {kind: 'ref', resolve: () => FileComparisonSerde.shape}}
}}},
{name:"rejected",shape:{kind:'struct',denyUnknown:true,fields:{
  "reason": {shape: {kind: 'ref', resolve: () => BibliographyErrorSerde.shape}}
}}}
]});

export * as adoption from "@research-assistant/workbench-backend-sdk/writing-bibliography/adoption";
export * as mutation from "@research-assistant/workbench-backend-sdk/writing-bibliography/mutation";
export * as rekey from "@research-assistant/workbench-backend-sdk/writing-bibliography/rekey";
export type {BibliographyError as EntryError} from './writing-bibliography.mts';
export {BibliographyErrorSerde as EntryErrorSerde} from './writing-bibliography.mts';

/** Original thiserror Display messages, without platform ownership. */
export function bibliographyErrorMessage(value:BibliographyError):string{
 if(value["kind"]==="invalidPath")return "稿件路径无效";
 if(value["kind"]==="invalidBibtexEntry")return "Citation.js 必须提供单个有效 BibTeX entry";
 if(value["kind"]==="bibliographyImport")return "BibTeX 导入未完成："+String(value["cause"])+"";
 throw new Error('invalid BibliographyError');
}
