import { getAnalysis, getCohort, getPalette, openDatasetSession, setCohort, updateAnalysis, updatePalette, type Session } from '../api';
import { listDatasets } from '../api/datasetsList';
import { liveSession } from '../api/session';
import type { CanvasHandle } from '../canvas/handle';
import type { SavedDataset } from '../state/savedDataset';
import { validateSavedDesign } from '../state/nexo';
import { diffVersion, newerRelease, type DatasetUpdate } from './datasetVersion';
import { analysisValues } from './analysisDraft';
import { diffInputs } from './forms/schemaForm';
import { designOrder } from './followUp';
import { restoreDesign, restoreSessionCards } from './sessionRecovery';

/** Without settings the dataset route returns workbook metadata. Reading it never switches the active session. */
export async function findDatasetUpdate(saved: SavedDataset, target: string | null, signal: AbortSignal) {
  const row = newerRelease(saved, await listDatasets(signal), target);
  if (!row) return;
  const next = await openDatasetSession(row.adminDatasetId, undefined, signal);
  if (next.status !== 'choices') return;
  let availableSamples = saved.availableSamples;
  if (!availableSamples) {
    const previous = await openDatasetSession(saved.adminDatasetId, undefined, signal);
    if (previous.status !== 'choices') return;
    availableSamples = previous.choices.availableSamples;
  }
  return diffVersion({ ...saved, availableSamples }, row, next.choices.availableSamples, next.choices.sampleFields ?? {});
}

/** Stage the original checkpoint's design, controls and cards on the new data before switching any render. */
export async function prepareDatasetUpdate(session: Session, update: DatasetUpdate, handle: CanvasHandle) {
  const result = await openDatasetSession(update.release.adminDatasetId, update.settings);
  if (result.status !== 'ready') throw new Error(result.choices.message);
  const next = result.session, oldId = liveSession(session.sessionId), nextId = next.sessionId;
  const saved = validateSavedDesign(update.settings.design);
  const design = session.design?.confirmed ? session.design : saved && { ...saved, confirmed: true, allowed: true };
  const order = design?.type === 'paired' && designOrder(update.settings);
  await restoreDesign(next, design && order ? { ...design, timepointOrder: order, followUp: saved?.followUp } : design);
  const [oldAnalysis, newAnalysis, cohort, palette] = await Promise.all([getAnalysis(oldId), getAnalysis(nextId), getCohort(oldId), getPalette(oldId)]);
  const changes = diffInputs(analysisValues(newAnalysis), analysisValues(oldAnalysis));
  if (Object.keys(changes).length) await updateAnalysis(nextId, changes);
  if (cohort.active) await setCohort(nextId, cohort.lipids);
  if (JSON.stringify(palette.state) !== JSON.stringify((await getPalette(nextId)).state))
    await updatePalette(nextId, { restore: palette.state });
  await restoreSessionCards(next, {
    nodes: handle.getSession().canvas.nodes, nexoInputs: id => handle.nexoInputs(id), nexoActions: id => handle.nexoActions?.(id) ?? [] }, true);
  next.dataset = { ...next.dataset, settings: update.settings, availableSamples: update.availableSamples };
  return next;
}
