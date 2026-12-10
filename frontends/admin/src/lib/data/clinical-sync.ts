import "server-only";
import { PATIENT_FIELD_NAMES, type ClinicalConflict, type PatientField } from "../clinical-sheet";
import { MAX_ROWS, readWorkbook, sha256 } from "../clinical-workbook";
import { getEnvironment } from "../environment";
import { createServiceClient } from "../supabase/service";
import { ChromeUnreachable, fetchWorkbookBytes, MAX_SYNC_BYTES, SessionRefused } from "../workbook-cdp";
import { previewFor, snapshotFromSync, type SyncSnapshotRow } from "./clinical-import";
import { drainOutbox } from "./notifications";

// The automatic clinical workbook sync (0046, per client since 0047), one pass: run hourly on the RTX by
// scripts/sync-clinical-workbook.ts, or by POST /api/cron/clinical-workbook. For every client whose clinical metadata
// source is on (admin.clinical_sync_sources: its SharePoint site and file GUID, set on the client page), it reads the
// workbook once through the RTX's signed-in Chrome (lib/workbook-cdp.ts), compares its SHA-256 with the client's last
// applied one, and when it changed parses it with the approved allowlist and applies every non-conflicting value to all
// the client's patients through admin.sync_clinical_workbook (audited as "workbook-sync"); conflicts are left as they
// are and listed to lab staff by pseudonym and field name in one email per client, with the patients made complete.
// One client's failure does not stop the others. No environment variable names a workbook: only WORKBOOK_CDP_URL.
// PRIVACY: the workbook's bytes live in memory only (never disk, database or log); the log lines carry the client's id,
// counts, a status and the first 12 characters of the hash, never a cell value, row, name or date. The columns the
// parser drops never leave it. Database access is the service role's, through the 0047 definer functions only.

type Env = Record<string, string | undefined>;
export type SyncStatus = "off" | "unchanged" | "applied" | "session_refused" | "chrome_unreachable" | "error";
export type ClientSyncResult = {
  clientId: string; status: Exclude<SyncStatus, "off">; sha?: string; patientsUpdated?: number; visitsDated?: number; timesSet?: number;
  conflicts?: number; complete?: number; unknown?: number; notified?: boolean; error?: string;
  // 0069 (risk 23): the workbook's sheet had more than this many rows; only these were read.
  rowLimit?: number;
};
// status: the run's, the most urgent of its clients' (error, session refused, Chrome unreachable, applied, unchanged), or
// "off" when no client has a source turned on.
export type SyncResult = { status: SyncStatus; clients: ClientSyncResult[] };
export type SyncLine = Record<string, string | number | boolean | null>;
type Rpc = (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { code?: string; message: string } | null }>;
export type SyncSource = { client_id: string; client_name: string; site: string; file_id: string };
export type SyncDeps = {
  env?: Env;
  getBytes?: (source: { site: string; fileId: string }) => Promise<Uint8Array>;
  rpc?: Rpc;
  // 0087 (ASTR1, ASTR9): sends the applied workbook's email, queued by admin.sync_clinical_workbook_notify in the
  // apply's own transaction (by reference: counts, patient ids, field names). Default: this outbox row, now.
  send?: (outboxId: string) => Promise<void>;
  log?: (line: SyncLine) => void;
};
const URGENCY: SyncStatus[] = ["error", "session_refused", "chrome_unreachable", "applied", "unchanged"];

const short = (sha: string) => sha.slice(0, 12);
const fieldName = (field: string) => PATIENT_FIELD_NAMES[field as PatientField] ?? `${field[0].toUpperCase()}${field.slice(1).replace(/_/g, " ")}`;

// The conflicts, one entry per pseudonym (the study's spelling when it has the patient) with the names of its fields,
// sorted: no value, no message, no row number.
export function conflictFields(conflicts: readonly ClinicalConflict[], known: readonly string[] = []): { patient: string; fields: string[] }[] {
  const spelling = new Map(known.map(code => [code.toLowerCase(), code]));
  const byPatient = new Map<string, Set<string>>();
  for (const item of conflicts) {
    const patient = spelling.get(item.patient.toLowerCase()) ?? item.patient;
    byPatient.set(patient, (byPatient.get(patient) ?? new Set()).add(fieldName(item.field)));
  }
  return [...byPatient].sort(([a], [b]) => a.localeCompare(b, "en", { numeric: true })).map(([patient, fields]) => ({ patient, fields: [...fields].sort() }));
}

function serviceRpc(): Rpc {
  const service = createServiceClient();
  if (!service) throw new Error("this server has no service key");
  const db = service.schema("admin");
  return (fn, args) => db.rpc(fn, args);
}

async function call<T>(rpc: Rpc, fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await rpc(fn, args);
  if (error) throw new Error(`${fn} failed (${error.code || "no code"})`); // a code, never the message's values
  return data as T;
}

async function syncClient(source: SyncSource, rpc: Rpc, deps: SyncDeps, env: Env): Promise<ClientSyncResult> {
  const send = deps.send ?? (async (only: string) => { await drainOutbox({ only }); });
  const clientId = source.client_id;
  const where = { site: source.site, fileId: source.file_id };

  let bytes: Uint8Array;
  try {
    bytes = await (deps.getBytes ?? (async (target: typeof where) => (await fetchWorkbookBytes(target, env)).bytes))(where);
  } catch (error) {
    if (error instanceof SessionRefused) {
      // 0085: the first refusal's mark and the lab's email are written together by the database (the outbox), so the
      // mark never counts without the email queued; the server's outbox timer sends it. In the demo nothing is queued.
      // 0086 (ASTR11): queue_clinical_sync_refused answers the first refusal's outbox row (null after); the old
      // note_clinical_sync_refused answers false to an older Admin, which then never sends the email itself.
      const queued = await call<string | null>(rpc, "queue_clinical_sync_refused", { p_client_id: clientId });
      return { clientId, status: "session_refused", notified: typeof queued === "string" };
    }
    if (error instanceof ChromeUnreachable) return { clientId, status: "chrome_unreachable" };
    throw error;
  }

  const sha = sha256(bytes);
  // 0069 (risk 14): this only ends a refused session; the last good read is stamped once the run succeeded (by
  // sync_clinical_workbook when it applies, else by note_clinical_sync_ok), so a failed apply never reads "no change".
  const changed = await call<boolean>(rpc, "note_clinical_sync", { p_client_id: clientId, p_sha256: sha });

  const row = await call<SyncSnapshotRow | null>(rpc, "clinical_sync_snapshot", { p_client_id: clientId });
  if (!row) throw new Error("the client was not found");
  const snapshot = snapshotFromSync(row);
  const table = await readWorkbook(bytes, MAX_SYNC_BYTES);
  bytes = new Uint8Array(0); // the workbook is not needed any more
  // 0069 (risk 23): a sheet longer than MAX_ROWS is read up to there, and the status line says so until a full read.
  await call<null>(rpc, "note_clinical_sync_rows", { p_client_id: clientId, p_truncated: table.truncated });
  const limit = table.truncated ? { rowLimit: MAX_ROWS } : {};
  const unchanged: ClientSyncResult = { clientId, status: "unchanged", sha: short(sha), ...limit };
  const preview = previewFor(table.rows, snapshot, table.truncated);
  if ("error" in preview) {
    if (!changed) return unchanged; // the same unreadable workbook: said once, when it changed (no good read stamped)
    throw new Error(`the workbook could not be read: ${preview.error}`); // parser messages quote no cell
  }
  // The same workbook is applied again only when that fills something: a patient or a tube registered after the
  // workbook last changed, or a field the reader did not understand before (0053). Otherwise nothing is written.
  const fills = preview.patientsUpdated + preview.visitsDated + preview.timesSet + preview.complete > 0;
  if (!changed && !fills) {
    await call<null>(rpc, "note_clinical_sync_ok", { p_client_id: clientId });
    return unchanged;
  }
  // 0087 (ASTR1, ASTR9): the apply and its email in one transaction. The database queues the email when the apply
  // changed or completed something, or when a changed workbook has conflicts (those of a workbook that did not change
  // were announced when it was first applied), by reference: the patients' ids and the field names, never a code, a
  // name or a value; codes and the client's name are read when it is sent. Its size is capped there, so an applied
  // workbook is never undone by its email.
  const conflicts = conflictFields(preview.conflicts, snapshot.stored.map(patient => patient.code));
  const applied = await call<{ unchanged: boolean; completed?: string[]; patients_updated?: number; visits_dated?: number; times_set?: number; conflicts?: number; complete?: number; unknown?: number; outbox?: string | null }>(
    rpc, "sync_clinical_workbook_notify", { p_client_id: clientId, p_rows: preview.rows, p_sha256: sha, p_force: !changed, p_conflicts: conflicts });
  if (applied.unchanged) return unchanged;

  const completed = applied.completed ?? [];
  const counts = { patients: applied.patients_updated ?? 0, visits: applied.visits_dated ?? 0, times: applied.times_set ?? 0 };
  const notified = typeof applied.outbox === "string" && applied.outbox !== "";
  if (notified) {
    try {
      await send(applied.outbox as string);
    } catch (error) {
      // Queued with the apply: the server's outbox timer sends it (a step's name and a code, never a workbook value).
      console.error(`[clinical-sync] the email was not sent now (${error instanceof Error ? error.name : "error"}); the outbox timer sends it`);
    }
  }
  return {
    clientId, status: "applied", sha: short(sha), patientsUpdated: counts.patients, visitsDated: counts.visits, timesSet: counts.times,
    conflicts: conflicts.reduce((sum, item) => sum + item.fields.length, 0), complete: completed.length, unknown: applied.unknown ?? 0, notified, ...limit,
  };
}

export async function syncOnce(deps: SyncDeps = {}): Promise<SyncResult> {
  const env = deps.env ?? process.env;
  const log = deps.log ?? (line => console.log(JSON.stringify(line)));
  if (getEnvironment().mock) {
    log({ event: "clinical-workbook-sync", status: "off" });
    return { status: "off", clients: [] };
  }
  const rpc = deps.rpc ?? serviceRpc();
  const sources = await call<SyncSource[]>(rpc, "clinical_sync_sources", {});
  const clients: ClientSyncResult[] = [];
  for (const source of sources ?? []) {
    let result: ClientSyncResult;
    try {
      result = await syncClient(source, rpc, deps, env);
    } catch (error) {
      // The name and a message that names a step or a code; the sync's own errors never carry a workbook value.
      result = { clientId: source.client_id, status: "error", error: error instanceof Error ? `${error.name}: ${error.message}`.slice(0, 200) : "error" };
    }
    log({ event: "clinical-workbook-sync", ...result });
    clients.push(result);
  }
  const status = URGENCY.find(item => clients.some(client => client.status === item)) ?? "off";
  if (!clients.length) log({ event: "clinical-workbook-sync", status: "off" });
  return { status, clients };
}
