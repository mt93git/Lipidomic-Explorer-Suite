// The words for a draw that has no behaviour (behaviour-dataset.md section 3.2): one fixed sentence per status and per
// loss code of the closed list (bridge contract 1.7, docs/integration/nexo-behaviour/atlas-CONTRACT-1.7-behaviour.md
// section 2.5), never the code alone and never a withheld condition's name.
import type { MixRow } from './types';

const CONDITION_NAME = 'a condition name was withheld (it could read as an identifier)';
export const REASON_WORDS: Readonly<Record<string,string>> = {
  assay_unknown: 'the assay of a movie could not be read',
  subjects_differ: 'its movies name different subjects',
  samples_differ: 'its movies link to different samples',
  sample_partial: 'only some of its movies link to the sample',
  conditions_over_limit: 'more than 99 conditions were filmed',
  phago_runs: 'Phago movies are not counted',
  runs_not_visible: 'some movies are outside the active analysis',
  groups_mixed: 'its movies disagree on the group',
  group_not_rule_derived: 'the group is not the Atlas rule\'s',
  group_not_in_contract: 'the group is not one of the seven',
  condition_alphabet: CONDITION_NAME, condition_no_letter: CONDITION_NAME, condition_digits: CONDITION_NAME,
  condition_date: CONDITION_NAME, condition_token: CONDITION_NAME, condition_code: CONDITION_NAME,
  condition_group_word: CONDITION_NAME, condition_assay_word: CONDITION_NAME,
  condition_not_registered: 'a filmed condition is not registered for this visit',
  condition_pending: 'a condition is still pending in the Atlas',
  condition_not_eligible: 'a condition has no usable movie',
  track_state_invalid: 'a condition had a behaviour outside B1..B5',
  zero_cells: 'a condition had no cells',
  window_settings_unknown: 'window settings unknown', window_settings_differ: 'window settings differ',
  transitions_bad_state: 'a window state outside B1..B5', transitions_no_windows: 'no windows',
  minutes_unknown: 'minutes unknown', minutes_span_clock_groups: 'minutes unknown',
};
/** A reason as the API sends it (`code` or `code:n`) in words; an unknown code is shown as given, in brackets. */
export function reasonWords(reason: string): string {
  const [code, n] = reason.split(':'), words = REASON_WORDS[code];
  return words ? words + (n && Number(n) > 1 ? ' (' + n + ')' : '') : '(' + reason + ')';
}
/** What a day without behaviour shows (section 4, "Over visits"): "no behaviour" with the reason for `withheld` and
 *  `nothing`; a visit the patient does not have is "missing". */
export function visitStatusText(row: Pick<MixRow,'status'|'reasons'> | undefined): {mark: string; why: string | null} {
  if (!row || row.status === 'absent') return {mark:'missing', why:null};
  const words = [...new Set((row.reasons ?? []).map(reasonWords))].join('; ');
  if (row.status === 'withheld') return {mark:'no behaviour', why:'no behaviour, the Atlas withheld this draw' + (words ? ': ' + words : '')};
  if (row.status === 'nothing') return {mark:'no behaviour', why:words ? 'no behaviour, nothing exported: ' + words : 'no behaviour yet'};
  return {mark:'no cells', why:null};
}
