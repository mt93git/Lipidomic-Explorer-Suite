// The Canvas's Confirm study design keeps a saved patient follow-up (Prepare) with a paired design and sends its order.
import { beforeEach, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
const hooks = vi.hoisted(() => ({ values: [] as unknown[], cursor: 0 }));
const edge = vi.hoisted(() => ({ confirmDesign: vi.fn(), saveDesign: vi.fn() }));
vi.mock('react', async original => ({ ...await original<typeof import('react')>(),
  useState: (initial: unknown) => { const i = hooks.cursor++; if (!(i in hooks.values)) hooks.values[i] = initial;
    return [hooks.values[i], (v: unknown) => { hooks.values[i] = v; }]; },
  useId: () => 'design', useEffect: () => {}, useRef: () => ({ current: null }), useContext: () => ({ saveDesign: edge.saveDesign }),
}));
vi.mock('../../api', () => ({ confirmDesign: edge.confirmDesign }));
vi.mock('../model', () => ({ ui: () => {} }));
import { DesignDialog } from './DesignDialog';
import type { SavedDesign } from '../../state/nexo';

const followUp = { patientField: 'PatientNumber', timepoints: [{ label: 'BL', day: 0 }, { label: 'D7', day: 7 }, { label: 'Relapse', day: null }] };
function elements(node: any): ReactElement<any>[] { if (!node || typeof node !== 'object') return []; if (Array.isArray(node)) return node.flatMap(elements); return [node, ...elements(node.props?.children)]; }
const draw = (saved: SavedDesign) => { hooks.cursor = 0; return elements(DesignDialog({ sessionId: 's', saved, onConfirmed: () => {}, onClose: () => {} })); };
const submit = async (tree: ReactElement<any>[]) => { tree.find(e => e.type === 'form')!.props.onSubmit({ preventDefault() {} }); await vi.waitFor(() => expect(edge.confirmDesign).toHaveBeenCalled()); await Promise.resolve(); };
beforeEach(() => { hooks.values = []; vi.clearAllMocks(); edge.confirmDesign.mockResolvedValue({ allowed: true, unit: 'Human', type: 'paired', confirmed: true }); vi.stubGlobal('window', { dispatchEvent() {} }); vi.stubGlobal('CustomEvent', class { constructor(public type: string) {} }); });

it('paired: confirms with the follow-up\'s order and saves the follow-up with the design', async () => {
  await submit(draw({ unit: 'Human', type: 'paired', followUp }));
  expect(edge.confirmDesign).toHaveBeenCalledWith('s', 'Human', 'paired', ['BL', 'D7', 'Relapse']);
  await vi.waitFor(() => expect(edge.saveDesign).toHaveBeenCalledWith({ unit: 'Human', type: 'paired', followUp }));
});
it('changed to independent: no order, the follow-up is not kept', async () => {
  const tree = draw({ unit: 'Human', type: 'paired', followUp });
  tree.find(e => e.type === 'select' && e.props.value === 'paired')!.props.onChange({ target: { value: 'independent' } });
  await submit(draw({ unit: 'Human', type: 'paired', followUp }));
  expect(edge.confirmDesign).toHaveBeenCalledWith('s', 'Human', 'independent');
  await vi.waitFor(() => expect(edge.saveDesign).toHaveBeenCalledWith({ unit: 'Human', type: 'independent' }));
});
