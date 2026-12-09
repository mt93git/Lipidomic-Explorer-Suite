// Fake Admin PostgREST for tests: POST /rpc/nexo_caller answers from `table`, keyed by the Bearer token. The same answer
// at /rest/v1/rpc/nexo_caller, where R asks (frontends/nexo-api/datasets.R api_admin_caller, Supabase URL = `url`).
// A value is the rows to return (200) or an HTTP status (e.g. 401 for an expired token); an unknown token answers 401.
// POST /rpc/nexo_people answers `people[p_client_id]` (or []) to a known token. `calls` records each request's headers
// and body. `dataset = { row, bytes }`, for R's Admin dataset open: nexo_dataset the row, and Storage's
// admin-files/<row.storage_path> the bytes. nexo_dataset_for_caller answers as migration 0048 does: the row named by
// p_dataset_id (`dataset.row` or one of `datasets`) with the caller's columns to lab staff and to a member of the row's
// client, else no row.
// nexo_datasets_for_caller (C2) answers the row's C2 columns to lab staff and to a member of the row's client, else [].
// Admin 0058: a row with `pseudonymised: false` (a version built before client pseudonyms) answers a client caller
// nothing in both RPCs, as for a dataset that does not exist; lab staff still get it. A row without the field is a
// version built with pseudonyms. A row with `status` other than 'released' (superseded, withdrawn) answers nobody, as
// the RPCs' released-only rule. `tamper(rows)` rewrites nexo_dataset_for_caller's answer (a malformed Admin answer).
// `behaviour`: the behaviour datasets of admin.nexo_behaviour_dataset_for_caller (docs/integration/behaviour-admin.md
// section 6, phase P3), answered by the same rule from these rows; an HTTP status instead answers that status; absent
// (an Admin before P3), the function does not exist and PostgREST answers 404 PGRST202.
// Synthetic tokens only.
import { createServer } from 'node:http';

const forClients = row => row.pseudonymised !== false;
const released = ({ dataset_id, order_code, version, client_id, client_name, released_at, members_prepare }) =>
  ({ dataset_id, order_code, version, client_id, client_name, released_at, members_prepare });

export async function fakePostgrest(table, { people = {}, dataset = null, datasets = [], tamper = rows => rows, behaviour } = {}) {
  const calls = [];
  const forCaller = (rows, id, from = [...(dataset ? [dataset.row] : []), ...datasets], edit = tamper) => {
    const row = from.find(d => d.dataset_id === id);
    const who = row && (row.status ?? 'released') === 'released' && (rows.find(r => r.caller_view === 'staff') ?? (forClients(row) ? rows.find(r => r.client_id === row.client_id) : undefined));
    const { pseudonymised: _, status: __, ...columns } = row ?? {};
    return edit(who ? [{ ...columns, caller: who.caller, caller_view: who.caller_view }] : []);
  };
  const server = createServer(async (req, res) => {
    let body = ''; for await (const chunk of req) body += chunk;
    const token = (req.headers.authorization ?? '').replace(/^Bearer /, '');
    calls.push({ method: req.method, url: req.url, headers: req.headers, body });
    // R's Admin client asks under /rest/v1 (its URL is the project base); the sidecar's under the REST base itself.
    const url = req.url.replace(/^\/rest\/v1/, '');
    if (dataset && req.method === 'GET' && url === `/storage/v1/object/authenticated/admin-files/${dataset.row.storage_path}`) {
      res.writeHead(200).end(dataset.bytes); return;
    }
    if (req.method === 'POST' && url === '/rpc/nexo_behaviour_dataset_for_caller' && behaviour === undefined) {
      res.writeHead(404, { 'Content-Type': 'application/json' }).end(JSON.stringify({ code: 'PGRST202', message: 'Could not find the function' }));
      return;
    }
    const answer = req.method !== 'POST' ? 404
      : url === '/rpc/nexo_caller' ? table[token] ?? 401
      : dataset && url === '/rpc/nexo_dataset' ? [dataset.row]
      : url === '/rpc/nexo_dataset_for_caller' ? (table[token] ? forCaller(table[token], JSON.parse(body).p_dataset_id) : 401)
      : url === '/rpc/nexo_behaviour_dataset_for_caller' ? (typeof behaviour === 'number' ? behaviour
        : table[token] ? forCaller(table[token], JSON.parse(body).p_dataset_id, behaviour, rows => rows) : 401)
      : url === '/rpc/nexo_datasets_for_caller' ? (table[token] ? (dataset && table[token].some(r => r.caller_view === 'staff' || (r.client_id === dataset.row.client_id && forClients(dataset.row))) ? [released(dataset.row)] : []) : 401)
      : url === '/rpc/nexo_people' ? (table[token] ? people[JSON.parse(body).p_client_id] ?? [] : 401) : 404;
    if (typeof answer === 'number') { res.writeHead(answer).end(); return; }
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(answer));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    calls,
    // The behaviour lookup's answer from now on (rows, an HTTP status, or undefined: no such function).
    setBehaviour: value => { behaviour = value; },
    close: () => new Promise(resolve => server.close(resolve)),
  };
}
