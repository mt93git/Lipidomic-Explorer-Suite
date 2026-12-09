import { serviceToken } from './service.mjs';
import { replaceBoard } from './board.mjs';
import { cardInstanceId } from './commits.mjs';
import { originSource } from './auth.mjs';

const BUSY_DEADLINE = 60_000;
const notAllowed = () => Object.assign(new Error('dataset_not_found'), { code: 'dataset_not_found' });

/** One promise chain and lease timer per project. The document's persisted meta supplies the origin, never a client. */
export function createEngine({ apiUrl = process.env.NEXO_API_URL, secret = process.env.NEXO_SERVICE_SECRET } = {}) {
  const base = new URL(apiUrl);
  if (base.protocol !== 'http:' || !['127.0.0.1', '[::1]', 'localhost'].includes(base.hostname)) throw new Error('NEXO_API_URL must be loopback HTTP');
  const projects = new Map();
  let closed = false;
  const write = (state, values) => state.doc.transact(() => {
    for (const [key, value] of Object.entries(values)) state.doc.getMap('meta').set(key, value);
  }, 'server');
  function queue(state, run) {
    const next = state.tail.then(run);
    state.tail = next.catch(() => {});
    return next;
  }
  // `intent` adds X-Nexo-Intent (R answers a repeat from its 10-minute store); `actor` names who the change is for.
  async function call(state, path, body, method = 'POST', { intent, actor = state.actor } = {}) {
    const meta = state.doc.getMap('meta'), started = Date.now();
    for (;;) {
      if (closed) throw new Error('Engine closed');
      const response = await fetch(`${base.href.replace(/\/$/, '')}/api/v1${path}`, {
        method, signal: AbortSignal.timeout(180_000),
        headers: { 'Content-Type': 'application/json', 'X-Nexo-Service-Token': serviceToken({
          workspace: meta.get('workspace'), project: meta.get('project'), actor, secret,
        }), ...(intent ? { 'X-Nexo-Intent': intent } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      // An answer without a body (R or a proxy in between) is no answer, not a JSON error; a refusal then says its status.
      const text = await response.text(), value = text ? JSON.parse(text) : {};
      const failure = () => Object.assign(new Error(value.message ?? value.error ?? `R answered ${response.status}`), { status: response.status, code: value.error,
        ...(typeof value.reason === 'string' && { reason: value.reason }), // a 422's fixed reason code
        ...(typeof value.source === 'string' && { source: value.source }) }); // checkpoint_source: the source R recorded
      // capacity: no worker for the project yet; busy: R's api_exclusive held by another request, retried with the
      // same intent id until BUSY_DEADLINE after the first ask.
      if (response.status === 503 && (value.error === 'capacity' || value.error === 'busy')) {
        const raw = response.headers.get('Retry-After');
        const seconds = Number(raw);
        const delay = raw !== null && Number.isFinite(seconds) ? Math.max(0, seconds * 1000) : Math.max(0, Date.parse(raw) - Date.now()) || 1000;
        if (value.error === 'busy' && Date.now() + delay > started + BUSY_DEADLINE) throw failure();
        if (value.error === 'capacity') write(state, { engineStatus: 'waiting' });
        if (!state.connections) return null;
        await new Promise(resolve => { state.wake = resolve; state.retry = setTimeout(resolve, delay); });
        state.wake = null; clearTimeout(state.retry);
        if (!state.connections) return null;
        continue;
      }
      if (!response.ok) throw failure();
      // Only a finite revision is kept: the header first, else the body's (never NaN from a header sent twice, "3, 3").
      const header = Number(response.headers.get('X-Nexo-Engine-Revision') ?? NaN);
      const revision = Number.isFinite(header) ? header : value.engineRevision;
      if (Number.isFinite(revision)) state.revision = revision;
      return value;
    }
  }
  // connections 0 releases the session (R's lease is live only while connections + inFlight > 0).
  const lease = (state, id, connections = state.connections) =>
    call(state, `/sessions/${encodeURIComponent(id)}/lease`, { connections, inFlight: 0 });
  // Who an open is for (third review of 2026-12-05, finding 8): the person acting (`by`, a re-preparation), else a
  // person still connected whom Admin still allows the source (recovery), newest connection first; never the stored
  // answer of whoever connected last. Sets state.actor to that person and answers it. Throws dataset_not_found when
  // nobody is allowed, or Admin's own error when it could not answer for anyone.
  async function authorise(state, source, workspace, by) {
    const candidates = by ? [by] : [...state.people.values()].reverse();
    let failure = null;
    for (const person of candidates) {
      try {
        if (await person.allowed?.(source, workspace)) { state.actor = person.actor; return person; }
      } catch (error) { failure ??= error; }
    }
    throw failure && !by && candidates.length ? failure : notAllowed();
  }
  async function open(state, settings, by) {
    const meta = state.doc.getMap('meta'), origin = meta.get('origin');
    if (!origin || !meta.get('workspace') || !meta.get('project')) throw new Error('Project meta origin, workspace and project are required');
    const collab = { workspace: meta.get('workspace'), project: meta.get('project') };
    // A preparation change (reopen with `settings`) prepares the dataset again, even after a restore.
    const checkpointId = settings ? undefined : origin.checkpointId;
    // R fetches an Admin dataset with the lab's reader, whatever the workspace: before every open (a restored checkpoint
    // of the dataset and a reopen after a lost session included), the person the session is open for must be allowed
    // the board's source dataset in its workspace (`allowed`, auth.mjs dataset(); Admin 0058: a client never a version
    // without pseudonyms). Without that answer nothing is opened.
    const source = originSource(origin);
    const person = source ? await authorise(state, source, meta.get('workspace'), by) : null;
    // Rebuilding a board that already had an R session (recovery, a re-preparation) from its Admin dataset for lab staff
    // (Quick check 2): R reads it with the staff reopen read (Admin 0060, which checks the actor is lab staff now), so a
    // superseded or withdrawn source still opens. A project's first open is a fresh load: released-only, as for anyone
    // else. A failed answer is no staff answer.
    const reopen = !checkpointId && !!origin.adminDatasetId && meta.has('session') &&
      await Promise.resolve(person?.staff?.()).catch(() => false) === true;
    // A checkpoint session carries no dataset of its own in R: the source goes with it, so R's person reads check it too.
    const body = checkpointId ? { checkpointId, collab: { ...collab, ...(source && { source }) } } : {
      ...(origin.adminDatasetId ? { adminDatasetId: origin.adminDatasetId } : { datasetId: origin.datasetId }), settings: settings ?? origin.settings,
      collab: { ...collab, ...(reopen && { reopen: 'staff' }) },
    };
    // P4: R opens a behaviour dataset or checkpoint only outside a shared project (422 kind_not_supported), on the first
    // open as on the one after a checkpoint_source answer. The board says so (meta engineStatus 'unsupported',
    // engineReason) and renewals stop asking R until everyone has left.
    const refusal = error => {
      if (error.status !== 422 || error.reason !== 'kind_not_supported') return error;
      state.unsupported = true;
      write(state, { engineStatus: 'unsupported', engineReason: 'kind_not_supported' });
      return Object.assign(error, { code: 'kind_not_supported' });
    };
    let opened;
    try {
      opened = await call(state, checkpointId ? '/sessions' : '/datasets/sessions', body);
    } catch (first) {
      const error = refusal(first);
      // R records the source of every checkpoint saved since Review 2 and opens one only with that source named (409
      // checkpoint_source). A board that did not know it (a pruned version row, a checkpoint saved outside Collab) takes
      // it once the person the session is for is allowed it; a board whose own source differs opens nothing.
      if (!checkpointId || error.status !== 409 || error.code !== 'checkpoint_source' || typeof error.source !== 'string') throw error;
      if (source) throw notAllowed();
      await authorise(state, error.source, meta.get('workspace'), by);
      write(state, { origin: { ...meta.get('origin'), sourceDatasetId: error.source } });
      opened = await call(state, '/sessions', { checkpointId, collab: { ...collab, source: error.source } }).catch(e => { throw refusal(e); });
    }
    if (!opened) return;
    const prefix = `/sessions/${encodeURIComponent(opened.sessionId)}`;
    const board = state.doc.getMap('nexo');
    // A restored checkpoint supplies its own design. Dataset opens also replay a later board confirmation.
    const design = meta.get('design') ?? (checkpointId ? opened.nexo?.design : (settings ?? origin.settings)?.design);
    const followUp = design?.type === 'paired' ? design.followUp : undefined;
    const confirmed = design?.confirmed || (followUp && opened.design?.confirmed);
    if (confirmed) {
      await call(state, `${prefix}/design`, { unit: design.unit, type: design.type, confirm: true,
        ...(followUp && { timepointOrder: followUp.timepoints.map(point => point.label), followUp }) });
    }
    for (const [key, method] of [['analysis', 'PATCH'], ['cohort', 'PUT'], ['palette', 'PATCH']]) {
      if (meta.has(key)) await call(state, `${prefix}/${key}`, meta.get(key), method);
    }
    const nexo = state.doc.getMap('nexo').toJSON(), nodes = state.doc.getMap('nodes');
    for (const [id, { instance }] of Object.entries(nodes.toJSON())) {
      // A fixed dashboard card (no instance) exists in every session: only its Nexo inputs and actions are replayed.
      const instanceId = cardInstanceId(id, nodes.get(id));
      if (instance) await call(state, `${prefix}/cards`, { instanceId, source: instance.source, inputs: instance.inputs ?? {} });
      const extra = nexo.nodes?.[id];
      if (extra?.inputs && Object.keys(extra.inputs).length) await call(state, `${prefix}/cards/${encodeURIComponent(instanceId)}`, { inputs: extra.inputs }, 'PATCH');
      if (extra?.actions?.length) await call(state, `${prefix}/cards/${encodeURIComponent(instanceId)}/replay`, { actions: extra.actions });
    }
    await lease(state, opened.sessionId);
    // An unseeded board (no canvas.version, as client seedDoc) takes R's open answer, with the session, in one transaction.
    state.doc.transact(() => {
      if (opened.canvas && !state.doc.getMap('canvas').has('version')) {
        replaceBoard(state.doc, opened.canvas, opened.nexo ?? { version: 1, nodes: {} });
      }
      if (confirmed && followUp) board.set('design', { unit: design.unit, type: design.type, confirmed: true, followUp });
      // engineReason: null (P4R2ASTRA-23): a board that recovers keeps no earlier refusal's reason.
      write(state, { session: { id: opened.sessionId, generation: opened.generation }, engineRevision: state.revision, engineStatus: 'ready', engineReason: null, engineQueue: state.queued ?? 0 }); // a crash may have left a count
    }, 'server');
  }
  // A preparation change (projects.mjs decisions): a session prepared with `settings`, the board replayed onto it as
  // recovery does, then the old session released. The caller writes meta.origin.settings once this has succeeded.
  async function reopen(state, settings, by) {
    const meta = state.doc.getMap('meta'), old = meta.get('session');
    await open(state, settings, by);
    if (!meta.get('session') || meta.get('session').id === old?.id) throw Object.assign(new Error('engine_unavailable'), { code: 'engine_unavailable' });
    const revision = state.revision; // the release answers the old session's revision
    if (old) await lease(state, old.id, 0).catch(() => {});
    state.revision = revision;
  }
  async function renew(state) {
    if (!state.connections || closed || state.unsupported) return;
    const session = state.doc.getMap('meta').get('session');
    if (!session) return open(state);
    try {
      const result = await lease(state, session.id);
      if (result?.generation && result.generation !== session.generation) await open(state);
    } catch (error) {
      if (error.status === 409 && error.code === 'session_lost') await open(state);
      else throw error;
    }
  }
  return {
    /** Review U12, item 2: the source dataset R recorded for checkpoint `checkpointId` of `workspace` (GET
     *  /checkpoints/<id>/source with a service identity for the project about to be made, `actor` the person asking),
     *  or null: none recorded, not found there, or R could not answer. */
    async checkpointSource({ workspace, project, actor, checkpointId }) {
      try {
        const response = await fetch(`${base.href.replace(/\/$/, '')}/api/v1/checkpoints/${encodeURIComponent(checkpointId)}/source`, {
          signal: AbortSignal.timeout(10_000), headers: { 'X-Nexo-Service-Token': serviceToken({ workspace, project, actor, secret }) } });
        const value = response.ok ? await response.json() : null;
        return typeof value?.source === 'string' && value.source ? value.source : null;
      } catch { return null; }
    },
    /** W4e second review (ASTR12): whether R holds uploaded workbook `uploadId` in `workspace` (GET /uploads/<id> with a
     *  service identity for that workspace and the project about to be made): true, false (R answers 404), or throws
     *  engine_unavailable when R cannot answer. */
    async uploadIn({ workspace, project, actor, uploadId }) {
      let response;
      try {
        response = await fetch(`${base.href.replace(/\/$/, '')}/api/v1/uploads/${encodeURIComponent(uploadId)}`, {
          signal: AbortSignal.timeout(10_000), headers: { 'X-Nexo-Service-Token': serviceToken({ workspace, project, actor, secret }) } });
      } catch { throw Object.assign(new Error('engine_unavailable'), { status: 503, reason: 'engine_unavailable' }); }
      if (response.status === 404) return false;
      const value = response.ok ? await response.json().catch(() => null) : null;
      if (!value) throw Object.assign(new Error('engine_unavailable'), { status: 503, reason: 'engine_unavailable' });
      return value.uploadId === uploadId && value.workspace === workspace;
    },
    /** `allowed(datasetId, workspace)`: whether the person connecting may have that Admin dataset on a board of that
     *  workspace; `key` names the connection (disconnect(project, key) forgets it); `staff()`: whether that person is lab
     *  staff now (Quick check 2: a rebuild of the board's dataset session for them uses the staff reopen read). */
    connect(doc, actor, allowed, key = Symbol('connection'), staff) {
      const project = doc.getMap('meta').get('project');
      let state = projects.get(project);
      if (!state) { state = { doc, actor, connections: 0, people: new Map(), left: new Set(), tail: Promise.resolve() }; projects.set(project, state); }
      // The first connection after everyone left asks R again (an unsupported kind may open after an update).
      if (!state.connections) state.unsupported = false;
      state.doc = doc; state.connections++;
      // A renewal that ended with the board unsupported (P4SOL-14) keeps that status: it is not an engine error.
      if (!state.timer) state.timer = setInterval(() => { void queue(state, () => renew(state)).catch(() => { if (!state.unsupported) write(state, { engineStatus: 'error' }); }); }, 60_000);
      // Each connect asks for the person connecting (Admin 0058; second review, finding 3), also when the session a staff
      // member opened is running: a refused person never reuses it and never becomes who the session is for.
      return queue(state, async () => {
        const meta = state.doc.getMap('meta'), source = originSource(meta.get('origin'));
        if (source && !await allowed?.(source, meta.get('workspace'))) {
          state.connections = Math.max(0, state.connections - 1);
          if (!state.connections) { clearInterval(state.timer); state.timer = null; }
          throw notAllowed();
        }
        // A connection that already left (its disconnect ran before this job) is never one recovery may ask.
        if (!state.left.delete(key)) { state.people.delete(key); state.people.set(key, { actor, allowed, staff }); }
        state.actor = actor;
        return renew(state);
      });
    },
    disconnect(project, key = state => state.people.keys().next().value) {
      const state = projects.get(project); if (!state) return;
      const gone = typeof key === 'function' ? key(state) : key;
      if (!state.people.delete(gone) && gone !== undefined) state.left.add(gone);
      state.connections = Math.max(0, state.connections - 1);
      if (!state.connections) { clearInterval(state.timer); state.timer = null; state.wake?.(); }
    },
    renew(project) { const state = projects.get(project); return queue(state, () => renew(state)); },
    /** Runs fn({doc, call, revision, reopen(settings, by)}) (by: { actor, allowed, staff? } of the person acting) on the project's queue, after every earlier open, renewal and intent. The number
     *  of these jobs waiting or running is meta.engineQueue (the client's "Engine busy · N queued"). */
    run(project, fn) {
      const state = projects.get(project);
      if (!state) return Promise.reject(Object.assign(new Error('engine_not_ready'), { code: 'engine_not_ready' }));
      const count = n => { state.queued = n; write(state, { engineQueue: n }); };
      count((state.queued ?? 0) + 1);
      return queue(state, () => fn({ doc: state.doc, revision: () => state.revision, reopen: (settings, by) => reopen(state, settings, by),
        call: (path, body, method, options) => call(state, path, body, method, options) })).finally(() => count(state.queued - 1));
    },
    /** Inside run(): leases the session a restore opened, then releases the one meta.session still names. */
    async transfer(project, sessionId) {
      const state = projects.get(project), old = state.doc.getMap('meta').get('session');
      await lease(state, sessionId);
      const revision = state.revision; // the release answers the old session's revision, not the new one's
      if (old && old.id !== sessionId) await lease(state, old.id, 0).catch(() => {});
      state.revision = revision;
    },
    /** The revision R last answered for the project (a header or the body's engineRevision). */
    revision(project) { return projects.get(project)?.revision; },
    idle(project) { return projects.get(project)?.tail ?? Promise.resolve(); },
    close() {
      closed = true;
      for (const state of projects.values()) { clearInterval(state.timer); state.wake?.(); }
    },
  };
}
