import { getCatalog, request } from '../api';
import { entries } from '../followUpCharts/model';
import { withSession, liveSession } from './session';
import { analysisGeneration } from '../analysisGeneration';
import type { Session } from './types';
import { mockFollowUpChange, mockFollowUpInfo } from '../mock/followUpChange';

export type Level = 'class' | 'subclass' | 'lipid';
export type Test = 't' | 'wilcoxon';
export interface Visit { label: string; day: number | null; patients: number }
export interface FollowUpInfo {
  available: boolean; reason: string | null; inference: boolean; inferenceReason: string | null;
  patients: number; reference: string; timepoints: Visit[]; levels: Level[]; revision: string;
}
export interface ChangeRow {
  feature: string; class: string; timepoint: string; day: number | null; nPairs: number;
  meanChange: number | null; sd: number | null; p: number | null; q: number | null;
}
export interface ChangeQuery { level: Level; reference: string; test: Test }
export interface Changes extends ChangeQuery {
  correction: 'BH'; rows: ChangeRow[]; provenance: { source: 'nexo-api follow-up'; revision: string; scale: 'log2' };
}

interface Cache { key: string; info?: Promise<FollowUpInfo>; changes: Map<string,Promise<Changes>> }
const sessions = new WeakMap<Session,Cache>();
function cache(session: Session) {
  const key = JSON.stringify([liveSession(session.sessionId),analysisGeneration(session.sessionId)]);
  let value = sessions.get(session);
  if (value?.key !== key) { value = { key, changes: new Map() }; sessions.set(session,value); }
  return value;
}
const path = (id: string) => '/sessions/' + encodeURIComponent(id) + '/followup';
export function followUpInfo(session: Session) {
  const saved = cache(session);
  return saved.info ??= withSession(session.sessionId, async id => import.meta.env.VITE_API_MOCK === '1'
    ? mockFollowUpInfo(session) : request<FollowUpInfo>(path(id))).catch(error => { delete saved.info; throw error; });
}
export async function followUpChange(session: Session, level: Level, test: Test) {
  const saved = cache(session), info = await followUpInfo(session);
  if (!info.available) throw new Error(info.reason ?? 'Follow-up is unavailable.');
  const query = {level,test,reference:info.reference}, key = JSON.stringify([query,info.revision]);
  const entries = saved.changes;
  if (!entries.has(key)) entries.set(key, withSession(session.sessionId, async id => import.meta.env.VITE_API_MOCK === '1'
    ? mockFollowUpChange(info,query) : request<Changes>(path(id) + '/change',query)).catch(error => { entries.delete(key); throw error; }));
  return {info, changes: await entries.get(key)!};
}

export async function sessionCatalog(session: Session) {
  const [catalog,info] = await Promise.all([getCatalog(),followUpInfo(session).catch(() => undefined)]);
  return info?.available ? {...catalog,outputs:[...catalog.outputs,...entries]} : catalog;
}
