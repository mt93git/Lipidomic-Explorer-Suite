// The Feature box of Patient trajectories and Paired change: a name that is not a feature of the level keeps the drawn
// feature and says so under the field, instead of reverting without a word.
import { beforeEach, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
// React's hooks as plain state kept across renders; effects are collected, not run (the drawn feature does not change).
const hooks = vi.hoisted(() => ({ values: [] as unknown[], cursor: 0 }));
vi.mock('react', async original => ({ ...await original<typeof import('react')>(),
  useState: (initial: unknown) => { const i = hooks.cursor++; if (!(i in hooks.values)) hooks.values[i] = initial; return [hooks.values[i], (v: unknown) => { hooks.values[i] = v; }]; },
  useEffect: () => {}, useId: () => ':f1:' }));
import { FeatureField } from '../ui/Inspector/FollowUpSection';

const text = (node: any): string => node == null || typeof node === 'boolean' ? '' : typeof node !== 'object' ? String(node) : Array.isArray(node) ? node.map(text).join('') : text(node.props?.children);
function elements(node: any): ReactElement<any>[] { if (!node || typeof node !== 'object') return []; if (Array.isArray(node)) return node.flatMap(elements); return [node, ...elements(node.props?.children)]; }
const change = vi.fn();
const features = ['PC', 'PE', 'TG'];
function render() { hooks.cursor = 0; return elements(FeatureField({ features, feature:'PC', change })); }
const input = (tree: ReactElement<any>[]) => tree.find(e => e.type === 'input' && e.props['aria-label'] === 'Feature')!;
const live = (tree: ReactElement<any>[]) => tree.find(e => e.props?.['aria-live'] === 'polite')!;
const type = (value: string) => input(render()).props.onChange({ target:{ value } });
beforeEach(() => { hooks.values = []; change.mockClear(); });

it('says under the field that the typed feature does not exist, keeps the drawn one and its suggestions', () => {
  const first = render();
  expect(live(first)).toBeDefined();
  expect(text(live(first))).toBe(''); // the live region is there before any message, so the message is announced
  type('XYZ');
  input(render()).props.onBlur();
  const tree = render(), note = live(tree);
  expect(change).not.toHaveBeenCalled();
  expect(input(tree).props.value).toBe('PC');
  expect(text(note)).toBe('No feature called ‘XYZ’ at this level');
  expect(input(tree).props['aria-invalid']).toBe(true);
  expect(input(tree).props['aria-describedby']).toBe(note.props.id);
  expect(tree.filter(e => e.type === 'option').map(e => e.props.value)).toEqual(features);
});
it('says it on Enter too, keeping the typed name to correct', () => {
  type('XYZ');
  input(render()).props.onKeyDown({ key:'Enter' });
  const tree = render();
  expect(text(live(tree))).toBe('No feature called ‘XYZ’ at this level');
  expect(input(tree).props.value).toBe('XYZ');
});
it('clears the message when a feature of the level is chosen, and says nothing for an empty box', () => {
  type('XYZ'); input(render()).props.onBlur();
  type('PE');
  expect(change).toHaveBeenCalledWith({ feature:'PE' });
  expect(text(live(render()))).toBe('');
  type(''); input(render()).props.onBlur();
  expect(text(live(render()))).toBe('');
  expect(input(render()).props['aria-invalid']).toBeUndefined();
});
