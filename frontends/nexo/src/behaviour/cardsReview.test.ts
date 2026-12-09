// P5b review fixes on the behaviour cards (decision G7.2 and G7.4, P0-ANSWERS.md): no pooled "All patients" median
// between groups, a Stats tab that says n, low samples, Diagnosis pending and the units note, every group plot counting
// Diagnosis pending apart, CSV rows that are what the plot shows, informative defaults and titles. Synthetic fixture only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fixture from '../mock/behaviourFixture.json';
import { behaviourCard, resolveOptions } from './cards';
import { statsLines } from './inspector';
import type { BehaviourSummary } from '../behaviourCharts/types';
import type { Figure } from '../editor/applyEditor';

const summary = fixture.summary as unknown as BehaviourSummary;
const session = { sessionId: 'behaviour-review-session' };
const said = (figure: Figure) => (figure.layout.annotations ?? []).map((a: { text: string }) => a.text.replaceAll('<br>', ' ')).join(' ');
beforeEach(() => vi.stubEnv('VITE_API_MOCK', '1'));
afterEach(() => vi.unstubAllEnvs());

describe('the Stats tab of a behaviour card (P5BNEON-3, P5BNEON-11)', () => {
  it('never pools patients of different groups into one "All patients" median on the response', async () => {
    const card = await behaviourCard(session, 'response', { behaviour: 'B1', condition: 'TL0259' });
    expect(card.stats!.overall).toBeUndefined();
    expect(statsLines(card.stats!).map(l => l.key).join()).not.toMatch(/All patients/);
    expect(card.stats!.notes.join(' ')).toContain('Diagnosis pending: 1 patient counted apart (not a group)');
  });
  it('marks the rows that include a low sample and says what low means', async () => {
    const card = await behaviourCard(session, 'group-dots', { behaviour: 'B1', condition: 'TL0259' });
    const lines = statsLines(card.stats!);
    expect(lines.find(l => l.key === 'Healthy donor')!.low).toBe(true);
    expect(lines.find(l => l.key === 'Septic shock')!.low).toBe(false);
    expect(card.stats!.notes.join(' ')).toMatch(/low sample.*30 cells/i);
    expect(card.stats!.notes.join(' ')).toContain('Diagnosis pending: 1 patient counted apart (not a group)');
  });
  it('says the units are not confirmed and the cells are up to 400 on measures', async () => {
    const card = await behaviourCard(session, 'measures', { patient: 'PX-06', condition: 'Control', measure: 'MeanVelocity' });
    const notes = card.stats!.notes.join(' ');
    expect(notes).toMatch(/Units not confirmed/);
    expect(notes).toMatch(/up to 400 cells/);
  });
  it('names the difference from donors for what it is: group medians beside the heatmap’s differences', async () => {
    const card = await behaviourCard(session, 'donors', { condition: 'Control' });
    expect(card.stats!.keyLabel).toBe('Behaviour · group');
    expect(card.stats!.title).toMatch(/healthy donor/i);
    expect(card.stats!.notes.join(' ')).toContain('Diagnosis pending: 1 patient counted apart (not a group)');
  });
});

describe('Diagnosis pending on every group plot (P5BSOL-9)', () => {
  it('counts it apart on the difference from donors and the switches by group', async () => {
    const donors = await behaviourCard(session, 'donors', { condition: 'Control' });
    expect(said(donors.figure)).toContain('Diagnosis pending: 1 patient counted apart (not a group)');
    const switches = await behaviourCard(session, 'switches-group', { condition: 'Control' });
    expect(said(switches.figure)).toContain('Diagnosis pending: 1 patient counted apart (not a group)');
  });
  it('leaves PX-19’s pending pair out of the change from D0, so its n is what is drawn', async () => {
    const card = await behaviourCard(session, 'change', { behaviour: 'B1', condition: 'Control', day: 'D2' });
    const rows = new Set(card.figure.data.flatMap(t => (t.y ?? []) as unknown[]).filter(v => typeof v === 'string'));
    expect(rows.has('PX-19')).toBe(false);
    expect(said(card.figure)).toContain('n = ' + rows.size);
    expect(said(card.figure)).toContain('Diagnosis pending: 1 patient counted apart');
    expect(card.csv.rows.some(r => r[0] === 'PX-19')).toBe(false);
  });
});

describe('CSV rows are what the plot shows (P5BSOL-14, P5BNEON-14)', () => {
  it('exports only the condition the cells plot shows, with patient, day and condition', async () => {
    const card = await behaviourCard(session, 'cells', { condition: 'TL0259' });
    expect(card.csv.columns).toEqual(['sampleId', 'patient', 'day', 'condition', 'cells', 'low']);
    expect(card.csv.rows.length).toBe(summary.sampleList!.filter(s => s.condition === 'TL0259').length);
    expect(card.csv.rows.every(r => r[3] === 'TL0259')).toBe(true);
  });
  it('exports the differences the donor heatmap shows', async () => {
    const card = await behaviourCard(session, 'donors', { condition: 'Control' });
    expect(card.csv.columns).toContain('minusReferenceMedian');
    const at = card.csv.columns.indexOf('minusReferenceMedian');
    const row = card.csv.rows.find(r => r[0] === 'B1' && r[1] === 'Septic shock')!;
    const donor = card.csv.rows.find(r => r[0] === 'B1' && r[1] === 'Healthy donor')!;
    expect(row[at]).toBeCloseTo((row[3] as number) - (donor[3] as number), 9);
    expect(donor[at]).toBeNull();
  });
  // Found by the browser suite: PX-100 (Diagnosis pending in TL0259) was a row of the CSV but never a dot on the plot.
  it.each(['group-dots', 'response'] as const)('exports no Diagnosis pending patient the %s plot leaves out of its groups', async kind => {
    const card = await behaviourCard(session, kind, { behaviour: 'B3', condition: 'TL0259' });
    expect(card.csv.rows.length).toBeGreaterThan(0);
    expect(card.csv.rows.filter(r => r[1] === 'Diagnosis pending')).toEqual([]);
    expect(said(card.figure)).toMatch(/pending/);
  });
  it('exports no shares for the Diagnosis pending row the group mix only counts', async () => {
    const card = await behaviourCard(session, 'mix-group', { condition: 'Control' });
    const pending = card.csv.rows.find(r => r[0] === 'Diagnosis pending')!;
    expect(pending.slice(2, 7)).toEqual([null, null, null, null, null]);
  });
});

describe('visits without behaviour on the cards (P5BSOL-13)', () => {
  it('says "no behaviour" with its reason for PX-15’s withheld D2 on the switches over visits', async () => {
    const card = await behaviourCard(session, 'switches-visits', { patient: 'PX-15', condition: 'Control' });
    expect(said(card.figure)).toContain('no behaviour');
    expect(said(card.figure)).not.toContain('No draw at this visit');
  });
  it('counts PX-13’s undated draw apart on the mix across visits', async () => {
    const card = await behaviourCard(session, 'mix-visits', { patient: 'PX-13', condition: 'Control' });
    expect(said(card.figure)).toContain('1 undated draw is not on the day axis');
  });
});

describe('defaults and titles (P5BNEON-10, P5BNEON-15)', () => {
  it('opens the response on the condition with the most samples', () => {
    expect(resolveOptions('response', {}, summary).condition).toBe('TL0259');
  });
  it('follows the Day lens to a patient that has a draw that day', () => {
    const o = resolveOptions('mix-sample', {}, summary, { day: 'D2' });
    expect(o.draw?.day).toBe(2);
    expect(o.lensNotes).toEqual([]);
  });
  it('draws the default measures card in the mock', async () => {
    const card = await behaviourCard(session, 'measures', {});
    expect(card.figure.data.length).toBeGreaterThan(0);
  });
  it('says what the mix of one draw shows in its title', async () => {
    const card = await behaviourCard(session, 'mix-sample', {});
    expect(card.title).toMatch(/^Mix by condition · PX-/);
  });
});

// P5b review fix (P5BNEON-7, decision G7.7): no behaviour card draws text under MIN_FONT (10 px), so the phone's opening
// zoom (canvas/overview.ts behaviourCamera) shows every word at 11 px or more.
describe('readable text on every behaviour card (P5BNEON-7)', () => {
  const sizes = (figure: Figure) => {
    const out: number[] = [], walk = (value: unknown, key = '') => {
      if (Array.isArray(value)) value.forEach(v => walk(v, key));
      else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) {
        if ((k === 'font' || k === 'textfont' || k === 'tickfont') && v && typeof v === 'object' && typeof (v as { size?: unknown }).size === 'number') out.push((v as { size: number }).size);
        walk(v, k);
      }
    };
    walk(figure.layout); walk(figure.data); return out;
  };
  it.each(['cells', 'minutes', 'mix-sample', 'mix-group', 'group-dots', 'response', 'donors', 'mix-visits', 'trajectories', 'change',
    'switches-sample', 'switches-visits', 'switches-group', 'cell-map', 'measures'] as const)('%s', async kind => {
    const { MIN_FONT } = await import('../behaviourCharts/style');
    const card = await behaviourCard(session, kind, {});
    for (const size of sizes(card.figure)) expect(size).toBeGreaterThanOrEqual(MIN_FONT);
  });
});

// P5BNEON-15: two cards of the same kind export files named for what each draws, not the catalogue's label.
describe('the CSV file of a behaviour card (P5BNEON-15)', () => {
  it('is named for the card’s title, safe as a file name', async () => {
    vi.stubGlobal('CSS', { supports: () => false });
    const { behaviourCsv } = await import('../ui/Inspector/BehaviourTabs');
    const node = { id: 'tcinstance_0123456789ab-group-dots', label: 'Share by group', instance: { instanceId: 'tcinstance_0123456789ab', source: 'nexo_behaviour-group-dots', inputs: { behaviour: 'B2', condition: 'TL0259' } } };
    const handle = { getSession: () => ({ ...session, canvas: { nodes: [node] } }), nexoInputs: () => undefined, followUpView: () => undefined };
    const card = await behaviourCard(session, 'group-dots', { behaviour: 'B2', condition: 'TL0259' });
    const file = await behaviourCsv(handle as never, node as never, 'group-dots');
    expect(file.filename).toBe(card.title.replace(/[\\/:*?"<>|]/g, '-') + '.csv');
    expect(file.filename).not.toBe('Share by group.csv');
    vi.unstubAllGlobals();
  });
});
