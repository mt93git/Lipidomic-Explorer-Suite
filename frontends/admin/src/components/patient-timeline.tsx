import Link from "@/components/app-link";
import { printLabelName } from "@/app/(workspace)/receive/label/label-layout";
import { AtlasExclusionPanel, type SaveExclusion } from "@/components/atlas-exclusion";
import { AtlasFileName } from "@/components/atlas-file-name";
import { AtlasToggle } from "@/components/atlas-toggle";
import { TubeCommentField, type SaveComment } from "@/components/tube-comment";
import { RemoveAtlasRequest, VisitAtlasActions } from "@/components/visit-atlas-actions";
import { isAtlasBridgeCode } from "@/lib/atlas-file-name";
import { fileNameWithheld, isAtlasRequested, requestedForLabel, type Requester } from "@/lib/atlas-request";
import { formatLabInstant } from "@/lib/lab-time";
import { tubeComment } from "@/lib/study-intake";
import { dayHeading, patientTubes, statusLabel, type PatientOverview } from "@/lib/study-view";
import styles from "./study.module.css";

const yesNo = (value: boolean | null | undefined) => value === null || value === undefined ? null : value ? "Yes" : "No";

// The Atlas's view of the visits' tokens (lib/atlas-status.ts): the status text by visit id, and the page's notice
// when the Atlas has not read the registry lately.
export type TimelineAtlas = { statuses: Readonly<Record<string, string>>; notice: string | null };

// One patient of a client (0047): status and the approved clinical fields, then the tubes (visits) by day, each with
// its Behaviour Atlas code (or why it has none), its requests (0051: what for, who asked, the reception date), its
// Atlas token with the Atlas's status and the movie's file name, the actions to remove (or make) the Atlas request and
// to correct the reception date, and the samples derived from it, grouped by study and order (matrix, sample, the
// Atlas toggle). A tube not split yet says so. A pending day is "Day pending", never a day.
// U2: each tube's comment (0054) under its line. saveComment: for tests only (the field calls the server action).
// U3 (0055): who asked for Lipidomics and when; a tube with an Atlas request is excluded from it with a reason (a mark in
// the Admin only) and included again. saveExclusion: for tests only.
export function PatientTimeline({ overview, atlas, requesters = [], saveComment, saveExclusion }: { overview: PatientOverview; atlas?: TimelineAtlas; requesters?: readonly Requester[]; saveComment?: SaveComment; saveExclusion?: SaveExclusion }) {
  const { patient } = overview;
  const tubes = patientTubes(overview);
  const names = new Map(requesters.map(person => [person.userId, person.name]));
  const facts: [string, string | number | null | undefined][] = [
    ["Disease category", patient.diseaseCategory], ["Diagnosis", patient.diagnosis], ["Age", patient.age === 90 ? "90 or older" : patient.age],
    ["Sex", patient.sex], ["Hospitalized", yesNo(patient.hospitalized)], ["Care level", patient.careLevel],
    ["Died in hospital", yesNo(patient.diedInHospital)], ["Days to discharge", patient.daysToDischarge],
  ];
  // P6 of the visual proposal (2026-12-04): the tubes lead and the clinical data sit beside them (below on a phone).
  return <div className={styles.patientGrid}>
    <section className="panel" aria-labelledby="visits-title">
      <div className="eyebrow">Follow-up</div><h2 id="visits-title">Tubes by day</h2>
      {atlas?.notice && <p className="notice warning" role="status">{atlas.notice}</p>}
      {tubes.length === 0
        ? <p className="empty-state">No tube yet.</p>
        : <ol className={styles.timeline} aria-label="Tubes">{tubes.map(({ visit, atlas: code, groups }) => {
          const heading = dayHeading(visit.day);
          const requested = isAtlasRequested(visit);
          const lipidomics = Boolean(visit.requestedFor?.includes("lipidomics"));
          return <li className={styles.visit} key={visit.id} id={`visit-${visit.id}`}>
            <h3>{heading}{visit.label ? ` · ${visit.label}` : ""}{visit.collectionTime ? ` · drawn ${visit.collectionTime}` : ""}</h3>
            {visit.day === null
              ? <p className={styles.code}>No Atlas code yet: the day is pending.</p>
              : <p className={styles.code} data-error={code.error !== null}>
                {code.error === null ? <>Atlas code <span className="mono">{code.code}</span></> : <>No Atlas code: {code.error}</>}
              </p>}
            <dl className={styles.requests} aria-label={`Requests of ${heading}`}>
              <div><dt>Received</dt><dd>{visit.receivedOn ?? "Date not recorded"}</dd></div>
              <div><dt>Requested for</dt><dd className={styles.wrap}>{requestedForLabel(visit.requestedFor, visit.partnerRecipient)}{!requested && visit.requestClearedAt ? " · Atlas request removed" : ""}</dd></div>
              {visit.requestedBy && <div><dt>Asked by</dt><dd className={styles.wrap}>{names.get(visit.requestedBy) ?? "Someone no longer listed"}</dd></div>}
              {lipidomics && <div><dt>Lipidomics requested</dt><dd className={styles.wrap}>{`${visit.lipidomicsRequestedBy ? names.get(visit.lipidomicsRequestedBy) ?? "Someone no longer listed" : "Someone no longer listed"} · ${visit.lipidomicsRequestedAt ? formatLabInstant(visit.lipidomicsRequestedAt) : "time not recorded"}`}</dd></div>}
            </dl>
            {/* Print label (2026-12-04): on the tube, not behind Edit; the label page opens in a new tab. */}
            <Link className="button subtle" href={`/receive/label?visit=${encodeURIComponent(visit.id)}`} target="_blank" rel="noopener noreferrer" aria-label={printLabelName(patient.code, visit.day, visit.receivedOn)}>Print label</Link>
            <TubeCommentField client={overview.clientId} patient={patient.code} visit={visit.id} label="Comments" initial={tubeComment(visit)} names={names} save={saveComment} />
            {visit.tubeToken && <AtlasFileName token={visit.tubeToken} patientCode={patient.code} receivedOn={visit.receivedOn ?? null}
              status={atlas?.statuses[visit.id]} withheld={fileNameWithheld({ requestedFor: visit.requestedFor ?? [] })} />}
            {/* The Atlas exclusion's mark and its earlier marks stay in view next to the Atlas token; its actions join the
                tube's other corrections behind the one Edit (P6). */}
            <AtlasExclusionPanel client={overview.clientId} patient={patient.code} visit={visit.id} heading={heading} requested={requested}
              history={visit.atlasExclusions ?? []} names={names} save={saveExclusion}
              quiet={requested ? <RemoveAtlasRequest client={overview.clientId} patient={patient.code} visit={visit.id} heading={heading} /> : null}
              edit={<VisitAtlasActions client={overview.clientId} patient={patient.code} visit={visit.id} heading={heading}
                requested={requested} receivedOn={visit.receivedOn ?? null} hasToken={Boolean(visit.tubeToken)} requestable={isAtlasBridgeCode(patient.code)} lipidomics={lipidomics} />} />
            {groups.length === 0
              ? <p className="muted"><small>Tube received{visit.orderCode ? ` with ${visit.orderCode}` : ""} · not split yet.</small></p>
              : groups.map(group => <div className={styles.group} key={`${group.study?.code ?? ""}-${group.orderCode}`}>
                <h4>{group.study ? <><Link className="mono" href={`/studies/${group.study.code}`}>{group.study.code}</Link> · {group.study.title}</> : "No study"} · Order <Link className="mono" href={`/orders/${group.orderCode}`}>{group.orderCode}</Link></h4>
                <ul className={styles.samples} aria-label={`Samples of ${heading} in ${group.study?.code ?? "no study"} ${group.orderCode}`}>{group.samples.map(item => <li className={styles.sample} key={item.code} id={item.code}>
                  <span className={styles.chip}>{item.matrix ?? "sample"}</span>
                  <Link className="mono" href={`/samples/${item.code}`}>{item.code}</Link>
                  <AtlasToggle client={overview.clientId} patient={patient.code} sample={item.code} marked={item.atlas} atlas={code} />
                </li>)}</ul>
              </div>)}
          </li>;
        })}</ol>}
    </section>
    <section className="panel" aria-labelledby="patient-facts">
      <div className="eyebrow">{overview.clientName}</div><h2 id="patient-facts">Clinical data</h2>
      <dl className="facts">
        <div className="fact-row"><dt>Status</dt><dd>{statusLabel(patient.status)}</dd></div>
        {facts.map(([name, value]) => <div className="fact-row" key={name}><dt>{name}</dt><dd>{value ?? "Not in yet"}</dd></div>)}
      </dl>
      <p className="field-hint">Filled by the client&apos;s clinical metadata source (<Link href={`/clients/${encodeURIComponent(overview.clientId)}/clinical`}>clinical workbook</Link>).</p>
    </section>
  </div>;
}
