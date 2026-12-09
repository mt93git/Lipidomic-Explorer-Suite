// P5b review fixes (decision G7.4, P0-ANSWERS.md): honest statistics on the behaviour figures. A null median or range
// stays empty with "not enough data", never 0 %; Diagnosis pending is counted apart on every group plot; Change from D0
// draws only the pairs its n counts; each side of the donor difference keeps its note; long follow-ups never reverse an
// axis; a withheld visit says "no behaviour" with its reason. Synthetic answers only.
import { describe, expect, it } from 'vitest';
import type { Figure } from '../editor/applyEditor';
import { changeFromD0, mixAcrossVisits } from './visits';
import { donorDifference } from './groups';
import { matrixPanels, switchesByGroup, switchesByVisit, type Panel } from './transitions';
import { TOO_SMALL } from './style';
import * as f from './fixtures';
import type { GroupTransitionsAnswer, PairsAnswer, TransitionsAnswer } from './types';

const said = (figure: Figure) => (figure.layout.annotations ?? []).map((a: {text: string}) => a.text.replaceAll('<br>', ' ')).join(' ');
const settings = {windowFrames: 5, smoothing: 'on' as const};
const nullCell = {n: 1, median: null, min: null, max: null};

describe('switches by group with one patient (P5BSOL-8, P5BNEON-1)', () => {
  const answer = {groups: [
    {key: 'Healthy donor', n: 3, missing: 0, note: null, cells: Array.from({length: 5}, () => Array.from({length: 5}, () => ({n: 3, median: .2, min: .1, max: .3})))},
    {key: 'Severe sepsis', n: 1, missing: 0, note: TOO_SMALL, cells: Array.from({length: 5}, () => Array.from({length: 5}, () => nullCell))},
  ]} as unknown as GroupTransitionsAnswer;
  it('never turns a null median or range into 0 %: the panel says "not enough data"', () => {
    const figure = switchesByGroup(answer, ['Healthy donor', 'Severe sepsis'], settings, 'LTB4+fMLP');
    // Only the donors' matrix is drawn; no cell anywhere is 0 from a null.
    expect(figure.data).toHaveLength(1);
    for (const t of figure.data) {
      expect(t.z.flat().every((v: number | null) => v === null || v > 0)).toBe(true);
      expect(t.customdata.flat().every((c: unknown) => c === null || (Array.isArray(c) && c.every(v => v !== 0)))).toBe(true);
    }
    expect(said(figure)).toContain('not enough data');
    expect(said(figure)).not.toContain('0.0 %');
  });
  it('leaves a single cell with a null median empty, never zero', () => {
    const mixed = structuredClone(answer.groups[0]) as unknown as {cells: unknown[][]};
    mixed.cells[1][2] = nullCell;
    const figure = switchesByGroup({groups: [mixed]} as unknown as GroupTransitionsAnswer, ['Healthy donor'], settings, 'Control');
    expect(figure.data[0].z[1][2]).toBeNull();
    expect(figure.data[0].customdata[1][2]).toBeNull();
  });
  it('counts Diagnosis pending apart even though the API leaves that group out (P5BSOL-9)', () => {
    const figure = switchesByGroup(answer, ['Healthy donor', 'Severe sepsis'], settings, 'Control', 2);
    expect(said(figure)).toContain('Diagnosis pending: 2 patients counted apart (not a group)');
  });
});

describe('change from D0 (P5BNEON-2, P5BSOL-9)', () => {
  const pending = {...f.changePairs.pairs[0], patient: 'PX-19', group: 'Diagnosis pending', change: .5, b: .9};
  const answer: PairsAnswer = {...f.changePairs, pairs: [...f.changePairs.pairs, pending]};
  it('draws only the pairs its n counts and counts Diagnosis pending apart', () => {
    const figure = changeFromD0(answer, 'B1', 'D2', 30);
    const drawn = new Set(figure.data.flatMap(t => (t.y ?? []) as unknown[]).filter(v => typeof v === 'string'));
    expect([...drawn]).not.toContain('PX-19');
    expect(drawn.size).toBe(answer.summary.n);
    expect(said(figure)).toContain('n = ' + answer.summary.n);
    expect(said(figure)).toContain('Diagnosis pending: 1 patient counted apart (not a group)');
  });
});

describe('difference from donors (P5BSOL-9, P5BSOL-10)', () => {
  it('counts Diagnosis pending from the points when the summaries leave it out', () => {
    const figure = donorDifference(f.donorSummaries, f.summary.groups, 'Control', 'Healthy donor', {pending: 1});
    expect(said(figure)).toContain('Diagnosis pending: 1 patient counted apart (not a group)');
  });
  it('keeps the comparison groups’ notes when the donors have no median', () => {
    const rows = (b: string) => [{key: 'Healthy donor', n: 1, median: null, min: null, max: null, note: null},
      {key: 'Severe sepsis', n: 2, median: .2, min: .1, max: .3, note: b === 'B1' ? 'Severe sepsis note from the API.' : 'Severe sepsis note from the API.'}];
    const summaries = Object.fromEntries(['B1', 'B2', 'B3', 'B4', 'B5'].map(b => [b, rows(b)]));
    const figure = donorDifference(summaries, ['Healthy donor', 'Severe sepsis'], 'Control');
    expect(said(figure)).toContain('Severe sepsis: Severe sepsis note from the API.');
  });
  it('names the groups whose median includes a low sample', () => {
    const figure = donorDifference(f.donorSummaries, f.summary.groups, 'Control', 'Healthy donor', {lowGroups: ['Septic shock'], minCells: 30});
    expect(said(figure)).toContain('Septic shock');
    expect(said(figure)).toMatch(/low sample \(< 30 cells\)/);
  });
});

describe('long follow-ups (P5BSOL-16)', () => {
  it('keeps every panel domain increasing with 25 numbered visits', () => {
    const panels: Panel[] = Array.from({length: 25}, (_, i) => ({title: 'D' + i, matrix: null, why: ''}));
    const {layout} = matrixPanels(panels, settings);
    for (let i = 0; i < 25; i++) {
      const y = layout['yaxis' + (i ? i + 1 : '')].domain;
      expect(y[1], 'panel ' + i).toBeGreaterThan(y[0]);
      expect(y[0]).toBeGreaterThanOrEqual(0);
    }
  });
});

describe('visits without behaviour (P5BSOL-13)', () => {
  it('says "no behaviour" with its reason for a withheld visit in the switches over visits', () => {
    const answer: TransitionsAnswer = {items: [f.visitTransitions.items[0]]};
    const figure = switchesByVisit(answer, [{label: 'D0', day: 0}, {label: 'D2', day: 2}], settings,
      [{day: 2, status: 'withheld', reasons: ['samples_differ']}]);
    expect(said(figure)).toContain('no behaviour');
    expect(said(figure)).toContain('its movies link to different samples');
    expect(said(figure)).not.toContain('No draw at this visit');
  });
  it('counts the patient’s undated draws apart on the mix across visits', () => {
    const figure = mixAcrossVisits(f.visitMix, f.summary.days, 30, 2);
    expect(said(figure)).toContain('2 undated draws are not on the day axis');
  });
});
