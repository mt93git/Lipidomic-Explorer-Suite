// The Admin verifier (docs/integration/nexo-collab-plan.md 2.1, connect). The client's token is the GoTrue access token
// Nexo already fetches (frontends/nexo/src/api/adminToken.ts); its scope comes from admin.nexo_caller() through
// PostgREST exactly as frontends/nexo-api/datasets.R api_admin_caller does, cached 60 s (never past the token's exp) by the token's sha256.
// The token itself is never kept or logged.
import { createHash } from 'node:crypto';
import * as Y from 'yjs';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const refused = reason => Object.assign(new Error(reason), { reason });

// frontends/nexo-api/storage.R api_scope_allow: lab staff may use any workspace; anyone else (a client member, or a
// caller without rows) only nexo-client-<client id> of its clients.
const allows = (caller, workspace) => caller.staff || caller.clients.some(id => workspace === `nexo-client-${id}`);
// ENTRY-7: whether `who` (caller()) prepares data in `workspace`: lab staff, or a member of the workspace's client when
// that client has members_prepare on.
export const preparesIn = (who, workspace) => who.staff || who.rows.some(row =>
  row.caller_view === 'client' && workspace === `nexo-client-${row.client_id.toLowerCase()}` && row.members_prepare === true);

// An Excel workbook uploaded into Nexo (frontends/nexo-api/dataset_upload.R api_upload_id).
const upload = /^upload-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// The Admin dataset a board's data comes from (Admin 0058; second review of 2026-12-05, finding 3), from the document's
// meta.origin: adminDatasetId (a dataset project, restored checkpoints included) or sourceDatasetId (a project made
// from a checkpoint of one).
export const originSource = origin => origin?.adminDatasetId ?? origin?.sourceDatasetId ?? null;

// Decision G8.2 (CANDASTRA-17): the one behaviour switch, read exactly as the Nexo API reads it (frontends/nexo-api/
// datasets.R api_dataset_lookups_registry): LIPIDOMIC_ADMIN_BEHAVIOUR_LOOKUPS=1, off by default. Off, the behaviour lookup is
// never asked and every board, project and admission is as before behaviour existed.
export const behaviourEnabled = (env = process.env) => env.LIPIDOMIC_ADMIN_BEHAVIOUR_LOOKUPS === '1';

export function createAuth({ restUrl, anonKey, db, log = console.warn, behaviour = behaviourEnabled() }) {
  const cache = new Map();
  const answers = new Map(); // dataset() per token, dataset and workspace, 60 s at most, as caller()
  let admin = 'unknown';
  const project = db.prepare('SELECT * FROM projects WHERE id = ?');
  const stored = db.prepare('SELECT data FROM documents WHERE name = ?');
  const checkpointProject = db.prepare('SELECT project FROM versions WHERE checkpoint_id = ? ORDER BY rowid DESC LIMIT 1');
  // The source dataset of a project (null: none known, e.g. a checkpoint saved outside Collab): a dataset project's
  // origin_id; else its document's meta.origin; else, for a project made from a checkpoint, the source of the project
  // that saved that checkpoint (Collab's versions rows).
  function sourceOf(id, seen = new Set()) {
    const row = project.get(id);
    if (!row || seen.has(id)) return null;
    seen.add(id);
    if (row.origin_kind === 'dataset') return row.origin_id;
    const data = stored.get(id)?.data;
    if (data) {
      const doc = new Y.Doc(); Y.applyUpdate(doc, data);
      const source = originSource(doc.getMap('meta').get('origin')); doc.destroy();
      if (source) return source;
    }
    return row.origin_kind === 'checkpoint' ? checkpointSource(row.origin_id, seen) : null;
  }
  function checkpointSource(checkpoint, seen = new Set()) {
    const saved = checkpointProject.get(checkpoint);
    return saved ? sourceOf(saved.project, seen) : null;
  }

  // The caller's own display name from admin.nexo_people (lab staff are listed whatever the client, a member under its
  // client), or null: production tokens carry no name (FIX-PROD-E). Never an e-mail; a failure only loses the name.
  async function named(token, who) {
    try {
      const response = await fetch(`${restUrl.replace(/\/+$/, '')}/rpc/nexo_people`, {
        method: 'POST', body: JSON.stringify({ p_client_id: who.staff ? null : who.clients[0] ?? null }), signal: AbortSignal.timeout(10_000),
        headers: { apikey: anonKey, Authorization: `Bearer ${token}`, 'Content-Profile': 'admin',
          'Accept-Profile': 'admin', 'Content-Type': 'application/json' },
      });
      const rows = response.ok ? await response.json() : [];
      const name = Array.isArray(rows) ? rows.find(r => r?.user_id === who.userId)?.display_name : null;
      return typeof name === 'string' && name.trim() ? name : null;
    } catch { return null; }
  }

  // { userId, staff, clients, displayName } for the token, or throws: 'admin_auth_required' (Admin says 401) or 'admin_unavailable'.
  // fresh (W4e second review, ASTR2-E): Admin is asked again whatever the cache holds, before an operation that changes a
  // preparation, so a revoked members_prepare takes effect at once; the answer refreshes the cache.
  async function caller(token, { fresh = false } = {}) {
    if (typeof token !== 'string' || !/^\S+$/.test(token)) throw refused('admin_auth_required');
    const now = Date.now();
    // Never past the JWT's exp (decoded as commits.mjs expired() does; an opaque token has none).
    let exp = Infinity;
    try { const { exp: s } = JSON.parse(Buffer.from(token.split('.')[1], 'base64url')); if (Number.isFinite(s)) exp = s * 1000; } catch { /* not a JWT */ }
    if (exp <= now) throw refused('admin_auth_required');
    for (const [key, entry] of cache) if (now >= entry.until) cache.delete(key);
    const key = createHash('sha256').update(token).digest('hex');
    if (!fresh && cache.has(key)) return cache.get(key).caller;
    let response;
    try {
      response = await fetch(`${restUrl.replace(/\/+$/, '')}/rpc/nexo_caller`, {
        method: 'POST', body: '{}', signal: AbortSignal.timeout(10_000),
        headers: { apikey: anonKey, Authorization: `Bearer ${token}`, 'Content-Profile': 'admin',
          'Accept-Profile': 'admin', 'Content-Type': 'application/json' },
      });
    } catch { admin = 'unreachable'; throw refused('admin_unavailable'); }
    if (response.status === 401) { admin = 'reachable'; throw refused('admin_auth_required'); }
    const rows = response.ok ? await response.json().catch(() => null) : null;
    if (!Array.isArray(rows) || !rows.every(r => r?.caller_view === 'staff' ||
        (r?.caller_view === 'client' && typeof r.client_id === 'string' && uuid.test(r.client_id.toLowerCase())))) {
      admin = 'unreachable';
      throw refused('admin_unavailable');
    }
    admin = 'reachable';
    const answer = { userId: rows[0]?.caller ?? null, staff: rows.some(r => r.caller_view === 'staff'),
      rows, clients: [...new Set(rows.filter(r => r.caller_view === 'client').map(r => r.client_id.toLowerCase()))] };
    answer.displayName = await named(token, answer);
    cache.set(key, { until: Math.min(now + 60_000, exp), caller: answer });
    return answer;
  }

  // Whether the token's person may have Admin dataset `id` on a board of `workspace`. admin.nexo_dataset_for_caller
  // (migration 0048) answers a row only for a released dataset that person may open (lab staff, or a member of its
  // client), and a client's workspace holds only that client's datasets. R fetches a project's dataset with the lab's
  // reader, so this is the check. An uploaded workbook is R's own: it resolves one only inside the workspace it was
  // uploaded to (api_upload_resolve). Throws as caller() does when Admin cannot answer.
  // A cached decision holds only for the caller scope it was made for (Quick check 6 of docs/admin/
  // nexo-client-enable-checklist.md): the caller and dataset caches expire independently, so an entry names the user and
  // the view (staff or client) it was answered for, and is asked again when the current caller() differs.
  async function dataset(token, id, workspace) {
    if (upload.test(id)) return true;
    if (!uuid.test(id.toLowerCase())) return false;
    const who = await caller(token), view = who.staff ? 'staff' : 'client';
    const now = Date.now();
    for (const [k, entry] of answers) if (now >= entry.until) answers.delete(k);
    const key = createHash('sha256').update(`${token}\n${id}\n${workspace}`).digest('hex');
    const cached = answers.get(key);
    if (cached && cached.userId === who.userId && cached.view === view) return cached.allowed;
    // Behaviour off (G8.2): the lipid lookup alone, its answer cached as before.
    let exp = Infinity;
    try { const { exp: s } = JSON.parse(Buffer.from(token.split('.')[1], 'base64url')); if (Number.isFinite(s)) exp = s * 1000; } catch { /* not a JWT */ }
    // P4 (docs/integration/nexo-behaviour/P0-ANSWERS.md, notes for P4): a behaviour dataset is answered by its own
    // lookup (admin.nexo_behaviour_dataset_for_caller, behaviour-admin.md section 6), asked only when the lipid one
    // answers no row, as R asks them (datasets.R, decision G1); the lipid request and its answer are as before.
    let { allowed, matches, row } = await ask(token, id, workspace, who, view, 'nexo_dataset_for_caller');
    // A behaviour lookup that cannot answer is admin_unavailable (fail closed, decision G6.6), marked `behaviour` so a
    // listing can leave that one board out and keep the others (projects.mjs; P4R2ASTRA-8).
    let fromBehaviour = false;
    if (!row && behaviour) ({ allowed, matches, row: fromBehaviour } = await ask(token, id, workspace, who, view, 'nexo_behaviour_dataset_for_caller')
      .catch(e => { throw e.reason === 'admin_unavailable' ? Object.assign(e, { behaviour: true }) : e; }));
    // Decision G8.3 (CANDASTRA-2): a behaviour version's allow is never kept: every admission, revalidation and listing asks
    // Admin again, so a withdrawn, unsigned or unpublished version is refused at that moment.
    if (matches && !(fromBehaviour && allowed)) answers.set(key, { until: Math.min(now + 60_000, exp), allowed, userId: who.userId, view });
    return allowed;
  }
  // An allow names the dataset asked about and the person the token belongs to (third review of 2026-12-05, finding
  // 3); a row naming anything else is no answer (admin_unavailable), never cached. Review U12, item 8: a row whose view
  // (staff or client) or client is not the current caller's (a 'staff' row for a client caller, a client the caller is
  // not a member of) is a denial, not cached (`matches` false); no row is a denial kept for this caller's scope.
  // `row`: whether the lookup answered a row. The behaviour lookup exists only from Admin's phase P3: until then
  // PostgREST answers 404 (PGRST202, no such function), which is no row, never an Admin failure.
  async function ask(token, id, workspace, who, view, lookup) {
    let response;
    try {
      response = await fetch(`${restUrl.replace(/\/+$/, '')}/rpc/${lookup}`, {
        method: 'POST', body: JSON.stringify({ p_dataset_id: id }), signal: AbortSignal.timeout(10_000),
        headers: { apikey: anonKey, Authorization: `Bearer ${token}`, 'Content-Profile': 'admin',
          'Accept-Profile': 'admin', 'Content-Type': 'application/json' },
      });
    } catch { throw refused('admin_unavailable'); }
    if (response.status === 401) throw refused('admin_auth_required');
    // Decision G6.6 (P4R2ASTRA-19): PostgREST's "no such function" (404, PGRST202: the behaviour lookup before Admin's
    // P3) is no row, a denial that is never cached (the function may appear); any other 404 (a gateway, a route) is no
    // answer: admin_unavailable.
    if (response.status === 404 && lookup === 'nexo_behaviour_dataset_for_caller') {
      const body = await response.json().catch(() => null);
      if (body?.code === 'PGRST202') return { allowed: false, matches: false, row: false };
      throw refused('admin_unavailable');
    }
    const rows = response.ok ? await response.json().catch(() => null) : null;
    if (!Array.isArray(rows)) throw refused('admin_unavailable');
    const client = /^nexo-client-(.+)$/.exec(workspace)?.[1];
    if (rows.length && (rows.length !== 1 || typeof rows[0]?.dataset_id !== 'string' || rows[0].dataset_id.toLowerCase() !== id.toLowerCase() ||
        !who.userId || rows[0].caller !== who.userId || !['staff', 'client'].includes(rows[0].caller_view))) throw refused('admin_unavailable');
    if (!rows.length) return { allowed: false, matches: true, row: false };
    const answered = typeof rows[0].client_id === 'string' ? rows[0].client_id.toLowerCase() : null;
    if (rows[0].caller_view !== view || (view === 'client' && !who.clients.includes(answered))) return { allowed: false, matches: false, row: true };
    return { matches: true, row: true, allowed: !!answered && (client ? answered === client : view === 'staff') };
  }

  // Whether the token's person may keep an EXISTING board (or saved version) of this source dataset in its workspace.
  // Lab staff (admin.nexo_caller's staff row: admin.is_lab_staff) keep every board they have, whatever happened to the
  // source version since (superseded, withdrawn, built before pseudonyms; third review of 2026-12-05, finding 8); a
  // client member only while admin.nexo_dataset_for_caller answers the version (released, with pseudonyms, Admin 0058),
  // or, for a behaviour dataset, admin.nexo_behaviour_dataset_for_caller (dataset() asks both).
  // A fresh dataset load asks dataset() itself. No known source (`id` null: a checkpoint saved outside Collab, or one
  // whose Collab version row was pruned; Review 2 of docs/admin/nexo-client-enable-checklist.md): lab staff only.
  // Throws as caller() does when Admin cannot answer.
  async function boardAllowed(token, id, workspace) {
    if (id && upload.test(id)) return true;
    return (await caller(token)).staff || (!!id && dataset(token, id, workspace));
  }
  // Whether the project's board comes from R at all (a dataset or a checkpoint: its row's origin_kind, else its
  // document's meta.origin). A board without one (made before origins, collab migration 002) holds no source data.
  function fromR(id) {
    const row = project.get(id);
    if (!row || row.origin_kind) return !!row;
    const data = stored.get(id)?.data;
    if (!data) return false;
    const doc = new Y.Doc(); Y.applyUpdate(doc, data);
    const has = doc.getMap('meta').has('origin'); doc.destroy();
    return has;
  }
  // boardAllowed for the board's source. `board`: { project, workspace, origin? } (origin: the live document's
  // meta.origin, else the stored one). A board from R whose source is not known: lab staff only (Review 2; it was
  // allowed before); a board without R data: allowed, as before.
  async function sourceAllowed(token, { project: id, workspace, origin }) {
    const source = originSource(origin) ?? sourceOf(id);
    if (!source && !origin && !fromR(id)) return true;
    return boardAllowed(token, source, workspace);
  }

  return {
    caller,
    dataset,
    boardAllowed,
    sourceAllowed,
    checkpointSource,
    allow(who, workspace) { if (!allows(who, workspace)) throw refused('forbidden_scope'); },
    /** Last nexo_caller result: 'reachable', 'unreachable', or 'unknown' before the first call. */
    admin: () => admin,
    /** Hocuspocus onAuthenticate: the document name is a project id; connect only within the caller's scope. */
    async onAuthenticate({ token, documentName }) {
      let who = null;
      try {
        if (typeof token !== 'string' || !/^\S+$/.test(token)) throw refused('admin_auth_required');
        who = await caller(token);
        const row = project.get(documentName);
        if (!row) throw refused('unknown_project');
        if (!allows(who, row.workspace)) throw refused('forbidden_scope');
        // Every admission (and every revalidation, server.mjs): the board's source version for this person (0058).
        if (!await sourceAllowed(token, { project: row.id, workspace: row.workspace })) throw refused('dataset_not_found');
        return { userId: who.userId, staff: who.staff, displayName: who.displayName, workspace: row.workspace };
      } catch (e) {
        log(JSON.stringify({ refused: e.reason ?? 'error', project: documentName, user: who?.userId ?? null }));
        throw e;
      }
    },
  };
}
