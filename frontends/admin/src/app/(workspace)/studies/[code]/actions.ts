"use server";

import { redirectAfterAction } from "@/lib/action-redirect";
import { buildBehaviourDataset, signBehaviourDataset } from "@/lib/data/behaviour-datasets";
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

// Behaviour datasets (phase P3): build version N (built, staff only until signed) and sign a built version (the one lab
// signature that releases it to the client's members). A DataError (a blocker, a refusal of the re-check) comes back as
// the message; the page reopens at the behaviour block.
async function behaviourAction(form: FormData, run: (code: string) => Promise<string>): Promise<ActionState> {
  const session = await getAppSession();
  if (!session) return redirectAfterAction("/sign-in");
  if (session.view !== "staff") return redirectAfterAction("/client/home");
  const code = String(form.get("code") ?? "").trim();
  if (!CODE.test(code)) return { error: "The study is missing. Reload the page." };
  let query: string;
  try {
    query = await run(code);
  } catch (error) {
    if (error instanceof DataError) return { error: error.message };
    throw error;
  }
  return redirectAfterAction(`/studies/${encodeURIComponent(code.toUpperCase())}?${query}#behaviour-dataset-title`);
}
export async function buildBehaviourDatasetAction(_previous: ActionState, form: FormData): Promise<ActionState> {
  return behaviourAction(form, async code => `behaviour=${(await buildBehaviourDataset(code)).version}`);
}
export async function signBehaviourDatasetAction(_previous: ActionState, form: FormData): Promise<ActionState> {
  const version = Number(form.get("version"));
  if (!Number.isInteger(version) || version < 1) return { error: "The version is missing. Reload the page." };
  return behaviourAction(form, async code => { await signBehaviourDataset(code, version); return `signed=${version}`; });
}
