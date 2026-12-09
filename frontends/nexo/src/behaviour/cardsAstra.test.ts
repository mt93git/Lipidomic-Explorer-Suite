// Integration fix after the Astra review of the whole candidate (decision G8.6, P0-ANSWERS.md): the behaviour cards take
// the API's answers as R now sends them. Change from D0 groups a patient by the first-draw rule and keeps Diagnosis
// pending apart (CANDASTRA-8); a group transition cell carries its own n and values, a singleton is drawn and exported
// (CANDASTRA-9); a cell without a measurement stays in the card, the annotation and the CSV, never as 0 (CANDASTRA-10).
// The routes answer synthetic bodies in the shapes R returns; the summary is the synthetic fixture's.
import { afterEach, describe, expect, it, vi } from 'vitest';
import fixture from '../mock/behaviourFixture.json';
import type { Figure } from '../editor/applyEditor';

const answers = vi.hoisted(() => ({ byRoute: {} as Record<string, unknown> }));
vi.mock('./session', async importOriginal => {
  const actual = await importOriginal<typeof import('./session')>();
  const route = async (_session: unknown, name: string) => name === 'summary' ? structuredClone(fixture.summary) : structuredClone(answers.byRoute[name]);
  return { ...actual, behaviourRoute: route, behaviourSummary: (session: unknown) => route(session, 'summary') };
});
const { behaviourCard } = await import('./cards');
const session = { sessionId: 'behaviour-astra-session' };
const said = (figure: Figure) => (figure.layout.annotations ?? []).map((a: { text: string }) => a.text.replaceAll('<br>', ' ')).join(' ');
afterEach(() => { answers.byRoute = {}; });

describe('Change from D0 takes the group and the counts from the API (CANDASTRA-8)', () => {
  // PX-07: first draw Diagnosis pending, the later draw Severe sepsis; R now answers the first draw's group.
  const pair = (patient: string, group: string, change: number) => ({ patient, group, drawId: 'DR-' + patient, a: .2, b: .2 + change, change,
    cellsA: 120, cellsB: 130, lowA: false, lowB: false });
  const pairs = { pairs: [pair('PX-06', 'Severe sepsis', .1), pair('PX-07', 'Diagnosis pending', .4), pair('PX-08', 'Severe sepsis', .3), pair('PX-09', 'Septic shock', -.1)],
    summary: { n: 3, median: .1, min: -.1, max: .3, note: null },
    summaries: [{ key: 'Severe sepsis', n: 2, median: .2, min: .1, max: .3, note: 'A group has fewer than 3 people: shown, but too small to test.' },
      { key: 'Septic shock', n: 1, median: null, min: null, max: null, note: 'A group has fewer than 3 people: shown, but too small to test.' }] };
  it('never draws, exports or counts a pending pair inside a named group, and its n is what is drawn', async () => {
    answers.byRoute.pairs = pairs;
    const card = await behaviourCard(session, 'change', { behaviour: 'B1', condition: 'Control', day: 'D2' });
    const drawn = new Set(card.figure.data.flatMap(t => (t.y ?? []) as unknown[]).filter(v => typeof v === 'string'));
    expect([...drawn].sort()).toEqual(['PX-06', 'PX-08', 'PX-09']);
    expect(said(card.figure)).toContain('n = ' + drawn.size);
    expect(said(card.figure)).toContain('Diagnosis pending: 1 patient counted apart (not a group)');
    expect(card.csv.rows.map(r => [r[0], r[1]])).toEqual([['PX-06', 'Severe sepsis'], ['PX-08', 'Severe sepsis'], ['PX-09', 'Septic shock']]);
    // The Stats rows are the API's summaries as sent: the pending patient is in none of them.
    expect(card.stats!.rows.map(r => [r.key, r.n])).toEqual([['Severe sepsis', 2], ['Septic shock', 1]]);
    expect(card.stats!.overall).toMatchObject({ n: 3, median: .1 });
  });
});

describe('switches by group: each cell its own n and values, singletons kept (CANDASTRA-9)', () => {
  const empty = () => Array.from({ length: 5 }, () => Array.from({ length: 5 }, () => null as unknown));
  // Two patients in the group: only one has a B1 row (shares B1→B2 1, every other 0); both have a B2 row; nobody a B3 row.
  const cells = empty();
  cells[0] = [0, 1, 0, 0, 0].map(v => ({ n: 1, median: null, min: null, max: null, values: [v] }));
  cells[1] = [.4, .6, 0, 0, 0].map((v, j) => ({ n: 2, median: j ? (j === 1 ? .5 : 0) : .3, min: j ? (j === 1 ? .4 : 0) : .2, max: j ? (j === 1 ? .6 : 0) : .4,
    values: j === 1 ? [.4, .6] : j === 0 ? [.2, .4] : [0, 0] }));
  const transitions = { groups: [{ key: 'Healthy donor', n: 2, missing: 0, note: 'A group has fewer than 3 people: shown, but too small to test.', cells }] };
  const mix = { rows: [{ key: 'Healthy donor', label: 'Healthy donor', counts: null, shares: [.2, .2, .2, .2, .2], cells: 400, low: false, n: 2 }] };
  it('exports each cell’s own n and values, and an empty cell as no patient, never 0', async () => {
    Object.assign(answers.byRoute, { transitions, mix });
    const card = await behaviourCard(session, 'switches-group', { condition: 'Control' });
    const col = (name: string) => card.csv.columns.indexOf(name);
    const row = (from: string, to: string) => card.csv.rows.find(r => r[col('from')] === from && r[col('to')] === to)!;
    expect(card.csv.columns).toEqual(['group', 'patients', 'missing', 'from', 'to', 'n', 'median', 'min', 'max', 'values']);
    expect(row('B1', 'B2')[col('patients')]).toBe(2);
    expect(row('B1', 'B2')[col('n')]).toBe(1);
    expect(row('B1', 'B2')[col('values')]).toBe('1');
    expect(row('B1', 'B2')[col('median')]).toBeNull();
    expect(row('B2', 'B2')[col('n')]).toBe(2);
    expect(row('B2', 'B2')[col('values')]).toBe('0.4;0.6');
    expect(row('B3', 'B2')[col('n')]).toBe(0);
    expect([row('B3', 'B2')[col('median')], row('B3', 'B2')[col('values')]]).toEqual([null, null]);
  });
  it('draws the singleton observation alone, marked n = 1, and leaves a cell without patients empty', async () => {
    Object.assign(answers.byRoute, { transitions, mix });
    const card = await behaviourCard(session, 'switches-group', { condition: 'Control' });
    // The medians' matrix, and over it the layer of cells observed in one patient.
    const [median, alone] = card.figure.data.filter(t => t.type === 'heatmap');
    expect(alone).toBeDefined();
    expect(alone.z[0][1]).toBe(100);
    expect(alone.z[0][0]).toBe(0);
    expect(alone.text[0][1]).toBe('n = 1');
    expect(alone.text[1][1]).toBe('');
    expect(alone.hovertemplate).toMatch(/one patient.*no median or range/);
    expect(median.z[0][1]).toBeNull();
    expect(median.z[1][1]).toBeCloseTo(50, 9);
    expect([median.z[2][1], alone.z[2][1]]).toEqual([null, null]);
    expect(said(card.figure)).toMatch(/one patient: their share alone, no median or range/i);
  });
});

describe('measures by behaviour keeps cells without a value (CANDASTRA-10)', () => {
  // B2 has 4 cells in the sample, one without a measurement; R sends it as null and says `missing: 1`.
  const measures = { measure: 'TraveledDistance', unitsNote: null, byBehaviour: [
    { behaviour: 'B1', values: [10, 12], n: 2, median: 11, min: 10, max: 12, missing: 0 },
    { behaviour: 'B2', values: [20, null, 24, 22], n: 3, median: 22, min: 20, max: 24, missing: 1 }] };
  it('counts them in the card, says how many have no value and exports a row with an empty value for each', async () => {
    answers.byRoute.measures = measures;
    const card = await behaviourCard(session, 'measures', { patient: 'PX-06', condition: 'Control', measure: 'TraveledDistance' });
    expect(card.figure.layout.xaxis.ticktext[1]).toBe('B2<br>4 cells (1 without a value)');
    expect(said(card.figure)).toContain('1 cell without a value');
    // The plot draws the measured values only.
    const b2 = card.figure.data.filter(t => String(t.meta?.strip ?? '').startsWith('B2') && t.meta.mark === 'points').flatMap(t => t.y as unknown[]);
    expect(b2.sort()).toEqual([20, 22, 24]);
    expect(card.csv.rows.filter(r => r[0] === 'B2')).toEqual([['B2', 20], ['B2', null], ['B2', 24], ['B2', 22]]);
    expect(card.stats!.rows.find(r => r.key === 'B2')!.n).toBe(3);
    expect(card.stats!.notes.join(' ')).toContain('B2: 1 cell without a value, not in n.');
  });
  it('reads an older answer without `missing` by its nulls', async () => {
    answers.byRoute.measures = { ...measures, byBehaviour: measures.byBehaviour.map(({ missing: _, ...c }) => c) };
    const card = await behaviourCard(session, 'measures', { patient: 'PX-06', condition: 'Control', measure: 'TraveledDistance' });
    expect(card.figure.layout.xaxis.ticktext[1]).toBe('B2<br>4 cells (1 without a value)');
    expect(said(card.figure)).toContain('1 cell without a value');
  });
});
