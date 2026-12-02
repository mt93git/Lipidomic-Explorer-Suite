import Link from "@/components/app-link";
import { AtlasToggle } from "@/components/atlas-toggle";
import type { AtlasMovieCounts } from "@/lib/data/atlas-movies";
import { plural } from "@/lib/samples";
import { dayHeading, patientTubes, statusLabel, type PatientOverview } from "@/lib/study-view";
import styles from "./study.module.css";

const yesNo = (value: boolean | null | undefined) => value === null || value === undefined ? null : value ? "Yes" : "No";

// One patient of a client (0047): status and the approved clinical fields, then the tubes (visits) by day, each with its
// Behaviour Atlas code (or why it has none) and the samples derived from it, grouped by study and order (matrix,
// sample, the Atlas toggle). A tube not split yet says so.
export function PatientTimeline({ overview, movieCounts = {} }: { overview: PatientOverview; movieCounts?: AtlasMovieCounts }) {
  const { patient } = overview;
  const tubes = patientTubes(overview);
  const facts: [string, string | number | null | undefined][] = [
    ["Disease category", patient.diseaseCategory], ["Diagnosis", patient.diagnosis], ["Age", patient.age === 90 ? "90 or older" : patient.age],
    ["Sex", patient.sex], ["Hospitalized", yesNo(patient.hospitalized)], ["Care level", patient.careLevel],
    ["Died in hospital", yesNo(patient.diedInHospital)], ["Days to discharge", patient.daysToDischarge],
  ];
  return <>
    <section className="panel" aria-labelledby="patient-facts">
      <div className="eyebrow">{overview.clientName}</div><h2 id="patient-facts">Clinical data</h2>
      <dl className="facts">
        <div className="fact-row"><dt>Status</dt><dd>{statusLabel(patient.status)}</dd></div>
        {facts.map(([name, value]) => <div className="fact-row" key={name}><dt>{name}</dt><dd>{value ?? "Not in yet"}</dd></div>)}
      </dl>
      <p className="field-hint">Filled by the client&apos;s clinical metadata source (<Link href={`/clients/${encodeURIComponent(overview.clientId)}/clinical`}>clinical workbook</Link>).</p>
    </section>
    <section className="panel" aria-labelledby="visits-title">
      <div className="eyebrow">Follow-up</div><h2 id="visits-title">Tubes by day</h2>
      {tubes.length === 0
        ? <p className="empty-state">No tube yet.</p>
        : <ol className={styles.timeline} aria-label="Tubes">{tubes.map(({ visit, atlas, groups }) => {
          const movieCount = atlas.error === null ? movieCounts[atlas.code] : undefined;
          return <li className={styles.visit} key={visit.id}>
            <h3>{dayHeading(visit.day)}{visit.label ? ` · ${visit.label}` : ""}{visit.collectionTime ? ` · drawn ${visit.collectionTime}` : ""}</h3>
            <p className={styles.code} data-error={atlas.error !== null}>
              {atlas.error === null ? <>Atlas code <span className="mono">{atlas.code}</span></> : <>No Atlas code: {atlas.error}</>}
              {movieCount !== undefined && <> · {plural(movieCount, "movie")}</>}
            </p>
            {groups.length === 0
              ? <p className="muted"><small>Tube received{visit.orderCode ? ` with ${visit.orderCode}` : ""} · not split yet.</small></p>
              : groups.map(group => <div className={styles.group} key={`${group.study?.code ?? ""}-${group.orderCode}`}>
                <h4>{group.study ? <><Link className="mono" href={`/studies/${group.study.code}`}>{group.study.code}</Link> · {group.study.title}</> : "No study"} · Order <Link className="mono" href={`/orders/${group.orderCode}`}>{group.orderCode}</Link></h4>
                <ul className={styles.samples} aria-label={`Samples of ${dayHeading(visit.day)} in ${group.study?.code ?? "no study"} ${group.orderCode}`}>{group.samples.map(item => <li className={styles.sample} key={item.code} id={item.code}>
                  <span className={styles.chip}>{item.matrix ?? "sample"}</span>
                  <Link className="mono" href={`/samples/${item.code}`}>{item.code}</Link>
                  <AtlasToggle client={overview.clientId} patient={patient.code} sample={item.code} marked={item.atlas} atlas={atlas} movieCount={movieCount} />
                </li>)}</ul>
              </div>)}
          </li>;
        })}</ol>}
    </section>
  </>;
}
