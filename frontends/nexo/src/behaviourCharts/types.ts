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
export interface BehaviourSummary {
  datasetKind: 'behaviour'; draws: number; samples: number; subjects: number; cells: number;
  conditions: string[]; groups: string[]; days: BehaviourDay[]; minCells: number; backgroundStatus: BackgroundStatus;
  windowFrames: number | null; smoothing: 'on' | 'off'; measureUnits: string | null; missingMeasures: string[];
}

/** POST /sessions/{id}/behaviour/mix: one row per condition (level sample), per group (level group, `n` = subjects)
 *  or per draw of one patient (level visit). `counts` are cells in B1..B5. */
export interface MixRow { key: string; label: string; counts: number[]; cells: number; low: boolean; n?: number }
export interface MixAnswer { rows: MixRow[] }

/** POST /sessions/{id}/behaviour/points: `value` is the share 0..1 of the asked behaviour. */
export interface BehaviourPoint {
  patient: string; group: string; drawId: string; drawOrder: number; day: number | null; value: number; cells: number; low: boolean;
}
/** A group (level group) or a numbered day (level visit): median and range, null below the section 11 thresholds. */
export interface SummaryRow { key: string; n: number; median: number | null; min: number | null; max: number | null; note: string | null }
export interface PointsAnswer { points: BehaviourPoint[]; summaries: SummaryRow[] }

/** POST /sessions/{id}/behaviour/pairs: `a`, `b` shares 0..1, `change = b - a`. */
export interface BehaviourPair { patient: string; group: string; drawId: string; a: number; b: number; change: number }
export interface PairSummary { n: number; median: number | null; min: number | null; max: number | null; note: string | null }
export interface PairsAnswer { pairs: BehaviourPair[]; summary: PairSummary }

/** POST /sessions/{id}/behaviour/transitions: `counts[from][to]`, B1..B5 row-major; null when `missing`. */
export interface TransitionItem { drawId: string; day: number | null; status: 'ok' | 'missing'; reason: string | null; counts: number[][] | null }
export interface TransitionsAnswer { items: TransitionItem[] }

/** POST /sessions/{id}/behaviour/cells: up to 400 cells of one sample over the grey atlas background. */
export interface MapCell { seq: number; behaviour: string; x: number | null; y: number | null }
export interface BackgroundCell { behaviour: string; x: number; y: number }
export interface CellsAnswer { cells: MapCell[]; background: BackgroundCell[]; backgroundStatus: BackgroundStatus }

/** POST /sessions/{id}/behaviour/measures: one measure's values of the sample's cells, by behaviour. */
export interface MeasuresAnswer { measure: string; unitsNote: string | null; byBehaviour: { behaviour: string; values: (number | null)[] }[] }

/** The window settings every transitions plot names (behaviour-dataset.md section 3.5). */
export type WindowSettings = Pick<BehaviourSummary, 'windowFrames' | 'smoothing'>;
