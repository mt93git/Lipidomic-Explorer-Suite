// Byte-for-byte guard of the lipid follow-up figures. The behaviour charts (src/behaviourCharts) reuse the drawing of
// trajectories.ts, pairedChange.ts and heatmap.ts; these snapshots, taken before that reuse, must never change with it.
// Each figure is compared as its JSON text, so a reordered key or a new default fails as surely as a changed value.
import { expect, it } from 'vitest';
import { heatmap } from './heatmap';
import { chooseFeature } from './model';
import { trajectories, trajectoryLens } from './trajectories';
import { pairedChange, pairedLens, pairsFor } from './pairedChange';
import { withLensNotes, withTitle } from './frame';
import { mockFollowUpChange, mockFollowUpInfo, mockFollowUpTrajectories } from '../mock/followUp';
import { mockDatasets } from '../mock/dataset';
import type { Session } from '../api/types';

// The mock answers of the follow-up dataset's first release (P01–P08 at BL, D7, Day 28 and Relapse).
const session = {sessionId:'mock-followup', dataset:{adminDatasetId:mockDatasets[1].adminDatasetId}} as Session;
const info = mockFollowUpInfo(session);
const neutral = '#141b24', colours = {P01:'#e41a1c', P02:'#377eb8', P03:'#4daf4a'};
const bytes = (figure: unknown) => JSON.stringify(figure);

for (const level of ['class','lipid'] as const) for (const test of ['t','wilcoxon'] as const) {
  const rows = mockFollowUpChange(info, {level, reference:'BL', test}).rows;
  const feature = chooseFeature(rows);
  const points = mockFollowUpTrajectories(info, {level, feature}).points;
  const featureRows = rows.filter(r => r.feature === feature);
  const days = info.timepoints.filter(v => v.label !== 'BL').map(v => v.label);

  it(`keeps the trajectories figures byte for byte (${level}, ${test})`, () => {
    for (const mode of ['value','change'] as const) {
      const figure = trajectories(info, points, featureRows, mode, colours, neutral);
      expect(bytes(figure)).toMatchSnapshot(mode);
      expect(bytes(trajectoryLens(figure, {day:'Relapse', patient:'P01'}, .45, neutral))).toMatchSnapshot(mode + ' lens');
    }
    expect(bytes(trajectories(info, [], [], 'value', colours, neutral))).toMatchSnapshot('no values');
    expect(bytes(trajectories(info, points.filter(p => p.day !== null), featureRows, 'change', {}, neutral))).toMatchSnapshot('dated only');
  });

  it(`keeps the paired change figures byte for byte (${level}, ${test})`, () => {
    for (const day of days) {
      const pairs = pairsFor(points, 'BL', day), row = featureRows.find(r => r.timepoint === day);
      for (const inference of [true,false]) {
        const figure = pairedChange(pairs, row, inference, test, 'BL', day, neutral);
        expect(bytes(figure)).toMatchSnapshot(day + ' ' + inference);
        expect(bytes(pairedLens(figure, {day, patient:'P01'}, .45))).toMatchSnapshot(day + ' ' + inference + ' lens');
      }
    }
    expect(bytes(pairedChange([], undefined, true, test, 'BL', 'D7', neutral))).toMatchSnapshot('no pairs');
  });

  it(`keeps the heatmap figures byte for byte (${level}, ${test})`, () => {
    for (const inference of [true,false]) expect(bytes(heatmap(rows, days, inference, test))).toMatchSnapshot(String(inference));
    expect(bytes(heatmap([], days, true, test))).toMatchSnapshot('no rows');
    expect(bytes(withLensNotes(withTitle(heatmap(rows, days, true, test), 'Mean change from BL'), ['All days (Day filter not applied)']))).toMatchSnapshot('framed');
  });
}
