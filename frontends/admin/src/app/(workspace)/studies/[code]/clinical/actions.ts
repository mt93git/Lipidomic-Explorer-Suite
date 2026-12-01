"use server";

import { redirectAfterAction } from "@/lib/action-redirect";
import type { ClinicalPreview } from "@/lib/clinical-sheet";
import { applyClinical, previewClinical, type WorkbookSource } from "@/lib/data/clinical-import";
import { MAX_WORKBOOK_BYTES } from "@/lib/clinical-workbook";
import { DataError, plural } from "@/lib/samples";
import { getAppSession } from "@/lib/session";

const STUDY = /^STD\d{3,}$/;
const MAX_PASTE = 2 * 1024 * 1024;
export type PreviewState = { ok: true; preview: ClinicalPreview; sha256: string } | { ok: false; error: string };
export type ApplyState = { ok: true; message: string } | { ok: false; error: string };

async function staff() {
  const session = await getAppSession();
  if (!session) return redirectAfterAction("/sign-in");
  if (session.view !== "staff") return redirectAfterAction("/client/home");
  return session;
}

// Preview: an uploaded .xlsx, a paste from Excel, or the workbook on the server. Read in memory and dropped; only the
// preview (allowlisted values, counts, header names) comes back.
export async function previewClinicalAction(form: FormData): Promise<PreviewState> {
  await staff();
  const study = String(form.get("study") ?? "");
  if (!STUDY.test(study)) return { ok: false, error: "That study code is not valid." };
  const file = form.get("workbook");
  const text = String(form.get("paste") ?? "");
  let source: WorkbookSource;
  if (file instanceof Blob && file.size > 0) {
    if (file.size > MAX_WORKBOOK_BYTES) return { ok: false, error: "The workbook must be 5 MB at most." };
    source = { kind: "xlsx", bytes: new Uint8Array(await file.arrayBuffer()) };
  } else if (form.get("source") === "server") source = { kind: "server" };
  else if (text.trim()) {
    if (text.length > MAX_PASTE) return { ok: false, error: "The paste is too long (2 MB at most)." };
    source = { kind: "paste", text };
  } else return { ok: false, error: "Upload the workbook (.xlsx) or paste its rows, with the header row." };
  try {
    const result = await previewClinical(study, source);
    return "error" in result ? { ok: false, error: result.error } : { ok: true, ...result };
  } catch (error) {
    if (error instanceof DataError) return { ok: false, error: error.message };
    throw error;
  }
}

// Apply: admin.apply_clinical with the previewed rows (re-read field by field on the server) and the workbook's hash.
export async function applyClinicalAction(input: { study: string; rows: unknown; sha256: string | null }): Promise<ApplyState> {
  await staff();
  if (!STUDY.test(String(input.study))) return { ok: false, error: "That study code is not valid." };
  try {
    const result = await applyClinical(input.study, input.rows, input.sha256);
    const parts = [plural(result.patientsUpdated, "patient") + " updated", `${plural(result.visitsDated, "visit")} dated`, `${plural(result.timesSet, "collection time")} set`];
    if (result.complete) parts.push(`${plural(result.complete, "patient")} now complete`);
    if (result.conflicts) parts.push(`${plural(result.conflicts, "conflict")} left as stored`);
    return { ok: true, message: `Applied: ${parts.join(", ")}.` };
  } catch (error) {
    if (error instanceof DataError) return { ok: false, error: error.message };
    throw error;
  }
}
