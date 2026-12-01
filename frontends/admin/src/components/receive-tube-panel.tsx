import { readLabelPhotoAction, receiveTubeAction } from "@/app/(workspace)/studies/[code]/receive/actions";
import { ReceiveTube } from "@/components/receive-tube";
import { labelVisionEnabled } from "@/lib/label-vision";
import { plural } from "@/lib/samples";
import type { StudyIntake } from "@/lib/study-intake";

// The body of "Receive a tube" once the study is known: the tube label (scan, type or photo → patient ID → day or Day
// pending → Confirm) and the study's patients with their visit days. Shared by /receive (client and study picked
// there) and /studies/[code]/receive (both preset by the study).
export function ReceiveTubePanel({ intake }: { intake: StudyIntake }) {
  const pending = intake.patients.reduce((sum, patient) => sum + patient.pending, 0);
  return <div className="detail-grid">
    <section className="panel" aria-labelledby="receive-tube-title">
      <div className="eyebrow">{intake.study.code} · {intake.study.title}</div>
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
  </div>;
}
