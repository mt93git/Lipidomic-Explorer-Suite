// UX6-A 3: once the design is confirmed the Canvas still offers the Design dialog: Analysis settings names the board's
// study design and its "Study design…" button closes the sheet and opens the dialog (App wires onDesign).
import { beforeEach, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
const hooks = vi.hoisted(() => ({ values: [] as unknown[], cursor: 0 }));
const edge = vi.hoisted(() => ({ handle: {} as Record<string, unknown> }));
vi.mock('react', async original => ({ ...await original<typeof import('react')>(),
  useState: (initial: unknown) => { const i = hooks.cursor++; if (!(i in hooks.values)) hooks.values[i] = initial;
    return [hooks.values[i], (v: unknown) => { hooks.values[i] = v; }]; },
  useReducer: (_: unknown, initial: unknown) => [initial, () => {}],
  useEffect: () => {}, useRef: () => ({ current: null }), useContext: () => edge.handle,
}));
vi.mock('../api', () => ({ getAnalysis: vi.fn(), updateAnalysis: vi.fn() }));
vi.mock('./forms/SchemaForm.jsx', () => ({ SchemaForm: () => null }));
vi.mock('./Toast', () => ({ Toast: () => null }));
import { AnalysisSettings } from './AnalysisSettings';
import type { Session } from '../api';

function elements(node: any): ReactElement<any>[] { if (!node || typeof node !== 'object') return []; if (Array.isArray(node)) return node.flatMap(elements); return [node, ...elements(node.props?.children)]; }
const text = (node: any): string => typeof node === 'string' || typeof node === 'number' ? String(node) : Array.isArray(node) ? node.map(text).join('') : node?.props ? text(node.props.children) : '';
const draw = (design: Session['design'], props: { onDesign?: () => void; onClose?: () => void } = {}) => { hooks.cursor = 0;
  return elements(AnalysisSettings({ session: { sessionId: 's', design } as Session, onClose: props.onClose ?? (() => {}), onApplied: () => {}, onDesign: props.onDesign })); };
const button = (tree: ReactElement<any>[]) => tree.find(e => e.type === 'button' && text(e) === 'Study design…');
beforeEach(() => { hooks.values = []; edge.handle = {}; });

it('names the confirmed design in words and opens the Design dialog from the sheet', () => {
  const onDesign = vi.fn(), onClose = vi.fn();
  const tree = draw({ allowed: true, unit: 'Animal', type: 'independent', confirmed: true }, { onDesign, onClose });
  const section = tree.find(e => e.props?.className === 'analysis-design')!;
  expect(text(section)).toContain('Independent experimental units · Animal');
  expect(section.props['aria-labelledby']).toBeTruthy();
  button(tree)!.props.onClick();
  expect(onClose).toHaveBeenCalledOnce(); expect(onDesign).toHaveBeenCalledOnce();
});
it('a paired board with a saved follow-up reads as Prepare does; an unconfirmed one says so', () => {
  edge.handle = { savedDesign: () => ({ unit: 'Human', type: 'paired', followUp: { patientField: 'Patient', timepoints: [] } }) };
  expect(text(draw({ allowed: false, unit: 'Human', type: 'paired', confirmed: true }, { onDesign: () => {} }).find(e => e.props?.className === 'analysis-design'))).toContain('Paired (same patient over time) · Human');
  edge.handle = {};
  expect(text(draw({ allowed: false, unit: null, type: null, confirmed: false }, { onDesign: () => {} }).find(e => e.props?.className === 'analysis-design'))).toContain('Not confirmed');
});
it('without onDesign (no Design dialog to open) the sheet shows no entry', () => {
  expect(button(draw({ allowed: true, unit: 'Animal', type: 'independent', confirmed: true }))).toBeUndefined();
});
