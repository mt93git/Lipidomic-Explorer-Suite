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
function render() { hooks.cursor = 0; hooks.effects = []; return elements(PrepareScreen({ dataset, choices, onPrepared: prepared, onCancel: cancelled })); }
const byText = (tree: ReactElement<any>[], type: string, label: string) => tree.find(e => e.type === type && text(e) === label)!;
// A label's own words: a select's options are not part of its name.
const own = (e: ReactElement<any>) => text([e.props.children].flat().filter((c: any) => c?.type !== 'select'));
const input = (tree: ReactElement<any>[], label: string) => tree.find(e => e.type === 'label' && own(e) === label)!.props.children.find((c: any) => c?.type === 'input' || c?.type === 'select');
const changed = (tree: ReactElement<any>[]) => text(tree.find(e => e.props?.className === 'grow changed'));
// The preview effect of the last render, then the slider's pause.
async function settle() { hooks.effects.forEach(effect => effect()); await vi.advanceTimersByTimeAsync(300); }
async function submit(tree: ReactElement<any>[]) { await tree.find(e => e.type === 'form')!.props.onSubmit({ preventDefault() {} }); }

it('prefills Team\'s defaults: every sample ticked in its group, slider at 0, all selected samples, QRILC, median', () => {
  const tree = render();
  expect(tree.filter(e => e.props?.className === 'grp').map(g => text(g.props.children[0]))).toEqual(['Control', 'Treated']);
  for (const sample of samples) expect(input(tree, sample).props.checked).toBe(true);
  expect(tree.find(e => e.type === 'input' && e.props.type === 'range')!.props.value).toBe(0);
  expect(byText(tree, 'button', 'All selected samples').props['aria-pressed']).toBe(true);
  expect(input(tree, 'Estimate with QRILC').props.checked).toBe(true);
  expect(byText(tree, 'button', 'Median (log scale)').props['aria-pressed']).toBe(true);
  expect(input(tree, 'Leave out lipids never detected in the selected samples').props.checked).toBe(true);
  expect(input(tree, 'Replace remaining missing values with zero').props.checked).toBe(false);
  expect(input(tree, 'Imputation seed').props.value).toBe('42');
  expect(changed(tree)).toBe('All settings are Team’s defaults.');
});

it('counts the changes from Team\'s defaults', () => {
  byText(render(), 'button', 'PQN (linear scale)').props.onClick();
  input(render(), 'Treated_3').props.onChange({ target: { checked: false } });
  input(render(), 'Treated_2').props.onChange({ target: { checked: false } });
  const tree = render();
  expect(changed(tree)).toBe('2 changes from Team’s defaults · Reset');
  expect(byText(tree, 'button', 'PQN (linear scale)').props['aria-pressed']).toBe(true);
});

it('Reset puts Team\'s defaults back and keeps the study design', () => {
  byText(render(), 'button', 'None').props.onClick();
  input(render(), 'Control_1').props.onChange({ target: { checked: false } });
  input(render(), 'Experimental unit').props.onChange({ target: { value: 'Animal' } });
  input(render(), 'Imputation seed').props.onChange({ target: { value: '7' } });
  byText(render(), 'button', 'Reset').props.onClick();
  const tree = render();
  expect(changed(tree)).toBe('All settings are Team’s defaults.');
  expect(input(tree, 'Control_1').props.checked).toBe(true);
  expect(byText(tree, 'button', 'Median (log scale)').props['aria-pressed']).toBe(true);
  expect(input(tree, 'Imputation seed').props.value).toBe('42');
  expect(input(tree, 'Experimental unit').props.value).toBe('Animal');
});

it('asks the preview with the selected samples and detection settings once the slider stops', async () => {
  render(); await settle(); edge.datasetPreview.mockClear();
  render().find(e => e.type === 'input' && e.props.type === 'range')!.props.onChange({ target: { value: '50' } });
  input(render(), 'Treated_3').props.onChange({ target: { checked: false } });
  render();
  hooks.effects.forEach(effect => effect());
  await vi.advanceTimersByTimeAsync(299);
  expect(edge.datasetPreview).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(edge.datasetPreview).toHaveBeenCalledWith({ adminDatasetId: dataset.adminDatasetId, samples: samples.slice(0, 5), minDetectionPct: 50,
    detectionScope: 'global', dropNonDetected: true }, expect.any(AbortSignal));
});

it('shows Team\'s counts from the preview', async () => {
  edge.datasetPreview.mockResolvedValue({ kept: 74, total: 76, leftOut: ['PC 38:0', 'PS 36:1'], samples: 6, missing: { values: 78, cells: 456 },
    histogram: [0, 1, 2, 3, 4, 5, 6].map(n => ({ detectedIn: n, kept: n ? 6 : 0, leftOut: n ? 0 : 2 })) });
  render(); await settle();
  const tree = render();
  expect(text(tree.find(e => e.props?.className === 'hero'))).toBe('74of 76 lipids kept · 2 left out');
  expect(text(tree.find(e => e.type === 'dt' && text(e) === 'Left out')!)).toBe('Left out');
  expect(text(tree.filter(e => e.type === 'dd')[2])).toBe('PC 38:0, PS 36:1');
});

it.each([30, 101])('spaces histogram labels and keeps every bar for %i samples', async (sampleCount) => {
  edge.datasetPreview.mockResolvedValue({ kept: 30, total: 30, leftOut: [], samples: sampleCount, missing: { values: 0, cells: 30 * sampleCount },
    histogram: Array.from({ length: sampleCount + 1 }, (_, n) => ({ detectedIn: n, kept: n === sampleCount ? 30 : 0, leftOut: 0 })) });
  render(); await settle();
  const svg = render().find(e => e.type === 'svg' && e.props.className === 'chart')!;
  const inside = elements(svg.props.children);
  expect(inside.filter(e => e.type === 'rect' && e.props.className === 'hit')).toHaveLength(sampleCount + 1);
  const bar = inside.find(e => e.type === 'rect' && e.props.className === 'kept')!;
  expect(bar.props.width).toBeGreaterThan(0);
  // The x axis labels: centred numbers on the lowest row (the chart text is 11px in a 332-wide viewBox; a digit is under 7).
  const numbers = inside.filter(e => e.type === 'text' && e.props.textAnchor === 'middle' && e.props.className !== 'lbl' && /^\d+$/.test(text(e)));
  const row = Math.max(...numbers.map(e => e.props.y));
  const ticks = numbers.filter(e => e.props.y === row).sort((a, b) => a.props.x - b.props.x);
  expect(text(ticks[0])).toBe('0');
  expect(text(ticks.at(-1))).toBe(String(sampleCount));
  expect(ticks.at(-1)!.props.x + String(sampleCount).length * 7 / 2).toBeLessThanOrEqual(Number(svg.props.viewBox.split(' ')[2]));
  for (let i = 1; i < ticks.length; i++) expect(ticks[i].props.x - ticks[i - 1].props.x).toBeGreaterThanOrEqual((text(ticks[i]).length + text(ticks[i - 1]).length) / 2 * 7 + 4);
});

it('a failed preview shows the settings without counts, and Prepare and check still prepares', async () => {
  render(); await settle();
  const tree = render();
  expect(tree.some(e => e.props?.className === 'hero')).toBe(false);
  expect(text(tree.find(e => e.type === 'dl'))).toContain('NormalizationMedian (log scale)');
  expect(byText(tree, 'button', 'Prepare and check').props.disabled).toBe(false);
  await submit(tree);
  expect(edge.openDatasetSession).toHaveBeenCalledWith(dataset.adminDatasetId, { samples, ...defaults });
  expect(prepared).toHaveBeenCalledWith({ samples, ...defaults }, 'synthetic-session', session);
  expect(edge.confirmDesign).not.toHaveBeenCalled();
});

it('sends a changed seed and confirms the study design once the session opens', async () => {
  edge.confirmDesign.mockResolvedValue({ allowed: true, unit: 'Animal', type: 'paired', confirmed: true });
  input(render(), 'Imputation seed').props.onChange({ target: { value: '7' } });
  input(render(), 'Experimental unit').props.onChange({ target: { value: 'Animal' } });
  input(render(), 'Sample relationship').props.onChange({ target: { value: 'paired' } });
  await submit(render());
  expect(edge.openDatasetSession).toHaveBeenCalledWith(dataset.adminDatasetId, { samples, ...defaults, imputationSeed: 7 });
  expect(edge.confirmDesign).toHaveBeenCalledWith('synthetic-session', 'Animal', 'paired');
  expect(prepared).toHaveBeenCalledWith(expect.anything(), 'synthetic-session', expect.objectContaining({ design: { allowed: true, unit: 'Animal', type: 'paired', confirmed: true } }));
});

it('a design Team confirmed travels in the settings handed on, for the board\'s own session', async () => {
  edge.confirmDesign.mockResolvedValue({ allowed: true, unit: 'Animal', type: 'paired', confirmed: true });
  input(render(), 'Experimental unit').props.onChange({ target: { value: 'Animal' } });
  input(render(), 'Sample relationship').props.onChange({ target: { value: 'paired' } });
  await submit(render());
  expect(edge.openDatasetSession).toHaveBeenCalledWith(dataset.adminDatasetId, { samples, ...defaults });
  expect(prepared).toHaveBeenCalledWith({ samples, ...defaults, design: { unit: 'Animal', type: 'paired', confirmed: true } }, 'synthetic-session', expect.anything());
});
it('a design Team refused stays out of the settings (asked again on the Canvas)', async () => {
  edge.confirmDesign.mockRejectedValue(new Error('refused'));
  input(render(), 'Experimental unit').props.onChange({ target: { value: 'Animal' } });
  input(render(), 'Sample relationship').props.onChange({ target: { value: 'paired' } });
  await submit(render());
  expect(prepared).toHaveBeenCalledWith({ samples, ...defaults }, 'synthetic-session', session);
});

it('no sample selected: says so and does not prepare', async () => {
  byText(render(), 'button', 'Clear').props.onClick();
  const tree = render();
  expect(tree.some(e => text(e) === 'Select at least one sample.')).toBe(true);
  expect(byText(tree, 'button', 'Prepare and check').props.disabled).toBe(true);
  await submit(tree);
  expect(edge.openDatasetSession).not.toHaveBeenCalled();
});

it('Cancel goes back without preparing', () => {
  byText(render(), 'button', 'Cancel').props.onClick();
  expect(cancelled).toHaveBeenCalledTimes(1);
  expect(edge.openDatasetSession).not.toHaveBeenCalled();
});

// Patient follow-up: a synthetic 3-patient study at BL, Day 28, D7 and Relapse (workbook order); P3 missed D7.
describe('patient follow-up', () => {
  const visits = (['BL', 'Day 28', 'D7', 'Relapse'] as const).flatMap(tp => ['P1', 'P2', 'P3'].map(p => ({ p, tp }))).filter(v => !(v.p === 'P3' && v.tp === 'D7'));
  const names = visits.map(v => `${v.p}_${v.tp.replace(' ', '')}`);
  const follow: PreparationChoices = { ...choices, missing: [{ ...choices.missing[0], choices: names, teamControlDefault: names }, ...choices.missing.slice(1)], availableSamples: names,
    sampleGroups: Object.fromEntries(names.map(n => [n, 'Treated'])),
    sampleFields: { PatientNumber: Object.fromEntries(visits.map((v, i) => [names[i], v.p])), TimePoint: Object.fromEntries(visits.map((v, i) => [names[i], v.tp])), Replicate: Object.fromEntries(names.map(n => [n, '1'])) } };
  const draw = (saved?: Record<string, unknown>) => { hooks.cursor = 0; hooks.effects = []; return elements(PrepareScreen({ dataset, choices: follow, saved: saved as never, onPrepared: prepared, onCancel: cancelled })); };
  const rows = (tree: ReactElement<any>[]) => tree.filter(e => e.type === 'tr' && e.key !== null && tree.some(t => t.type === 'tbody')).map(r => [text(r.props.children[0]), elements(r).find(e => e.type === 'input')!.props.value]);
  const fact = (tree: ReactElement<any>[], term: string) => text(tree.find(e => e.type === 'div' && e.key === term)?.props.children[1]);
  const dayInput = (tree: ReactElement<any>[], label: string) => tree.find(e => e.type === 'input' && e.props['aria-label'] === `Day of ${label}`)!;
  const order = ['BL', 'D7', 'Day 28', 'Relapse'];
  const samples = Object.fromEntries(visits.map(({ p, tp }, i) => [names[i], [p, tp]]));

  it('suggests paired for repeat visits and respects the independent override', async () => {
    const tree = draw();
    expect(input(tree, 'Sample relationship').props.value).toBe('paired');
    expect(tree.some(e => e.props.className === 'pair inferred-design')).toBe(true);
    expect(tree.some(e => e.type === 'option' && text(e) === 'Paired (same patient over time)')).toBe(true);
    expect(tree.some(e => e.type === 'p' && text(e) === 'Each patient appears at several time points: P1–P3 across 4 time points.')).toBe(true);
    input(tree, 'Experimental unit').props.onChange({ target: { value: 'Human' } });
    await submit(draw());
    expect(edge.confirmDesign).toHaveBeenCalledWith('synthetic-session', 'Human', 'paired', order, expect.objectContaining({ samples }));
    input(draw(), 'Sample relationship').props.onChange({ target: { value: 'independent' } });
    await submit(draw());
    expect(edge.confirmDesign).toHaveBeenLastCalledWith('synthetic-session', 'Human', 'independent');
  });
  it('is not asked without two time points', () => {
    expect(input(render(), 'Sample relationship').props.value).toBe('');
    expect(render().some(e => e.type === 'h2' && text(e) === 'Follow-up')).toBe(false);
  });
  it('shows the patient field, the time points by parsed day and the coverage', () => {
    const tree = draw();
    expect(tree.some(e => e.type === 'h2' && text(e) === 'Follow-up')).toBe(true);
    expect(input(tree, 'Patient').props.value).toBe('PatientNumber');
    expect(elements(input(tree, 'Patient').props.children).filter(e => e.type === 'option').map(text)).toEqual(['PatientNumber', 'Replicate']);
    expect(text(tree.find(e => e.props?.className === 'help patients'))).toBe('3 patients · 3 with 2+ time points');
    expect(rows(tree)).toEqual([['BL', '0'], ['D7', '7'], ['Day 28', '28'], ['Relapse', '']]);
    expect(text(tree.find(e => e.props?.className === 'coverage'))).toBe('3 patients × 4 time points · 1 missing visit');
    expect(fact(tree, 'Follow-up')).toBe('Not confirmed');
    expect(text(tree.find(e => e.props?.className === 'help undated'))).toBe('Relapse has no day and keeps its place in the order.');
  });
  it('a typed day moves the time point to its place once entered', () => {
    dayInput(draw(), 'Relapse').props.onChange({ target: { value: '14' } });
    expect(rows(draw())).toEqual([['BL', '0'], ['D7', '7'], ['Day 28', '28'], ['Relapse', '14']]);
    dayInput(draw(), 'Relapse').props.onBlur();
    expect(rows(draw())).toEqual([['BL', '0'], ['D7', '7'], ['Relapse', '14'], ['Day 28', '28']]);
    dayInput(draw(), 'Relapse').props.onChange({ target: { value: 'soon' } });
    dayInput(draw(), 'Relapse').props.onKeyDown({ key: 'Enter', preventDefault() {} });
    expect(rows(draw())).toEqual([['BL', '0'], ['D7', '7'], ['Relapse', '14'], ['Day 28', '28']]);
  });
  it('summarizes a suggested paired design before and after the unit is chosen', () => {
    const tree = draw();
    const relationship = input(tree, 'Sample relationship');
    expect(relationship.props.value).toBe('paired');
    expect(fact(tree, 'Study design')).toBe('Paired · unit not set');
    expect(tree.some(e => e.type === 'p' && text(e) === 'Suggested from follow-up — check it')).toBe(true);
    input(tree, 'Experimental unit').props.onChange({ target: { value: 'Human' } });
    expect(fact(draw(), 'Study design')).toBe('Paired · Human');
    relationship.props.onChange({ target: { value: 'independent' } });
    expect(draw().some(e => e.type === 'p' && text(e) === 'Suggested from follow-up — check it')).toBe(false);
  });
  it('the coverage follows the ticked samples and the patient field', () => {
    input(draw(), 'P3_BL').props.onChange({ target: { checked: false } });
    expect(text(draw().find(e => e.props?.className === 'coverage'))).toBe('3 patients × 4 time points · 2 missing visits');
    input(draw(), 'Patient').props.onChange({ target: { value: 'Replicate' } });
    expect(text(draw().find(e => e.props?.className === 'coverage'))).toBe('1 patient × 4 time points · no missing visits · 4 visits have several samples');
  });
  it('confirming sets the relationship to paired; undo puts it back; independent undoes it', () => {
    input(draw(), 'Sample relationship').props.onChange({ target: { value: 'independent' } });
    byText(draw(), 'button', 'Confirm follow-up').props.onClick();
    let tree = draw();
    expect(input(tree, 'Sample relationship').props.value).toBe('paired');
    expect(fact(tree, 'Follow-up')).toBe('3 patients × 4 time points · 1 missing visit');
    expect(text(tree.find(e => e.props?.className === 'msg ok confirmed'))).toContain('Follow-up confirmed');
    byText(tree, 'button', 'Undo').props.onClick();
    tree = draw();
    expect(input(tree, 'Sample relationship').props.value).toBe('independent');
    expect(fact(tree, 'Follow-up')).toBe('Not confirmed');
    byText(tree, 'button', 'Confirm follow-up').props.onClick();
    input(draw(), 'Sample relationship').props.onChange({ target: { value: 'independent' } });
    expect(fact(draw(), 'Follow-up')).toBe('Not confirmed');
  });
  it('confirmed, the design goes to Team with the time point order and travels in the settings', async () => {
    edge.confirmDesign.mockResolvedValue({ allowed: true, unit: 'Human', type: 'paired', confirmed: true, timepointOrder: order });
    byText(draw(), 'button', 'Confirm follow-up').props.onClick();
    expect(draw().some(e => e.type === 'p' && text(e) === 'Choose the experimental unit below to finish the design.')).toBe(true);
    input(draw(), 'Experimental unit').props.onChange({ target: { value: 'Human' } });
    await submit(draw());
    const followUp = { patientField: 'PatientNumber', timepoints: [{ label: 'BL', day: 0 }, { label: 'D7', day: 7 }, { label: 'Day 28', day: 28 }, { label: 'Relapse', day: null }], samples };
    expect(edge.confirmDesign).toHaveBeenCalledWith('synthetic-session', 'Human', 'paired', order, followUp);
    expect(prepared).toHaveBeenCalledWith(expect.objectContaining({ design: { unit: 'Human', type: 'paired', confirmed: true, followUp } }), 'synthetic-session', expect.anything());
  });
  it('not confirmed, the design goes as before without an order', async () => {
    edge.confirmDesign.mockResolvedValue({ allowed: true, unit: 'Human', type: 'paired', confirmed: true });
    input(draw(), 'Experimental unit').props.onChange({ target: { value: 'Human' } });
    input(draw(), 'Sample relationship').props.onChange({ target: { value: 'paired' } });
    await submit(draw());
    expect(edge.confirmDesign).toHaveBeenCalledWith('synthetic-session', 'Human', 'paired');
    expect(prepared).toHaveBeenCalledWith(expect.objectContaining({ design: { unit: 'Human', type: 'paired', confirmed: true } }), 'synthetic-session', expect.anything());
  });
  it('comes back as confirmed, with its days, from the settings Prepare handed on', () => {
    const followUp = { patientField: 'PatientNumber', timepoints: [{ label: 'BL', day: 0 }, { label: 'D7', day: 7 }, { label: 'Relapse', day: 14 }, { label: 'Day 28', day: 28 }] };
    const tree = draw({ samples: names, design: { unit: 'Human', type: 'paired', confirmed: true, followUp } });
    expect(rows(tree)).toEqual([['BL', '0'], ['D7', '7'], ['Relapse', '14'], ['Day 28', '28']]);
    expect(input(tree, 'Experimental unit').props.value).toBe('Human');
    expect(input(tree, 'Sample relationship').props.value).toBe('paired');
    expect(fact(tree, 'Follow-up')).toBe('3 patients × 4 time points · 1 missing visit');
  });
});
