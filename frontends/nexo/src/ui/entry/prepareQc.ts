import type { DatasetSigner, PreparationChoices } from '../../api/types';
import { setSamples, type PrepareState } from '../datasetPrepare';
// W4c (risk 25): the lab's quality-control exclusions and the version's signers, as the 422 of an Admin dataset gives them
// (frontends/nexo-api/datasets.R: qcExclusions from the frozen workbook's Metadata qc_excluded / qc_exclusion_reason;
// signers from Admin's signatures of the version). Prepare starts the excluded samples unticked with the reason shown; the
// person may tick them again. Team's own default (every sample) is unchanged: the lab's choice is Prepare's starting point.

export const qcStrings = {
  notesLabel: 'Samples excluded by the lab’s quality control',
  note: (sample: string, reason: string) => `${sample}: excluded by the lab’s quality control.${reason ? ` ${reason}` : ''}`,
  signedBy: (who: string) => `Signed by ${who}`,
  unsigned: 'Not signed in Admin',
  roles: { prepared: 'Prepared', reviewed: 'Reviewed', approved: 'Approved' } as Record<string, string>,
};

/** Round-2 review ASTR1/ASTR14: the reasons the client may see, the labels of the closed catalogue (version 1,
 * packages/admin-ingest/qc-public-reasons.v1.json; tested against it in prepareQc.contract.test.ts). */
export const QC_PUBLIC_LABELS = ['Failed quality control', 'Injection failed', 'Haemolysed sample', 'Insufficient material', 'Other'] as const;
/** A reason of the list as it is; anything else (an older API's own words, a blank) reads "Other", never the text itself. */
export const qcPublicLabel = (reason: unknown): string => {
  const text = typeof reason === 'string' ? reason.trim() : '';
  return (QC_PUBLIC_LABELS as readonly string[]).includes(text) ? text : 'Other';
};

/** The excluded samples of this dataset with the reason of the list, in workbook order (a sample the dataset lacks is ignored). */
export function qcExclusionsOf(choices: PreparationChoices): Map<string, string> {
  const samplesChoice = choices.missing.find(m => m.name === 'samples' || m.kind === 'samples');
  const known = new Set([...(choices.availableSamples ?? []), ...(samplesChoice?.choices ?? [])]);
  const out = new Map<string, string>();
  for (const item of choices.qcExclusions ?? []) {
    if (item && typeof item.sample === 'string' && known.has(item.sample) && !out.has(item.sample)) out.set(item.sample, qcPublicLabel(item.reason));
  }
  return out;
}

/** The form with the lab's excluded samples unticked. */
export const withQcExclusions = (state: PrepareState, excluded: Map<string, string>): PrepareState =>
  excluded.size ? setSamples(state, state.selected.filter(sample => !excluded.has(sample))) : state;

const day = (iso: string) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }); };
const listed = (items: string[]) => items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
/** The header's line: who signed, with the role and the day; "Not signed" for []; null without the list (an upload, or
 * Admin could not answer). */
export function signersLine(signers: DatasetSigner[] | undefined): string | null {
  if (!Array.isArray(signers)) return null;
  if (!signers.length) return qcStrings.unsigned;
  return qcStrings.signedBy(listed(signers.map(s => {
    const facts = [qcStrings.roles[s.role] ?? s.role, day(s.signedAt)].filter(Boolean).join(', ');
    return facts ? `${s.displayName} (${facts})` : s.displayName;
  })));
}
