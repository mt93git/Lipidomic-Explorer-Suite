import { request, type Session } from '../api';
import type { FollowUpLevel, FollowUpProvenance } from './followUp';
import { withSession } from './session';
import { mockTrajectories } from '../mock/followUpTrajectories';

export interface TrajectoryRequest { level: FollowUpLevel; feature: string }
export interface TrajectoryPoint { patient: string; timepoint: string; day: number | null; value: number | null; change: number | null }
export interface TrajectoryResult extends TrajectoryRequest { points: TrajectoryPoint[]; provenance: FollowUpProvenance }

export function getTrajectories(session: Session, body: TrajectoryRequest): Promise<TrajectoryResult> {
  if (import.meta.env.VITE_API_MOCK === '1') return Promise.resolve(mockTrajectories(body));
  return withSession(session.sessionId, id => request('/sessions/' + encodeURIComponent(id) + '/followup/trajectories', body));
}
