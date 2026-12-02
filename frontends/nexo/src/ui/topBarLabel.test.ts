import { expect, it } from 'vitest';
import { checkpointLabel } from './topBarLabel';
const list = [{ id: 'a', name: 'Synthetic lipid study' }, { id: 'b', name: '  ' }];
it('names the open checkpoint, else falls back to the list label', () => {
  expect(checkpointLabel(list, 'a', 'Checkpoints')).toBe('Synthetic lipid study');
  expect(checkpointLabel(list, 'b', 'Checkpoints')).toBe('Checkpoints');
  expect(checkpointLabel(list, 'missing', 'Checkpoints')).toBe('Checkpoints');
  expect(checkpointLabel(list, null, 'Checkpoints')).toBe('Checkpoints');
});
// Autosaves are saved under the internal name "autosave": the top bar never shows it, it keeps the fallback (the
// dataset label, "ORD058 · v1", or a name the person gave).
it('never names the board "autosave"', () => {
  expect(checkpointLabel([{ id: 'c', name: 'autosave' }], 'c', 'ORD058 · v1')).toBe('ORD058 · v1');
  expect(checkpointLabel([{ id: 'c', name: 'Synthetic follow-up' }], 'c', 'ORD058 · v1')).toBe('Synthetic follow-up');
});
