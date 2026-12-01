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
/** How many patients, and how many of them were sampled at two or more time points. Several samples from one draw
 *  (plasma, neutrophils, replicates) share a time point, so they do not count as a follow-up. */
function patientVisits(fields: SampleFields, field: string, samples: readonly string[]) {
  const times = new Map<string, Set<string>>();
  for (const s of samples) {
    const p = fields[field]?.[s];
    if (typeof p !== 'string' || !p.trim()) continue;
    const seen = times.get(p) ?? new Set<string>();
    const visit = fields[TIME_FIELD]?.[s];
    if (visit?.trim()) seen.add(visit);
    times.set(p, seen);
  }
  return times;
}
export function patientStats(fields: SampleFields, field: string, samples: readonly string[]) {
  const times = patientVisits(fields, field, samples);
  return { patients: times.size, followed: [...times.values()].filter(t => t.size >= 2).length };
}
// Only the mapped patient identifier is evidence for pairing. Batch and replicate fields can repeat too.
export function deduceDesign(fields: SampleFields, samples: readonly string[]): string | undefined {
  const visits = patientVisits(fields, PATIENT_FIELD, samples);
  const followed = [...visits.values()].filter(times => times.size >= 2).length;
  if (!followed) return undefined;
  if (followed < visits.size) return `${followed} of ${visits.size} patients ${followed === 1 ? 'appears' : 'appear'} at several time points.`;
  const names = [...visits.keys()].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const patients = names.length === 1 ? names[0] : `${names[0]}–${names[names.length - 1]}`;
  const count = new Set([...visits.values()].flatMap(times => [...times])).size;
  return `Each patient appears at several time points: ${patients} across ${count} time points.`;
}
/** The block's starting answer: a saved one (days kept for labels still present, unknown fields dropped) or PatientNumber
 *  and the parsed days. Null when the samples have fewer than two time points or nothing can name a patient. */
export function initialFollowUp(fields: SampleFields, samples: readonly string[], saved?: FollowUp): FollowUp | null {
  const present = timepointsOf(fields, samples), candidates = patientFields(fields);
  if (present.length < 2 || !candidates.length) return null;
  const labels = new Set(present.map(t => t.label)), kept = (saved?.timepoints ?? []).filter(t => labels.has(t.label));
  const timepoints = orderTimepoints([...kept, ...present.filter(t => !kept.some(k => k.label === t.label))]);
  if (!saved && deduceDesign(fields, samples)) timepoints.sort((a, b) => Number(a.day === null) - Number(b.day === null));
  return { patientField: saved && candidates.includes(saved.patientField) ? saved.patientField : candidates[0], timepoints };
}
/** Patients × time points, how many of those visits have no sample, and how many have several (one draw, several samples). */
export function coverage(fields: SampleFields, followUp: FollowUp, samples: readonly string[]): { patients: number; timepoints: number; missing: number; several: number } {
  const labels = new Set(followUp.timepoints.map(t => t.label)), patients = new Set<string>(), visits = new Map<string, number>();
  for (const s of samples) {
    const p = fields[followUp.patientField]?.[s], t = fields[TIME_FIELD]?.[s];
    if (!p?.trim()) continue;
    patients.add(p);
    if (t !== undefined && labels.has(t)) { const key = JSON.stringify([p, t]); visits.set(key, (visits.get(key) ?? 0) + 1); }
  }
  return { patients: patients.size, timepoints: labels.size, missing: patients.size * labels.size - visits.size, several: [...visits.values()].filter(n => n > 1).length };
}
/** The time points still without a day: they keep their place in the order. */
export const undated = (followUp: FollowUp): string[] => followUp.timepoints.filter(t => t.day === null).map(t => t.label);
/** What nexo-api's POST /design timepointOrder receives: the labels, in order. */
export const timepointOrder = (followUp: FollowUp): string[] => followUp.timepoints.map(t => t.label);
/** The confirmed follow-up of a project's settings (meta.origin.settings.design.followUp), validated; undefined without one. */
export const settingsFollowUp = (settings?: Record<string, unknown>): FollowUp | undefined => validateSavedDesign(settings?.design)?.followUp;
/** The order to confirm with a paired design on reopen. */
export function designOrder(settings?: Record<string, unknown>): string[] | undefined {
  const design = validateSavedDesign(settings?.design);
  if (design?.type === 'paired' && design.followUp) return timepointOrder(design.followUp);
}

/** Only the two confirmed metadata values of selected samples travel with a checkpoint. */
export function withVisitSamples(followUp: FollowUp, fields: SampleFields, selected: readonly string[]): FollowUp {
  const samples: NonNullable<FollowUp['samples']> = Object.fromEntries(selected.flatMap(sample => {
    const patient = fields[followUp.patientField]?.[sample], timepoint = fields[TIME_FIELD]?.[sample];
    return patient?.trim() && timepoint ? [[sample, [patient, timepoint]]] : [];
  }));
  return { ...followUp, samples };
}
