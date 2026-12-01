"use server";

import { redirectAfterAction } from "@/lib/action-redirect";
import { createClientStudy } from "@/lib/data/study-intake";
import { DataError } from "@/lib/samples";
import { getAppSession } from "@/lib/session";

export type NewStudyState = { error?: string; title?: string };

// /receive's "Or a new study": admin.create_study for the client picked (one of the session's clients), then on to its
// tube label. The database checks the role again (any lab writer).
export async function createReceiveStudyAction(_previous: NewStudyState, form: FormData): Promise<NewStudyState> {
  const session = await getAppSession();
  if (!session) return redirectAfterAction("/sign-in");
  if (session.view !== "staff") return redirectAfterAction("/client/home");
  const clientId = String(form.get("client") ?? "");
  const title = String(form.get("title") ?? "");
  if (!session.clients.some(client => client.id === clientId)) return { error: "Choose the client first.", title };
  let code: string;
  try {
    code = await createClientStudy(clientId, title);
  } catch (error) {
    if (error instanceof DataError) return { error: error.message, title };
    throw error;
  }
  return redirectAfterAction(`/receive?client=${encodeURIComponent(clientId)}&study=${encodeURIComponent(code)}`);
}
