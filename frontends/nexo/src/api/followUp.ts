import { request, type Session } from '../api';
import { withSession } from './session';
import { mockChange, mockDesign, mockFollowUp } from '../mock/followUpTrajectories';

export type FollowUpLevel = 'class' | 'subclass' | 'lipid';
export type PairedTest = 't' | 'wilcoxon';
export interface FollowUpInfo {
  available: boolean; reason: string | null; inference: boolean; inferenceReason: string | null;
  patients: number; reference: string; timepoints: { label: string; day: number | null; patients: number }[];
  levels: FollowUpLevel[]; revision: string;
}
export interface ChangeRequest { level: FollowUpLevel; reference: string; test: PairedTest }
export interface ChangeRow {
  feature: string; class: string; timepoint: string; day: number | null; nPairs: number;
  meanChange: number | null; sd: number | null; p: number | null; q: number | null;
}
export interface FollowUpProvenance { source: 'nexo-api follow-up'; revision: string; scale: 'log2' }
export interface ChangeResult extends ChangeRequest { correction: 'BH'; rows: ChangeRow[]; provenance: FollowUpProvenance }

export function getFollowUp(session: Session): Promise<FollowUpInfo> {
  if (import.meta.env.VITE_API_MOCK === '1') {
    const {available, inference} = mockDesign(session);
    return Promise.resolve(mockFollowUp(available, inference));
  }
  return withSession(session.sessionId, id => request('/sessions/' + encodeURIComponent(id) + '/followup'));
}
export function getFollowUpChange(session: Session, body: ChangeRequest): Promise<ChangeResult> {
  if (import.meta.env.VITE_API_MOCK === '1') return Promise.resolve(mockChange(body, mockDesign(session).inference));
  return withSession(session.sessionId, id => request('/sessions/' + encodeURIComponent(id) + '/followup/change', body));
}
