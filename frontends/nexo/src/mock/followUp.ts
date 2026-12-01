// The mock follow-up routes. followUpData.json holds the answers of the real routes (frontends/nexo-api/followup.R,
// through plumber with Team's serializer) for invented log2 measurements of the mock follow-up dataset: P01–P08 at
// BL, D7, Day 28 and Relapse (P04 missed D7, P07 missed Relapse) and the second release's Day 42 draws for P01 and P02.
// The lipids carry Team's annotation (GP_PC, GP_PE_E, GL_TAG, SP_SM, ...), so the levels are categories (GP, SP, GL),
// classes (PC, PE, TAG, ...), subclasses (PE_E) and lipids. The group levels were rebuilt through the real routes from
// the lipid values, with the Day 42 replicate draws taken as one draw at their log2 mean.
// Rows are [feature, class, timepoint, nPairs, meanChange, sd, t p, t q, Wilcoxon p, Wilcoxon q] against BL; points
// are [patient, timepoint, value, change]. Nothing here computes a statistic: it filters the stored answers.
import data from './followUpData.json';
import { mockDatasetRecord } from './dataset';
import type { Session } from '../api/types';
import type { ChangeQuery, ChangeRow, Changes, FollowUpInfo, Level, Provenance, TrajectoryQuery, Trajectories, Visit } from '../api/followUp';

type Row = [string, string, string, number, number | null, number | null, number | null, number | null, number | null, number | null];
type Point = [string, string, number, number | null];
const rows = data.rows as unknown as Record<Level, Row[]>;
const points = data.points as unknown as Record<Level, Record<string, Point[]>>;
const unavailable = 'This session has no confirmed patient follow-up in the prepared data.';

// The API's day parser (api_followup_day), for visits the saved design does not date.
function parsedDay(label: string) {
  const text = label.trim().toLowerCase();
  if (['t0','bl','baseline','pre'].includes(text)) return 0;
  const match = text.match(/^(d|days?)?[\s_]*(\d{1,5})([\s_]*(d|days?))?$/);
  return match ? Number(match[2]) : null;
}
const flag = () => (globalThis as {window?:{__nexoPrefetchMock?:{followUpInference?:boolean}}}).window?.__nexoPrefetchMock?.followUpInference;

export function mockFollowUpInfo(session: Session): FollowUpInfo {
  const dataset = session.dataset ?? session.nexo?.dataset;
  const record = dataset && mockDatasetRecord(dataset.adminDatasetId);
  const fields = record?.fields, design = session.nexo?.design?.followUp;
  const samples = (dataset?.settings?.samples ?? record?.samples ?? []).filter(id => fields?.PatientNumber?.[id] && fields.TimePoint?.[id]);
  const byVisit = new Map<string,Set<string>>(), visitsOf = new Map<string,Set<string>>();
  for (const id of samples) {
    const patient = fields!.PatientNumber[id], label = fields!.TimePoint[id];
    if (!byVisit.has(label)) byVisit.set(label,new Set());
    byVisit.get(label)!.add(patient);
    if (!visitsOf.has(patient)) visitsOf.set(patient,new Set());
    visitsOf.get(patient)!.add(label);
  }
  // Team's saved order and days first, then the other observed visits by day, undated last (api_followup_timepoints).
  const saved = (design?.timepoints ?? []).filter(t => byVisit.has(t.label));
  const day = (label: string) => { const point = saved.find(t => t.label === label); return point ? (Number.isFinite(point.day) ? point.day as number : null) : parsedDay(label); };
  const rest = [...byVisit.keys()].filter(label => !saved.some(t => t.label === label))
    .sort((a,b) => (day(a) ?? Infinity) - (day(b) ?? Infinity));
  const timepoints: Visit[] = [...saved.map(t => t.label),...rest].map(label => ({label,day:day(label),patients:byVisit.get(label)!.size}));
  const confirmed = !!design?.patientField && saved.length > 1;
  const available = !!record && (confirmed || [...visitsOf.values()].some(v => v.size > 1));
  const inference = available && session.design?.type !== 'independent' && flag() !== false;
  const reference = timepoints.find(t => t.label === 'BL') ?? timepoints.find(t => t.day === 0) ?? timepoints[0];
  return {available, reason:available ? null : unavailable, inference,
    inferenceReason:available && !inference ? 'Team does not allow paired inference for this preparation and design.' : null,
    patients:available ? visitsOf.size : 0, reference:reference?.label ?? null, timepoints:available ? timepoints : [],
    levels:['category','class','subclass','lipid'], revision:record?.sha256 ?? ''};
}
const provenance = (info: FollowUpInfo): Provenance => ({source:'nexo-api follow-up', revision:info.revision, scale:'log2'});
// The stored answers are against BL, the default reference of the mock dataset.
function requireReference(info: FollowUpInfo, reference: string) {
  if (!info.available) throw Object.assign(new Error(info.reason ?? unavailable), {status:422});
  if (reference !== data.reference || !info.timepoints.some(t => t.label === reference))
    throw Object.assign(new Error('Unknown reference time point.'), {status:422});
}
export function mockFollowUpChange(info: FollowUpInfo, query: ChangeQuery): Changes {
  requireReference(info, query.reference);
  const visits = new Map(info.timepoints.map(t => [t.label,t]));
  const out: ChangeRow[] = rows[query.level].flatMap(([feature,group,timepoint,nPairs,meanChange,sd,pT,qT,pW,qW]) => {
    const visit = visits.get(timepoint);
    if (!visit) return [];
    const [p,q] = !info.inference ? [null,null] : query.test === 't' ? [pT,qT] : [pW,qW];
    return [{feature,class:group,timepoint,day:visit.day,nPairs,meanChange,sd,p,q}];
  });
  return {level:query.level, reference:query.reference, test:query.test, correction:'BH', rows:out, provenance:provenance(info)};
}
export function mockFollowUpTrajectories(info: FollowUpInfo, query: TrajectoryQuery): Trajectories {
  requireReference(info, info.reference ?? '');
  const stored = Object.hasOwn(points[query.level] ?? {}, query.feature) ? points[query.level][query.feature] : undefined;
  if (!stored) throw Object.assign(new Error('Unknown feature at this level.'), {status:404});
  const visits = new Map(info.timepoints.map(t => [t.label,t]));
  return {level:query.level, feature:query.feature, points:stored.flatMap(([patient,timepoint,value,change]) => {
    const visit = visits.get(timepoint);
    return visit ? [{patient,timepoint,day:visit.day,value,change}] : [];
  }), provenance:provenance(info)};
}
