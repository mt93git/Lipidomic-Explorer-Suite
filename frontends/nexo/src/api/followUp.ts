// The Nexo API's follow-up routes (docs/integration/nexo-followup-analyses.md, frontends/nexo-api/followup.R).
// Every number on a follow-up card comes from these answers: the client never computes a statistic.
import { getCatalog, request } from '../api';
import { entries } from '../followUpCharts/model';
import { withSession, liveSession } from './session';
import { analysisGeneration } from '../analysisGeneration';
import type { Session } from './types';
import { mockFollowUpChange, mockFollowUpInfo, mockFollowUpTrajectories } from '../mock/followUp';
import { isBehaviourSession } from '../behaviour/session';
import { behaviourEntries } from '../behaviour/catalog';

export type Level = 'category' | 'class' | 'subclass' | 'lipid';
export type Test = 't' | 'wilcoxon';
/** A visit in Team's saved order; `day` is null for an undated visit, `patients` its coverage before pairing. */
export interface Visit { label: string; day: number | null; patients: number }
/** GET /followup. `reference` is null only when there are no visits. */
export interface FollowUpInfo {
  available: boolean; reason: string | null; inference: boolean; inferenceReason: string | null;
  patients: number; reference: string | null; timepoints: Visit[]; levels: Level[]; revision: string;
}
export interface Provenance { source: 'nexo-api follow-up'; revision: string; scale: 'log2' }
/** One feature at one non-reference visit. `meanChange` is null for zero pairs, `sd` below two, `p`/`q` below three
 *  complete pairs or when the inference gate is closed. */
export interface ChangeRow {
  feature: string; class: string; timepoint: string; day: number | null; nPairs: number;
  meanChange: number | null; sd: number | null; p: number | null; q: number | null;
}
/** POST /followup/change body. */
export interface ChangeQuery { level: Level; reference: string; test: Test }
export interface Changes extends ChangeQuery { correction: 'BH'; rows: ChangeRow[]; provenance: Provenance }
/** POST /followup/trajectories body. */
export interface TrajectoryQuery { level: Level; feature: string }
/** A patient visit with a finite value; `change` is against the default reference, null without a finite reference value. */
export interface TrajectoryPoint { patient: string; timepoint: string; day: number | null; value: number; change: number | null }
export interface Trajectories extends TrajectoryQuery { points: TrajectoryPoint[]; provenance: Provenance }

const mock = () => import.meta.env.VITE_API_MOCK === '1';
interface Cache { key: string; info?: Promise<FollowUpInfo>; results: Map<string,Promise<unknown>> }
const sessions = new WeakMap<Session,Cache>();
// The API keys its own cache on the prepared revision and the saved Nexo follow-up design; so does this one.
function cache(session: Session) {
  const key = JSON.stringify([liveSession(session.sessionId),analysisGeneration(session.sessionId),session.nexo?.design?.followUp ?? null]);
  let value = sessions.get(session);
  if (value?.key !== key) { value = { key, results: new Map() }; sessions.set(session,value); }
  return value;
}
const path = (id: string) => '/sessions/' + encodeURIComponent(id) + '/followup';

export function followUpInfo(session: Session): Promise<FollowUpInfo> {
  const saved = cache(session);
  return saved.info ??= withSession(session.sessionId, async id => mock()
    ? mockFollowUpInfo(session) : request<FollowUpInfo>(path(id))).catch(error => { delete saved.info; throw error; });
}
async function available(session: Session) {
  const info = await followUpInfo(session);
  if (!info.available || info.reference === null) throw new Error(info.reason ?? 'Follow-up is unavailable for this dataset.');
  return info as FollowUpInfo & { reference: string };
}
/** One request per body and revision, shared by every card until the analysis or the follow-up design changes. */
function shared<T extends { provenance: Provenance }>(session: Session, info: FollowUpInfo, key: unknown, load: (id: string) => Promise<T>) {
  const entries = cache(session).results, name = JSON.stringify([key,info.revision]);
  let pending = entries.get(name) as Promise<T> | undefined;
  if (!pending) {
    const next = withSession(session.sessionId, load).then(result => {
      if (result.provenance.revision === info.revision) return result;
      sessions.delete(session);
      throw new Error('The data changed. Reload this card.');
    });
    next.catch(() => { if (entries.get(name) === next) entries.delete(name); });
    entries.set(name, pending = next);
  }
  return pending;
}
export async function followUpChange(session: Session, level: Level, test: Test) {
  const info = await available(session), query: ChangeQuery = {level,reference:info.reference,test};
  const changes = await shared(session, info, ['change',query], async id => mock()
    ? mockFollowUpChange(info,query) : request<Changes>(path(id) + '/change',query));
  return {info, changes};
}
export async function followUpTrajectories(session: Session, level: Level, feature: string) {
  const info = await available(session), query: TrajectoryQuery = {level,feature};
  const trajectories = await shared(session, info, ['trajectories',query], async id => mock()
    ? mockFollowUpTrajectories(info,query) : request<Trajectories>(path(id) + '/trajectories',query));
  return {info, trajectories};
}

/** The Library's catalog with the Follow-up group when this session has a confirmed follow-up. A behaviour session
 *  (phase P5b) has the behaviour catalogue alone: it never asks Team's catalog, and no lipid group is offered. */
export async function sessionCatalog(session: Session) {
  if (isBehaviourSession(session)) return {version: 'behaviour-v1', outputs: behaviourEntries};
  const [catalog,info] = await Promise.all([getCatalog(),followUpInfo(session).catch(() => undefined)]);
  return info?.available ? {...catalog,outputs:[...catalog.outputs,...entries]} : catalog;
}
