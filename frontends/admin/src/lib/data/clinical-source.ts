import "server-only";
import { clinicalSourceInput, type ClinicalSource, type SyncState } from "../clinical-source";
import { getEnvironment } from "../environment";
import { demoSession } from "../demo";
import { DataError } from "../samples";
import { writeDemoStudies } from "./demo-store";
import { adminDb, demoStudyState, refusal } from "./study-intake";

// A client's clinical metadata source (0047) for the client page and its clinical page. Live: reads
// admin.client_clinical_source, admin.client_clinical_sync and the client's last sync-applied workbook hash through the
// signed-in user's client (RLS: lab staff), and writes only through admin.set_client_clinical_source (lab Owner or
// Admin; the database checks the role again). Demo: this browser's demo store (Example Cedar has one).
const live = () => !getEnvironment().mock;

const topOfHour = () => { const now = new Date(); now.setUTCMinutes(0, 0, 0); return now.toISOString(); };
type SourceRow = { client_id: string; kind: "hospital_workbook"; site: string; file_id: string; enabled: boolean; set_at: string | null; set_by: string | null };

export async function getClinicalSyncState(clientId: string): Promise<SyncState> {
  if (live()) {
    const db = await adminDb();
    const [source, sync, applied] = await Promise.all([
      db.from("client_clinical_source").select("client_id, kind, site, file_id, enabled, set_at, set_by").eq("client_id", clientId).maybeSingle(),
      db.from("client_clinical_sync").select("checked_at, refused_since, rows_truncated").eq("client_id", clientId).maybeSingle(),
      db.from("clinical_workbook").select("applied_at").eq("client_id", clientId).is("study_id", null).is("applied_by", null).not("applied_at", "is", null)
        .order("applied_at", { ascending: false }).limit(1),
    ]);
    for (const answer of [source, sync, applied]) if (answer.error) throw refusal(answer.error);
    const row = source.data as SourceRow | null;
    const state = sync.data as { checked_at: string | null; refused_since: string | null; rows_truncated?: boolean | null } | null;
    let setBy: string | null = null;
    if (row?.set_by) {
      const person = await db.from("lab_staff").select("display_name").eq("user_id", row.set_by).maybeSingle();
      setBy = (person.data as { display_name: string | null } | null)?.display_name ?? "Lab staff";
    }
    return {
      source: row ? { clientId: row.client_id, kind: row.kind, site: row.site, fileId: row.file_id, enabled: row.enabled, setAt: row.set_at, setBy } : null,
      checkedAt: state?.checked_at ?? null, refusedSince: state?.refused_since ?? null, rowsTruncated: state?.rows_truncated === true,
      syncAppliedAt: (applied.data as { applied_at: string }[] | null)?.[0]?.applied_at ?? null,
    };
  }
  const demo = (await demoStudyState()).sources?.[clientId];
  return {
    source: demo ? { clientId, kind: "hospital_workbook", site: demo.site, fileId: demo.fileId, enabled: demo.enabled, setAt: demo.setAt, setBy: demo.setBy ?? null } : null,
    checkedAt: demo?.checkedAt ?? (demo?.enabled ? topOfHour() : null), refusedSince: null, syncAppliedAt: demo?.syncAppliedAt ?? null,
  };
}

// Set, change or turn off the client's hospital workbook. The site and file ID are checked here and again in the database.
export async function setClinicalSource(clientId: string, input: { site: string; fileId: string; enabled: boolean }): Promise<ClinicalSource> {
  const checked = clinicalSourceInput(input.site, input.fileId);
  if ("error" in checked) throw new DataError(checked.error);
  if (live()) {
    const { error } = await (await adminDb()).rpc("set_client_clinical_source", { p_client_id: clientId, p_site: checked.site, p_file_id: checked.fileId, p_enabled: input.enabled });
    if (error) throw error.code === "42501" ? new DataError("Only a lab Owner or Admin can set a client's clinical metadata source.") : refusal(error);
    return { clientId, kind: "hospital_workbook", ...checked, enabled: input.enabled, setAt: new Date().toISOString() };
  }
  const state = await demoStudyState();
  const before = state.sources?.[clientId];
  const setAt = new Date().toISOString();
  await writeDemoStudies({ ...state, sources: { ...state.sources, [clientId]: { ...checked, enabled: input.enabled, setAt, setBy: demoSession.displayName, checkedAt: before?.checkedAt ?? null, syncAppliedAt: before?.syncAppliedAt ?? null } } });
  return { clientId, kind: "hospital_workbook", ...checked, enabled: input.enabled, setAt, setBy: demoSession.displayName };
}
