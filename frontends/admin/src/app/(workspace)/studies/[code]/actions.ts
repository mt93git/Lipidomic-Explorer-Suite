"use server";

import { redirectAfterAction } from "@/lib/action-redirect";
import { publishStudyDataset } from "@/lib/data/study-datasets";
import { DataError } from "@/lib/samples";
import { getAppSession } from "@/lib/session";

export type ActionState = { error?: string };
const CODE = /^STD\d{3,}$/i;

// Publish the study dataset's next version (0048) and reopen the study page at the panel. A DataError (nothing new,
// a sample Nexo could not open, a refusal from admin.publish_study_dataset) comes back as the message.
export async function publishStudyDatasetAction(_previous: ActionState, form: FormData): Promise<ActionState> {
  const session = await getAppSession();
  if (!session) return redirectAfterAction("/sign-in");
  if (session.view !== "staff") return redirectAfterAction("/client/home");
  const code = String(form.get("code") ?? "").trim();
  if (!CODE.test(code)) return { error: "The study is missing. Reload the page." };
  let version: number;
  try {
    version = (await publishStudyDataset(code)).version;
  } catch (error) {
    if (error instanceof DataError) return { error: error.message };
    throw error;
  }
  return redirectAfterAction(`/studies/${encodeURIComponent(code.toUpperCase())}?published=${version}#study-dataset-title`);
}
