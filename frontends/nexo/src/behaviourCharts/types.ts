// The JSON the Nexo API returns for a behaviour session, exactly as the P4/P5 interface of
// docs/integration/nexo-behaviour/CONTEXT.md ("P4/P5 interface") states it: camelCase, shares 0..1, counts as integers,
// days as integers or null. The chart builders of this folder read only these shapes and never compute a statistic the
// API owns (docs/integration/behaviour-dataset.md section 11).

/** The five track behaviours. B6..B8 do not exist in Nexo (CONTEXT.md, rules that bind every phase). */
export const BEHAVIOURS = ['B1','B2','B3','B4','B5'] as const;
export type Behaviour = typeof BEHAVIOURS[number];
export const isBehaviour = (value: unknown): value is Behaviour => BEHAVIOURS.includes(value as Behaviour);

/** `none` and `withheld` carry no background rows (behaviour-dataset.md section 3.7). */
export type BackgroundStatus = 'ok' | 'none' | 'withheld' | (string & {});
/** A numbered study day: `{label: "D0", day: 0}`. */
export interface BehaviourDay { label: string; day: number }

/** GET /sessions/{id}/behaviour/summary */
/** One draw of the summary's `drawList` (an addition of the API beyond the interface, reported in P4). */
export interface DrawInfo { drawId: string; patient: string; group: string; day: number | null; drawOrder: number; status: string;
  /** Conditions filmed and exported, and the draw's loss codes with their counts (behaviour-dataset.md section 3.2). */
  conditionsFilmed?: number; conditionsExported?: number; losses?: { code: string; n: number }[] }
/** One sample of the summary's `sampleList`. */
export interface SampleInfo { sampleId: string; drawId: string; patient: string; condition: string }
export interface BehaviourSummary {
  datasetKind: 'behaviour'; draws: number; samples: number; subjects: number; cells: number;
  conditions: string[]; groups: string[]; days: BehaviourDay[]; minCells: number; backgroundStatus: BackgroundStatus;
  windowFrames: number | null; smoothing: 'on' | 'off'; measureUnits: string | null; missingMeasures: string[];
  /** The group the difference-from-donors plot subtracts (amendment after P5a: "Healthy donor"). */
  referenceGroup: string;
  drawList?: DrawInfo[]; sampleList?: SampleInfo[];
}

/** What became of a patient's numbered day (level visit, amendment after the P5a review): `exported` has counts;
 *  `withheld` and `nothing` are "no behaviour" with their reasons; `absent` is a missing visit. */
export type VisitStatus = 'exported' | 'withheld' | 'nothing' | 'absent';
/** POST /sessions/{id}/behaviour/mix: one row per condition (level sample), per group (level group) or per numbered day
 *  of one patient (level visit, key = day label, with `status` and `reasons`, the closed-list codes of the Draws sheet).
 *  Sample and visit rows carry `counts` (cells in B1..B5; `counts` and `cells` null unless the visit row is `exported`).
 *  Group rows (interface correction after P4) carry `shares`, the mean over the group's subjects of each subject's
 *  pooled share in the first draw with the condition, `n` (subjects), `cells` (total, for information) and
 *  `counts: null`: each patient counts once, never pooled counts. The Diagnosis pending row keeps its `n`. */
export interface MixRow {
  key: string; label: string; counts: number[] | null; cells: number | null; low: boolean | null; n?: number;
  shares?: number[] | null; status?: VisitStatus; reasons?: string[]; drawId?: string; day?: number | null;
}
export interface MixAnswer { rows: MixRow[] }

/** POST /sessions/{id}/behaviour/points: `value` is the share 0..1 of the asked behaviour. */
export interface BehaviourPoint {
  patient: string; group: string; drawId: string; drawOrder: number; day: number | null; value: number; cells: number; low: boolean;
}
/** A group (level group) or a numbered day (level visit): median and range, null below the section 11 thresholds. */
export interface SummaryRow { key: string; n: number; median: number | null; min: number | null; max: number | null; note: string | null }
export interface PointsAnswer { points: BehaviourPoint[]; summaries: SummaryRow[] }

/** POST /sessions/{id}/behaviour/pairs: `a`, `b` shares 0..1, `change = b - a`; the cells and low mark of each end. */
export interface BehaviourPair {
  patient: string; group: string; drawId: string; a: number; b: number; change: number;
  cellsA: number; cellsB: number; lowA: boolean; lowB: boolean;
}
export interface PairSummary { n: number; median: number | null; min: number | null; max: number | null; note: string | null }
/** `summary` covers every pair; `summaries` one per group (key = group). */
export interface PairsAnswer { pairs: BehaviourPair[]; summary: PairSummary; summaries: SummaryRow[] }
/** GET /sessions/{id}/behaviour/quality (positionsAgree is empty in workbook v1, with its note: correction after P4). */
export interface QualityAnswer {
  cellsPerSample: {sampleId: string; cells: number; low: boolean}[]; positionsAgree: {sampleId: string; maxGapPoints: number}[];
  positionsAgreeNote?: string | null; minutes: {sampleId: string; condition: string; minutes: number | null}[];
}

/** POST /sessions/{id}/behaviour/transitions: `counts[from][to]`, B1..B5 row-major; null when `missing`. */
export interface TransitionItem { drawId: string; day: number | null; status: 'ok' | 'missing'; reason: string | null; counts: number[][] | null }
export interface TransitionsAnswer { items: TransitionItem[] }
/** POST /sessions/{id}/behaviour/transitions with `level: "group"`: per group, per matrix cell, the median and range
 *  (shares 0..1) of the patients' row shares; null where no patient has that `from` row. `missing` counts the samples
 *  without transitions (never zeros). Each cell carries its own `n` (the patients that have that `from` row) and their
 *  shares in `values`; a cell from one patient has `n: 1`, null median, min and max (section 11) and its one share in
 *  `values`: drawn alone, never a median and never 0 % (CANDASTRA-9). An older answer may lack `n` and `values`. */
export interface CellSummary { n?: number; median: number | null; min: number | null; max: number | null; values?: number[] }
export interface GroupTransitions { key: string; n: number; missing: number; note: string | null; cells: (CellSummary | null)[][] }
export interface GroupTransitionsAnswer { groups: GroupTransitions[] }

/** POST /sessions/{id}/behaviour/cells: up to 400 cells of one sample over the grey atlas background. */
export interface MapCell { seq: number; behaviour: string; x: number | null; y: number | null }
export interface BackgroundCell { behaviour: string; x: number; y: number }
export interface CellsAnswer { cells: MapCell[]; background: BackgroundCell[]; backgroundStatus: BackgroundStatus }

/** POST /sessions/{id}/behaviour/measures: one measure's values of the sample's cells, by behaviour, with the API's
 *  median and range of them (section 11; the client never recomputes a median). `values` has one entry per cell of the
 *  behaviour, null where the cell has no measurement (never dropped); `missing` is the number of those nulls (absent
 *  from an older answer: count the nulls); `n`, median and range are over the measured values only (CANDASTRA-10). */
export interface MeasureColumn { behaviour: string; values: (number | null)[]; n: number; median: number | null; min: number | null; max: number | null; missing?: number }
export interface MeasuresAnswer { measure: string; unitsNote: string | null; byBehaviour: MeasureColumn[] }

/** The window settings every transitions plot names (behaviour-dataset.md section 3.5). */
export type WindowSettings = Pick<BehaviourSummary, 'windowFrames' | 'smoothing'>;
