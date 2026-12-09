// W4c (risk 25, F3 of the staging run): the lab's quality-control exclusions and the version's signers in the lipids Prepare.
// The 422 names the excluded samples with their reason (qcExclusions) and the signers (signers: [{displayName, role,
// signedAt}]; frontends/nexo-api/datasets.R). The excluded samples start unticked with the reason shown, and the header
// says who signed. Synthetic data only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import type { PreparationChoices } from '../../api/types';
// React's hooks as plain state, so the page is called as a function and its tree read (the Share.test.tsx pattern).
const hooks = vi.hoisted(() => ({ values: [] as unknown[], cursor: 0, effects: [] as (() => void | (() => void))[] }));
vi.mock('react', async original => ({ ...await original<typeof import('react')>(),
  useState: (initial: unknown) => { const i = hooks.cursor++; if (!(i in hooks.values)) hooks.values[i] = typeof initial === 'function' ? (initial as () => unknown)() : initial;
    return [hooks.values[i], (v: unknown) => { hooks.values[i] = typeof v === 'function' ? (v as (p: unknown) => unknown)(hooks.values[i]) : v; }]; },
  useId: () => 'prep', useEffect: (effect: () => void | (() => void)) => { hooks.effects.push(effect); },
}));
const edge = vi.hoisted(() => ({ openDatasetSession: vi.fn(), confirmDesign: vi.fn(), datasetPreview: vi.fn() }));
vi.mock('../../api', () => ({ openDatasetSession: edge.openDatasetSession, confirmDesign: edge.confirmDesign, AdminSignInRequired: class extends Error {}, adminSignInUrl: () => '' }));
vi.mock('../../api/datasetSession', () => ({ datasetPreview: edge.datasetPreview }));
import { PrepareScreen } from './PrepareScreen';
import { qcExclusionsOf, signersLine, withQcExclusions } from './prepareQc';
import { prepareState } from '../datasetPrepare';

// The 422 preparation_choices_required body with Team's guided defaults (C3) and the Metadata sheet's groups.
const samples = ['Control_1', 'Control_2', 'Control_3', 'Treated_1', 'Treated_2', 'Treated_3'];
const choices: PreparationChoices = { error: 'unprocessable', reason: 'preparation_choices_required', message: 'Team asks for these preparation choices',
  missing: [
    { name: 'samples', label: 'Samples', kind: 'samples', choices: samples, teamControlDefault: samples },
    { name: 'minDetectionPct', label: 'Minimum detection (%)', kind: 'number', min: 0, max: 100, step: 5, teamControlDefault: 0 },
    { name: 'detectionScope', label: 'Detection across', kind: 'choice', choices: ['global', 'group'], teamControlDefault: 'global' },
    { name: 'dropNonDetected', label: 'Drop lipids not detected in any sample', kind: 'boolean', teamControlDefault: true },
    { name: 'normalizationMethod', label: 'Normalization', kind: 'choice', choices: ['median', 'pqn', 'none'], teamControlDefault: 'median' },
    { name: 'useImputation', label: 'Impute missing values (QRILC)', kind: 'boolean', teamControlDefault: true },
    { name: 'imputeZerosPerFile', label: 'For each file, impute all-NA lipids to 0', kind: 'boolean', teamControlDefault: true },
    { name: 'imputeRemainingNAtoZero', label: 'Final cleanup: impute any remaining NAs to 0', kind: 'boolean', teamControlDefault: false }
  ], availableSamples: samples, sampleGroups: Object.fromEntries(samples.map(s => [s, s.split('_')[0]])) };
const dataset = { adminDatasetId: '3f6c1e2a-7b4d-4a8e-9c01-5d2f8e7a0041', orderCode: 'ORD041', version: 1 };
const defaults = { minDetectionPct: 0, detectionScope: 'global', dropNonDetected: true, normalizationMethod: 'median', useImputation: true, imputeZerosPerFile: true, imputeRemainingNAtoZero: false };
const session = { sessionId: 'synthetic-session', design: { allowed: false, unit: null, type: null, confirmed: false } };
const prepared = vi.fn(), cancelled = vi.fn();
beforeEach(() => { hooks.values = []; hooks.effects = []; vi.useFakeTimers(); edge.datasetPreview.mockResolvedValue(null); edge.openDatasetSession.mockResolvedValue({ status: 'ready', session }); });
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

const text = (node: any): string => typeof node === 'string' || typeof node === 'number' ? String(node) : Array.isArray(node) ? node.map(text).join('') : node?.props ? text(node.props.children) : '';
function elements(node: any): ReactElement<any>[] { if (!node || typeof node !== 'object') return []; if (Array.isArray(node)) return node.flatMap(elements); return [node, ...elements(node.props?.children)]; }
function render(body: PreparationChoices = withQc, saved?: Record<string, unknown>) { hooks.cursor = 0; hooks.effects = []; return elements(PrepareScreen({ dataset, choices: body, onPrepared: prepared, onCancel: cancelled, ...(saved && { saved: saved as never }) })); }
const byText = (tree: ReactElement<any>[], type: string, label: string) => tree.find(e => e.type === type && text(e) === label)!;
// A label's own words: a select's options are not part of its name.
const own = (e: ReactElement<any>) => text([e.props.children].flat().filter((c: any) => c?.type !== 'select'));
const input = (tree: ReactElement<any>[], label: string) => tree.find(e => e.type === 'label' && own(e) === label)!.props.children.find((c: any) => c?.type === 'input' || c?.type === 'select');
const changed = (tree: ReactElement<any>[]) => text(tree.find(e => e.props?.className === 'grow changed'));
// The preview effect of the last render, then the slider's pause.
async function settle() { hooks.effects.forEach(effect => effect()); await vi.advanceTimersByTimeAsync(300); }
async function submit(tree: ReactElement<any>[]) { await tree.find(e => e.type === 'form')!.props.onSubmit({ preventDefault() {} }); }


const withQc: PreparationChoices = { ...choices, qcExclusions: [{ sample: 'Treated_2', reason: 'Haemolysed sample' }],
  signers: [{ displayName: 'Synthetic Owner', role: 'prepared', signedAt: '2026-12-09T10:00:00Z' }, { displayName: 'Synthetic Admin', role: 'approved', signedAt: '2026-12-09T11:00:00Z' }] };
const box = (tree: ReactElement<any>[], sample: string) => tree.find(e => e.type === 'label' && e.props.className?.startsWith('chipck') && text(e).startsWith(sample))!;
const ticked = (tree: ReactElement<any>[]) => samples.filter(s => box(tree, s).props.children.find((c: any) => c?.type === 'input').props.checked);

describe('the lab\'s QC exclusions', () => {
  it('start the excluded sample unticked, with the lab\'s reason shown beside it and in the samples\' note', () => {
    const tree = render();
    expect(ticked(tree)).toEqual(['Control_1', 'Control_2', 'Control_3', 'Treated_1', 'Treated_3']);
    const chip = box(tree, 'Treated_2');
    expect(chip.props.className).toBe('chipck qcx');
    const note = tree.find(e => e.props?.id === chip.props.children.find((c: any) => c?.type === 'input').props['aria-describedby'])!;
    expect(text(note)).toBe('Treated_2: excluded by the lab’s quality control. Haemolysed sample');
    expect(text(tree.find(e => e.props?.className === 'qcnotes'))).toContain('Haemolysed sample');
    expect(text(tree.find(e => e.type === 'span' && e.props['aria-live'] === 'polite'))).toMatch(/^5 of 6/);
  });
  it('the person may tick it again; Reset goes back to the lab\'s choice', () => {
    let tree = render();
    box(tree, 'Treated_2').props.children.find((c: any) => c?.type === 'input').props.onChange({ target: { checked: true } });
    tree = render();
    expect(ticked(tree)).toEqual(samples);
    box(tree, 'Control_1').props.children.find((c: any) => c?.type === 'input').props.onChange({ target: { checked: false } });
    tree = render();
    expect(ticked(tree)).toEqual(['Control_2', 'Control_3', 'Treated_1', 'Treated_2', 'Treated_3']);
    tree.find(e => e.type === 'button' && e.props.className === 'link' && text(e) === 'Reset')!.props.onClick();
    tree = render();
    expect(ticked(tree)).toEqual(['Control_1', 'Control_2', 'Control_3', 'Treated_1', 'Treated_3']);
  });
  // Review ASTR11: ticking the only excluded sample again is Team's default but not the lab's choice: Reset stays.
  it('ticking only the excluded sample again keeps Reset, which goes back to the lab\'s choice', () => {
    let tree = render();
    const reset = (t: ReactElement<any>[]) => t.find(e => e.type === 'button' && e.props.className === 'link' && text(e) === 'Reset');
    expect(reset(tree)).toBeUndefined(); // at the start nothing to reset
    box(tree, 'Treated_2').props.children.find((c: any) => c?.type === 'input').props.onChange({ target: { checked: true } });
    tree = render();
    expect(ticked(tree)).toEqual(samples);
    reset(tree)!.props.onClick();
    tree = render();
    expect(ticked(tree)).toEqual(['Control_1', 'Control_2', 'Control_3', 'Treated_1', 'Treated_3']);
  });
  it('back from the check, the samples this Prepare confirmed are ticked, not the lab\'s choice again', () => {
    const tree = render(withQc, { samples, ...defaults });
    expect(ticked(tree)).toEqual(samples);
    tree.find(e => e.type === 'button' && e.props.className === 'link' && text(e) === 'Reset')!.props.onClick();
    expect(ticked(render(withQc, { samples, ...defaults }))).toEqual(['Control_1', 'Control_2', 'Control_3', 'Treated_1', 'Treated_3']);
  });
  // Round-2 review ASTR19: back from the check the confirmed values and seed come back too; Team's defaults only on Reset.
  it('back from the check, the confirmed preparation values and seed come back; Reset gives the lab\'s choice and Team\'s defaults', async () => {
    const confirmed = { samples, ...defaults, minDetectionPct: 40, detectionScope: 'group', normalizationMethod: 'pqn', dropNonDetected: false, imputationSeed: 7 };
    let tree = render(withQc, confirmed);
    expect((tree.find(e => e.type === 'input' && e.props.type === 'range')!.props.value)).toBe(40);
    expect(input(tree, 'Imputation seed').props.value).toBe('7');
    await submit(tree);
    expect(edge.openDatasetSession).toHaveBeenLastCalledWith(dataset.adminDatasetId, { ...confirmed });
    tree.find(e => e.type === 'button' && e.props.className === 'link' && text(e) === 'Reset')!.props.onClick();
    tree = render(withQc, confirmed);
    expect(tree.find(e => e.type === 'input' && e.props.type === 'range')!.props.value).toBe(0);
    expect(input(tree, 'Imputation seed').props.value).not.toBe('7');
    await submit(tree);
    expect(edge.openDatasetSession).toHaveBeenLastCalledWith(dataset.adminDatasetId, { samples: ['Control_1', 'Control_2', 'Control_3', 'Treated_1', 'Treated_3'], ...defaults });
  });
  // Round-2 review ASTR1: only a label of the closed list is shown; an older API's raw reason reads "Other".
  it('shows only a reason of the closed list; anything else (an older API\'s own words) reads Other', () => {
    const tree = render({ ...withQc, qcExclusions: [{ sample: 'Treated_2', reason: 'Patient 12 bled on arrival' }] });
    expect(text(tree.find(e => e.props?.className === 'qcnotes'))).toBe('Treated_2: excluded by the lab’s quality control. Other');
    expect(text(tree)).not.toContain('Patient 12');
  });
  it('sends the excluded sample left out when the person keeps the lab\'s choice', async () => {
    await submit(render());
    expect(edge.openDatasetSession).toHaveBeenCalledWith(dataset.adminDatasetId, expect.objectContaining({ samples: ['Control_1', 'Control_2', 'Control_3', 'Treated_1', 'Treated_3'] }));
  });
  it('without QC exclusions (an older version, an upload) every sample starts ticked and no note is shown', () => {
    const tree = render(choices);
    expect(ticked(tree)).toEqual(samples);
    expect(tree.find(e => e.props?.className === 'qcnotes')).toBeUndefined();
    expect(tree.some(e => e.props?.className === 'chipck qcx')).toBe(false);
  });
  it('the pure helpers: exclusions by sample (unknown samples and blank entries ignored), the state with them unticked', () => {
    const body = { ...choices, qcExclusions: [{ sample: 'Treated_2', reason: ' Haemolysed sample ' }, { sample: 'Treated_3', reason: 'Haemolysed' }, { sample: 'Nope', reason: 'x' }, { sample: '', reason: 'y' }] };
    expect([...qcExclusionsOf(body)]).toEqual([['Treated_2', 'Haemolysed sample'], ['Treated_3', 'Other']]);
    expect(withQcExclusions(prepareState(body), qcExclusionsOf(body)).selected).toEqual(['Control_1', 'Control_2', 'Control_3', 'Treated_1']);
    expect([...qcExclusionsOf(choices)]).toEqual([]);
  });
});

describe('the dataset header names its signers', () => {
  it('who signed, with the role and the day, in signing order', () => {
    const tree = render();
    expect(text(tree.find(e => e.props?.className === 'signers'))).toBe('Signed by Synthetic Owner (Prepared, 9 Dec 2026) and Synthetic Admin (Approved, 9 Dec 2026)');
  });
  it('an unsigned version says so; without the list (an upload, Admin could not answer) nothing is said', () => {
    expect(text(render({ ...withQc, signers: [] }).find(e => e.props?.className === 'signers'))).toBe('Not signed in Admin');
    expect(render({ ...withQc, signers: undefined }).find(e => e.props?.className === 'signers')).toBeUndefined();
    expect(signersLine(undefined)).toBeNull();
  });
});
