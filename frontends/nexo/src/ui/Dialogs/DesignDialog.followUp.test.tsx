import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
const hooks = vi.hoisted(() => ({ values: [] as unknown[], cursor: 0 }));
const edge = vi.hoisted(() => ({
  confirmDesign: vi.fn(), openDatasetSession: vi.fn(), saveDesign: vi.fn(), getSession: vi.fn(), confirm: vi.fn(), close: vi.fn(),
}));
vi.mock('react', async original => ({ ...await original<typeof import('react')>(),
  useState: (initial: unknown) => {
    const i = hooks.cursor++;
    if (!(i in hooks.values)) hooks.values[i] = typeof initial === 'function' ? initial() : initial;
    return [hooks.values[i], (v: unknown) => { hooks.values[i] = typeof v === 'function' ? v(hooks.values[i]) : v; }];
  },
  useReducer: (_: unknown, initial: unknown) => [initial, () => {}],
  useId: () => 'design', useEffect: () => {}, useRef: () => ({ current: null }), useContext: () => edge,
}));
vi.mock('../../api', () => ({
  confirmDesign: edge.confirmDesign, openDatasetSession: edge.openDatasetSession, getCatalog: async () => ({ outputs: [] }),
}));
vi.mock('../model', () => ({ ui: () => {} }));

import { DesignDialog } from './DesignDialog';
import { AnalysisSettings } from '../AnalysisSettings';
import { PrepareScreen } from '../entry/PrepareScreen';
import { validateNexo, withSavedDesign, type SavedDesign } from '../../state/nexo';
import { mockDatasetChoices, mockDatasets } from '../../mock/dataset';
import { followUpInfo, sessionCatalog } from '../../api/followUp';
import type { DatasetSettings, Session } from '../../api';
import { designOrder, withVisitSamples } from '../followUp';
import { invalidateAnalysis } from '../../analysisGeneration';

const labels = ['BL', 'D7', 'Day 28', 'Relapse'];
const followUp = { patientField: 'PatientNumber', timepoints: labels.map((label, i) => ({ label, day: [0, 8, 31, 45][i] })) };
function elements(node: any): ReactElement<any>[] { if (!node || typeof node !== 'object') return []; if (Array.isArray(node)) return node.flatMap(elements); return [node, ...elements(node.props?.children)]; }
const draw = (saved?: SavedDesign) => { hooks.cursor = 0; return elements(DesignDialog({ sessionId: 's', saved, onConfirmed: edge.confirm, onClose: edge.close })); };
const changeRelationship = (tree: ReactElement<any>[], type: string) => {
  tree.find(e => e.type === 'select' && ['independent', 'paired'].includes(e.props.value))!.props.onChange({ target: { value: type } });
};
const submitForm = (tree: ReactElement<any>[]) => tree.find(e => e.type === 'form')!.props.onSubmit({ preventDefault() {} });
const submit = async (tree: ReactElement<any>[]) => {
  edge.close.mockClear();
  submitForm(tree);
  await vi.waitFor(() => expect(edge.close).toHaveBeenCalledOnce());
};
beforeEach(() => {
  hooks.values = [];
  vi.resetAllMocks();
  edge.getSession.mockReturnValue({});
  edge.confirmDesign.mockImplementation(async (sessionId, unit, type, timepointOrder) => {
    invalidateAnalysis(sessionId);
    return { allowed: type === 'independent', unit, type, confirmed: true, timepointOrder };
  });
  vi.stubGlobal('window', { dispatchEvent() {} });
  vi.stubGlobal('CustomEvent', class { constructor(public type: string) {} });
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

it('paired: confirms with the follow-up order and saves its definition', async () => {
  await submit(draw({ unit: 'Human', type: 'paired', followUp }));
  expect(edge.confirmDesign).toHaveBeenCalledWith('s', 'Human', 'paired', labels);
  expect(edge.saveDesign).toHaveBeenCalledWith({ unit: 'Human', type: 'paired', followUp });
});
it('independent: keeps the follow-up definition in the checkpoint and omits its order from the design call', async () => {
  const saved = { unit: 'Human', type: 'paired' as const, followUp };
  changeRelationship(draw(saved), 'independent');
  await submit(draw(saved));
  expect(edge.confirmDesign).toHaveBeenCalledWith('s', 'Human', 'independent');
  expect(edge.saveDesign).toHaveBeenCalledWith({ unit: 'Human', type: 'independent', followUp });
});

it('restores the Prepare visits and follow-up cards when Paired is confirmed from Analysis settings after an Independent checkpoint', async () => {
  vi.stubEnv('VITE_API_MOCK', '1');
  const dataset = mockDatasets.find(d => d.orderCode === 'ORD058' && d.version === 1)!;
  const session = { sessionId: 's', dataset, canvas: { nodes: [] } } as unknown as Session;
  const choices = mockDatasetChoices(dataset)!;
  const prepared = vi.fn<(settings: DatasetSettings) => void>();
  edge.openDatasetSession.mockResolvedValue({ status: 'ready', session });
  const prepare = () => { hooks.cursor = 0; return elements(PrepareScreen({ dataset, choices, onPrepared: prepared, onCancel: () => {} })); };
  const dayInput = (label: string) => prepare().find(e => e.type === 'input' && e.props['aria-label'] === 'Day of ' + label)!;
  for (const { label, day } of followUp.timepoints) {
    dayInput(label).props.onChange({ target: { value: String(day) } });
    dayInput(label).props.onBlur();
  }
  prepare().find(e => e.type === 'button' && e.props.children === 'Confirm follow-up')!.props.onClick();
  prepare().find(e => e.type === 'select' && elements(e.props.children).some(option => option.props.children === 'Human'))!.props.onChange({ target: { value: 'Human' } });
  submitForm(prepare());
  await vi.waitFor(() => expect(prepared).toHaveBeenCalledOnce());
  const preparedDesign = prepared.mock.calls[0][0].design as SavedDesign;
  const preparedFollowUp = withVisitSamples(followUp, choices.sampleFields!, prepared.mock.calls[0][0].samples);
  expect(preparedDesign.followUp).toEqual(preparedFollowUp);
  session.design = await edge.confirmDesign.mock.results[0].value;
  session.nexo = withSavedDesign(undefined, preparedDesign);
  edge.getSession.mockReturnValue(session);
  edge.saveDesign.mockImplementation(design => { session.nexo = withSavedDesign(session.nexo ?? undefined, design); });
  edge.confirm.mockImplementation(design => { session.design = design; });

  const switchFromSettings = async (type: string) => {
    hooks.values = [];
    hooks.cursor = 0;
    const open = vi.fn(() => { hooks.values = []; return draw(session.nexo?.design); });
    const settings = elements(AnalysisSettings({ session, onClose: () => {}, onApplied: () => {}, onDesign: open }));
    settings.find(e => e.type === 'button' && e.props.children === 'Study design…')!.props.onClick();
    changeRelationship(open.mock.results[0].value, type);
    await submit(draw(session.nexo?.design));
  };

  await switchFromSettings('independent');
  expect(edge.confirmDesign).toHaveBeenLastCalledWith('s', 'Human', 'independent');
  expect((await followUpInfo(session)).inference).toBe(false);
  session.nexo = validateNexo(JSON.parse(JSON.stringify(session.nexo)));
  expect(session.nexo.design).toEqual({ unit: 'Human', type: 'independent', followUp: preparedFollowUp });
  expect(designOrder({ design: session.nexo.design })).toBeUndefined();

  await switchFromSettings('paired');
  expect(edge.confirmDesign).toHaveBeenLastCalledWith('s', 'Human', 'paired', labels);
  expect(session.nexo.design).toEqual({ unit: 'Human', type: 'paired', followUp: preparedFollowUp });
  const info = await followUpInfo(session);
  expect(info.timepoints.map(({ label, day }) => ({ label, day }))).toEqual(followUp.timepoints);
  expect(info.inference).toBe(true);
  const catalog = await sessionCatalog(session);
  expect(catalog.outputs.map(entry => entry.id)).toEqual([
    'nexo_followup-volcano', 'nexo_followup-heatmap', 'nexo_followup-trajectories', 'nexo_followup-paired',
  ]);
});
