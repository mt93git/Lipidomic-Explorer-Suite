// The behaviour chart builders on the synthetic P4/P5 answers of fixtures.ts: one structural check and one snapshot per
// builder, the edge cases (n = 1, n = 2, missing transitions, an empty background, low samples), and the campaign rules:
// only B1..B5 in Max's colours, median and range only, never a test name or a p-value.
import { describe, expect, it } from 'vitest';
import type { Figure } from '../editor/applyEditor';
import { changeFromD0, mixAcrossVisits, visitTrajectories } from './visits';
import { conditionResponse, donorDifference, groupDots, mixByGroup } from './groups';
import { backgroundNote, cellMap, measuresByBehaviour, medianRange, mixByCondition } from './sample';
import { missingText, rowShares, switchesByVisit, switchesInVideo, windowNote } from './transitions';
import { BEHAVIOUR_COLOURS, decimal, medianLine, spread, withBehaviourTitle } from './style';
import { withTitle } from '../followUpCharts/frame';
import * as f from './fixtures';

const texts = (figure: Figure): string[] => (figure.layout.annotations ?? []).map((a: {text: string}) => a.text);
const trace = (figure: Figure, name: string) => figure.data.find(t => t.name === name);
const days = f.summary.days, min = f.summary.minCells;

const figures: Record<string, Figure> = {
  'mix across visits': mixAcrossVisits(f.visitMix, days, min),
  'mix across visits, D2 missing': mixAcrossVisits(f.visitMixMissing, days, min),
  'patient trajectories': visitTrajectories(f.visitPoints, days, 'B2', min, {'PX-11':'#123456'}),
  'change from D0': changeFromD0(f.changePairs, 'B2', 'D2'),
  'change from D0, one pair': changeFromD0(f.changeOnePair, 'B2', 'D2'),
  'change from D0, two pairs': changeFromD0(f.changeTwoPairs, 'B2', 'D2'),
  'change from D0, no pair': changeFromD0({pairs:[], summary:{n:0, median:null, min:null, max:null, note:null}}, 'B2', 'D5'),
  'switches per visit': switchesByVisit(f.visitTransitions, days, f.summary),
  'mix by group': mixByGroup(f.groupMix, min, 'TL0259'),
  'one dot per patient': groupDots(f.groupPoints, f.summary.groups, 'B3', 'TL0259', min),
  'response to the condition': conditionResponse(f.responsePairs, f.summary.groups, 'B3', 'Control', 'TL0259'),
  'difference from healthy donors': donorDifference(f.donorSummaries, f.summary.groups, 'Control'),
  'difference without donors': donorDifference({B1:f.donorSummaries.B1!.slice(1)}, f.summary.groups, 'Control'),
  'mix by condition': mixByCondition(f.conditionMix, min),
  'cell map': cellMap(f.cells),
  'cell map, background none': cellMap({...f.cells, background:[], backgroundStatus:'none'}),
  'cell map, background withheld': cellMap({...f.cells, background:[], backgroundStatus:'withheld'}),
  'cell map, empty background': cellMap({...f.cells, background:[]}),
  'switches in the video': switchesInVideo(f.visitTransitions.items[0], f.summary, 'PX-18 · D0 · Control'),
  'switches in the video, missing': switchesInVideo(f.visitTransitions.items[1], f.summary),
  'measures by behaviour': measuresByBehaviour(f.measures),
};

describe('rules every behaviour figure keeps', () => {
  it('never names a test, a p-value, a q-value or significance', () => {
    for (const [name, figure] of Object.entries(figures)) {
      const json = JSON.stringify(figure);
      for (const word of ['p =', 'q =', 't-test', 'wilcoxon', 'significan', 'p-value', 'p <', 'q <'])
        expect(json.toLowerCase(), name + ' contains ' + word).not.toContain(word);
    }
  });
  it('knows only B1..B5 and colours them with Max\'s palette', () => {
    expect(BEHAVIOUR_COLOURS).toEqual({B1:'#E8E654', B2:'#5EC468', B3:'#C780CF', B4:'#DB5390', B5:'#5DACF5'});
    for (const [name, figure] of Object.entries(figures)) {
      expect(JSON.stringify(figure), name).not.toMatch(/B[06-9]/);
      for (const t of figure.data.filter(t => /^B[1-5]$/.test(t.name ?? '')))
        expect(t.marker?.color ?? t.line?.color, name + ' ' + t.name).toBe(BEHAVIOUR_COLOURS[t.name as keyof typeof BEHAVIOUR_COLOURS]);
    }
  });
  it('draws every figure the same way twice (snapshots)', () => {
    for (const [name, figure] of Object.entries(figures)) expect(JSON.stringify(figure)).toMatchSnapshot(name);
  });
  it('keeps the room of every note line under the title (the follow-up withTitle keeps one)', () => {
    const lines = (figure: Figure) => texts(figure).length;
    const titled = withBehaviourTitle(groupDots(f.groupPoints, f.summary.groups, 'B3', 'TL0259', min), 'One dot per patient');
    expect(lines(titled)).toBe(5); // the subtitle and four lines
    expect(titled.layout.margin.t).toBe(52 + 14 * 4);
    expect(titled.layout.title.text).toBe('One dot per patient');
    const plain = mixByCondition(f.conditionMix.slice(0,1), min);
    expect(withBehaviourTitle(structuredClone(plain), 'Mix').layout.margin.t).toBe(withTitle(structuredClone(plain), 'Mix').layout.margin.t);
  });
  it('formats shares and changes in percent and points, at one decimal, with a true minus sign', () => {
    expect([decimal(12.345), decimal(-1.04, true), decimal(3.2, true), decimal(-0.04, true)]).toEqual(['12.3','−1.0','+3.2','0.0']);
    expect(medianLine({n:3, median:.06, min:-.09, max:.07}, 'change')).toBe('Median change +6.0 points · range −9.0 to +7.0 points · n = 3');
    expect(medianLine({n:4, median:.235, min:.18, max:.3}, 'share')).toBe('Median 23.5 % · range 18.0 to 30.0 % · n = 4');
    expect(medianLine({n:1, median:null, min:null, max:null}, 'share')).toBe('n = 1: drawn alone, no median or range');
  });
});

describe('level 3: the same patient over visits', () => {
  it('stacks the mix to 100 % by numbered day, marks a low draw and counts an undated one apart', () => {
    const figure = figures['mix across visits'];
    expect(figure.data).toHaveLength(5);
    expect(figure.data.map(t => t.name)).toEqual(['B1','B2','B3','B4','B5']);
    expect(trace(figure, 'B1')!.x).toEqual([0,2,5]);
    const total = [0,1,2].map(i => figure.data.reduce((sum, t) => sum + t.y[i], 0));
    for (const value of total) expect(value).toBeCloseTo(100, 9);
    expect(trace(figure, 'B2')!.y[0]).toBe(30);
    expect(figure.layout.xaxis.ticktext).toEqual(['D0','D2','D5']);
    expect(texts(figure)).toContain('low');
    expect(texts(figure)).toContain('1 undated draw is not on the day axis');
  });
  it('shows a missing visit as missing, never as zero, and breaks the area there', () => {
    const figure = figures['mix across visits, D2 missing'];
    // D0 and D5 are not neighbours: each is a stacked bar on its own, nothing is drawn through D2.
    expect(figure.data.map(t => t.type)).toEqual(Array(10).fill('bar'));
    expect(figure.data.map(t => t.x[0])).toEqual([0,0,0,0,0,5,5,5,5,5]);
    expect(figure.data.flatMap(t => t.x)).not.toContain(2);
    expect(figure.layout.barmode).toBe('stack');
    expect(figure.layout.annotations.find((a: {text: string}) => a.text === 'missing')).toMatchObject({x:2, xref:'x'});
  });
  it('draws patient trajectories on the share axis with the API medians and ranges where n >= 2', () => {
    const figure = figures['patient trajectories'];
    expect(figure.layout.yaxis.title).toBe('Share of cells (%)');
    expect(figure.layout.xaxis.tickvals).toEqual([0,2,5]);
    const median = trace(figure, 'Median and range')!;
    expect(median.y[0]).toBeCloseTo(23.5, 9);
    expect(median.y[1]).toBeCloseTo(34, 9);
    expect(median.y[2]).toBeNull(); // n = 1 at D5: the point alone, no median
    expect(median.error_y.array[0]).toBeCloseTo(6.5, 9);
    expect(median.error_y.arrayminus[0]).toBeCloseTo(5.5, 9);
    expect(median.line.width).toBeGreaterThan(3);
    expect(texts(figure)).toContain('D2: Too small to compare: fewer than 3 patients');
    expect(texts(figure)).toContain('D5: one patient, no median or range · Too small to compare: fewer than 3 patients');
  });
  it('never puts an undated draw on the axis, draws a low sample hollow and keeps the first draw of a day', () => {
    const figure = figures['patient trajectories'];
    const patients = figure.data.filter(t => t.meta?.patient);
    expect(patients.flatMap(t => t.x).every((x: number) => [0,2,5].includes(x))).toBe(true);
    const px13 = patients.find(t => t.meta.patient === 'PX-13')!;
    expect(px13.x).toEqual([0,2]);
    expect(px13.marker.symbol).toEqual(['circle','circle-open']);
    expect(patients.find(t => t.meta.patient === 'PX-14')!.y).toEqual([18]);
    expect(patients.find(t => t.meta.patient === 'PX-11')!.line.color).toBe('#123456');
    expect(texts(figure)).toContain('Hollow: low sample (< 30 cells)');
    expect(texts(figure)).toContain('1 undated draw is not on the day axis');
  });
  it('draws the change from D0 with the paired drawing, the median change and range in the subtitle', () => {
    const figure = figures['change from D0'];
    expect(texts(figure)[0]).toBe('B2 · Median change +6.0 points · range −9.0 to +7.0 points · n = 3');
    expect(figure.data.slice(-2).map(t => t.name)).toEqual(['D0','D2']);
    expect(figure.layout.yaxis.categoryarray).toEqual(['PX-16','PX-11','PX-13']);
    expect(figure.data.at(-1)!.x[0]).toBeCloseTo(31, 9);
    expect(figure.layout.xaxis.title).toBe('Share of cells (%)');
  });
  it('shows one pair alone and two pairs with the too-small note, and says when there is no pair', () => {
    expect(texts(figures['change from D0, one pair'])).toContain('B2 · n = 1: drawn alone, no median or range');
    expect(texts(figures['change from D0, one pair'])).toContain('Too small to compare: fewer than 3 patients');
    expect(texts(figures['change from D0, two pairs'])).toContain('Too small: fewer than 3 subjects');
    expect(texts(figures['change from D0, no pair'])).toContain('No patient has B2 at both D0 and D5');
  });
  it('draws one matrix per day, row shares only where the row has windows, missing as missing', () => {
    const figure = figures['switches per visit'];
    expect(figure.data).toHaveLength(1);
    const [heat] = figure.data;
    expect(heat.z[0][0]).toBeCloseTo(12 / 18 * 100, 9);
    expect(heat.z[3]).toEqual([null,null,null,null,null]);
    const plain = texts(figure).map(t => t.replaceAll('<br>',' '));
    expect(plain).toEqual(expect.arrayContaining(['D0','D2','D5','no windows', windowNote(f.summary),
      'missing No draw at this visit', 'missing ' + missingText('window_settings_unknown'), '1 undated draw is not on the day axis']));
    expect(windowNote(f.summary)).toBe('Window behaviours, not track behaviours · 10-frame windows · smoothing on');
    expect(rowShares([[0,0,0,0,0]])[0]).toEqual([null,null,null,null,null]);
  });
});

describe('level 2: groups of patients', () => {
  it('stacks each group to 100 % with its subjects, hatches a low group and leaves Diagnosis pending out', () => {
    const figure = figures['mix by group'];
    expect(figure.data[0].x).toEqual(['Healthy donor<br>n = 5','Hospitalized control<br>n = 5','Severe sepsis<br>n = 5','Septic shock<br>n = 4']);
    expect(figure.data[0].marker.pattern.shape).toEqual(['','','','/']);
    expect(texts(figure)).toContain('Diagnosis pending is not a group and is not shown');
    for (let i = 0; i < 4; i++) expect(figure.data.reduce((s, t) => s + t.y[i], 0)).toBeCloseTo(100, 9);
  });
  it('draws one dot per patient, the API median bar and range where n >= 2, the point alone for n = 1', () => {
    const figure = figures['one dot per patient'];
    const marks = (strip: string) => figure.data.filter(t => t.meta?.strip?.startsWith(strip)).map(t => t.meta.mark);
    expect(marks('Healthy donor')).toEqual(['range','median','points']);
    expect(marks('Hospitalized control')).toEqual(['range','median','points']);
    expect(marks('Severe sepsis')).toEqual(['points']);
    const median = figure.data.find(t => t.meta?.strip?.startsWith('Septic shock') && t.meta.mark === 'median')!;
    expect(median.y[0]).toBeCloseTo(34, 9);
    const control = figure.data.find(t => t.meta?.strip?.startsWith('Hospitalized control') && t.meta.mark === 'points')!;
    expect(control.marker.symbol).toEqual(['circle','circle-open']);
    expect(figure.layout.xaxis.ticktext).not.toContain('Diagnosis pending<br>n = 1');
    expect(texts(figure)).toEqual(expect.arrayContaining(['Hospitalized control: Too small: fewer than 3 subjects',
      '1 patient with diagnosis pending not shown', 'Hollow: low sample (< 30 cells)']));
  });
  it('draws the response to the condition as pairs within one draw, by group, with the median change only', () => {
    const figure = figures['response to the condition'];
    expect(figure.layout.yaxis.categoryarray).toEqual(['PX-02 · Healthy donor','PX-01 · Healthy donor','PX-16 · Septic shock','PX-18 · Septic shock']);
    expect(figure.data.slice(-2).map(t => t.name)).toEqual(['Control','TL0259']);
    expect(texts(figure)[0]).toBe('B3 · Median change +4.0 points · range −5.0 to +7.0 points · n = 4');
    expect(texts(figure)).toContain('1 patient with diagnosis pending not shown');
  });
  it('draws group median minus donor median in points, blank where a median is missing', () => {
    const [heat] = figures['difference from healthy donors'].data;
    expect(heat.x).toEqual(['B1','B2','B3','B4','B5']);
    expect(heat.y).toEqual(['Hospitalized control','Severe sepsis','Septic shock']);
    expect(heat.z[2][1]).toBeCloseTo(-20, 9);
    expect(heat.z[1][1]).toBeNull();
    expect(heat.zmid).toBe(0);
    expect(heat.colorbar.title.text).toBe('Group − donors<br>(points)');
    expect(texts(figures['difference without donors'])).toContain('No healthy donor median to compare with');
  });
});

describe('level 1: one patient at one visit', () => {
  it('stacks each condition to 100 %, hatches low samples and says when a condition has no cells', () => {
    const figure = figures['mix by condition'];
    expect(figure.data[0].x).toEqual(['Control<br>300 cells','TL0259<br>20 cells','LTB4+fMLP<br>0 cells']);
    expect(figure.data[0].y[2]).toBeNull();
    expect(figure.data[0].marker.pattern.shape).toEqual(['','/','/']);
    expect(texts(figure)).toEqual(expect.arrayContaining(['no cells','Hatched: low sample (< 30 cells)']));
  });
  it('draws the cells over the grey atlas, counts the cells without a position and names the cap', () => {
    const figure = figures['cell map'];
    expect(figure.data.map(t => t.name)).toEqual(['Atlas','B1','B2','B3','B4','B5']);
    expect(trace(figure,'Atlas')!.marker.color).not.toBe(BEHAVIOUR_COLOURS.B1);
    expect(trace(figure,'B5')!.x).toEqual([2.2]);
    expect(texts(figure)).toEqual(['6 of 8 cells on the map · of up to 400 cells per sample','2 cells have no map position']);
    expect(figure.layout.yaxis.scaleanchor).toBe('x');
  });
  it('says the atlas background is unavailable, keeping none and withheld apart', () => {
    for (const name of ['cell map, background none','cell map, background withheld','cell map, empty background'])
      expect(figures[name].data.map(t => t.name)).not.toContain('Atlas');
    expect(texts(figures['cell map, background none'])).toEqual(expect.arrayContaining(['Atlas background unavailable',
      'The Atlas has no atlas cells to draw behind this map']));
    expect(texts(figures['cell map, background withheld'])).toEqual(expect.arrayContaining(['Atlas background unavailable',
      'The Atlas withheld the atlas background (an atlas cell had a behaviour outside B1..B5)']));
    expect(texts(figures['cell map, background withheld'])).not.toContain('The Atlas has no atlas cells to draw behind this map');
    expect(texts(figures['cell map, empty background'])).toContain('Atlas background unavailable');
    expect(backgroundNote('ok', 5)).toEqual([]);
  });
  it('draws the switches in one video, and a missing item as missing with its reason', () => {
    expect(figures['switches in the video'].data).toHaveLength(1);
    expect(texts(figures['switches in the video'])).toContain('PX-18 · D0 · Control');
    expect(figures['switches in the video, missing'].data).toHaveLength(0);
    expect(texts(figures['switches in the video, missing']).join(' ').replaceAll('<br>',' '))
      .toContain('Not available: the movies of this draw were analysed with other (or unknown) window settings');
  });
  it('draws each measure by behaviour with a median bar and a range line, the units note as given', () => {
    const figure = figures['measures by behaviour'];
    expect(figure.layout.xaxis.ticktext).toEqual(['B1<br>4 cells','B2<br>2 cells','B3<br>1 cells','B5<br>4 cells']);
    expect(figure.layout.yaxis.title).toBe('MeanVelocity');
    const b1 = figure.data.find(t => t.meta?.strip === 'B1<br>4 cells' && t.meta.mark === 'median')!;
    expect(b1.y[0]).toBeCloseTo(1.15, 9);
    expect(figure.data.filter(t => t.meta?.strip === 'B3<br>1 cells').map(t => t.meta.mark)).toEqual(['points']);
    expect(texts(figure)).toEqual(expect.arrayContaining(['Units not confirmed','1 cell has no value']));
    expect(JSON.stringify(figure)).not.toMatch(/µm|um\/|min\b|px/);
    expect(measuresByBehaviour({...f.measures, unitsNote:null}).layout.annotations.map((a: {text: string}) => a.text))
      .toEqual(['MeanVelocity by behaviour · median and range of up to 400 cells per sample','1 cell has no value']);
  });
  it('takes the median and range of section 11 and spreads the dots with no randomness', () => {
    expect(medianRange([3,1,2])).toEqual({median:2, min:1, max:3});
    expect(medianRange([4,1,3,2])).toEqual({median:2.5, min:1, max:4});
    expect(medianRange([1])).toBeNull();
    expect([spread(0,1), spread(0,2), spread(1,2)]).toEqual([0,-.22,.22]);
    expect(spread(7,400)).toBe(spread(7,400));
  });
});
