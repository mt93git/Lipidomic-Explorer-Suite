"use server";

import { revalidatePath } from "next/cache";
import { redirectAfterAction } from "@/lib/action-redirect";
import { setAtlasMark } from "@/lib/data/studies";
import { DataError } from "@/lib/samples";
import { getAppSession } from "@/lib/session";

export type AtlasState = { error?: string };
const SAMPLE = /^ORD\d{3,}-S\d{3,}$/;
const STUDY = /^STD\d{3,}$/;

// "Goes to the Atlas" on the patient page (0044): mark or unmark a derived sample (admin.set_sample_destination; any lab
// writer, the database checks the role again and refuses a draw without a valid Atlas code), then back to the page.
export async function setAtlasAction(_previous: AtlasState, form: FormData): Promise<AtlasState> {
  const session = await getAppSession();
  if (!session) return redirectAfterAction("/sign-in");
  if (session.view !== "staff") return redirectAfterAction("/client/home");
  const sample = String(form.get("sample") ?? "");
  const study = String(form.get("study") ?? "");
  const patient = String(form.get("patient") ?? "").trim();
  if (!SAMPLE.test(sample) || !STUDY.test(study) || !patient) return { error: "That sample is not valid." };
  try {
    await setAtlasMark(sample, form.get("on") === "true");
  } catch (error) {
    if (error instanceof DataError) return { error: error.message };
    throw error;
  }
  // Next would otherwise serve the page as it was before the mark (seen once the session had written something).
  revalidatePath(`/studies/${study}/patients/${encodeURIComponent(patient)}`);
  revalidatePath(`/studies/${study}`);
  return redirectAfterAction(`/studies/${study}/patients/${encodeURIComponent(patient)}#${sample}`);
}
