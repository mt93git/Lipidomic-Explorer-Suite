// The behaviour chart builders on the synthetic P4/P5 answers of fixtures.ts: one structural check and one snapshot per
// builder, the edge cases (n = 0, 1, 2, missing transitions, an empty background, low samples, sixteen days, 400 cells),
// and the campaign rules: only B1..B5 in Max's colours, median and range only, never a test name, a p-value or anything
// drawn like an interval.
import { describe, expect, it } from 'vitest';
import type { Figure } from '../editor/applyEditor';
import { LOW_VISIT_KEY, TRAJECTORY_KEY, changeFromD0, dayAxis, mixAcrossVisits, visitTrajectories } from './visits';
import { conditionResponse, donorDifference, groupDots, mixByGroup } from './groups';
import { backgroundNote, cellMap, measuresByBehaviour, mixByCondition } from './sample';
import { WINDOW_FROM, missingText, rowShares, switchesByGroup, switchesByVisit, switchesInVideo, windowNote } from './transitions';
import { BEHAVIOUR_COLOURS, INK, RANGE_KEY, TOO_SMALL, decimal, lowKey, medianLine, minCardHeight, spread, summaryNote, withBehaviourTitle } from './style';
import { reasonWords } from './drawReasons';
import { withTitle } from '../followUpCharts/frame';
import * as f from './fixtures';

type Note = {text: string; x?: unknown; y?: unknown; xref?: string; yref?: string; yanchor?: string};
const notes = (figure: Figure): Note[] => figure.layout.annotations ?? [];
const texts = (figure: Figure): string[] => notes(figure).map(a => a.text);
const plain = (figure: Figure) => texts(figure).map(t => t.replaceAll('<br>',' '));
/** Everything the figure writes, its wrapped note rows joined again. */
const said = (figure: Figure) => plain(figure).join(' ');
const expectSaid = (figure: Figure, lines: string[]) => { for (const line of lines) expect(said(figure)).toContain(line); };
/** A strip's label in one line. */
const stripOf = (t: {meta?: {strip?: string}}) => t.meta?.strip?.replaceAll('<br>',' ');
const trace = (figure: Figure, name: string) => figure.data.find(t => t.name === name);
const days = f.summary.days, min = f.summary.minCells, groups = f.summary.groups;
const LONG = 'LTB4+fMLP+TL0259+IL8+C5a+GMCSF'; // 30 characters, the longest condition label the workbook allows
const none = {pairs:[], summary:{n:0, median:null, min:null, max:null, note:null}, summaries:[]};

const figures: Record<string, Figure> = {
  'mix across visits': mixAcrossVisits(f.visitMix, days, min),
  'mix across visits, D2 missing': mixAcrossVisits(f.visitMixMissing, days, min),
  'mix across visits, no behaviour': mixAcrossVisits(f.visitMixStatus, days, min),
  'patient trajectories': visitTrajectories(f.visitPoints, days, 'B2', min, {'PX-11':'#123456'}),
  'patient trajectories, one patient': visitTrajectories(f.onePatientPoints, days, 'B1', min),
  'change from D0': changeFromD0(f.changePairs, 'B2', 'D2', min),
  'change from D0, one pair': changeFromD0(f.changeOnePair, 'B2', 'D2', min),
  'change from D0, two pairs': changeFromD0(f.changeTwoPairs, 'B2', 'D2', min),
  'change from D0, no pair': changeFromD0(none, 'B2', 'D5', min),
  'switches per visit': switchesByVisit(f.visitTransitions, days, f.summary),
  'switches per visit, first missing': switchesByVisit(f.visitTransitionsLateFirst, days, f.summary),
  'switches over sixteen days': switchesByVisit(f.manyTransitions, f.manyDays, f.summary),
  'mix by group': mixByGroup(f.groupMix, min, 'TL0259'),
  'one dot per patient': groupDots(f.groupPoints, groups, 'B3', 'TL0259', min),
  'one dot per patient, B1': groupDots(f.groupPoints, groups, 'B1', 'TL0259', min),
  'response to the condition': conditionResponse(f.responsePairs, groups, 'B3', 'Control', 'TL0259', min),
  'response, long condition, no pair': conditionResponse(none, groups, 'B3', 'Control', LONG, min),
  'difference from healthy donors': donorDifference(f.donorSummaries, groups, 'Control', f.summary.referenceGroup),
  'difference, two healthy donors': donorDifference(f.donorSummariesSmall, groups, 'Control', f.summary.referenceGroup),
  'difference without donors': donorDifference({B1:f.donorSummaries.B1!.slice(1)}, groups, 'Control', f.summary.referenceGroup),
  'switches by group': switchesByGroup(f.groupTransitions, groups, f.summary, 'TL0259'),
  'mix by condition': mixByCondition(f.conditionMix, min),
  'cell map': cellMap(f.cells),
  'cell map, background none': cellMap({...f.cells, background:[], backgroundStatus:'none'}),
  'cell map, background withheld': cellMap({...f.cells, background:[], backgroundStatus:'withheld'}),
  'cell map, empty background': cellMap({...f.cells, background:[]}),
  'switches in the video': switchesInVideo(f.visitTransitions.items[0], f.summary, 'PX-18 · D0 · Control'),
  'switches in the video, missing': switchesInVideo(f.visitTransitions.items[1], f.summary),
  'measures by behaviour': measuresByBehaviour(f.measures),
  'measures, 400 cells': measuresByBehaviour(f.measures400),
};

/** Words and signs that name a test, a p- or q-value, a significance or an interval, in any spelling. */
const FORBIDDEN = [/\b[pq]\s*(=|<|>|≤|≥|&lt;|&gt;)/i, /\b[pq][\s-]?val/i, /\bt[\s-]?test/i, /wilcoxon/i, /mann[\s\-‐–—]*whitney/i,
  /kruskal/i, /\banova\b/i, /student/i, /signific/i, /confidence/i, /\bCI\b/, /\bSEM\b/, /±/, /\bSD\b/, /error_[xy]/, /\bFDR\b/, /\bBH\b/];
const forbidden = (text: string) => FORBIDDEN.filter(r => r.test(text)).map(String);

describe('rules every behaviour figure keeps', () => {
  it('catches every spelling of a test or a p-value (the guard itself)', () => {
    for (const bad of ['p=0.04', 'q≤0.05', 'Mann–Whitney U', 'Mann-Whitney', 'P < .05', 'p-value', 'Student t-test', 'Wilcoxon',
      'significant', '95% CI', 'mean ± SD', 'q &lt; 0.05', '"error_y":{}'])
      expect(forbidden(bad), bad).not.toEqual([]);
    for (const good of ['Median change +6.0 percentage points', 'range (min to max)', 'step = 1', 'Crossed dot: low sample'])
      expect(forbidden(good), good).toEqual([]);
  });
  it('never names a test, a p-value, a q-value, significance or an interval, framed or not', () => {
    for (const [name, figure] of Object.entries(figures)) {
      expect(forbidden(JSON.stringify(figure)), name).toEqual([]);
      expect(forbidden(JSON.stringify(withBehaviourTitle(structuredClone(figure), name + ' card'))), name + ' framed').toEqual([]);
    }
  });
  it('knows only B1..B5 and colours them with Max\'s palette, with dark hover text', () => {
    expect(BEHAVIOUR_COLOURS).toEqual({B1:'#E8E654', B2:'#5EC468', B3:'#C780CF', B4:'#DB5390', B5:'#5DACF5'});
    for (const [name, figure] of Object.entries(figures)) {
      expect(JSON.stringify(figure), name).not.toMatch(/B[06-9]/);
      for (const t of figure.data.filter(t => /^B[1-5]$/.test(t.name ?? ''))) {
        expect(t.marker?.color ?? t.fillcolor, name + ' ' + t.name).toBe(BEHAVIOUR_COLOURS[t.name as keyof typeof BEHAVIOUR_COLOURS]);
        expect(t.hoverlabel?.font?.color, name + ' ' + t.name).toBe(INK);
      }
    }
  });
  it('never draws a hollow mark: the low mark is a crossed dot with an ink line, never the colour of B1', () => {
    for (const [name, figure] of Object.entries(figures)) expect(JSON.stringify(figure), name).not.toContain('-open');
    const b1 = figures['one dot per patient, B1'].data.find(t => stripOf(t)?.startsWith('Hospitalized control') && t.meta.mark === 'points')!;
    expect(b1.marker.symbol).toEqual(['circle','circle-x']);
    expect(b1.marker.line.color).toBe(INK);
    expect(b1.marker.line.width[1]).toBeGreaterThan(1);
  });
  it('labels track plots "Track behaviour" and window plots "Window behaviour"', () => {
    for (const name of ['mix across visits','mix by group','mix by condition','cell map'])
      expect(figures[name].layout.legend.title.text, name).toBe('Track behaviour');
    expect(texts(figures['measures by behaviour'])[0]).toContain('by track behaviour');
    for (const name of ['switches per visit','switches by group','switches in the video']) {
      expect(figures[name].layout.yaxis.title.text, name).toBe(WINDOW_FROM);
      expect(texts(figures[name])[0], name).toMatch(/^Window behaviours, not track behaviours/);
    }
  });
  it('draws every figure the same way twice (snapshots)', () => {
    for (const [name, figure] of Object.entries(figures)) expect(JSON.stringify(figure)).toMatchSnapshot(name);
  });
  it('keeps the room of every note line under the title (the follow-up withTitle keeps one)', () => {
    const base = groupDots(f.groupPoints, groups, 'B3', 'TL0259', min), lines = texts(base).length - 1;
    const titled = withBehaviourTitle(base, 'One dot per patient');
    expect(lines).toBe(5); // the low key, the range key, two too-small notes, Diagnosis pending
    expect(titled.layout.margin.t).toBe(52 + 14 * lines);
    expect(titled.layout.title.text).toBe('One dot per patient');
    const one = mixByCondition(f.conditionMix.slice(0,1), min);
    expect(withBehaviourTitle(structuredClone(one), 'Mix').layout.margin.t).toBe(withTitle(structuredClone(one), 'Mix').layout.margin.t);
  });
  it('says how tall a card must be for its plot to keep room under the notes', () => {
    const response = withBehaviourTitle(structuredClone(figures['response to the condition']), 'Response');
    expect(minCardHeight(response)).toBe(response.layout.margin.t + response.layout.margin.b + 140);
    for (const [name, figure] of Object.entries(figures)) expect(minCardHeight(figure), name).toBeLessThanOrEqual(480);
  });
  it('formats shares and changes in percent and points, at one decimal, with a true minus sign', () => {
    expect([decimal(12.345), decimal(-1.04, true), decimal(3.2, true), decimal(-0.04, true)]).toEqual(['12.3','−1.0','+3.2','0.0']);
    expect(medianLine({n:3, median:.06, min:-.09, max:.07}, 'change')).toBe('Median change +6.0 · range −9.0 to +7.0 percentage points · n = 3');
    expect(medianLine({n:4, median:.235, min:.18, max:.3}, 'share')).toBe('Median 23.5 % · range 18.0 to 30.0 % · n = 4');
    expect(medianLine({n:1, median:null, min:null, max:null}, 'share')).toBe('n = 1: drawn alone, no median or range');
  });
  it('shows the API note whenever it has one, else only the exact Atlas sentence below 3', () => {
    expect(TOO_SMALL).toBe('A group has fewer than 3 people: shown, but too small to test.');
    expect(summaryNote({n:0, note:'No patient at this visit.'})).toBe('No patient at this visit.');
    expect(summaryNote({n:5, note:'API note'})).toBe('API note');
    expect([summaryNote({n:1, note:null}), summaryNote({n:2, note:null}), summaryNote({n:3, note:null}), summaryNote({n:0, note:null})])
      .toEqual([TOO_SMALL, TOO_SMALL, null, null]);
  });
});

describe('level 3: the same patient over visits', () => {
  it('stacks the mix to 100 % by numbered day, marks a low draw under its day and counts an undated one apart', () => {
    const figure = figures['mix across visits'];
    expect(figure.data.map(t => t.name)).toEqual(['B1','B2','B3','B4','B5']);
    expect(trace(figure, 'B1')!.x).toEqual([0,2,5]);
    for (const i of [0,1,2]) expect(figure.data.reduce((sum, t) => sum + t.y[i], 0)).toBeCloseTo(100, 9);
    expect(trace(figure, 'B2')!.y[0]).toBe(30);
    expect(trace(figure, 'B1')!.line.color).toBe(INK); // the yellow area has an ink edge
    expect(figure.layout.xaxis.ticktext).toEqual(['D0<br>200 cells','D2<br>25 cells<br>low','D5<br>200 cells']);
    expect(figure.layout.shapes).toEqual([expect.objectContaining({x0:2, x1:2, y0:0, y1:100, layer:'above'})]);
    // No "low" label on the plot's top edge, where the note lines are.
    expect(notes(figure).filter(a => a.yref === 'y' && a.y === 100)).toEqual([]);
    expectSaid(figure, [LOW_VISIT_KEY(min), '1 undated draw is not on the day axis']);
  });
  it('shows a missing visit as missing, never as zero, and breaks the area there', () => {
    const figure = figures['mix across visits, D2 missing'];
    expect(figure.data.map(t => t.type)).toEqual(Array(10).fill('bar'));
    expect(figure.data.map(t => t.x[0])).toEqual([0,0,0,0,0,5,5,5,5,5]);
    expect(figure.data.flatMap(t => t.x)).not.toContain(2);
    expect(notes(figure).find(a => a.text === 'missing')).toMatchObject({x:2, xref:'x'});
  });
  it('shows a withheld or unexported day as "no behaviour" with its reason, an absent one as missing', () => {
    const figure = figures['mix across visits, no behaviour'];
    expect(figure.layout.xaxis.tickvals).toEqual([0,2,5,7,9]); // D7 and D9 come from the rows, in day order
    const mark = (x: number) => notes(figure).find(a => a.xref === 'x' && a.x === x)?.text;
    expect([mark(2), mark(5), mark(7), mark(9)]).toEqual(['no behaviour','no behaviour','no behaviour','missing']);
    expectSaid(figure, [
      'D2: no behaviour, the Atlas withheld this draw: its movies link to different samples',
      'D5: no behaviour, nothing exported: a condition is still pending in the Atlas (2)',
      'D7: no behaviour yet']);
    expect(texts(figure).join(' ')).not.toMatch(/samples_differ|condition_pending/);
    expect(reasonWords('not_a_code')).toBe('(not_a_code)');
  });
  it('draws patient trajectories that break at a missing visit, with hover in percent and cells', () => {
    const figure = figures['patient trajectories'];
    expect(figure.layout.yaxis.title).toBe('Share of cells (%)');
    expect(figure.layout.xaxis.tickvals).toEqual([0,2,5]);
    expect(figure.layout.xaxis.ticktext).toEqual(['D0<br>n = 4','D2<br>n = 2','D5<br>n = 2']);
    const patients = figure.data.filter(t => t.meta?.patient);
    const px12 = patients.find(t => t.meta.patient === 'PX-12')!;
    expect(px12.x).toEqual([0,2,5]);
    expect(px12.y.map((v: number|null) => v === null ? null : Number(v.toFixed(9)))).toEqual([22,null,28]); // the line breaks at D2
    expect(px12.connectgaps).not.toBe(true);
    expect(px12.hovertemplate).toBe('%{meta.patient} · %{text}<br>B2 %{y:.1f} % · %{customdata[0]} cells%{customdata[1]}<extra></extra>');
    expect(patients.flatMap(t => t.x).every((x: number) => [0,2,5].includes(x))).toBe(true);
  });
  it('draws the API medians as a line and the ranges as plain lines from min to max, over the patients', () => {
    const figure = figures['patient trajectories'];
    const median = trace(figure, 'Median')!, range = trace(figure, 'Range (min to max)')!;
    expect(median.y.map((v: number) => Number(v.toFixed(9)))).toEqual([23.5, 34, 34.5]);
    expect(range.x).toEqual([0,0,null,2,2,null,5,5,null]);
    expect(range.y.map((v: number|null) => v === null ? null : Number(v.toFixed(9)))).toEqual([18,30,null,32,36,null,28,41,null]);
    expect(range.mode).toBe('lines');
    const last = Math.max(...figure.data.flatMap((t,i) => t.meta?.patient ? [i] : []));
    expect(figure.data.indexOf(range)).toBeGreaterThan(last);
    expect(figure.data.indexOf(median)).toBeGreaterThan(last);
    expectSaid(figure, ['D2, D5: ' + TOO_SMALL, TRAJECTORY_KEY]);
  });
  it('marks a low sample with the crossed dot and keeps the first draw of a day', () => {
    const figure = figures['patient trajectories'];
    const patients = figure.data.filter(t => t.meta?.patient);
    const px13 = patients.find(t => t.meta.patient === 'PX-13')!;
    expect(px13.y).toEqual([25,32,null]);
    expect(px13.marker.symbol).toEqual(['circle','circle-x','circle']);
    expect(px13.marker.line).toMatchObject({color:INK});
    expect(patients.find(t => t.meta.patient === 'PX-14')!.y).toEqual([18,null,null]);
    expect(patients.find(t => t.meta.patient === 'PX-11')!.line.color).toBe('#123456');
    expectSaid(figure, [lowKey(min), '1 undated draw is not on the day axis']);
  });
  it('draws one patient alone, with no median, and keeps the API note of a day with no patient', () => {
    const figure = figures['patient trajectories, one patient'];
    expect(figure.data.filter(t => t.meta?.patient).map(t => t.meta.patient)).toEqual(['PX-13']);
    expect(trace(figure, 'Median')).toBeUndefined();
    expectSaid(figure, ['D0, D2: one patient, no median or range · ' + TOO_SMALL, 'D5: No patient at this visit.']);
  });
  it('draws the change from D0 with D0 as squares, the later day as circles, low samples crossed on both ends', () => {
    const figure = figures['change from D0'];
    expect(texts(figure)[0]).toBe('B2 · Median change +6.0 · range −9.0 to +7.0 percentage points · n = 3');
    const [d0, d2] = figure.data.slice(-2);
    expect([d0.name, d2.name]).toEqual(['D0','D2']);
    expect(figure.layout.yaxis.categoryarray).toEqual(['PX-16','PX-11','PX-13']);
    expect(d0.marker.symbol).toEqual(['square-x','square','square']); // PX-16 had 20 cells at D0
    expect(d2.marker.symbol).toEqual(['circle','circle','circle-x']); // PX-13 had 25 cells at D2
    expect(d2.hovertemplate).toContain('%{x:.1f} %');
    expect(d2.hovertemplate).toContain('percentage points');
    expect(d2.x[0]).toBeCloseTo(31, 9);
    expect(figure.layout.yaxis.automargin).toBe(true);
    expect(said(figure)).toContain(lowKey(min));
  });
  it('shows one pair alone and two pairs with their note, and says when there is no pair', () => {
    expectSaid(figures['change from D0, one pair'], ['B2 · n = 1: drawn alone, no median or range', TOO_SMALL]);
    expect(said(figures['change from D0, two pairs'])).toContain(TOO_SMALL);
    expect(plain(figures['change from D0, no pair'])).toContain('No patient has a value at both D0 and D5');
  });
  it('draws one matrix per day, row shares only where the row has windows, missing as missing', () => {
    const figure = figures['switches per visit'];
    expect(figure.data).toHaveLength(1);
    const [heat] = figure.data;
    expect(heat.z[0][0]).toBeCloseTo(12 / 18 * 100, 9);
    expect(heat.z[3]).toEqual([null,null,null,null,null]);
    expect(heat.hovertemplate).toContain('window transitions');
    expectSaid(figure, ['D0','D2','D5','no windows', 'Window behaviours, not track behaviours', '9-frame windows · smoothing on',
      'D2: missing · No draw at this visit', 'D5: missing · ' + missingText('window_settings_unknown'), '1 undated draw is not on the day axis']);
    expect(texts(figure).filter(t => t === 'missing')).toHaveLength(2);
    expect(windowNote(f.summary)).toBe('Window behaviours, not track behaviours · 9-frame windows · smoothing on');
    expect(rowShares([[0,0,0,0,0]])[0]).toEqual([null,null,null,null,null]);
  });
  it('puts the From labels on the first drawn panel when the first visit is missing', () => {
    const {layout} = figures['switches per visit, first missing'];
    expect(layout.yaxis.showticklabels).toBe(false);
    expect(layout.yaxis3.showticklabels).toBe(true);
    expect(layout.yaxis3.title.text).toBe(WINDOW_FROM);
    expect(layout.yaxis3.visible).toBe(true);
  });
  it('keeps sixteen days in order in rows of panels whose domains never reverse or overlap', () => {
    const figure = figures['switches over sixteen days'], {layout} = figure;
    const axes = Array.from({length:16}, (_,i) => [layout['xaxis' + (i ? i + 1 : '')], layout['yaxis' + (i ? i + 1 : '')]]);
    for (const [x, y] of axes) {
      expect(x.domain[0]).toBeGreaterThanOrEqual(0); expect(x.domain[1]).toBeLessThanOrEqual(1); expect(x.domain[1] - x.domain[0]).toBeGreaterThan(.1);
      expect(y.domain[0]).toBeGreaterThanOrEqual(0); expect(y.domain[1]).toBeLessThanOrEqual(1); expect(y.domain[1]).toBeGreaterThan(y.domain[0]);
    }
    for (let i = 1; i < 16; i++) if (axes[i][1].domain[0] === axes[i - 1][1].domain[0])
      expect(axes[i][0].domain[0]).toBeGreaterThan(axes[i - 1][0].domain[1]);
    expect(figure.data).toHaveLength(11);
    expect(texts(figure).filter(t => /^D\d+$/.test(t))).toEqual(f.manyDays.map(d => d.label));
    // The first drawn panel of each row carries the From labels.
    expect(axes.flatMap(([,y],i) => y.showticklabels ? [i] : [])).toEqual([0,6,12]);
    expect(dayAxis([{label:'D5',day:5}], [2,5]).map(d => d.label)).toEqual(['D2','D5']);
  });
});

describe('level 2: groups of patients', () => {
  it('stacks each group to 100 % with its subjects, counts Diagnosis pending apart with its n', () => {
    const figure = figures['mix by group'];
    expect(figure.data[0].x).toEqual(['Healthy<br>donor<br>n = 5','Hospitalized<br>control<br>n = 2','Severe<br>sepsis<br>n = 5','Septic shock<br>n = 4']);
    expect(figure.data[0].marker.pattern.shape).toEqual(['','','','/']);
    expectSaid(figure, ['Hatched: the group includes a low sample (< 30 cells)',
      'Hospitalized control: ' + TOO_SMALL, 'Diagnosis pending: 3 patients counted apart (not a group)']);
    expect(texts(figure)[0]).toContain('Mean of the patients\' shares');
    expect(texts(figure)[0]).not.toContain('Pooled');
    for (let i = 0; i < 4; i++) expect(figure.data.reduce((s, t) => s + t.y[i], 0)).toBeCloseTo(100, 9);
    // The bar is the API's mean of shares (counts are null on group rows), never recomputed from cells.
    expect(figure.data[1].y[0]).toBeCloseTo(36, 9);
    expect(figure.data[0].hovertemplate[0]).toContain('mean of the patients');
    expect(figure.layout.annotations.some((a: {text?: string}) => a.text === 'no cells')).toBe(false);
  });
  it('draws one dot per patient, then the API median bar and range line over the dots where n >= 2', () => {
    const figure = figures['one dot per patient'];
    const marks = (strip: string) => figure.data.filter(t => stripOf(t)?.startsWith(strip)).map(t => t.meta.mark);
    expect(marks('Healthy donor')).toEqual(['points','edge','range','edge','median']);
    expect(marks('Severe sepsis')).toEqual(['points']);
    const lastPoints = Math.max(...figure.data.flatMap((t,i) => t.meta?.mark === 'points' ? [i] : []));
    const firstSummary = figure.data.findIndex(t => t.meta?.mark === 'range');
    expect(firstSummary).toBeGreaterThan(lastPoints);
    const median = figure.data.find(t => stripOf(t)?.startsWith('Septic shock') && t.meta.mark === 'median')!;
    expect(median.y[0]).toBeCloseTo(34, 9);
    expect(median.hovertemplate).toContain('range (min to max) %{customdata[1]:.1f} % to %{customdata[2]:.1f} %');
    expect(figure.data.some(t => t.error_y || t.error_x)).toBe(false);
    expect(figure.layout.xaxis.ticktext).not.toContain('Diagnosis pending<br>n = 1');
    expectSaid(figure, ['Hospitalized control, Severe sepsis: ' + TOO_SMALL,
      'Diagnosis pending: 1 patient counted apart (not a group)', lowKey(min), RANGE_KEY]);
  });
  it('gives each group of the response its own median change, range and note, never a pooled one', () => {
    const figure = figures['response to the condition'];
    expect(figure.layout.yaxis.categoryarray).toEqual(['PX-02 · Healthy donor','PX-01 · Healthy donor','PX-16 · Septic shock','PX-18 · Septic shock']);
    expect(figure.data.slice(-2).map(t => t.name)).toEqual(['Control','TL0259']);
    expectSaid(figure, [
      'Healthy donor: median change +4.0 · range +2.0 to +6.0 percentage points · n = 2', 'Healthy donor: ' + TOO_SMALL,
      'Septic shock: median change +1.0 · range −5.0 to +7.0 percentage points · n = 2', 'Septic shock: API note: Septic shock has 2 people.',
      'Diagnosis pending: 1 patient counted apart (not a group)', lowKey(min)]);
    expect(texts(figure).join(' ')).not.toContain('n = 5'); // the pooled summary, which includes Diagnosis pending
    expect(figure.data.at(-1)!.marker.symbol).toEqual(['circle','circle','circle-x','circle']); // PX-16 had 18 cells in TL0259
  });
  it('keeps a long condition label inside the card when there is no pair', () => {
    const empty = notes(figures['response, long condition, no pair']).find(a => a.x === .5 && a.y === .5)!;
    expect(empty.text.replaceAll('<br>',' ')).toBe('No patient has Control and ' + LONG + ' in one draw');
    for (const line of empty.text.split('<br>')) expect(line.length).toBeLessThanOrEqual(36);
  });
  it('draws group median minus the reference group median in points, with both n in every cell and each side\'s note', () => {
    const figure = figures['difference from healthy donors'], [heat] = figure.data;
    expect(heat.x).toEqual(['B1','B2','B3','B4','B5']);
    expect(heat.y).toEqual(['Hospitalized control','Severe sepsis','Septic shock']);
    expect(heat.z[2][1]).toBeCloseTo(-20, 9);
    expect(heat.z[1][1]).toBeNull();
    expect(heat.text[2][1]).toBe('−20.0<br>n 2 vs 5');
    expect(heat.text[1][1]).toBe('n 1 vs 5');
    expect(heat.zmid).toBe(0);
    expect(heat.colorbar.title.text).toBe('Percentage<br>points');
    expect(texts(figure)[0]).toBe('Group median − healthy donor median');
    expectSaid(figure, ['Blank: fewer than 2 patients on a side', 'Severe sepsis (B2), Septic shock: ' + TOO_SMALL, 'Diagnosis pending: 2 patients counted apart (not a group)']);
    expect(said(figures['difference, two healthy donors'])).toContain('Healthy donor, Severe sepsis (B2), Septic shock: ' + TOO_SMALL);
    const without = figures['difference without donors'];
    expect([without.data[0].y, without.data[0].z]).toEqual([[], []]);
    expect(said(without)).toContain('No healthy donor median to compare with');
    expect(said(without)).not.toContain('Blank: fewer than 2 patients on a side');
  });
  it('draws the switches by group: the API medians per cell, missing samples and notes counted apart', () => {
    const figure = figures['switches by group'];
    expect(figure.data).toHaveLength(3); // Severe sepsis has no patient with transitions; Diagnosis pending is not a panel
    expect(figure.data[0].z[0][0]).toBeCloseTo(60, 9);
    expect(figure.data[0].customdata[0][0].map((v: number) => Number(v.toFixed(9)))).toEqual([50, 70]);
    expect(figure.data[0].hovertemplate).toContain('range (min to max)');
    expectSaid(figure, ['no windows',
      'Samples without transitions, counted apart: Hospitalized control 1, Severe sepsis 2', 'Hospitalized control: ' + TOO_SMALL,
      'Severe sepsis: No patient with transitions in this group.',
      'Diagnosis pending: 1 patient counted apart (not a group)']);
    expect(texts(figure)).toContain('no patient');
    expect(figure.layout.xaxis.title.text).toBe('Healthy<br>donor<br>n = 5'); // under the matrix, clear of the notes
  });
});

describe('level 1: one patient at one visit', () => {
  it('stacks each condition to 100 %, hatches low samples and says when a condition has no cells', () => {
    const figure = figures['mix by condition'];
    expect(figure.data[0].x).toEqual(['Control<br>300 cells','TL0259<br>1 cell','LTB4+fMLP<br>0 cells']);
    expect(figure.data[0].y[2]).toBeNull();
    expect(figure.data[0].marker.pattern.shape).toEqual(['','/','/']);
    expectSaid(figure, ['no cells','Hatched: low sample (< 30 cells)']);
    expect(said(mixByCondition([f.conditionMix[0], f.conditionMix[2]], min))).not.toContain('Hatched: low sample (< 30 cells)');
  });
  it('draws the cells over the grey atlas, counts the cells without a position and names the cap', () => {
    const figure = figures['cell map'];
    expect(figure.data.map(t => t.name)).toEqual(['Atlas','B1','B2','B3','B4','B5']);
    expect(trace(figure,'Atlas')!.marker.color).not.toBe(BEHAVIOUR_COLOURS.B1);
    expect(trace(figure,'B5')!.x).toEqual([2.2]);
    expect(texts(figure)).toEqual(['6 of 8 cells on the map · of up to 400 cells per sample','2 cells have no map position']);
    expect(figure.layout.yaxis.scaleanchor).toBe('x');
    expect(said(cellMap({...f.cells, background:[{behaviour:'B1', x:Number.NaN, y:1}]}))).toContain('Atlas background unavailable');
  });
  it('says the atlas background is unavailable, keeping none and withheld apart', () => {
    for (const name of ['cell map, background none','cell map, background withheld','cell map, empty background'])
      expect(figures[name].data.map(t => t.name)).not.toContain('Atlas');
    expectSaid(figures['cell map, background none'], ['Atlas background unavailable',
      'The Atlas has no atlas cells to draw behind this map']);
    expectSaid(figures['cell map, background withheld'], ['Atlas background unavailable',
      'The Atlas withheld the atlas background (an atlas cell had a behaviour outside B1..B5)']);
    expect(said(figures['cell map, background withheld'])).not.toContain('The Atlas has no atlas cells to draw behind this map');
    expect(said(figures['cell map, empty background'])).toContain('Atlas background unavailable');
    expect(backgroundNote('ok', 5)).toEqual([]);
  });
  it('draws the switches in one video, and a missing item as missing with its reason', () => {
    expect(figures['switches in the video'].data).toHaveLength(1);
    expect(said(figures['switches in the video'])).toContain('PX-18 · D0 · Control');
    expect(figures['switches in the video, missing'].data).toHaveLength(0);
    expect(plain(figures['switches in the video, missing']).join(' '))
      .toContain('Not available: the movies of this draw were analysed with other (or unknown) window settings');
  });
  it('draws each measure by behaviour with the API median and range, never its own', () => {
    const figure = figures['measures by behaviour'];
    // B1 has 5 cells, one without a value (CANDASTRA-10): counted in the column, never drawn.
    expect(figure.layout.xaxis.ticktext).toEqual(['B1<br>5 cells (1 without a value)','B2<br>2 cells','B3<br>1 cell','B4<br>0 cells','B5<br>4 cells']);
    expect(figure.layout.yaxis.title).toBe('MeanVelocity');
    const b1 = figure.data.find(t => t.meta?.strip === 'B1<br>5 cells (1 without a value)' && t.meta.mark === 'median')!;
    expect(b1.y[0]).toBeCloseTo(1.15, 9);
    expect(figure.data.filter(t => t.meta?.strip === 'B3<br>1 cell').map(t => t.meta.mark)).toEqual(['points']);
    expectSaid(figure, ['Units not confirmed', RANGE_KEY, '1 cell without a value']);
    expect(JSON.stringify(figure)).not.toMatch(/µm|um\/|\/min\b|\bpx\b/);
    // The API's statistics, as given: a median the values alone would not give is drawn as sent.
    const sent = measuresByBehaviour({...f.measures, byBehaviour:f.measures.byBehaviour.map(r => r.behaviour === 'B5' ? {...r, median:3.33} : r)});
    expect(sent.data.find(t => t.meta?.strip === 'B5<br>4 cells' && t.meta.mark === 'median')!.y[0]).toBe(3.33);
  });
  it('says "Units not confirmed" whenever the API gives no units note', () => {
    expect(said(measuresByBehaviour({...f.measures, unitsNote:null}))).toContain('Units not confirmed');
    expect(said(measuresByBehaviour({...f.measures, unitsNote:'Units from the Atlas'}))).toContain('Units from the Atlas');
  });
  it('writes small measures at four significant digits and keeps the summary readable over 400 cells', () => {
    const figure = figures['measures, 400 cells'];
    const points = figure.data.filter(t => t.meta?.mark === 'points');
    expect(points.map(t => t.x.length)).toEqual([120,90,80,70,40]);
    expect(points[0].hovertemplate).toContain('%{y:.4~g}');
    expect(points[0].marker.size).toBeLessThan(7);
    const median = figure.data.find(t => t.meta?.mark === 'median')!;
    expect(median.hovertemplate).toContain('%{customdata[0]:.4~g}');
    const lastPoints = Math.max(...figure.data.flatMap((t,i) => t.meta?.mark === 'points' ? [i] : []));
    expect(figure.data.findIndex(t => t.meta?.mark === 'edge')).toBeGreaterThan(lastPoints);
    expect(said(figure)).toContain('Units not confirmed');
  });
  it('spreads up to 400 dots across the column with no randomness and no two in one place', () => {
    expect([spread(0,1), spread(0,2), spread(1,2)]).toEqual([0,-.22,.22]);
    const xs = Array.from({length:400}, (_,j) => spread(j,400));
    expect(new Set(xs.map(x => x.toFixed(6))).size).toBe(400);
    expect(Math.min(...xs)).toBeLessThan(-.2);
    expect(Math.max(...xs)).toBeGreaterThan(.2);
    expect(xs.every(x => Math.abs(x) <= .22)).toBe(true);
    expect(Array.from({length:400}, (_,j) => spread(j,400))).toEqual(xs);
  });
});
