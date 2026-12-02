// Patient follow-up on Prepare: days parsed from time point labels, the order they give, and the coverage line.
import { describe, expect, it } from 'vitest';
import { deduceDesign, parseDay, orderTimepoints, initialFollowUp, patientFields, patientStats, coverage, timepointsOf, setDay, timepointOrder, undated } from './followUp';

describe('parseDay', () => {
  it('reads the usual day labels', () => {
    for (const [label, day] of [['D7', 7], ['Day 7', 7], ['d07', 7], ['7', 7], ['day 14', 14], ['Day_28', 28], ['14d', 14], ['21 days', 21], [' D 2 ', 2], ['day 0', 0]] as const)
      expect(parseDay(label), label).toBe(day);
  });
  it('reads baseline words as day 0', () => {
    for (const label of ['T0', 't0', 'BL', 'baseline', 'Baseline', 'pre', 'PRE']) expect(parseDay(label), label).toBe(0);
  });
  it('leaves other labels without a day', () => {
    for (const label of ['S1', 'C1', 'Crisis', 'T1', 'Week 2', 'post', '', 'D7b', 'Visit 2', 'D-3', 'Day 1.5']) expect(parseDay(label), label).toBeNull();
  });
});

describe('orderTimepoints', () => {
  it('orders by day', () => {
    expect(orderTimepoints([{ label: 'D14', day: 14 }, { label: 'BL', day: 0 }, { label: 'D7', day: 7 }]).map(t => t.label)).toEqual(['BL', 'D7', 'D14']);
  });
  it('keeps a label without a day at its position and the others sorted around it', () => {
    expect(orderTimepoints([{ label: 'D14', day: 14 }, { label: 'Crisis', day: null }, { label: 'BL', day: 0 }, { label: 'D7', day: 7 }]).map(t => t.label))
      .toEqual(['BL', 'Crisis', 'D7', 'D14']);
  });
  it('is stable for equal days', () => {
    expect(orderTimepoints([{ label: 'T0', day: 0 }, { label: 'BL', day: 0 }]).map(t => t.label)).toEqual(['T0', 'BL']);
  });
  it('a day typed by the person moves the label to its place', () => {
    const tps = orderTimepoints([{ label: 'BL', day: 0 }, { label: 'Crisis', day: null }, { label: 'D7', day: 7 }, { label: 'D28', day: 28 }]);
    expect(setDay(tps, 'Crisis', 10).map(t => t.label)).toEqual(['BL', 'D7', 'Crisis', 'D28']);
    expect(setDay(tps, 'Crisis', 10).find(t => t.label === 'Crisis')!.day).toBe(10);
    expect(setDay(setDay(tps, 'Crisis', 10), 'Crisis', null).find(t => t.label === 'Crisis')!.day).toBeNull();
  });
});

// A synthetic 3-patient follow-up: P3 missed D14.
const samples = ['s1', 's2', 's3', 's4', 's5', 's6', 's7', 's8'];
const fields = {
  PatientNumber: { s1: 'P1', s2: 'P1', s3: 'P1', s4: 'P2', s5: 'P2', s6: 'P2', s7: 'P3', s8: 'P3' },
  TimePoint: { s1: 'D14', s2: 'BL', s3: 'D7', s4: 'BL', s5: 'D7', s6: 'D14', s7: 'BL', s8: 'D7' },
  Group2: { s1: 'A', s2: 'A', s3: 'A', s4: 'B', s5: 'B', s6: 'B', s7: 'A', s8: 'A' }
};

describe('time points and patients from the Metadata sheet', () => {
  it('lists the distinct time points in day order', () => {
    expect(timepointsOf(fields, samples)).toEqual([{ label: 'BL', day: 0 }, { label: 'D7', day: 7 }, { label: 'D14', day: 14 }]);
    expect(timepointsOf({}, samples)).toEqual([]);
  });
  it('offers the fields other than the time point, PatientNumber first', () => {
    expect(patientFields(fields)).toEqual(['PatientNumber', 'Group2']);
    expect(patientFields({ TimePoint: fields.TimePoint, Replicate: { s1: '1' } })).toEqual(['Replicate']);
  });
  it('counts patients and those with two or more samples', () => {
    expect(patientStats(fields, 'PatientNumber', samples)).toEqual({ patients: 3, followed: 3 });
    expect(patientStats(fields, 'PatientNumber', ['s1', 's4', 's5'])).toEqual({ patients: 2, followed: 1 });
    expect(patientStats(fields, 'Nope', samples)).toEqual({ patients: 0, followed: 0 });
  });
  it('several samples from one draw (plasma, neutrophils, replicates) do not make a follow-up', () => {
    const oneDraw = { ...fields, TimePoint: Object.fromEntries(samples.map(s => [s, 'BL'])) };
    expect(patientStats(oneDraw, 'PatientNumber', samples)).toEqual({ patients: 3, followed: 0 });
  });
  it('starts with PatientNumber and the parsed days, or null under two time points', () => {
    expect(initialFollowUp(fields, samples)).toEqual({ patientField: 'PatientNumber', timepoints: [{ label: 'BL', day: 0 }, { label: 'D7', day: 7 }, { label: 'D14', day: 14 }] });
    expect(initialFollowUp({ ...fields, TimePoint: Object.fromEntries(samples.map(s => [s, 'BL'])) }, samples)).toBeNull();
    expect(initialFollowUp({ TimePoint: fields.TimePoint }, samples)).toBeNull();
  });
  it('a saved follow-up comes back for the labels still present, with its days; new labels get parsed days', () => {
    const saved = { patientField: 'Group2', timepoints: [{ label: 'D14', day: 14 }, { label: 'BL', day: -1 }, { label: 'Gone', day: 3 }] };
    expect(initialFollowUp(fields, samples, saved)).toEqual({ patientField: 'Group2', timepoints: [{ label: 'BL', day: -1 }, { label: 'D7', day: 7 }, { label: 'D14', day: 14 }] });
    const unparsed = { patientField: 'PatientNumber', timepoints: [{ label: 'D14', day: 14 }, { label: 'D7', day: null }, { label: 'BL', day: 0 }] };
    expect(initialFollowUp(fields, samples, unparsed)!.timepoints.map(t => t.label)).toEqual(['BL', 'D7', 'D14']);
    expect(initialFollowUp(fields, samples, { ...saved, patientField: 'Missing' })!.patientField).toBe('PatientNumber');
  });
});

describe('coverage', () => {
  const followUp = { patientField: 'PatientNumber', timepoints: timepointsOf(fields, samples) };
  it('patients × time points with the missing visits', () => {
    expect(coverage(fields, followUp, samples)).toEqual({ patients: 3, timepoints: 3, missing: 1, several: 0 });
    expect(coverage(fields, followUp, samples.slice(0, 6))).toEqual({ patients: 2, timepoints: 3, missing: 0, several: 0 });
  });
  it('two samples of one visit count once, and the visit is counted as having several samples', () => {
    const twice = { ...fields, TimePoint: { ...fields.TimePoint, s8: 'BL' } };
    expect(coverage(twice, followUp, samples)).toEqual({ patients: 3, timepoints: 3, missing: 2, several: 1 });
  });
  it('lists the time points still without a day', () => {
    expect(undated({ patientField: 'PatientNumber', timepoints: [{ label: 'BL', day: 0 }, { label: 'Relapse', day: null }] })).toEqual(['Relapse']);
    expect(undated(followUp)).toEqual([]);
  });
  it('the order sent to the API is the labels in order', () => {
    expect(timepointOrder(followUp)).toEqual(['BL', 'D7', 'D14']);
  });
});

it('deduces pairing only from named patients at distinct, nonempty visits', () => {
  expect(deduceDesign(fields, samples)).toBe('Each patient appears at several time points: P1–P3 across 3 time points.');
  expect(deduceDesign(fields, ['s1', 's4', 's5'])).toBe('1 of 2 patients appears at several time points.');
  expect(deduceDesign({ TimePoint: fields.TimePoint, Batch: fields.Group2 }, samples)).toBeUndefined();
  expect(deduceDesign({ ...fields, TimePoint: { s1: 'BL', s2: 'BL', s3: ' ' } }, samples)).toBeUndefined();
});
it('starts an inferred study with undated labels after all numbered days', () => {
  const metadata = { ...fields, TimePoint: { s1: 'D14', s2: 'Relapse', s3: 'D0', s4: 'D7' } };
  expect(initialFollowUp(metadata, samples)?.timepoints.map(t => t.label)).toEqual(['D0', 'D7', 'D14', 'Relapse']);
});
