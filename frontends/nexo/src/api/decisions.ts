import { adminHeaders } from './adminToken';
import { readableRefusal } from './labPrepares';
import type { DatasetSettings } from './types';
/** ENTRY-8: a flagged sample decided on the shared board. Exclude = Team's outlierTreatments {sample: "remove"}. */
export type BoardDecision = { sample: string; choice: 'keep' | 'exclude' | 'undecided'; reason?: string };
/** PUT <collab>/projects/<id>/decisions; answers the board's settings as written. Throws with the sidecar's reason
 *  (lab_prepares as Nexo's sentence). */
export async function putDecision(projectId: string, decision: BoardDecision, signal?: AbortSignal): Promise<DatasetSettings> {
  const url = new URL(import.meta.env.VITE_COLLAB_URL as string, location.href); url.protocol = url.protocol === 'wss:' ? 'https:' : url.protocol === 'ws:' ? 'http:' : url.protocol;
  url.pathname = `${url.pathname.replace(/\/$/, '')}/projects/${encodeURIComponent(projectId)}/decisions`;
  const response = await fetch(url.href, { method: 'PUT', signal, body: JSON.stringify(decision),
    headers: { ...await adminHeaders(signal, true), 'Content-Type': 'application/json' } });
  const value = await response.json().catch(() => ({})) as { settings?: DatasetSettings; error?: string };
  // W4e review ASTR5: lab_prepares (the client stopped preparing while the board was open) is Nexo's sentence.
  if (!response.ok) throw readableRefusal(new Error(value.error ?? `Request failed (${response.status})`));
  return value.settings as DatasetSettings;
}
