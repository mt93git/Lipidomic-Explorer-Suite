import Link from "@/components/app-link";
import { personDisplay } from "@/lib/sample-label";
import { plural } from "@/lib/samples";
import { coverage, dayHeading, patientHref, statusLabel, visitAtlasCode, type StudyOverview } from "@/lib/study-view";
import styles from "./study.module.css";

// The study's coverage (phase 2C, 0047): one row per patient whose tubes gave samples to the study's orders (or arrived
// with one of them), one column per day seen in the study; a cell lists the
// visit's derived samples by matrix, with a green dot on those going to the Behaviour Atlas; a visit with none is
// "Tube received · not split yet" (a link to its order's registry); an empty cell is no visit. Under it, the visits
// received with day pending (no column until the clinical workbook gives their day), a donor's visits (no day, A3-18), the samples whose time point
// has no day (they are on no visit), and the client's other patients' tubes received without an order and not split yet.
// Next to a patient's code, its client pseudonym (every published workbook of the client) once a build gave one (0058).
export function StudyMatrix({ overview }: { overview: StudyOverview }) {
  const { days, rows, withoutDay, pending, noDay: donors } = coverage(overview);
  const pendingVisits = pending.reduce((sum, item) => sum + item.visits, 0);
  // A3-18: las visitas de un donante no tienen día y no están pendientes.
  const donorVisits = donors.reduce((sum, item) => sum + item.visits, 0);
  const linked = overview.samples.filter(item => item.visitId).length;
  const atlas = overview.samples.filter(item => item.atlas).length;
  const noDay = withoutDay.reduce((sum, draw) => sum + draw.samples.length, 0);
  const unsplit = (overview.unsplit ?? []).reduce((sum, item) => sum + item.tubes, 0);
  return <>
    <p className={styles.summary}>
      {plural(rows.length, "patient")} · {plural(days.length, "day")} · {plural(linked, "sample")} on a visit · {atlas} for the Atlas{" "}
      (<span className={styles.legend}><span className={styles.atlas} aria-hidden="true" /> goes to the Atlas</span>)
      {pendingVisits > 0 && <>{" · "}<strong>{plural(pendingVisits, "visit")} with day pending</strong></>}
      {noDay > 0 && <>{" · "}{plural(noDay, "sample")} whose time point has no day</>}
      {donorVisits > 0 && <>{" · "}{plural(donorVisits, "donor visit")} with no day</>}
    </p>
    {rows.length === 0
      ? <p className="empty-state">No patient yet: save the samples of an order in this study in the registry to link them to the client&apos;s tubes.</p>
      : <div className="grid-frame"><div className="grid-scroll" role="region" aria-label="Coverage (scrolls)" tabIndex={0}>
        <table className={`registry-table ${styles.matrix}`} aria-label="Coverage">
        <thead><tr><th scope="col" className="pinned">Patient</th>{days.map(day => <th scope="col" key={day}>{dayHeading(day)}</th>)}</tr></thead>
        <tbody>{rows.map(({ patient, cells }) => <tr key={patient.id}>
          <th scope="row" className="pinned"><Link className="mono" href={patientHref(overview.study.clientId, patient.code)}>{personDisplay(patient.code)}</Link>
            {overview.pseudonyms?.[patient.id] && <span className={styles.pseudonym}><span className="sr-only">Pseudonym </span><span className="mono" title="Pseudonym in this client's published datasets (what the client sees in Nexo)">{overview.pseudonyms[patient.id]}</span></span>}
            <span className={styles.status}>{statusLabel(patient.status)}</span></th>
          {cells.map(cell => <td key={cell.day}>
            {!cell.visit
              ? <span className={styles.noDraw} aria-label="No visit">·</span>
              : cell.samples.length === 0
                ? <Link className="muted" href={cell.visit.orderCode ? `/sample-registry?order=${cell.visit.orderCode}` : "/sample-registry"}>Tube received · not split yet</Link>
                : <ul className={styles.chips} aria-label={`${personDisplay(patient.code)} ${dayHeading(cell.day)}`}>{cell.samples.map(item => <li key={item.code}>
                  <span className={styles.chip} title={`${item.code} · ${item.orderCode}`}>{item.matrix ?? "sample"}
                    {item.atlas && <span className={styles.atlas} role="img" aria-label={`goes to the Atlas as ${visitAtlasCode(overview, item.visitId).code ?? "?"}`} />}
                  </span>
                </li>)}</ul>}
          </td>)}
        </tr>)}</tbody>
      </table></div><p className="grid-hint">↔ {plural(days.length, "day")} · Patient stays pinned</p></div>}
    {unsplit > 0 && <p className="muted">{plural(unsplit, "received tube")} not split yet{" · "}
      {overview.unsplit!.map((item, index) => <span key={item.patient.id}>{index > 0 && ", "}<Link className="mono" href={patientHref(overview.study.clientId, item.patient.code)}>{personDisplay(item.patient.code)}</Link></span>)}
    </p>}
    {withoutDay.length > 0 && <details>
      <summary>Samples whose time point has no day ({noDay})</summary>
      <ul aria-label="Samples whose time point has no day">{withoutDay.map(draw => <li key={`${draw.patientTerm}-${draw.timePointTerm}`}>
        <span className="mono">{draw.patientTerm ?? "No patient"}</span> · {draw.timePointTerm ?? "no time point"} · {draw.samples.join(", ")}
      </li>)}</ul>
    </details>}
    {pendingVisits > 0 && <details>
      <summary>{plural(pendingVisits, "visit")} with day pending</summary>
      <ul aria-label="Visits with day pending">{pending.map(({ patient, visits }) => <li key={patient.id}>
        <Link className="mono" href={patientHref(overview.study.clientId, patient.code)}>{personDisplay(patient.code)}</Link> · {plural(visits, "visit")} with day pending
      </li>)}</ul>
    </details>}
    {donorVisits > 0 && <details>
      <summary>{plural(donorVisits, "donor visit")} with no day</summary>
      <ul aria-label="Donor visits with no day">{donors.map(({ patient, visits }) => <li key={patient.id}>
        <Link className="mono" href={patientHref(overview.study.clientId, patient.code)}>{personDisplay(patient.code)}</Link> · {plural(visits, "visit")}, no day (donor)
      </li>)}</ul>
    </details>}
  </>;
}
