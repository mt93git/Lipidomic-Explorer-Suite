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
it('counts only added samples and distinct new patient visits, keeping previously deselected samples out', () => {
  const diff = diffVersion(v1, v2, samples, fields);
  expect(diff?.message).toBe('Version 2 adds 4 samples (2 new visits: P01 Day 28, P02 Day 28). Cards still show version 1.');
  expect(diff?.settings.samples).toEqual(['a', 'b', 'c', 'd', 'e']);
  expect(diffVersion(v1, row, samples, fields)).toBeUndefined();
  expect(diffVersion(v1, v2, ['a', 'excluded'], fields)).toBeUndefined();
  expect(diffVersion(v1, v2, ['a', 'b'], fields)).toBeUndefined();
});
