import type { DatasetSettings } from '../api/types';
import type { Release, SavedDataset } from '../state/savedDataset';
import { initialFollowUp, PATIENT_FIELD, settingsFollowUp, TIME_FIELD, type SampleFields } from './followUp';

// Versions count apart by dataset kind (P0-ANSWERS round 2): a row without datasetKind (an API before phase 1) is lipidomics.
const kindOf = (row: { datasetKind?: string }) => row.datasetKind ?? 'lipidomics';
export function newerRelease<T extends Release & { clientId: string; datasetKind?: string }>(saved: Release, rows: T[], target?: string | null): T | undefined {
  const original = rows.find(r => r.adminDatasetId === saved.adminDatasetId);
  if (!original) return undefined;
  return rows.filter(r => r.clientId === original.clientId && kindOf(r) === kindOf(original) && r.orderCode === saved.orderCode && r.version > saved.version &&
    (!target || target === saved.adminDatasetId || r.adminDatasetId === target)).sort((a, b) => b.version - a.version)[0];
}

export function diffVersion(saved: SavedDataset, release: Release, samples: string[], fields: SampleFields) {
  if (saved.orderCode !== release.orderCode || release.version <= saved.version) return;
  const previous = new Set(saved.availableSamples ?? saved.settings.samples), current = new Set(samples);
  if ([...previous].some(s => !current.has(s))) return;
  const added = [...current].filter(s => !previous.has(s));
  if (!added.length) return;
  const follow = settingsFollowUp(saved.settings), patient = fields[follow?.patientField ?? PATIENT_FIELD], time = fields[TIME_FIELD];
  const visit = (s: string) => patient?.[s]?.trim() && time?.[s]?.trim() ? JSON.stringify([patient[s], time[s]]) : undefined;
  const seen = new Set([...previous].map(visit)), visits: string[] = [];
  for (const sample of added) {
    const key = visit(sample);
    if (key && !seen.has(key)) { seen.add(key); visits.push(`${patient[sample]} ${time[sample]}`); }
  }
  const detail = visits.length ? ` (${visits.length} new visit${visits.length === 1 ? '' : 's'}: ${visits.slice(0, 2).join(', ')}${visits.length > 2 ? ', …' : ''})` : '';
  const settings: DatasetSettings = { ...saved.settings, samples: [...saved.settings.samples, ...added] };
  if (follow) {
    const next = initialFollowUp(fields, settings.samples, follow);
    if (next) {
      next.timepoints.sort((a, b) => Number(a.day === null) - Number(b.day === null));
      settings.design = { ...saved.settings.design as object, followUp: next };
    }
  }
  return { release, settings, availableSamples: samples,
    message: `Version ${release.version} adds ${added.length} sample${added.length === 1 ? '' : 's'}${detail}. Plots still show version ${saved.version}.` };
}
export type DatasetUpdate = NonNullable<ReturnType<typeof diffVersion>>;
