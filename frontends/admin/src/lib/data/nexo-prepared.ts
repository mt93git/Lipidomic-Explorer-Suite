import "server-only";
import { getEnvironment } from "../environment";
import { withDeadline } from "../deadline";
import type { LabPrepareRead } from "../staff-home";
import { createAdminClient } from "../supabase/server";
import { listLabPrepares, type LabPrepareVersion } from "./lab-prepares";

// Sample sync risks, W4d review (Codex astra, ASTR1): whether the lab already prepared a released version in Nexo lives
// in Nexo Collab's project store, not in Admin. GET <collab>/projects?dataset=<id>&workspace=nexo-client-<client> answers
// the newest project of that dataset in the client's workspace (frontends/nexo-collab/src/projects.mjs), 200, or 404
// when there is none. Asked with the signed-in person's own access token, as Nexo sends it (X-Nexo-Admin-Token).
// Second review (ASTR1-D): "prepared" is what the client's own open needs, a project in the client's workspace with its
// preparation settings (without them the client is refused, lab_prepares); a board only the lab sees is not. Each
// version keeps its own answer: "prepared", "pending" (Nexo said not yet) or "unknown" (it could not say), and an
// unknown one stays on the lab's list. ASTR10: the token is never sent over plain HTTP outside this machine and never
// follows a redirect (fetch redirect "error"). ASTR13: one deadline for the whole read (token included) and at most
// CONCURRENCY requests at once; what has not answered by the deadline is unknown.
// NEXO_COLLAB_URL (server, read per request): the absolute address of the sidecar's base path as this server reaches it
// (https, or http on loopback, for example http://127.0.0.1:<NEXO_COLLAB_PORT>/collab). Unset, any other, or the demo:
// "unconfigured".
export type PreparedState = "prepared" | "pending" | "unknown";
export type NexoPrepared = Map<string, PreparedState> | "unconfigured";
type Asked = Pick<LabPrepareVersion, "datasetId" | "clientId">;
type Deps = { base?: string; token?: () => Promise<string | null>; fetch?: (url: string, init: RequestInit) => Promise<Response>; deadlineMs?: number };
const TIMEOUT_MS = 5_000;
const CONCURRENCY = 4;
export const LAB_PREPARE_DEADLINE_MS = 4_000;
const LOOPBACK = /^(localhost|127(?:\.\d{1,3}){3}|\[::1\])$/i;

// The base address, or null when the token must not be sent there.
export function collabBase(raw: string): string | null {
  let url: URL;
  try { url = new URL(raw.trim()); } catch { return null; }
  if (url.username || url.password || url.search || url.hash) return null;
  if (url.protocol !== "https:" && !(url.protocol === "http:" && LOOPBACK.test(url.hostname))) return null;
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

async function signedInToken(): Promise<string | null> {
  const client = await createAdminClient();
  const { data, error } = client ? await client.auth.getSession() : { data: null, error: null };
  return !error && data?.session?.access_token ? data.session.access_token : null;
}

// `promise`, or a rejection once `signal` aborts (a dependency that ignores the signal is no longer waited for).
function untilAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(signal.reason);
    signal.addEventListener("abort", stop, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

export async function preparedInNexo(versions: readonly Asked[], deps: Deps = {}): Promise<NexoPrepared> {
  const base = collabBase(deps.base ?? process.env.NEXO_COLLAB_URL ?? "");
  if (!base || (deps.base === undefined && getEnvironment().mock)) return "unconfigured";
  const states = new Map<string, PreparedState>(versions.map(item => [item.datasetId, "unknown"]));
  if (!versions.length) return states;
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(new Error("deadline")), deps.deadlineMs ?? LAB_PREPARE_DEADLINE_MS);
  try {
    const token = await untilAbort((deps.token ?? signedInToken)(), deadline.signal).catch(() => null);
    if (!token) return states;
    const fetcher = deps.fetch ?? ((url: string, init: RequestInit) => fetch(url, init));
    const ask = async ({ datasetId, clientId }: Asked): Promise<PreparedState> => {
      const workspace = `nexo-client-${clientId.toLowerCase()}`;
      const signal = AbortSignal.any([deadline.signal, AbortSignal.timeout(TIMEOUT_MS)]);
      const response = await untilAbort(fetcher(`${base}/projects?dataset=${encodeURIComponent(datasetId)}&workspace=${encodeURIComponent(workspace)}`,
        { headers: { "X-Nexo-Admin-Token": token }, cache: "no-store", redirect: "error", signal }), signal);
      if (response.status === 404) return "pending";
      if (response.status !== 200) return "unknown";
      const body = await untilAbort(response.json() as Promise<{ workspace?: unknown; settings?: { samples?: unknown } } | null>, signal).catch(() => null);
      // A Collab that does not filter by workspace may answer another workspace's board: not an answer for the client's.
      if (body?.workspace !== workspace) return "unknown";
      return body.settings && Array.isArray(body.settings.samples) ? "prepared" : "pending";
    };
    const queue = [...versions];
    const worker = async () => {
      for (let item = queue.shift(); item && !deadline.signal.aborted; item = queue.shift()) {
        const state = await ask(item).catch((): PreparedState => "unknown");
        if (!deadline.signal.aborted) states.set(item.datasetId, state);
      }
    };
    await untilAbort(Promise.all(Array.from({ length: Math.min(CONCURRENCY, versions.length) }, worker)), deadline.signal).catch(() => undefined);
    return new Map(states);
  } finally {
    clearTimeout(timer);
  }
}

// The lab Home's block (ASTR13): the versions to prepare (listLabPrepares) and Nexo's answer, within one deadline. A
// list that fails or comes too late leaves the line out (null); Nexo's answer gets the time left.
export async function labPrepareRead({ list = () => listLabPrepares(), ask = preparedInNexo, deadlineMs = LAB_PREPARE_DEADLINE_MS }: {
  list?: () => Promise<LabPrepareVersion[]>; ask?: (versions: readonly Asked[], deps: Deps) => Promise<NexoPrepared>; deadlineMs?: number;
} = {}): Promise<LabPrepareRead | null> {
  const started = Date.now();
  const versions = await withDeadline(list(), deadlineMs);
  if (!versions) return null;
  const left = Math.max(0, deadlineMs - (Date.now() - started));
  const prepared = await ask(versions.map(({ datasetId, clientId }) => ({ datasetId, clientId })), { deadlineMs: left }).catch(() => null);
  return { versions, prepared };
}
