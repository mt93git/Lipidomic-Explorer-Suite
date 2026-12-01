import Link from "@/components/app-link";
import { plural } from "@/lib/samples";
import { coverage, dayHeading, statusLabel, visitAtlasCode, type StudyOverview } from "@/lib/study-view";
import styles from "./study.module.css";

export const patientHref = (studyCode: string, pseudonym: string) => `/studies/${studyCode}/patients/${encodeURIComponent(pseudonym)}`;

// The study's coverage (phase 2C): one row per patient, one column per day seen in the study; a cell lists the
// visit's derived samples by matrix, with a green dot on those going to the Behaviour Atlas; an empty cell is no
// draw. Under it, the draws whose time point gives no day (their samples are on no visit), and the visits received
// with Day pending (no column until the clinical workbook gives their day).
export function StudyMatrix({ overview }: { overview: StudyOverview }) {
  const { days, rows, withoutDay, pending } = coverage(overview);
  const pendingVisits = pending.reduce((sum, item) => sum + item.visits, 0);
  const linked = overview.samples.filter(item => item.visitId).length;
  const atlas = overview.samples.filter(item => item.atlas).length;
  return <>
    <p className={styles.summary}>
      {plural(rows.length, "patient")} · {plural(days.length, "day")} · {plural(linked, "sample")} on a visit · {atlas} for the Atlas{" "}
      (<span className={styles.legend}><span className={styles.atlas} aria-hidden="true" /> goes to the Atlas</span>)
      {" · "}<strong>{plural(withoutDay.length, "visit")} without a day</strong>
    </p>
    {rows.length === 0
      ? <p className="empty-state">No patient yet: save the samples of an order in this study in the registry to link them to visits.</p>
      : <div className={styles.scroll}><table className={`registry-table ${styles.matrix}`} aria-label="Coverage">
        <thead><tr><th scope="col">Patient</th>{days.map(day => <th scope="col" key={day}>{dayHeading(day)}</th>)}</tr></thead>
        <tbody>{rows.map(({ patient, cells }) => <tr key={patient.id}>
          <th scope="row"><Link className="mono" href={patientHref(overview.study.code, patient.code)}>{patient.code}</Link><span className={styles.status}>{statusLabel(patient.status)}</span></th>
          {cells.map(cell => <td key={cell.day}>
            {!cell.visit
              ? <span className={styles.noDraw} aria-label="No draw">·</span>
              : cell.samples.length === 0
                ? <span className="muted">Draw, no sample</span>
                : <ul className={styles.chips} aria-label={`${patient.code} ${dayHeading(cell.day)}`}>{cell.samples.map(item => <li key={item.code}>
                  <span className={styles.chip} title={`${item.code} · ${item.orderCode}`}>{item.matrix ?? "sample"}
                    {item.atlas && <span className={styles.atlas} role="img" aria-label={`goes to the Atlas as ${visitAtlasCode(overview, item.visitId).code ?? "?"}`} />}
                  </span>
                </li>)}</ul>}
          </td>)}
        </tr>)}</tbody>
      </table></div>}
    {withoutDay.length > 0 && <details>
      <summary>{plural(withoutDay.length, "visit")} without a day</summary>
      <ul aria-label="Visits without a day">{withoutDay.map(draw => <li key={`${draw.patientTerm}-${draw.timePointTerm}`}>
        <span className="mono">{draw.patientTerm ?? "No patient"}</span> · {draw.timePointTerm ?? "no time point"} · {draw.samples.join(", ")}
      </li>)}</ul>
    </details>}
    {pendingVisits > 0 && <details>
      <summary>{plural(pendingVisits, "visit")} with day pending</summary>
      <ul aria-label="Visits with day pending">{pending.map(({ patient, visits }) => <li key={patient.id}>
        <Link className="mono" href={patientHref(overview.study.code, patient.code)}>{patient.code}</Link> · {plural(visits, "visit")} with day pending
      </li>)}</ul>
    </details>}
  </>;
}
