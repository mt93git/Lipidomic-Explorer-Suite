import type { DatasetOpen, DatasetPreview, DatasetPreviewRequest, DatasetSession, PreparationChoices } from './types';
import { datasetStrings as d } from '../ui/strings';
import { AdminSignInRequired, adminHeaders } from './adminToken';
import { isLabPrepares, labPreparesError } from './labPrepares';
import { mockDatasetPreview, mockDatasetRecord } from '../mock/dataset';
import { listedKind } from './datasetsList';
// Every answer of POST /datasets/sessions for an Admin dataset (docs/integration/admin-nexo-open.md): 200 the session,
// 422 preparation_choices_required the choices to ask, 401 (admin_auth_required) a sign-in to Admin (admin-identity.md),
// 422 kind_not_supported (a dataset that is not lipidomics, decision G1) a plain sentence and nothing opened,
// anything else a sentence the person can act on.
const byCode: Record<string, string> = { dataset_not_found: d.notFound, dataset_integrity_failed: d.integrityFailed, admin_datasets_unavailable: d.unavailable };
const byStatus: Record<number, string> = { 404: d.notFound, 502: d.unavailable };
// A session's datasetKind is read with the list's decoder (listedKind): a kind Nexo knows as it is, any other value 'other';
// a session without it (lipidomics, as before phase 1) stays without it. Nothing else of the session is touched.
function readSession(value: object): DatasetSession {
  const dataset = (value as { dataset?: unknown }).dataset;
  if (!dataset || typeof dataset !== 'object' || !('datasetKind' in dataset)) return value as DatasetSession;
  return { ...value, dataset: { ...dataset, datasetKind: listedKind(dataset.datasetKind) } } as DatasetSession;
}
export function interpretDatasetResponse(status: number, body: unknown): DatasetOpen {
  const value = (body && typeof body === 'object' ? body : {}) as { error?: string; reason?: string; message?: string };
  if (status >= 200 && status < 300) return { status: 'ready', session: readSession(value) };
  if (status === 401) throw new AdminSignInRequired();
  if (status === 422 && value.reason === 'preparation_choices_required') return { status: 'choices', choices: value as unknown as PreparationChoices };
  if (status === 422 && value.reason === 'kind_not_supported') throw Object.assign(new Error(d.kindNotSupported), { code: 'kind_not_supported' });
  // The code goes with the sentence: Start opens an existing board whose source was retired on its shared session (main.tsx).
  // A behaviour dataset's refusal names its kind (403 lab_prepares: the waiting screen's top bar, G7.3); a lipid one never does.
  throw Object.assign(new Error((value.error !== undefined ? byCode[value.error] : undefined) ?? byStatus[status] ?? value.message ?? `Request failed (${status})`),
    typeof value.error === 'string' ? { code: value.error } : {}, (body as { datasetKind?: unknown } | null)?.datasetKind === 'behaviour' ? { datasetKind: 'behaviour' } : {});
}
/** The Prepare page's live counts (POST /datasets/preview), or null when they cannot be had (no route, signed out, any failure):
 *  the page then shows its settings without counts and never waits on them. W4e review ASTR3: a refusal of the
 *  preparation itself (403 lab_prepares, the client stopped preparing while Prepare was open) rejects with Nexo's sentence. */
export async function datasetPreview(body: DatasetPreviewRequest, signal?: AbortSignal): Promise<DatasetPreview | null> {
  let response: Response | undefined;
  try {
    const headers = { 'Content-Type': 'application/json', ...await adminHeaders(signal, true) };
    // The mock build answers from src/mock/dataset.ts.
    if (import.meta.env.VITE_API_MOCK === '1') { const record = mockDatasetRecord(body.adminDatasetId); return record ? mockDatasetPreview(record, body) : null; }
    response = await fetch(`${import.meta.env.VITE_API_BASE ?? '/api/v1'}/datasets/preview`, { method: 'POST', signal, headers, body: JSON.stringify(body) });
    if (response.ok) return await response.json() as DatasetPreview;
  } catch { return null; }
  const value = await response.json().catch(() => null) as { error?: string } | null;
  if (response.status === 403 && isLabPrepares(value?.error)) throw labPreparesError();
  return null;
}
