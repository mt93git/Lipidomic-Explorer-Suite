import type { DatasetSettings } from '../api/types';

export type Release = { adminDatasetId: string; orderCode: string; version: number };
export type SavedDataset = Release & { settings: DatasetSettings; availableSamples?: string[] };
const names = (value: unknown): value is string[] => Array.isArray(value) && value.every(s => typeof s === 'string');

/** Keep only preparation and dataset identity from the API receipt (which can also name the opener). */
export function savedDataset(value: unknown): SavedDataset | undefined {
  const d = value as Partial<SavedDataset> | undefined;
  if (!d || typeof d.adminDatasetId !== 'string' || typeof d.orderCode !== 'string' ||
      typeof d.version !== 'number' || !Number.isInteger(d.version) || !d.settings || !names(d.settings.samples)) return undefined;
  return { adminDatasetId: d.adminDatasetId, orderCode: d.orderCode, version: d.version, settings: d.settings,
    ...(names(d.availableSamples) && { availableSamples: d.availableSamples }) };
}
