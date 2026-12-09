// A behaviour dataset session in the Nexo app (campaign "Nexo for behaviour datasets", phase P5b): how the app knows
// one, and the behaviour routes of the Nexo API (docs/integration/nexo-behaviour/CONTEXT.md, "P4/P5 interface" and its
// amendments). Every number a behaviour screen or card shows comes from these answers; the client never computes a
// statistic (docs/integration/behaviour-dataset.md section 11). The dev mock (VITE_API_MOCK=1) answers from
// src/mock/behaviour.ts, the synthetic fixture's numbers.
import { request } from '../api';
import { withSession } from '../api/session';
import type { Session } from '../api/types';
import type { BehaviourSummary, CellsAnswer, GroupTransitionsAnswer, MeasuresAnswer, MixAnswer, PairsAnswer, PointsAnswer,
  QualityAnswer, TransitionsAnswer } from '../behaviourCharts/types';

/** A behaviour session: the API's session field `datasetKind` or its dataset's (never the session field `kind`). A
 *  lipid session has neither, and every lipid path checks this before it changes anything. */
export function isBehaviourSession(session: Pick<Session, 'dataset'> | null | undefined): boolean {
  if (!session) return false;
  return (session as { datasetKind?: unknown }).datasetKind === 'behaviour' || session.dataset?.datasetKind === 'behaviour';
}

export interface MixBody { level: 'sample' | 'group' | 'visit'; condition?: string; patient?: string; drawId?: string }
export interface PointsBody { behaviour: string; condition: string; level: 'group' | 'visit' }
export interface PairsBody { behaviour: string; mode: 'condition' | 'visit'; a: string | number; b: string | number; condition?: string }
export interface TransitionsBody { level?: 'group'; condition: string; drawId?: string; patient?: string }
export interface SampleBody { drawId: string; condition: string }
export interface MeasuresBody extends SampleBody { measure: string }

/** The routes and the answer each one gives. */
export interface BehaviourRoutes {
  summary: [undefined, BehaviourSummary]; quality: [undefined, QualityAnswer]; mix: [MixBody, MixAnswer];
  points: [PointsBody, PointsAnswer]; pairs: [PairsBody, PairsAnswer]; transitions: [TransitionsBody, TransitionsAnswer & GroupTransitionsAnswer];
  cells: [SampleBody, CellsAnswer]; measures: [MeasuresBody, MeasuresAnswer];
}
export type BehaviourRoute = keyof BehaviourRoutes;

const mock = () => import.meta.env.VITE_API_MOCK === '1';
const path = (id: string, route: BehaviourRoute) => '/sessions/' + encodeURIComponent(id) + '/behaviour/' + route;
// One answer per session, route and body: the dataset of a session never changes, so every card shares it.
const answers = new Map<string, Promise<unknown>>();

/** One behaviour route of this session (GET for summary and quality, POST with the body for the others). A 422 keeps
 *  the API's fixed message; a failed answer is not kept, so the card's Retry asks again. */
export function behaviourRoute<R extends BehaviourRoute>(session: Pick<Session, 'sessionId'>, route: R, body?: BehaviourRoutes[R][0]): Promise<BehaviourRoutes[R][1]> {
  const key = JSON.stringify([session.sessionId, route, body ?? null]);
  let pending = answers.get(key) as Promise<BehaviourRoutes[R][1]> | undefined;
  if (!pending) {
    pending = withSession(session.sessionId, async id => mock()
      ? (await import('../mock/behaviour')).mockBehaviourRoute(route, body) as Promise<BehaviourRoutes[R][1]>
      : request<BehaviourRoutes[R][1]>(path(id, route), body));
    answers.set(key, pending);
    pending.catch(() => { if (answers.get(key) === pending) answers.delete(key); });
  }
  return pending;
}
export const behaviourSummary = (session: Pick<Session, 'sessionId'> & { summary?: unknown }) => behaviourRoute(session, 'summary');

/** The status band's line for a behaviour session: cells, samples and subjects. */
export function behaviourBandSummary(summary: Pick<BehaviourSummary, 'cells' | 'samples' | 'subjects'>): string {
  const count = (n: number, one: string) => n.toLocaleString('en-US') + ' ' + one + (n === 1 ? '' : 's');
  return [count(summary.cells, 'cell'), count(summary.samples, 'sample'), count(summary.subjects, 'subject')].join(' · ');
}
