// F1 (sample sync risks): the refusal of a preparation to a client member whose client does not prepare, 403
// lab_prepares from the API (nexo-api/datasets.R) and from the sidecar's POST /projects (nexo-collab/src/projects.mjs).
// The page waits for the lab (ui/entry/WaitingForLab.tsx); anywhere else it is a sentence, never the raw code.
import { labPreparesStrings as w } from '../ui/strings';
export const labPreparesCode = 'lab_prepares';
/** Whether `e` is that refusal: the API's error carries the code (datasetSession.ts), a raw one says it as its message. */
export function isLabPrepares(e: unknown): boolean {
  if (e === labPreparesCode) return true;
  const value = e as { code?: unknown; message?: unknown } | null;
  return !!value && typeof value === 'object' && (value.code === labPreparesCode || value.message === labPreparesCode);
}
export const labPreparesError = (): Error => Object.assign(new Error(w.sentence), { code: labPreparesCode });
/** The refusal as Nexo's sentence (its code kept); any other error unchanged. */
export const readableRefusal = (e: unknown): unknown => isLabPrepares(e) ? labPreparesError() : e;
/** The sidecar's answer to POST /projects when it is not 2xx: lab_prepares as the sentence, any other code as before. */
export const projectRefusal = (value: { error?: string } | null | undefined): Error =>
  value?.error === labPreparesCode ? labPreparesError() : new Error(value?.error ?? 'Could not open project.');
