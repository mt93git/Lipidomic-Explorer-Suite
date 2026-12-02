import { notFound, redirect } from "next/navigation";
import { getStudyClient } from "@/lib/data/studies";
import { requireWorkspace } from "@/lib/session";
import { patientHref } from "@/lib/study-view";

// Since 0047 a patient is the client's, shown with all its studies: this address goes to /patients/[pseudonym]?client=….
export default async function PatientRedirect({ params }: { params: Promise<{ code: string; pseudonym: string }> }) {
  await requireWorkspace("staff");
  const { code, pseudonym } = await params;
  const client = await getStudyClient(code);
  if (!client) notFound();
  redirect(patientHref(client, decodeURIComponent(pseudonym)));
}
