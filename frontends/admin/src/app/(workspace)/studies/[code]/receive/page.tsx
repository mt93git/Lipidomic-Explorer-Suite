import type { Metadata } from "next";
import { notFound } from "next/navigation";
import Link from "@/components/app-link";
import { ReceiveTube } from "@/components/receive-tube";
import { getStudyIntake } from "@/lib/data/study-intake";
import { labelVisionEnabled } from "@/lib/label-vision";
import { plural } from "@/lib/samples";
import { requireWorkspace } from "@/lib/session";
import { readLabelPhotoAction, receiveTubeAction } from "./actions";

export const metadata: Metadata = { title: "Receive a tube" };

// Receive a tube for a follow-up study (0045): the tube's label carries the patient ID; the day is picked at the
// confirm step or left pending. The study page links here (/studies/[code]).
export default async function ReceiveTubePage({ params }: { params: Promise<{ code: string }> }) {
  await requireWorkspace("staff");
  const { code } = await params;
  const intake = await getStudyIntake(code);
  if (!intake) notFound();
  const pending = intake.patients.reduce((sum, patient) => sum + patient.pending, 0);
  return <>
    <div className="page-heading">
      <div>
        <div className="eyebrow">Studies / <Link href={`/studies/${intake.study.code}`}>{intake.study.code}</Link> / Receive a tube</div>
        <h1>Receive a tube</h1>
        <p>Scan or type the patient ID on the tube, then pick the study day of the draw, or leave it pending until the clinical workbook gives it. Confirm records the patient (if new) and the visit.</p>
      </div>
      <Link className="button secondary" href={`/studies/${intake.study.code}`}>← Back to {intake.study.code}</Link>
    </div>
    <div className="detail-grid">
      <section className="panel" aria-labelledby="receive-tube-title">
        <div className="eyebrow">{intake.study.title}</div>
        <h2 id="receive-tube-title">Tube label</h2>
        <ReceiveTube study={intake.study.code} orders={intake.orders} patients={intake.patients} receive={receiveTubeAction}
          readPhoto={labelVisionEnabled() ? readLabelPhotoAction : undefined} />
      </section>
      <section className="panel" aria-labelledby="receive-tube-patients">
        <div className="eyebrow">In this study</div>
        <h2 id="receive-tube-patients">{plural(intake.patients.length, "patient")}</h2>
        <p className="field-hint">Usual gap between draws: {intake.usualGap === null ? "not known yet" : plural(intake.usualGap, "day")}{pending ? ` · ${plural(pending, "visit")} with day pending` : ""}.</p>
        {intake.patients.length
          ? <dl className="facts" aria-label="Patients and visit days">
            {intake.patients.map(patient => <div className="fact-row" key={patient.code}>
              <dt className="mono">{patient.code}</dt>
              <dd>{patient.days.length ? `Days ${[...patient.days].sort((a, b) => a - b).join(", ")}` : "No dated visit"}{patient.pending ? ` · ${patient.pending} pending` : ""}</dd>
            </div>)}
          </dl>
          : <p className="empty-state">No patient yet: the first tube creates one.</p>}
      </section>
    </div>
  </>;
}
