// Patient follow-up on Prepare: which metadata field names the patient, and the time points in order with a day each.
// Presentation only: it orders labels and counts samples; Team's time-course designer receives the order (nexo-api
// POST /design timepointOrder) and computes nothing differently from a person dragging Team's own order list.
import { validateSavedDesign, type FollowUp, type FollowUpTimepoint } from '../state/nexo';
/** The 422's sampleFields: each mapped Metadata field (Admin's PatientTerm → PatientNumber, TimePointTerm → TimePoint, …) by sample. */
export type SampleFields = Record<string, Record<string, string>>;
export const TIME_FIELD = 'TimePoint', PATIENT_FIELD = 'PatientNumber';
const baseline = /^(?:t0|bl|baseline|pre)$/;
/** The day a time point label names: D7, Day 7, d07, 7, "day 14", 14d, "21 days"; T0, BL, baseline and pre are day 0.
 *  Anything else (S1, C1, Week 2, D-3) has no day: the person types it. */
export function parseDay(label: string): number | null {
  const text = label.trim().toLowerCase();
  if (baseline.test(text)) return 0;
  const match = /^(?:d|days?)?[\s_]*(\d{1,5})(?:[\s_]*(?:d|days?))?$/.exec(text);
  return match && (match[1] !== undefined) ? Number(match[1]) : null;
}
/** Time points with a day sorted by day (stable) in the places they hold; a time point without a day keeps its place. */
export function orderTimepoints(timepoints: readonly FollowUpTimepoint[]): FollowUpTimepoint[] {
  const dated = timepoints.map((t, i) => ({ t, i })).filter(x => x.t.day !== null).sort((a, b) => a.t.day! - b.t.day! || a.i - b.i);
  let next = 0;
  return timepoints.map(t => t.day === null ? { ...t } : { ...dated[next++].t });
}
export const setDay = (timepoints: readonly FollowUpTimepoint[], label: string, day: number | null): FollowUpTimepoint[] =>
  orderTimepoints(timepoints.map(t => t.label === label ? { label, day } : t));
const valuesOf = (fields: SampleFields, field: string, samples: readonly string[]) =>
  samples.map(s => fields[field]?.[s]).filter((v): v is string => typeof v === 'string' && v.trim() !== '');
/** The distinct time point labels of these samples, in workbook order, then ordered by their parsed day. */
export const timepointsOf = (fields: SampleFields, samples: readonly string[]): FollowUpTimepoint[] =>
  orderTimepoints([...new Set(valuesOf(fields, TIME_FIELD, samples))].map(label => ({ label, day: parseDay(label) })));
/** The fields that can name the patient: every mapped field with values but the time point, PatientNumber first. */
export function patientFields(fields: SampleFields): string[] {
  const names = Object.keys(fields).filter(f => f !== TIME_FIELD && Object.values(fields[f] ?? {}).some(v => typeof v === 'string' && v.trim() !== ''));
  return [...names.filter(f => f === PATIENT_FIELD), ...names.filter(f => f !== PATIENT_FIELD)];
}
/** How many patients, and how many of them have two or more samples. */
export function patientStats(fields: SampleFields, field: string, samples: readonly string[]): { patients: number; followed: number } {
  const counts = new Map<string, number>();
  for (const p of valuesOf(fields, field, samples)) counts.set(p, (counts.get(p) ?? 0) + 1);
  return { patients: counts.size, followed: [...counts.values()].filter(n => n >= 2).length };
}
/** The block's starting answer: a saved one (days kept for labels still present, unknown fields dropped) or PatientNumber
 *  and the parsed days. Null when the samples have fewer than two time points or nothing can name a patient. */
export function initialFollowUp(fields: SampleFields, samples: readonly string[], saved?: FollowUp): FollowUp | null {
  const present = timepointsOf(fields, samples), candidates = patientFields(fields);
  if (present.length < 2 || !candidates.length) return null;
  const labels = new Set(present.map(t => t.label)), kept = (saved?.timepoints ?? []).filter(t => labels.has(t.label));
  const timepoints = orderTimepoints([...kept, ...present.filter(t => !kept.some(k => k.label === t.label))]);
  return { patientField: saved && candidates.includes(saved.patientField) ? saved.patientField : candidates[0], timepoints };
}
/** Patients × time points, and how many of those visits have no sample. */
export function coverage(fields: SampleFields, followUp: FollowUp, samples: readonly string[]): { patients: number; timepoints: number; missing: number } {
  const labels = new Set(followUp.timepoints.map(t => t.label)), patients = new Set<string>(), visits = new Set<string>();
  for (const s of samples) {
    const p = fields[followUp.patientField]?.[s], t = fields[TIME_FIELD]?.[s];
    if (!p?.trim()) continue;
    patients.add(p);
    if (t !== undefined && labels.has(t)) visits.add(JSON.stringify([p, t]));
  }
  return { patients: patients.size, timepoints: labels.size, missing: patients.size * labels.size - visits.size };
}
/** What nexo-api's POST /design timepointOrder receives: the labels, in order. */
export const timepointOrder = (followUp: FollowUp): string[] => followUp.timepoints.map(t => t.label);
/** The confirmed follow-up of a project's settings (meta.origin.settings.design.followUp), validated; undefined without one. */
export const settingsFollowUp = (settings?: Record<string, unknown>): FollowUp | undefined => validateSavedDesign(settings?.design)?.followUp;
/** Its time point order, for confirmDesign on a reopen. */
export const designOrder = (settings?: Record<string, unknown>): string[] | undefined => { const f = settingsFollowUp(settings); return f && timepointOrder(f); };
