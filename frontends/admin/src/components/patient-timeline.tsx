import Link from "@/components/app-link";
import { printLabelName, tubeLabelText } from "@/app/(workspace)/receive/label/label-layout";
import { AtlasExclusionPanel, type SaveExclusion } from "@/components/atlas-exclusion";
import { AtlasFileName } from "@/components/atlas-file-name";
import { AtlasToggle } from "@/components/atlas-toggle";
import { ClinicalCorrect } from "@/components/clinical-correct";
import { TubeCommentField, type SaveComment } from "@/components/tube-comment";
import { TubeLocationField } from "@/components/tube-location";
import { EditTubeLabel } from "@/components/edit-tube-label";
import { Spot } from "@/components/spot";
import { RemoveAtlasRequest, RequestAtlas, RequestLipidomics } from "@/components/visit-atlas-actions";
import { MergeVisit, SetVisitDay } from "@/components/visit-fix";
import { atlasLabel } from "@/lib/atlas-file-name";
import type { PatientField } from "@/lib/clinical-sheet";
import { fileNameWithheld, isAtlasRequested, partnerText, type Requester } from "@/lib/atlas-request";
import { formatLabInstant } from "@/lib/lab-time";
import { donorWithoutDay, NO_DAY_DONOR, tubeComment } from "@/lib/study-intake";
import { dayHeading, patientTubes, statusLabel, type PatientOverview } from "@/lib/study-view";
import { offersSetDay } from "@/lib/visit-fix";
import type { ReactNode } from "react";
import { LOCATION_UNREAD, locationText } from "@/lib/tube-location";
import styles from "./study.module.css";

// "8 Mar 2099" for a reception date (an ISO day, read as that calendar day).
const receivedDay = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const showDay = (iso: string) => { const value = new Date(`${iso}T00:00:00Z`); return Number.isNaN(value.getTime()) ? iso : receivedDay.format(value); };
const yesNo = (value: boolean | null | undefined) => value === null || value === undefined ? null : value ? "Yes" : "No";

// The Atlas's view of the visits' tokens (lib/atlas-status.ts): the status text by visit id, and the page's notice
// when the Atlas has not read the registry lately.
export type TimelineAtlas = { statuses: Readonly<Record<string, string>>; notice: string | null };

// One row of the tube card: what it is, its state in words, and its action (at the right; what it opens takes the row).
function TubeRow({ name, heading, value, children }: { name: string; heading: string; value: ReactNode; children?: ReactNode }) {
  return <div className={styles.tubeRow} role="group" aria-label={`${name} of ${heading}`}>
    <span className={styles.rowName}>{name}</span>
    <div className={styles.rowValue}>{value}</div>
    {children}
  </div>;
}

// One patient of a client (0047): status and the approved clinical fields, then the tubes (visits) by day, each with
// its Behaviour Atlas code (or why it has none), its requests (0051: what for, who asked, the reception date), its
// Atlas token with the Atlas's status and the movie's file name, the actions to remove (or make) the Atlas request and
// to correct the reception date, and the samples derived from it, grouped by study and order (matrix, sample, the
// Atlas toggle). A tube not split yet says so. A pending day is "Day pending", never a day.
// U2: each tube's comment (0054) under its line. saveComment: for tests only (the field calls the server action).
// U3 (0055): who asked for Lipidomics and when; a tube with an Atlas request is excluded from it with a reason (since
// 0075 the Atlas reads it as a warning) and included again. saveExclusion: for tests only.
// canCorrect (0069, risk 12): a lab Owner or Admin gets "Correct" next to each clinical field.
// freezers (0082, risk 15): the live freezers, for each tube's "Where it is" (set, move, take out of its box).
// edited (0095): the tube whose label was just edited: it offers the new label for printing.
export function PatientTimeline({ overview, atlas, requesters = [], saveComment, saveExclusion, canCorrect = false, freezers = [], edited }: { edited?: string; overview: PatientOverview; atlas?: TimelineAtlas; requesters?: readonly Requester[]; saveComment?: SaveComment; saveExclusion?: SaveExclusion; canCorrect?: boolean; freezers?: readonly { id: string; name: string }[] }) {
  const { patient } = overview;
  const tubes = patientTubes(overview);
  const names = new Map(requesters.map(person => [person.userId, person.name]));
  // Step 3 of the prototype plan: the status and five fields in view, the other three behind "3 more fields" (the cross-review of PR 151: it opens only those).
  type Fact = [string, string | number | null | undefined, PatientField, string | number | boolean | null | undefined];
  const facts: Fact[] = [
    ["Disease category", patient.diseaseCategory, "disease_category", patient.diseaseCategory], ["Age", patient.age === 90 ? "90 or older" : patient.age, "age", patient.age],
    ["Sex", patient.sex, "sex", patient.sex], ["Hospitalized", yesNo(patient.hospitalized), "hospitalized", patient.hospitalized], ["Care level", patient.careLevel, "care_level", patient.careLevel],
  ];
  const more: Fact[] = [
    ["Diagnosis", patient.diagnosis, "diagnosis", patient.diagnosis], ["Died in hospital", yesNo(patient.diedInHospital), "died_in_hospital", patient.diedInHospital],
    ["Days to discharge", patient.daysToDischarge, "days_to_discharge", patient.daysToDischarge],
  ];
  const fact = ([name, value, field, stored]: Fact) => <div className="fact-row" key={name}><dt>{name}</dt><dd>{value ?? "Not in yet"}
    {canCorrect && <ClinicalCorrect client={overview.clientId} patient={patient.code} field={field} current={stored} />}</dd></div>;
  const complete = patient.status === "complete";
  // 0066: each tube named for "Merge into..." (the day, or "Day pending" with its reception date: two pending tubes differ).
  const tubeName = (visit: PatientOverview["visits"][number]) => donorWithoutDay(patient.code, visit.day) ? `${NO_DAY_DONOR}${visit.receivedOn ? ` · received ${showDay(visit.receivedOn)}` : ""}`
    : visit.day === null ? `Day pending${visit.receivedOn ? ` · received ${showDay(visit.receivedOn)}` : ""}` : dayHeading(visit.day);
  // P6 of the visual proposal (2026-12-04): the tubes lead and the clinical data sit beside them (below on a phone).
  return <div className={styles.patientGrid}>
    <section className="panel" aria-labelledby="visits-title">
      <h2 id="visits-title">Tubes</h2>
      <p className="field-hint">By day of the draw; a tube whose day is pending comes last.</p>
      {atlas?.notice && <p className="notice warning" role="status">{atlas.notice}</p>}
      {tubes.length === 0
        ? <div className="empty-state"><Spot name="empty" /><p>No tube yet. <Link href={`/receive?client=${encodeURIComponent(overview.clientId)}&patient=${encodeURIComponent(patient.code)}`}>Receive a tube for {patient.code}</Link></p></div>
        : <ol className={styles.tubes} aria-label="Tubes">{tubes.map(({ visit, atlas: code, groups }) => {
          // A3-18: el tubo de un donante no tiene día: "No day (donor)", nunca "Day pending".
          const noDay = donorWithoutDay(patient.code, visit.day);
          const heading = noDay ? NO_DAY_DONOR : dayHeading(visit.day);
          const requested = isAtlasRequested(visit);
          const lipidomics = Boolean(visit.requestedFor?.includes("lipidomics"));
          const others = tubes.filter(other => other.visit.id !== visit.id).map(other => ({ id: other.visit.id, heading: tubeName(other.visit) }));
          const setDay = offersSetDay(patient.code, visit);
          const ids = { client: overview.clientId, patient: patient.code, visit: visit.id };
          // The tube card (the project owner, 2026-12-16): the label as it prints, with Edit label and Print label beside
          // it; then one row per thing, its state in words and its one action; the rare actions behind More actions.
          return <li className={styles.tube} key={visit.id} id={`visit-${visit.id}`}>
            <h3 className={styles.dayBadge} data-pending={visit.day === null && !noDay ? "true" : undefined}>{noDay ? heading : visit.day === null ? <>Day<small> pending</small></> : heading}{visit.label && <small><span className="sr-only"> · </span>{visit.label}</small>}</h3>
            <div className={styles.tubeBody}>
            <div className={styles.tubeHead}>
              <div className={styles.tubeName}>
                <p className={`mono ${styles.labelText}`}>{tubeLabelText(patient.code, visit.day, visit.conditions ?? [])}</p>
                <p className={styles.tubeTitle}>{visit.receivedOn ? `Received ${showDay(visit.receivedOn)}` : "Reception date not recorded"}{visit.collectionTime ? ` · drawn ${visit.collectionTime}` : ""}</p>
              </div>
              <EditTubeLabel {...ids} heading={heading} day={visit.day} receivedOn={visit.receivedOn ?? null}
                conditions={visit.conditions ?? []} tubes={tubes.length} donor={noDay} canRename={canCorrect} />
              {/* Print label (2026-12-04): the label page opens in a new tab. */}
              <Link className="button secondary" href={`/receive/label?visit=${encodeURIComponent(visit.id)}`} target="_blank" rel="noopener noreferrer" aria-label={printLabelName(patient.code, visit.day, visit.receivedOn)}>Print label</Link>
            </div>
            {edited === visit.id && <p className="notice" role="status">Label saved. <Link href={`/receive/label?visit=${encodeURIComponent(visit.id)}`} target="_blank" rel="noopener noreferrer">Print the new label</Link></p>}
            {noDay ? <p className={styles.code}>No day code: a donor&apos;s movies go to the Atlas as a healthy donor.</p> : visit.day === null
              ? <p className={styles.code}>No Atlas code yet: the day is pending.</p>
              : <p className={styles.code} data-error={code.error !== null}>
                {code.error === null ? <>Atlas code <span className="mono">{code.code}</span></> : <>No Atlas code: {code.error}</>}
              </p>}
            {(visit.orderCode || visit.requestedBy) && <dl className={styles.requests} aria-label={`Reception of ${heading}`}>
              {visit.orderCode && <div><dt>Order</dt><dd className="mono">{visit.orderCode}</dd></div>}
              {visit.requestedBy && <div><dt>Asked by</dt><dd className={styles.wrap}>{names.get(visit.requestedBy) ?? "Someone no longer listed"}</dd></div>}
            </dl>}
            <div className={styles.tubeRows}>
              <TubeRow name="Atlas" heading={heading} value={<>
                {requested ? <span className="status-pill" data-tone="ok">Requested</span> : visit.requestClearedAt ? "Request removed" : "Not requested"}
                {visit.tubeToken && <> <span className="mono">{visit.tubeToken}</span></>}
                {visit.tubeToken && atlas?.statuses[visit.id] && <small> · {atlas.statuses[visit.id]}</small>}
              </>}>
                {!requested && <RequestAtlas {...ids} heading={heading} requestable={atlasLabel(patient.code) !== null} />}
                {visit.tubeToken && <details className={styles.edit} data-second={!requested || undefined}>
                  <summary>File name</summary>
                  <AtlasFileName token={visit.tubeToken} patientCode={patient.code} receivedOn={visit.receivedOn ?? null} registered={visit.conditions ?? []}
                    status={atlas?.statuses[visit.id]} withheld={fileNameWithheld({ requestedFor: visit.requestedFor ?? [] })} />
                </details>}
              </TubeRow>
              <TubeRow name="Lipidomics" heading={heading} value={lipidomics ? <>
                <span className="status-pill" data-tone="ok">Requested</span> <small>{`${visit.lipidomicsRequestedBy ? names.get(visit.lipidomicsRequestedBy) ?? "Someone no longer listed" : "Someone no longer listed"} · ${visit.lipidomicsRequestedAt ? formatLabInstant(visit.lipidomicsRequestedAt) : "time not recorded"}`}</small>
              </> : "Not requested"}>
                {!lipidomics && <RequestLipidomics {...ids} heading={heading} />}
              </TubeRow>
              {visit.requestedFor?.includes("partner_centre") && <TubeRow name="Partner centre" heading={heading} value={partnerText(visit.partnerRecipient) ?? "Requested"} />}
              {/* 0082: where the mother tube is. */}
              <TubeRow name="Storage" heading={heading} value={visit.locationUnread ? LOCATION_UNREAD : visit.location ? locationText(visit.location) : "No place yet"}>
                <TubeLocationField {...ids} heading={heading} location={visit.location ?? null} unread={Boolean(visit.locationUnread)} freezers={freezers} />
              </TubeRow>
              <TubeRow name="Comment" heading={heading} value={tubeComment(visit)?.comment ? <p className={styles.commentText}>{tubeComment(visit)!.comment}</p> : "None"}>
                <details className={styles.edit}>
                  <summary>{tubeComment(visit)?.comment ? "Edit the comment" : "Add a comment"}</summary>
                  <TubeCommentField {...ids} label="Comments" initial={tubeComment(visit)} names={names} save={saveComment} />
                </details>
              </TubeRow>
            </div>
            {/* The Atlas exclusion's mark and its earlier marks stay in view; its action waits with the other rare ones (a
                pending tube dated by hand and a duplicate tube merged, 0066) behind More actions. */}
            <div className={styles.tubeActions}>
            <AtlasExclusionPanel {...ids} heading={heading} requested={requested}
              history={visit.atlasExclusions ?? []} names={names} save={saveExclusion}
              quiet={requested ? <RemoveAtlasRequest {...ids} heading={heading} /> : null}
              edit={others.length || setDay ? <>
                {setDay && <SetVisitDay {...ids} heading={heading} />}
                <MergeVisit {...ids} heading={tubeName(visit)} others={others} />
              </> : null} />
            </div>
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
            </div>
          </li>;
        })}</ol>}
    </section>
    <section className="panel" aria-labelledby="patient-facts">
      <h2 id="patient-facts">Clinical data</h2>
      <p className="field-hint">From {overview.clientName}&apos;s <Link href={`/clients/${encodeURIComponent(overview.clientId)}/clinical`}>clinical workbook</Link></p>
      <dl className={styles.clinical}>
        <div className="fact-row"><dt>Status</dt><dd><span className="status-pill" data-tone={complete ? "ok" : "wait"}>{statusLabel(patient.status)}</span></dd></div>
        {facts.map(fact)}
      </dl>
      <details className={styles.moreFacts}>
        <summary>{more.length} more fields</summary>
        <dl className={styles.clinical}>
          {more.map(fact)}
        </dl>
      </details>
    </section>
  </div>;
}
