import { notFound, redirect } from "next/navigation";
import { getStudyClient } from "@/lib/data/studies";
import { requireWorkspace } from "@/lib/session";

// Since 0047 a tube is received for a client, not a study: this address goes to /receive with the study's client.
export default async function ReceiveTubeRedirect({ params }: { params: Promise<{ code: string }> }) {
  await requireWorkspace("staff");
  const client = await getStudyClient((await params).code);
  if (!client) notFound();
  redirect(`/receive?client=${encodeURIComponent(client)}`);
}
