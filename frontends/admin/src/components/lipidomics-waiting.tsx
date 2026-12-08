import Link from "@/components/app-link";
import styles from "@/components/directory.module.css";
import { formatLabInstant } from "@/lib/lab-time";
import type { LipidomicsWaiting } from "@/lib/lipidomics-requests";
import { donorWithoutDay, NO_DAY_DONOR } from "@/lib/study-intake";
import { dayHeading, patientHref } from "@/lib/study-view";

// "8 Mar 2099" for a reception date (an ISO day, read as that calendar day), as on the patient page.
const receivedDay = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const showDay = (iso: string) => { const value = new Date(`${iso}T00:00:00Z`); return Number.isNaN(value.getTime()) ? iso : receivedDay.format(value); };
const dayOf = (row: LipidomicsWaiting) => donorWithoutDay(row.patient, row.day) ? NO_DAY_DONOR : dayHeading(row.day);

// Risk 17 (2026-12-08): the Pipeline's lab-only list of tubes requested for Lipidomics with no sample registered yet.
// rows: null when the list could not be read (the board still shows). The patient code is shown and linked as stored,
// exactly as the lab's Patients list and the client page show and link it (ASTR5: a legacy code 0050 kept is not
// masked there either). A sample links to a tube by itself only through its order's study (admin.assign_order_visits,
// 0061): the order is in a study and the sample's PatientTerm and TimePoint name the patient and the day; a donor's
// tube without a day is never linked that way (ASTR10).
export const NOT_LINKED = "No linked sample";
export const NEVER_AUTO = "No day: never linked automatically";
export function LipidomicsWaitingList({ rows }: { rows: LipidomicsWaiting[] | null }) {
  return <section className="panel" aria-labelledby="lipidomics-waiting-title">
    <div className="eyebrow">Lab only</div>
    <h2 id="lipidomics-waiting-title">Requested for Lipidomics, no sample yet</h2>
    <p className="muted">Tubes requested for Lipidomics on the patient page with no linked sample. A registered sample links to its tube by itself when its order is in a study and its PatientTerm and TimePoint name this patient and day; a donor&apos;s tube without a day never links that way.</p>
    {rows === null ? <p className="notice error" role="alert">This list could not be read. Reload the page to try again.</p>
      : !rows.length ? <p className="empty-state">Every tube requested for Lipidomics has a linked sample.</p>
        : <div className={styles.card}><div className={styles.scroll}><table className={styles.table} aria-label="Requested for Lipidomics, no sample yet">
          <thead><tr><th scope="col">Patient</th><th scope="col">Client</th><th scope="col">Day</th><th scope="col">Received</th><th scope="col">Requested</th><th scope="col">Sample</th></tr></thead>
          <tbody>{rows.map(row => <tr key={row.visitId}>
            <td><Link className={styles.mono} href={patientHref(row.clientId, row.patient)}>{row.patient}</Link></td>
            <td>{row.clientName}</td>
            <td>{dayOf(row)}</td>
            <td>{row.receivedOn ? showDay(row.receivedOn) : <span className={styles.dash}>Not recorded</span>}</td>
            <td>{row.requestedAt ? formatLabInstant(row.requestedAt) : <span className={styles.dash}>—</span>}</td>
            <td>{NOT_LINKED}{donorWithoutDay(row.patient, row.day) && <><br /><small className="muted">{NEVER_AUTO}</small></>}</td>
          </tr>)}</tbody>
        </table></div></div>}
  </section>;
}
