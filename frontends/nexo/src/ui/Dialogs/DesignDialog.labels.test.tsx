// UX6-A 1: the Design dialog names the designs as Prepare does (one label map); the raw values only go on the wire.
// UX6-A 3: reopened on a board whose design is confirmed, it starts from that design.
import { beforeEach, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
const hooks = vi.hoisted(() => ({ values: [] as unknown[], cursor: 0 }));
const edge = vi.hoisted(() => ({ handle: {} as Record<string, unknown> }));
vi.mock('react', async original => ({ ...await original<typeof import('react')>(),
  useState: (initial: unknown) => { const i = hooks.cursor++; if (!(i in hooks.values)) hooks.values[i] = initial;
    return [hooks.values[i], (v: unknown) => { hooks.values[i] = v; }]; },
  useId: () => 'design', useEffect: () => {}, useRef: () => ({ current: null }), useContext: () => edge.handle,
}));
vi.mock('../../api', () => ({ confirmDesign: vi.fn() }));
vi.mock('../model', () => ({ ui: () => {} }));
import { DesignDialog } from './DesignDialog';
import { prepareStrings } from '../entry/strings';
import { relationshipLabels } from '../designLabels';
import type { SavedDesign } from '../../state/nexo';

function elements(node: any): ReactElement<any>[] { if (!node || typeof node !== 'object') return []; if (Array.isArray(node)) return node.flatMap(elements); return [node, ...elements(node.props?.children)]; }
const text = (node: any): string => typeof node === 'string' || typeof node === 'number' ? String(node) : Array.isArray(node) ? node.map(text).join('') : node?.props ? text(node.props.children) : '';
const draw = (saved?: SavedDesign) => { hooks.cursor = 0; return elements(DesignDialog({ sessionId: 's', saved, onConfirmed: () => {}, onClose: () => {} })); };
const relationship = (tree: ReactElement<any>[]) => tree.find(e => e.type === 'select' && e.props.children?.some?.((o: any) => o?.props?.value === 'paired'));
const options = (tree: ReactElement<any>[]) => relationship(tree)!.props.children.map((o: ReactElement<any>) => [o.props.value, text(o)]);
beforeEach(() => { hooks.values = []; edge.handle = {}; });

it('shows the same words as Prepare, with the raw design as the option value', () => {
  expect(prepareStrings.relationships).toBe(relationshipLabels);
  expect(options(draw())).toEqual([['independent', 'Independent experimental units'], ['paired', 'Matched or repeated measurements']]);
});
it('a saved patient follow-up reads paired as Prepare does', () => {
  const followUp = { patientField: 'Patient', timepoints: [{ label: 'BL', day: 0 }, { label: 'D7', day: 7 }] };
  expect(options(draw({ unit: 'Human', type: 'paired', followUp }))).toEqual([['independent', 'Independent experimental units'], ['paired', 'Paired (same patient over time)']]);
});
it('starts from the design confirmed on the board when none was saved with it', () => {
  edge.handle = { getSession: () => ({ design: { allowed: false, unit: 'Human', type: 'paired', confirmed: true } }) };
  const tree = draw();
  expect(relationship(tree)!.props.value).toBe('paired');
  expect(tree.find(e => e.type === 'select' && e !== relationship(tree))!.props.value).toBe('Human');
});
