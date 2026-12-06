import { expect, test } from 'vitest';
import { decideCollab, opensOnSharedBoard } from './mode';

const url = 'ws://127.0.0.1:1234/collab', project = '0a000000-0000-4000-8000-000000000001';

test('off without VITE_COLLAB_URL', () => {
  expect(decideCollab({ url: undefined, search: `?project=${project}` })).toBeNull();
});
test('off for this page with ?collab=0', () => {
  expect(decideCollab({ url, search: `?project=${project}&collab=0` })).toBeNull();
});
test('off without a project id', () => {
  expect(decideCollab({ url, search: '?checkpoint=abc' })).toBeNull();
  expect(decideCollab({ url, search: '?project=not-a-uuid' })).toBeNull();
});
test('on with the build URL and a project id', () => {
  expect(decideCollab({ url, search: `?checkpoint=abc&project=${project}` })).toEqual({ url, project });
});

// Review U12, item 6: only an existing board, only lab staff, only a retired source opens on the shared session.
test('a refused open falls back to the shared session only for lab staff on an existing board whose source is retired', () => {
  const board = { url, project }, retired = Object.assign(new Error('x'), { code: 'dataset_not_found' });
  expect(opensOnSharedBoard({ board, view: 'staff', error: retired })).toBe(true);
  expect(opensOnSharedBoard({ board: null, view: 'staff', error: retired })).toBe(false); // a fresh load
  expect(opensOnSharedBoard({ board, view: 'client', error: retired })).toBe(false);
  expect(opensOnSharedBoard({ board, view: null, error: retired })).toBe(false);
  expect(opensOnSharedBoard({ board, view: 'staff', error: Object.assign(new Error('x'), { code: 'admin_datasets_unavailable' }) })).toBe(false);
  expect(opensOnSharedBoard({ board, view: 'staff', error: new Error('x') })).toBe(false);
});
