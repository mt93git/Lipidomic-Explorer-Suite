import Link from "@/components/app-link";
import { AtlasToggle } from "@/components/atlas-toggle";
import { dayHeading, patientTimeline, statusLabel, type StudyOverview } from "@/lib/study-view";
import type { Patient } from "@/lib/study";
import styles from "./study.module.css";

// One patient of a follow-up study (phase 2C): status and disease category, then the visits by day, each with its
// Behaviour Atlas code (or why it has none) and its derived samples (matrix, sample, order, the Atlas toggle).
export function PatientTimeline({ overview, patient }: { overview: StudyOverview; patient: Patient }) {
  const timeline = patientTimeline(overview, patient.id);
  return <>
    <section className="panel" aria-labelledby="patient-facts">
      <div className="eyebrow">Patient</div><h2 id="patient-facts">Clinical data</h2>
      <dl className="facts">
        <div className="fact-row"><dt>Status</dt><dd>{statusLabel(patient.status)}</dd></div>
        <div className="fact-row"><dt>Disease category</dt><dd>{patient.diseaseCategory ?? "Not in yet"}</dd></div>
        <div className="fact-row"><dt>Study</dt><dd><Link className="mono" href={`/studies/${overview.study.code}`}>{overview.study.code}</Link> · {overview.study.title}</dd></div>
      </dl>
    </section>
    <section className="panel" aria-labelledby="visits-title">
      <div className="eyebrow">Follow-up</div><h2 id="visits-title">Visits</h2>
      {timeline.length === 0
        ? <p className="empty-state">No visit yet.</p>
        : <ol className={styles.timeline} aria-label="Visits">{timeline.map(({ visit, atlas, samples }) => <li className={styles.visit} key={visit.id}>
          <h3>{dayHeading(visit.day)}{visit.label ? ` · ${visit.label}` : ""}</h3>
          <p className={styles.code} data-error={atlas.error !== null}>
            {atlas.error === null ? <>Atlas code <span className="mono">{atlas.code}</span></> : <>No Atlas code: {atlas.error}</>}
          </p>
          {samples.length === 0
            ? <p className="muted"><small>Tube received · not split yet.</small></p>
            : <ul className={styles.samples} aria-label={`Samples of ${dayHeading(visit.day)}`}>{samples.map(item => <li className={styles.sample} key={item.code} id={item.code}>
              <span className={styles.chip}>{item.matrix ?? "sample"}</span>
              <Link className="mono" href={`/samples/${item.code}`}>{item.code}</Link>
              <span>Order <Link className="mono" href={`/orders/${item.orderCode}`}>{item.orderCode}</Link></span>
              <AtlasToggle study={overview.study.code} patient={patient.code} sample={item.code} marked={item.atlas} atlas={atlas} />
            </li>)}</ul>}
        </li>)}</ol>}
    </section>
  </>;
}
