import type * as Y from 'yjs';
import { adminHeaders } from '../api/adminToken';
import { liveSession, reopenLostSession, setSessionRecovery } from '../api/session';
import type { DatasetSession, DatasetSettings, Session } from '../api/types';
import type { Collab } from './mode';
import { datasetStrings } from '../ui/strings';

// Phase 2 (W2): with collaboration on, the project's R session is the one the sidecar opens and writes into the shared
// document (map 'meta': session {id, generation}, engineRevision, engineStatus 'waiting' | 'ready'). The page keeps the
// id it was given; the alias table (api/session.ts) sends every render and read to meta.session.id instead.
export const waitingText = 'Waiting for engine capacity';
let meta: Y.Map<unknown> | undefined;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach(listener => listener());
const shared = () => (meta?.get('session') as { id?: string } | undefined)?.id;

/** provider.ts hook: the project's document, followed for the rest of the page. */
export function followSession(doc: Y.Doc) {
  meta = doc.getMap('meta'); meta.observe(changed); changed();
}

/** The sidecar's session once it is not `lost` (a lost session is reopened by the sidecar, never by this page). */
function sessionAfter(lost: string) {
  return new Promise<string>(resolve => {
    const check = () => { const id = shared(); if (id && id !== lost) { listeners.delete(check); resolve(id); } };
    listeners.add(check); check();
  });
}

// Issue #61: the sidecar opening the project's session makes the API close the prepare session (two at most) before
// this page hears of the switch, so a read sent on the prepare session meanwhile comes back 409 session_lost.
const followed = new Set<() => void>();
const recheck = () => [...followed].forEach(check => check());
/** Resolves once `id`'s requests go to the shared session (meta.session.id). */
export function sharedSessionReady(id: string): Promise<void> {
  return new Promise(resolve => {
    const check = () => { const target = shared(); if (target && liveSession(id) === target) { followed.delete(check); listeners.delete(check); resolve(); } };
    followed.add(check); listeners.add(check); check();
  });
}

/** GET /sessions/<id>/join: the joined session's snapshot (session.R api_session_join). */
async function joinSession(id: string): Promise<Pick<Session, 'design' | 'preparation' | 'samples' | 'lipids'>> {
  const response = await fetch(`${import.meta.env.VITE_API_BASE ?? '/api/v1'}/sessions/${encodeURIComponent(id)}/join`, { headers: await adminHeaders() });
  if (!response.ok) throw new Error(`Could not join the project's analysis session (${response.status}).`);
  return response.json();
}

/** Follow meta.session for `session`: switch to every new id (snapshot from join, then `refresh` re-renders) and say
 *  while the engine waits for capacity. Returns the unsubscribe. */
export function followSharedSession(session: Session, on: { refresh(): void; waiting(waiting: boolean): void }) {
  setSessionRecovery(sessionAfter);
  let queue = Promise.resolve();
  const check = () => {
    on.waiting(meta?.get('engineStatus') === 'waiting');
    queue = queue.then(async () => {
      const id = shared();
      if (!id || id === liveSession(session.sessionId)) return;
      await reopenLostSession(session.sessionId);
      try { const { design, preparation, samples, lipids } = await joinSession(id); Object.assign(session, { design, preparation, samples, lipids }); }
      finally { on.refresh(); }
    }).catch(() => { /* A render on the new id says what went wrong on its card; the next meta change tries again. */ }).finally(recheck);
  };
  listeners.add(check); check();
  return () => { listeners.delete(check); setSessionRecovery(null); };
}

/** The board's engine status (meta.engineStatus: 'waiting', 'ready' or, when R refuses the board's dataset kind in a
 *  shared project, 'unsupported'; phase P5b item 5) now and whenever the sidecar writes it. Returns the unsubscribe. */
export function followEngineStatus(listener: (status: string | undefined) => void) {
  const check = () => { const status = meta?.get('engineStatus'); listener(typeof status === 'string' ? status : undefined); };
  listeners.add(check); check();
  return () => { listeners.delete(check); };
}

/** The project's preparation settings (meta.origin.settings, nexo-entry-build.md C3) now and whenever the sidecar writes
 *  them (a decision on the board); undefined before the board is joined. Returns the unsubscribe. */
export function followSettings(listener: (settings: DatasetSettings | undefined) => void) {
  const check = () => listener((meta?.get('origin') as { settings?: DatasetSettings } | undefined)?.settings);
  listeners.add(check); check();
  return () => { listeners.delete(check); };
}

/** Review U12, item 6: Start's way onto an EXISTING board whose source the released-only open refuses (mode.ts
 *  opensOnSharedBoard). Connecting to the board has the sidecar admit this person and open (or rebuild, with the staff
 *  reopen read) the project's R session; the page joins that session as a joiner does (GET /sessions/<id>/join), on a
 *  short-lived connection of its own (the board's own provider connects once App mounts). A session id that cannot be
 *  joined (lost before the sidecar's renewal replaced it) waits for the next one. Rejects when the sidecar refuses the
 *  connection, on `signal`, or after `timeout` ms without a joinable session. */
export async function openSharedBoard({ url, project }: Collab, signal?: AbortSignal, timeout = 120_000): Promise<DatasetSession> {
  const [{ HocuspocusProvider }, { adminToken }] = await Promise.all([import('@hocuspocus/provider'), import('../api/adminToken')]);
  let fail: (error: unknown) => void = () => {};
  const failed = new Promise<never>((_, reject) => { fail = reject; });
  failed.catch(() => {});
  const provider = new HocuspocusProvider({ url, name: project, token: async () => (await adminToken()) ?? '',
    onAuthenticationFailed: ({ reason }) => fail(Object.assign(new Error(reason), { code: reason })),
    onClose: ({ event }) => { if (event.code === 4403) fail(Object.assign(new Error(event.reason || 'dataset_not_found'), { code: 'dataset_not_found' })); } });
  const board = provider.document.getMap('meta');
  // R refuses this board's dataset kind in a shared project (P5b): no session will come, so stop with the plain sentence.
  const refused = () => { if (board.get('engineStatus') === 'unsupported') fail(Object.assign(new Error(datasetStrings.kindNotSupported), { code: 'kind_not_supported' })); };
  board.observe(refused); refused();
  const next = (lost?: string) => new Promise<string>(resolve => {
    const check = () => { const id = (board.get('session') as { id?: string } | undefined)?.id; if (id && id !== lost) { board.unobserve(check); resolve(id); } };
    board.observe(check); check();
  });
  const abort = () => fail(signal?.reason ?? new Error('aborted'));
  signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(() => fail(new Error('The project\'s analysis session did not open.')), timeout);
  try {
    if (signal?.aborted) abort();
    for (let lost: string | undefined; ;) {
      const id = await Promise.race([next(lost), failed]);
      const joined = await Promise.race([joinSession(id).then(value => value as Partial<DatasetSession>, () => null), failed]);
      if (!joined) { lost = id; continue; }
      return { inputs: {}, ...joined, sessionId: id, workspace: board.get('workspace') as string | undefined } as DatasetSession;
    }
  } finally { clearTimeout(timer); board.unobserve(refused); signal?.removeEventListener('abort', abort); provider.destroy(); }
}
