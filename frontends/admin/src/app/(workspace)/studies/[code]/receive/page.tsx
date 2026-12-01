import type { Metadata } from "next";
import { notFound } from "next/navigation";
import Link from "@/components/app-link";
import { ReceiveTubePanel } from "@/components/receive-tube-panel";
import { getStudyIntake } from "@/lib/data/study-intake";
import { requireWorkspace } from "@/lib/session";

export const metadata: Metadata = { title: "Receive a study tube" };

// Receive a study tube for a follow-up study (0045), with the client and the study preset by the study page's link; the
// same panel as /receive. The tube's label carries the patient ID; the day is picked at the confirm step or left pending.
export default async function ReceiveTubePage({ params }: { params: Promise<{ code: string }> }) {
  await requireWorkspace("staff");
  const { code } = await params;
  const intake = await getStudyIntake(code);
  if (!intake) notFound();
  return <>
    <div className="page-heading">
      <div>
        <div className="eyebrow">Studies / <Link href={`/studies/${intake.study.code}`}>{intake.study.code}</Link> / Receive a study tube</div>
        <h1>Receive a study tube</h1>
        <p>Type or scan the patient ID on the tube, then pick the study day of the visit, or leave it pending until the clinical workbook gives it. Confirm records the patient (if new) and the visit.</p>
      </div>
      <Link className="button secondary" href={`/studies/${intake.study.code}`}>← Back to {intake.study.code}</Link>
    </div>
    <ReceiveTubePanel intake={intake} />
  </>;
}
