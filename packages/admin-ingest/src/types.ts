/** Values are raw peak areas; zero is a value, null is a missing measurement. */
export interface Sample { name: string; type: string }
export interface Analyte { name: string; values: (number | null)[] }
export interface ParsedSciex { samples: Sample[]; analytes: Analyte[] }

export const IS_KITS = ['Ultimate_SPLASH_ONE', 'SPLASH', 'SphingoSPLASH_ONE', 'Sigma', 'other'] as const;
export type InternalStandardKit = typeof IS_KITS[number];
export interface InternalStandard extends Analyte { kit: InternalStandardKit }
export interface ClassificationRules { dropList?: readonly string[] }
export interface IngestionCounts {
  samplesByType: Record<string, number>;
  lipidsKept: number;
  internalStandardsByKit: Record<InternalStandardKit, number>;
  /** Fraction in [0,1], measured on kept lipids × Unknown sample columns. */
  nullCellShare: number;
  lipidsNeverDetected: number;
  detectedLipidsPerSample: { min: number; median: number; max: number };
}
export interface ClassifiedSciex {
  samples: Sample[];
  lipids: Analyte[];
  internalStandards: InternalStandard[];
  /** Blank and Quality Control columns, with all retained lipid AND IS rows. */
  qcInjections: ParsedSciex;
  droppedRows: string[];
  rules: { dropList: string[] };
  counts: IngestionCounts;
}

export interface CheckResult { id: string; status: 'ok' | 'warn' | 'stop'; message: string }
export interface RegistrySample { name: string; /** Optional planned SCIEX Sample Type. */ type?: string }
export type SampleRegistry = readonly (string | RegistrySample)[];

export interface SampleMetadata {
  /** Join key: exact SCIEX Sample Name. Not written as a seventh Metadata column. */
  sampleName: string;
  FullName: string;
  Group1Term?: string | number | null;
  Group2Term?: string | number | null;
  ReplicateTerm?: string | number | null;
  PatientTerm?: string | number | null;
  TimePointTerm?: string | number | null;
}
export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
export interface DatasetProvenance {
  /** Exact source string, before BOM removal or newline normalization. */
  sourceText: string;
  datasetVersion: string;
  sciexOsVersion?: string;
  processingMethod?: string;
  /** More Key/Value rows after the standard ones (e.g. a study dataset's sources); a standard key is refused. */
  extra?: readonly (readonly [string, string | number])[];
}
/** A lab QC decision (Admin 0027): the sample, by its exact SCIEX Sample Name (the metadata join key), is excluded, for a
 * reason of the closed catalogue (a code of qc-reasons.ts; the workbook carries its label, never other text). */
export interface QcExclusion { sampleName: string; reason: import('./qc-reasons.js').QcPublicReason }
export interface BuildDatasetOptions {
  metadata?: readonly SampleMetadata[];
  /** Given (even empty): Metadata gains qc_excluded (TRUE/FALSE) and qc_exclusion_reason (empty when not excluded).
   * Recorded decisions only: no sample's data is dropped or altered. */
  qcExclusions?: readonly QcExclusion[];
  headerMode: 'sampleName' | 'fullName';
  provenance: DatasetProvenance;
}
