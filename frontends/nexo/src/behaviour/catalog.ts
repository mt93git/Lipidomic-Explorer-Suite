// The behaviour catalogue of the Library (phase P5b item 3): the cards a behaviour session offers, in six groups, each
// drawn by a P5a builder (src/behaviourCharts). A card's node carries instance.source `nexo_behaviour-<kind>` and its
// settings in instance.inputs; like the follow-up cards it is a local node, kept in Nexo's checkpoint member, never sent
// to Team. This file has no drawing code, so the state validator can import it.
import type { CatalogEntry } from '../api/types';

export const behaviourKinds = ['cells', 'minutes', 'mix-sample', 'mix-group', 'group-dots', 'response', 'donors', 'mix-visits',
  'trajectories', 'change', 'switches-sample', 'switches-visits', 'switches-group', 'cell-map', 'measures'] as const;
export type BehaviourKind = typeof behaviourKinds[number];
export const BEHAVIOUR_FAMILY = 'nexo_behaviour';
export const behaviourSource = (kind: BehaviourKind) => BEHAVIOUR_FAMILY + '-' + kind;
export function behaviourKind(source?: string): BehaviourKind | undefined {
  return behaviourKinds.find(kind => source === behaviourSource(kind));
}
/** The six groups, in the Library's order. */
export const behaviourGroups = ['Quality check', 'Composition', 'Groups', 'Over visits', 'Transitions', 'Cell measures'] as const;
/** What a card draws: the whole dataset (quality), one patient at one draw (1), groups of patients (2) or one patient over
 *  visits (3) (behaviour-dataset.md section 11). */
export type BehaviourLevel = 'dataset' | 'sample' | 'group' | 'visit';
/** The Data tab's fields a card has. */
export type BehaviourField = 'behaviour' | 'condition' | 'patient' | 'draw' | 'day' | 'measure';
interface Info { label: string; description: string; group: typeof behaviourGroups[number]; level: BehaviourLevel; height: number; fields: BehaviourField[] }
export const behaviourInfo: Record<BehaviourKind, Info> = {
  'cells': {label: 'Cells per sample', description: 'Tracked cells in each sample, with the low-sample line.', group: 'Quality check', level: 'dataset', height: 380, fields: ['condition']},
  'minutes': {label: 'Minutes by condition', description: 'Minutes from the first recording to each sample, by condition.', group: 'Quality check', level: 'dataset', height: 360, fields: []},
  'mix-sample': {label: 'Mix by condition', description: 'One patient at one draw: the share of each behaviour in every condition.', group: 'Composition', level: 'sample', height: 380, fields: ['patient', 'draw']},
  'mix-group': {label: 'Mix by group', description: 'Each group’s mean share of each behaviour, each patient counted once.', group: 'Groups', level: 'group', height: 420, fields: ['condition']},
  'group-dots': {label: 'Share by group', description: 'One behaviour, one dot per patient, with each group’s median and range.', group: 'Groups', level: 'group', height: 440, fields: ['behaviour', 'condition']},
  'response': {label: 'Response to a condition', description: 'Each patient’s share in Control and in a condition from one draw, by group.', group: 'Groups', level: 'group', height: 480, fields: ['behaviour', 'condition']},
  'donors': {label: 'Difference from donors', description: 'Each group’s median minus the healthy donors’ median, for every behaviour.', group: 'Groups', level: 'group', height: 420, fields: ['condition']},
  'mix-visits': {label: 'Mix across visits', description: 'One patient: the share of each behaviour at every numbered day.', group: 'Over visits', level: 'visit', height: 400, fields: ['patient', 'condition']},
  'trajectories': {label: 'Behaviour over visits', description: 'One behaviour for each patient over the numbered days, with day medians.', group: 'Over visits', level: 'visit', height: 440, fields: ['behaviour', 'condition']},
  'change': {label: 'Change from D0', description: 'Each patient’s share at D0 and at a later day, with the median change.', group: 'Over visits', level: 'visit', height: 460, fields: ['behaviour', 'condition', 'day']},
  'switches-sample': {label: 'Switches in one draw', description: 'How cells switch window behaviour in one sample.', group: 'Transitions', level: 'sample', height: 420, fields: ['patient', 'draw', 'condition']},
  'switches-visits': {label: 'Switches over visits', description: 'One patient’s switch matrix at every numbered day.', group: 'Transitions', level: 'visit', height: 420, fields: ['patient', 'condition']},
  'switches-group': {label: 'Switches by group', description: 'Each group’s median switch matrix, each patient counted once.', group: 'Transitions', level: 'group', height: 460, fields: ['condition']},
  'cell-map': {label: 'Cell map', description: 'Up to 400 cells of one sample over the atlas map, coloured by behaviour.', group: 'Cell measures', level: 'sample', height: 420, fields: ['patient', 'draw', 'condition']},
  'measures': {label: 'Measures by behaviour', description: 'One cell measure of one sample by behaviour, with medians and ranges.', group: 'Cell measures', level: 'sample', height: 420, fields: ['patient', 'draw', 'condition', 'measure']},
};
/** The Library's entries of a behaviour session, at Nexo's standard card width like the follow-up cards. */
export const behaviourEntries: CatalogEntry[] = behaviourKinds.map(kind => ({
  id: behaviourSource(kind), family: BEHAVIOUR_FAMILY, group: behaviourInfo[kind].group, output: kind, render: 'plotly', needs: null,
  label: behaviourInfo[kind].label, description: behaviourInfo[kind].description,
  defaultSize: {width: 440, height: behaviourInfo[kind].height}, allowedInputs: [], defaults: {}, tabs: {}, shownBy: {},
}));
/** A behaviour catalogue: the Library shows the six behaviour groups and no lipid group. */
export const isBehaviourCatalog = (outputs: Pick<CatalogEntry, 'family'>[]) => outputs.some(e => e.family === BEHAVIOUR_FAMILY);
/** The cards that redraw for the canvas Patient lens (unless they pin a draw or a patient), and those for the Day lens. */
export const followsPatient = (kind: BehaviourKind) => ['sample', 'visit'].includes(behaviourInfo[kind].level) && kind !== 'trajectories' && kind !== 'change';
export const followsDay = (kind: BehaviourKind) => behaviourInfo[kind].level === 'sample' || kind === 'change';
/** Cards whose drawing marks the lens patient among all patients (the follow-up lens), without a new request. */
export const marksPatient = (kind: BehaviourKind) => kind === 'trajectories' || kind === 'change';
