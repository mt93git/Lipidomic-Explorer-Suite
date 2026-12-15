import "server-only";
import { revalidatePath } from "next/cache";
import { redirectAfterAction } from "@/lib/action-redirect";
import { DataError } from "@/lib/samples";
import { getAppSession } from "@/lib/session";
import { patientHref } from "@/lib/study-view";

// What a tube's form action answers when it does not go back to the page: the refusal to show.
export type VisitState = { error?: string };
export const VISIT = /^[A-Za-z0-9-]{1,64}$/;

// The shared steps of a tube's actions on the patient page (actions.ts, 0051; visit-fix-actions.ts, 0066): lab staff
// only, a visit of a client of the session, the write, then the page read again and back to the tube.
// The store writes only a visit of this patient of this client (review A1, S5), and says nothing raw (review A12).
// anchor: the tube the page goes back to (default: the visit written; a merge goes to the tube that stays).
// write may answer the page to open instead (0095: the patient under its new name).
export async function visitAction(form: FormData, write: (client: string, patient: string, visit: string, userId: string) => Promise<void | string>, anchor?: string): Promise<VisitState> {
  const session = await getAppSession();
  if (!session) return redirectAfterAction("/sign-in");
  if (session.view !== "staff") return redirectAfterAction("/client/home");
  const client = String(form.get("client") ?? "");
  const patient = String(form.get("patient") ?? "").trim();
  const visit = String(form.get("visit") ?? "");
  if (!VISIT.test(visit) || !session.clients.some(item => item.id === client) || !patient) return { error: "That visit is not valid." };
  let next: void | string;
  try {
    next = await write(client, patient, visit, session.userId);
  } catch (error) {
    if (error instanceof DataError) return { error: error.message };
    throw error;
  }
  revalidatePath(`/patients/${encodeURIComponent(patient)}`);
  revalidatePath("/studies/[code]", "page");
  return redirectAfterAction(next || `${patientHref(client, patient)}#visit-${anchor ?? visit}`);
}
