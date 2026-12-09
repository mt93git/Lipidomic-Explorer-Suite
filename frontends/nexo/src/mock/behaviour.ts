// The dev mock's behaviour dataset (VITE_API_MOCK=1; campaign "Nexo for behaviour datasets", phase P5b item 6): one
// released behaviour dataset whose every route answers with the synthetic fixture's numbers
// (tests/fixtures/behaviour-dataset-v1), written to behaviourFixture.json by scripts/behaviour-mock-snapshot.py from
// the independent reference of the Nexo API routes. The JSON loads on first use, so a lipid session never pays for it.
import type { DatasetSession } from '../api/types';
import type { BehaviourRoute } from '../behaviour/session';
import type { BehaviourSummary } from '../behaviourCharts/types';

/** The released behaviour dataset of the mock (synthetic study STD900). */
export const MOCK_BEHAVIOUR = { adminDatasetId: '6b1e9d3a-2c4f-4e8a-9d17-3a5b7c9e0900', orderCode: 'STD900', version: 1, sha256: '90'.repeat(32) } as const;
export const isMockBehaviour = (adminDatasetId: string | null | undefined) => adminDatasetId === MOCK_BEHAVIOUR.adminDatasetId;
interface Fixture {
  summary: BehaviourSummary; quality: unknown; mix: Record<string, unknown>; points: Record<string, unknown>; pairs: Record<string, unknown>;
  transitions: Record<string, unknown>; cells: Record<string, unknown>; measures: Record<string, unknown>; measureNames: string[];
  background: unknown[]; measurePatients: string[];
}
let loaded: Promise<Fixture> | undefined;
// Only the mock build carries the fixture (Vite replaces the flag, so a real build drops the import and its chunk).
export const mockBehaviourFixture = () => loaded ??= import.meta.env.VITE_API_MOCK === '1'
  ? import('./behaviourFixture.json').then(m => (m.default ?? m) as unknown as Fixture)
  : Promise.reject(new Error('The behaviour fixture is only in the mock build.'));

/** The API's 422 for a behaviour route: a fixed reason and message, never a value read from the file. */
export class MockBehaviourError extends Error { constructor(readonly reason: string, message: string) { super(message); } }
const refuse = (reason: string, message: string): never => { throw new MockBehaviourError(reason, message); };

/** POST /datasets/sessions for the behaviour dataset: the session the API opens (api_behaviour_session_response). */
export async function mockBehaviourSession(): Promise<DatasetSession> {
  const { summary } = await mockBehaviourFixture();
  return {
    sessionId: crypto.randomUUID(), workspace: 'nexo-lab', projectWorkspace: 'nexo-lab', checkpointSha256: MOCK_BEHAVIOUR.sha256,
    datasetKind: 'behaviour', preparation: { revision: null, check: 'read from behaviour dataset v1' }, settings: {},
    canvas: { version: '1', libraryHidden: false, nodes: [] }, nexo: null, summary: structuredClone(summary),
    samples: summary.samples, lipids: 0, inputs: {}, design: { allowed: false, unit: null, type: null, confirmed: false }, deState: null,
    dataset: { sha256: MOCK_BEHAVIOUR.sha256, format: 1, adminDatasetId: MOCK_BEHAVIOUR.adminDatasetId, orderCode: MOCK_BEHAVIOUR.orderCode,
      version: MOCK_BEHAVIOUR.version, datasetKind: 'behaviour' },
  } as unknown as DatasetSession;
}

const key = (...parts: unknown[]) => parts.map(p => p ?? '').join('|');
/** One behaviour route, as the API answers it for the fixture. */
export async function mockBehaviourRoute(route: BehaviourRoute, raw: unknown): Promise<unknown> {
  const f = await mockBehaviourFixture(), body = (raw ?? {}) as Record<string, unknown>;
  const conditions = f.summary.conditions;
  if (typeof body.condition === 'string' && !conditions.includes(body.condition)) refuse('unknown_condition', 'This dataset has no such condition.');
  const found = (table: Record<string, unknown>, k: string, reason: string, message: string) => k in table ? structuredClone(table[k]) : refuse(reason, message);
  switch (route) {
    case 'summary': return structuredClone(f.summary);
    case 'quality': return structuredClone(f.quality);
    case 'mix': return body.level === 'sample' ? found(f.mix, key('sample', body.drawId, body.condition), 'unknown_draw', 'This dataset has no such draw.')
      : body.level === 'group' ? found(f.mix, key('group', '', body.condition), 'request_invalid', 'Expected a condition.')
      : found(f.mix, key('visit', body.patient, body.condition), 'unknown_patient', 'This dataset has no such patient.');
    case 'points': return found(f.points, key(body.behaviour, body.condition, body.level), 'request_invalid', 'Expected a behaviour, a condition and a level.');
    case 'pairs': {
      const day = (v: unknown) => typeof v === 'number' ? 'D' + v : v;
      return body.mode === 'condition' ? found(f.pairs, key(body.behaviour, 'condition', body.a, body.b), 'request_invalid', 'Expected two different conditions.')
        : found(f.pairs, key(body.behaviour, 'visit', day(body.a), day(body.b), body.condition), 'request_invalid', 'Expected a day: a whole number or D<day>.');
    }
    case 'transitions': return body.level === 'group' ? found(f.transitions, key('group', '', body.condition), 'request_invalid', 'Expected a condition.')
      : body.drawId ? found(f.transitions, key('draw', body.drawId, body.condition), 'unknown_draw', 'This dataset has no such draw.')
      : found(f.transitions, key('patient', body.patient, body.condition), 'unknown_patient', 'This dataset has no such patient.');
    case 'cells': {
      const cells = found(f.cells, key(body.drawId, body.condition), 'unknown_sample', 'This draw has no sample in that condition.') as Record<string, unknown>;
      return { ...cells, background: structuredClone(f.background) };
    }
    case 'measures': {
      const k = key(body.drawId, body.condition, body.measure);
      if (k in f.measures) return { unitsNote: 'Units not confirmed. Atlas measure setting: voxels and frames.', ...structuredClone(f.measures[k] as object) };
      if (!f.measureNames.includes(String(body.measure))) refuse('measure_missing', 'The Atlas version of this dataset does not declare this measure.');
      return refuse('mock_not_kept', 'The mock keeps cell measures for ' + f.measurePatients.join(', ') + ' only.');
    }
  }
}
