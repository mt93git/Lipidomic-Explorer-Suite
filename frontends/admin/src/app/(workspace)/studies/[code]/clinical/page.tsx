import { notFound, redirect } from "next/navigation";
import { getStudyClient } from "@/lib/data/studies";
import { requireWorkspace } from "@/lib/session";

// Since 0047 the clinical workbook is the client's (its clinical metadata source): this address goes to the client's page.
export default async function ClinicalWorkbookRedirect({ params }: { params: Promise<{ code: string }> }) {
  await requireWorkspace("staff");
  const client = await getStudyClient((await params).code);
  if (!client) notFound();
  redirect(`/clients/${encodeURIComponent(client)}/clinical`);
}
