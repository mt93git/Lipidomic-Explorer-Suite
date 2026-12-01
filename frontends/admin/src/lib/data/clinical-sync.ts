import "server-only";
import { PATIENT_FIELD_NAMES, type ClinicalConflict, type PatientField } from "../clinical-sheet";
import { readWorkbookTable, sha256 } from "../clinical-workbook";
import { getEnvironment } from "../environment";
import { formatLabInstant } from "../lab-time";
import type { NotificationEvent } from "../notifications";
import { createServiceClient } from "../supabase/service";
import { ChromeUnreachable, fetchWorkbookBytes, MAX_SYNC_BYTES, SessionRefused } from "../workbook-cdp";
import { previewFor, snapshotFromSync, type SyncSnapshotRow } from "./clinical-import";
import { notifyNow } from "./notifications";
import { adminDb, refusal } from "./study-intake";

// The automatic clinical workbook sync (0046), one pass: run hourly on the RTX by scripts/sync-clinical-workbook.ts, or
// by POST /api/cron/clinical-workbook. It reads the workbook through the RTX's signed-in Chrome (lib/workbook-cdp.ts),
// compares its SHA-256 with the last applied one, and when it changed parses it with the approved allowlist and applies
// every non-conflicting value through admin.sync_clinical_workbook (audited as "workbook-sync"); conflicts are left as
// they are and listed to lab staff by pseudonym and field name in one email, with the patients made complete.
// PRIVACY: the workbook's bytes live in memory only (never disk, database or log); the log lines carry counts, a status
// and the first 12 characters of the hash, never a cell value, row, name or date. The columns the parser drops never
// leave it. Database access is the service role's, through the 0046 definer functions only.

type Env = Record<string, string | undefined>;
export type SyncStatus = "off" | "unchanged" | "applied" | "session_refused" | "chrome_unreachable";
export type SyncResult = {
  status: SyncStatus; sha?: string; patientsUpdated?: number; visitsDated?: number; timesSet?: number;
  conflicts?: number; complete?: number; unknown?: number; notified?: boolean;
};
export type SyncLine = Record<string, string | number | boolean | null>;
type Rpc = (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { code?: string; message: string } | null }>;
export type SyncDeps = {
  env?: Env;
  getBytes?: () => Promise<Uint8Array>;
  rpc?: Rpc;
  notify?: (event: NotificationEvent) => Promise<void>;
  log?: (line: SyncLine) => void;
};

// The study the workbook belongs to (CLINICAL_WORKBOOK_STUDY, a study code); null when the sync is not configured.
export function syncStudyCode(env: Env = process.env): string | null {
  const code = env.CLINICAL_WORKBOOK_STUDY?.trim().toUpperCase();
  return code && /^STD\d{3,}$/.test(code) ? code : null;
}

// ---------------------------------------------------------------- the workbook page's status line

// What the clinical workbook page says about the sync: configured (this study's sync env is set, live mode), and from
// admin.clinical_workbook_sync / admin.clinical_workbook (lab staff read both): the last good read, since when the
// browser's session is refused, and the last workbook applied by the sync (applied_by NULL).
export type SyncState = { configured: boolean; checkedAt: string | null; refusedSince: string | null; syncAppliedAt: string | null };

export function syncConfigured(code: string, env: Env = process.env): boolean {
  return !getEnvironment().mock && syncStudyCode(env) === code && Boolean(env.CLINICAL_WORKBOOK_FILE_ID?.trim()) && Boolean(env.CLINICAL_WORKBOOK_SITE?.trim());
}

export async function clinicalSyncState(study: { id: string; code: string }): Promise<SyncState> {
  const off: SyncState = { configured: false, checkedAt: null, refusedSince: null, syncAppliedAt: null };
  if (!syncConfigured(study.code)) return off;
  const db = await adminDb();
  const [sync, applied] = await Promise.all([
    db.from("clinical_workbook_sync").select("checked_at, refused_since").eq("study_id", study.id).maybeSingle(),
    db.from("clinical_workbook").select("applied_at").eq("study_id", study.id).is("applied_by", null).not("applied_at", "is", null).order("applied_at", { ascending: false }).limit(1),
  ]);
  if (sync.error) throw refusal(sync.error);
  if (applied.error) throw refusal(applied.error);
  const row = sync.data as { checked_at: string | null; refused_since: string | null } | null;
  return { configured: true, checkedAt: row?.checked_at ?? null, refusedSince: row?.refused_since ?? null, syncAppliedAt: (applied.data as { applied_at: string }[] | null)?.[0]?.applied_at ?? null };
}

// "Synced automatically every hour · last sync Nov 30, 2026, 14:00 EST · no change", "Automatic sync: not set up yet",
// or "Automatic sync stopped: sign in again in the RTX browser" while the browser's session is refused. A run that
// applied the workbook stamps checked_at just before applied_at.
export function syncStatusLine(state: SyncState): string {
  if (!state.configured) return "Automatic sync: not set up yet";
  if (state.refusedSince) return "Automatic sync stopped: sign in again in the RTX browser";
  if (!state.checkedAt) return "Synced automatically every hour · no sync yet";
  const result = state.syncAppliedAt && state.syncAppliedAt >= state.checkedAt ? "changes applied" : "no change";
  return `Synced automatically every hour · last sync ${formatLabInstant(state.checkedAt)} · ${result}`;
}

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

export async function syncOnce(deps: SyncDeps = {}): Promise<SyncResult> {
  const env = deps.env ?? process.env;
  const log = deps.log ?? (line => console.log(JSON.stringify(line)));
  const done = (result: SyncResult) => { log({ event: "clinical-workbook-sync", ...result }); return result; };
  const code = syncStudyCode(env);
  if (!code || getEnvironment().mock) return done({ status: "off" });
  const rpc = deps.rpc ?? serviceRpc();
  const notify = deps.notify ?? notifyNow;

  const row = await call<SyncSnapshotRow | null>(rpc, "clinical_sync_snapshot", { p_study_code: code });
  if (!row) throw new Error(`study ${code} was not found`);
  const snapshot = snapshotFromSync(row);
  const facts = { orderId: null, code: snapshot.study.code, title: snapshot.study.title, clientId: snapshot.clientId, clientName: snapshot.clientName } as const;

  let bytes: Uint8Array;
  try {
    bytes = await (deps.getBytes ?? (async () => (await fetchWorkbookBytes(env)).bytes))();
  } catch (error) {
    if (error instanceof SessionRefused) {
      const first = await call<boolean>(rpc, "note_clinical_sync_refused", { p_study_id: snapshot.study.id });
      if (first) await notify({ kind: "clinical_workbook_changed", ...facts, sync: "session_refused" });
      return done({ status: "session_refused", notified: first });
    }
    if (error instanceof ChromeUnreachable) return done({ status: "chrome_unreachable" });
    throw error;
  }

  const sha = sha256(bytes);
  const changed = await call<boolean>(rpc, "note_clinical_sync", { p_study_id: snapshot.study.id, p_sha256: sha });
  if (!changed) return done({ status: "unchanged", sha: short(sha) });

  const preview = previewFor(await readWorkbookTable(bytes, MAX_SYNC_BYTES), snapshot);
  bytes = new Uint8Array(0); // the workbook is not needed any more
  if ("error" in preview) throw new Error(`the workbook could not be read: ${preview.error}`); // parser messages quote no cell
  const applied = await call<{ unchanged: boolean; completed?: string[]; patients_updated?: number; visits_dated?: number; times_set?: number; conflicts?: number; complete?: number; unknown?: number }>(
    rpc, "sync_clinical_workbook", { p_study_id: snapshot.study.id, p_rows: preview.rows, p_sha256: sha });
  if (applied.unchanged) return done({ status: "unchanged", sha: short(sha) });

  const conflicts = conflictFields(preview.conflicts, snapshot.stored.map(patient => patient.code));
  const completed = applied.completed ?? [];
  const counts = { patients: applied.patients_updated ?? 0, visits: applied.visits_dated ?? 0, times: applied.times_set ?? 0 };
  const notified = counts.patients + counts.visits + counts.times > 0 || conflicts.length > 0 || completed.length > 0;
  if (notified) await notify({ kind: "clinical_workbook_changed", ...facts, sync: "applied", ...counts, completed, conflicts });
  return done({
    status: "applied", sha: short(sha), patientsUpdated: counts.patients, visitsDated: counts.visits, timesSet: counts.times,
    conflicts: conflicts.reduce((sum, item) => sum + item.fields.length, 0), complete: completed.length, unknown: applied.unknown ?? 0, notified,
  });
}
