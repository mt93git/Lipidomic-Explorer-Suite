import { expect, it } from 'vitest';
import { diffVersion, newerRelease } from './datasetVersion';

const v1 = { adminDatasetId: 'v1', orderCode: 'Study A', version: 1, settings: { samples: ['a'] }, availableSamples: ['a', 'excluded'] };
const row = { ...v1, clientId: 'client' };
const v2 = { ...row, adminDatasetId: 'v2', version: 2 };
const samples = ['a', 'excluded', 'b', 'c', 'd', 'e'];
const fields = { PatientNumber: { a: 'P01', excluded: 'P02', b: 'P01', c: 'P01', d: 'P02', e: 'P02' },
  TimePoint: { a: 'BL', excluded: 'BL', b: 'Day 28', c: 'Day 28', d: 'Day 28', e: 'BL' } };

it('matches releases by the original dataset, client and study, honoring the opened version', () => {
  const other = { ...v2, adminDatasetId: 'other', clientId: 'another', version: 4 };
  const latest = { ...v2, adminDatasetId: 'v3', version: 3 };
  expect(newerRelease(v1, [row, other, v2, latest])).toEqual(latest);
  expect(newerRelease(v1, [row, other, v2, latest], 'v2')).toEqual(v2);
  expect(newerRelease(v1, [row, other, { ...v2, orderCode: 'Study B' }])).toBeUndefined();
});
// P5b review fix (P5BSOL-15, decision G7.5): versions count apart by dataset kind, so a behaviour version with the same
// code never hides (or stands in for) a newer lipid version, nor the reverse.
it('looks for a newer release of the same dataset kind only', () => {
  const lipid = { ...row, datasetKind: 'lipidomics' as const }, lipid2 = { ...v2, datasetKind: 'lipidomics' as const };
  const behaviour3 = { ...v2, adminDatasetId: 'b3', version: 3, datasetKind: 'behaviour' as const };
  expect(newerRelease(v1, [lipid, lipid2, behaviour3])).toEqual(lipid2);
  expect(newerRelease(v1, [lipid, behaviour3])).toBeUndefined();
  // A row without datasetKind (an API before phase 1) is a lipid row, as before.
  expect(newerRelease(v1, [row, v2, behaviour3])).toEqual(v2);
  const b1 = { ...row, adminDatasetId: 'b1', datasetKind: 'behaviour' as const };
  expect(newerRelease({ ...v1, adminDatasetId: 'b1' }, [b1, lipid2, behaviour3])).toEqual(behaviour3);
});
it('counts only added samples and distinct new patient visits, keeping previously deselected samples out', () => {
  const diff = diffVersion(v1, v2, samples, fields);
  expect(diff?.message).toBe('Version 2 adds 4 samples (2 new visits: P01 Day 28, P02 Day 28). Plots still show version 1.');
  expect(diff?.settings.samples).toEqual(['a', 'b', 'c', 'd', 'e']);
  expect(diffVersion(v1, row, samples, fields)).toBeUndefined();
  expect(diffVersion(v1, v2, ['a', 'excluded'], fields)).toBeUndefined();
  expect(diffVersion(v1, v2, ['a', 'b'], fields)).toBeUndefined();
});
