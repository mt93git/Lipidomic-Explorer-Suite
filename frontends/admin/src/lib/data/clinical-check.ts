import "server-only";
import { readFile } from "node:fs/promises";
import { readWorkbookTable, sha256 } from "../clinical-workbook";
import { getEnvironment } from "../environment";
import type { NotificationEvent } from "../notifications";
import { createServiceClient } from "../supabase/service";
import { liveSnapshot, previewFor, serverWorkbook } from "./clinical-import";
import { notify } from "./notifications";
import { liveStudy } from "./study-intake";

// The hourly clinical workbook check (0045), run by /api/cron/clinical-workbook: when CLINICAL_WORKBOOK_PATH and
// CLINICAL_WORKBOOK_STUDY are set, it hashes the file and asks admin.note_clinical_workbook whether that hash is new
// (not the last applied one and not announced since). Only then it builds the same preview the page shows and emails
// lab staff (the clinical_workbook_changed row of the notification matrix) the counts. It never applies anything:
// applying, conflicts included, is a person's Apply on /studies/[code]/clinical. The file is read in memory and dropped.
export type ClinicalCheck = { checked: boolean; changed: boolean; patientsUpdated?: number; visitsDated?: number; conflicts?: number };
type Deps = { env?: Record<string, string | undefined>; service?: ReturnType<typeof createServiceClient>; notify?: (event: NotificationEvent) => Promise<void> };

export async function runClinicalWorkbookCheck(deps: Deps = {}): Promise<ClinicalCheck> {
  const configured = serverWorkbook(deps.env ?? process.env);
  if (!configured || getEnvironment().mock) return { checked: false, changed: false };
  const service = deps.service === undefined ? createServiceClient() : deps.service;
  if (!service) throw new Error("this server has no service key");
  const bytes = await readFile(configured.path);
  const db = service.schema("admin") as unknown as Parameters<typeof liveStudy>[0];
  const study = await liveStudy(db, configured.study);
  if (!study) throw new Error(`study ${configured.study} not found`);
  const noted = await db.rpc("note_clinical_workbook", { p_study_id: study.id, p_sha256: sha256(bytes) });
  if (noted.error) throw new Error(`note_clinical_workbook failed (${noted.error.code ?? "no code"})`);
  if (noted.data !== true) return { checked: true, changed: false };

  const snapshot = await liveSnapshot(db, configured.study);
  const preview = snapshot ? previewFor(await readWorkbookTable(bytes), snapshot) : { error: "no study" };
  const client = await db.from("client").select("name").eq("id", study.client_id).maybeSingle();
  const counts = "error" in preview ? { patients: 0, visits: 0, conflicts: 0 } : { patients: preview.patientsUpdated, visits: preview.visitsDated, conflicts: preview.conflicts.length };
  await (deps.notify ?? notify)({
    kind: "clinical_workbook_changed", orderId: null, code: study.code, title: study.title, clientId: study.client_id,
    clientName: (client.data as { name?: string } | null)?.name ?? "the client", ...counts,
  });
  return { checked: true, changed: true, patientsUpdated: counts.patients, visitsDated: counts.visits, conflicts: counts.conflicts };
}
