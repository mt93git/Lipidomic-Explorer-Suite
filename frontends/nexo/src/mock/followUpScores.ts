import type { DatasetSession } from '../api/types';
import { groupColors } from '../ui/entry/charts';
import { mockDatasets, mockDatasetSamples } from './dataset';

// Canned PC1, PC2 and PC3 coordinates in the follow-up workbook's sample order.
const scores = [
  [-5, 3, 1], [-5.5, 1, 3], [-4.5, -2, -1], [-5, -4, 2], [1, 4, -2], [1, 1, 2], [1, -2, 1], [2, -4, -1],
  [-2, 3.5, 2], [-2.4, 1, 4], [-2, -1.5, 1], [-1.6, -3, 3], [4, 4.5, -1], [4.4, 1.6, 3], [4, -1.5, 2], [4.5, -3, 1],
  [-3.8, 2.4, 1.5], [-4, 1.4, 3.2], [-3.7, -2.4, 0], [2.5, 3.5, -1.5], [3, 2, 2.5], [2.5, -2.5, 1.5], [3.5, -4, 0],
  [-.4, 3, 2.4], [-1, .5, 4], [-.6, -1.2, 1.4], [-.2, -3.5, 3.2], [5.6, 4, 0], [6, 2, 3.5], [6, -3.5, 2],
];

export function mockFollowUpScores(dataset: DatasetSession['dataset'] | undefined, threeD = false) {
  const study = mockDatasets[1];
  if (dataset?.adminDatasetId !== study.adminDatasetId || !dataset.settings) return undefined;
  const selected = new Set(mockDatasetSamples(study, dataset.settings));
  const removed = dataset.settings.outlierTreatments as Record<string, string> | undefined;
  const groups = [...new Set(Object.values(study.groups!))], colors = groupColors(groups);
  const data = groups.flatMap(name => {
    const rows = study.samples.flatMap((sample, i) => selected.has(sample) && removed?.[sample] !== 'remove' && study.groups![sample] === name ? [{ sample, pc: scores[i] }] : []);
    if (!rows.length) return [];
    const text = rows.map(r => r.sample);
    return [{ type: threeD ? 'scatter3d' : 'scatter', mode: 'markers', name, legendgroup: name, text,
      ...(threeD ? { z: rows.map(r => r.pc[2]) } : { customdata: text }), x: rows.map(r => r.pc[0]), y: rows.map(r => r.pc[1]),
      marker: { size: threeD ? 4 : 8, color: colors[name] }, hovertemplate: '%{text}<br>PC1 %{x}<br>PC2 %{y}<extra></extra>' }];
  });
  const axes = { xaxis: { title: 'PC1' }, yaxis: { title: 'PC2' } };
  return { data, layout: { ...(threeD ? { scene: { ...axes, zaxis: { title: 'PC3' } } } : axes), margin: { l: 44, r: 12, t: 15, b: 42 } } };
}
