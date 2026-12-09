import { adminHeaders, AdminSignInRequired } from './adminToken';
import { mockMembersPrepare, mockReleased } from '../mock/entry';
import type { DatasetKind, ListedDatasetKind } from './types';
/** A dataset released to the caller (C2, GET /api/v1/datasets). datasetKind: absent from an API before phase 1 (lipidomics).
 *  releasedAt is null for a behaviour version built but not signed yet (lab staff only, behaviour-admin.md section 6). */
export interface ReleasedDataset { adminDatasetId: string; orderCode: string; version: number; clientId: string; clientName: string; releasedAt: string | null; membersPrepare: boolean; datasetKind?: ListedDatasetKind }
const knownKinds: readonly unknown[] = ['lipidomics', 'behaviour'] satisfies DatasetKind[];
/** The wire datasetKind as Nexo reads it: a kind it knows as it is, anything else (another string, null, a number) 'other'. */
export const listedKind = (value: unknown): ListedDatasetKind => knownKinds.includes(value) ? value as DatasetKind : 'other';
type WireDataset = Omit<ReleasedDataset, 'datasetKind'> & { datasetKind?: unknown };
let membersPrepare = false;
/** Whether the caller, a client member, prepares for a client (the last list's membersPrepare): Start's Excel upload. */
export const knownMembersPrepare = () => membersPrepare;
/** Every dataset released to the caller; throws AdminSignInRequired on 401, an Error on any other failure. */
export async function listDatasets(signal?: AbortSignal): Promise<ReleasedDataset[]> {
  const headers = await adminHeaders(signal, true);
  if (import.meta.env.VITE_API_MOCK === '1') { membersPrepare = mockMembersPrepare(); return mockReleased(); }
  const response = await fetch(`${import.meta.env.VITE_API_BASE ?? '/api/v1'}/datasets`, { headers, signal });
  if (response.status === 401) throw new AdminSignInRequired();
  if (!response.ok) throw new Error(`Request failed (${response.status})`);
  const value = (await response.json()) as { datasets: WireDataset[]; membersPrepare?: boolean };
  membersPrepare = value.membersPrepare === true;
  // A row without datasetKind (an API before phase 1) stays without it; any other value is read as a kind Nexo knows or 'other'.
  return value.datasets.map(row => 'datasetKind' in row ? { ...row, datasetKind: listedKind(row.datasetKind) } : row as ReleasedDataset);
}
