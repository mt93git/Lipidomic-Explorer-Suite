"use client";

import { useEffect, useRef, useState } from "react";
import { printLabelName } from "@/app/(workspace)/receive/label/label-layout";
import Link from "@/components/app-link";
import { AtlasFileName } from "@/components/atlas-file-name";
import { LabelCapture, type ConfirmedLabel } from "@/components/label-capture";
import { TubeCommentField, type SaveComment } from "@/components/tube-comment";
import { destinationLabels, fileNameWithheld, REQUEST_DESTINATIONS, receptionProblem, requestedForLabel, SAVE_NOT_CONFIRMED, type RequestDestination, type Requester } from "@/lib/atlas-request";
import { labToday } from "@/lib/lab-time";
import { PHOTO_MAX_BYTES, PHOTO_TOO_BIG, shrinkPhoto } from "@/lib/photo-shrink";
import { plural } from "@/lib/samples";
import { kindLabel, lastKind, patientKind, type PatientKind, sameDrawNotice, suggestCode, suggestDay, usualGap, type IntakeDraw, type IntakeOrder, type IntakePatient, type TubeResult } from "@/lib/study-intake";
import { findStoredPerson, storedSpellings, wholeStoredCode } from "@/lib/sample-label";
import { dayHeading, patientHref } from "@/lib/study-view";
import styles from "./study.module.css";

const LATE_REFUSAL = "A tube confirmed earlier was not recorded. Look at the patients list before receiving it again.";
const LATE_UNCONFIRMED = "The save of a tube confirmed earlier could not be confirmed. Look at the patients list before receiving it again.";

// suggested: the suggested code was used meanwhile (create-only) and this is the next free one, offered at the review.
export type ReceiveResult = { ok: true; message: string; tube?: TubeResult } | { ok: false; error: string; suggested?: string };
// createOnly: only when the code is the page's suggestion; the server records it only if it is still new.
// kind: Patient or Donor as chosen, sent with the label (a bare number is read with it again on the server). chosen: the
// stored person picked in "Which person is this tube?", only from that step (second review).
export type ReceiveInput = {
  client: string; order: string | null; patient: string; day: number | null; kind?: PatientKind; chosen?: string;
  requestedBy: string | null; requestedFor: string[]; partnerRecipient: string | null; receivedOn: string | null; createOnly?: boolean;
};
type Props = {
  client: { id: string; name: string };
  orders: IntakeOrder[];
  patients: IntakePatient[];
  receive: (input: ReceiveInput) => Promise<ReceiveResult>;
  // 0051: who may ask for a tube of this client, and today in New York when the page was made (only shown: the date
  // a tube gets by default is decided when it is saved).
  requesters?: readonly Requester[];
  today?: string;
  // Only when the server has a vision model configured (a local one or the OpenAI API); see lib/label-vision.ts.
  readPhoto?: (form: FormData) => Promise<{ text: string } | { error: string }>;
  // U2: the client's tubes, oldest first (the kind of the last reception, a draw already received), and the comment's
  // save (the server action by default).
  draws?: readonly IntakeDraw[];
  saveComment?: SaveComment;
  // The client's archived patients' codes: taken, so never suggested.
  archived?: readonly string[];
};

// "Receive a tube" (0047): read the tube's patient ID (scan, type, or photo read by a vision model), pick the day at
// the confirm step (a suggestion from the patient's last tube and the client's usual gap is one click away) or Day
// pending, optionally the order it arrived with, and Confirm creates the client's patient if new and the tube (visit).
// No study: the tube's derived samples go to the client's studies through their orders. Each confirmed tube updates
// the client's patients beside it and the suggestions for the next one. 0051: who asked for the tube, what it is for
// (the Behaviour Atlas, a partner centre and its recipient) and its reception date go with it and stay for the next
// tube; after saving, the visit's Atlas token and the movie's file name (or why it is not offered), and the notice of
// a second reception of the same draw. U2 (2026-12-04): Patient or Donor first with the next code suggested, the notice
// of a draw already received BEFORE Confirm, and a finished state ("Tube recorded", a comment, "Receive another tube",
// "Open <code>") that replaces the label area, so a second reception is never recorded by accident. U2's review: while
// a tube saves, its review stays with "Saving..." and nothing else can be confirmed or read; a suggested code is
// recorded only if it is still new (else the next one is offered), and the suggestion never offers an archived code.
export function ReceiveTube({ client, orders, patients: initial, receive, readPhoto, requesters = [], today, draws: initialDraws = [], saveComment, archived = [] }: Props) {
  const [patients, setPatients] = useState(initial);
  // Codes found taken on this screen (a suggestion used meanwhile), counted as taken with the archived ones.
  const [taken, setTaken] = useState<readonly string[]>([]);
  const inFlight = useRef(false);
  const [draws, setDraws] = useState<readonly IntakeDraw[]>(initialDraws);
  // Each "Receive another tube" shows a new, empty label area with its first field focused.
  const [round, setRound] = useState(0);
  const doneHeading = useRef<HTMLHeadingElement>(null);
  const names = new Map(requesters.map(person => [person.userId, person.name]));
  const [order, setOrder] = useState("");
  const [requestedBy, setRequestedBy] = useState("");
  const [requestedFor, setRequestedFor] = useState<RequestDestination[]>([]);
  const [recipient, setRecipient] = useState("");
  // The reception date typed by hand; empty: the default, today in New York decided when the tube is SAVED (the store
  // gets null and the database takes its own today), never the day the screen opened (review A2). The field shows that
  // default, refreshed when it is focused and after every save.
  const [receivedOn, setReceivedOn] = useState("");
  const [defaultDay, setDefaultDay] = useState(() => today ?? labToday());
  const [result, setResult] = useState<ReceiveResult | null>(null);
  // P5 of the visual proposal (2026-12-04): the order and the request fold into one line; a request that stops a
  // Confirm opens it, so the field to fix is in view.
  const [requestOpen, setRequestOpen] = useState(false);
  // A failure of a tube whose answer came after the next label was read: one line that names neither that tube nor its
  // error, so nothing of one tube shows next to another (review round 2, A24).
  const [lateError, setLateError] = useState<string | null>(null);
  const [saving, setSaving] = useState(0);
  // The tube on screen: each Confirm and each label read takes a new number, so an answer for an earlier tube never
  // shows its receipt or file name next to another tube (review A3).
  const current = useRef(0);
  const gap = usualGap(patients);

  const requests = {
    requestedBy: requestedBy || null, requestedFor, receivedOn: receivedOn || null,
    partnerRecipient: requestedFor.includes("partner_centre") ? recipient.trim() || null : null,
  };
  async function confirm(label: ConfirmedLabel) {
    // One tube at a time: a second Confirm before the answer records nothing.
    if (inFlight.current) return;
    const problem = receptionProblem(requests);
    if (problem) { setResult({ ok: false, error: problem }); setRequestOpen(true); return; }
    inFlight.current = true;
    const ticket = ++current.current;
    setSaving(count => count + 1);
    setResult(null);
    setLateError(null);
    try {
      const outcome = await receive({ client: client.id, order: order || null, patient: label.patient, day: label.day, ...(label.kind ? { kind: label.kind } : {}), ...(label.chosen ? { chosen: label.chosen } : {}), ...requests, ...(label.suggested ? { createOnly: true } : {}) });
      if (ticket === current.current) setResult(outcome);
      else if (!outcome.ok) setLateError(LATE_REFUSAL);
      if (!outcome.ok && outcome.suggested) setTaken(list => [...list, label.patient]);
      if (outcome.ok) setDraws(list => [...list, { code: outcome.tube?.storedCode ?? label.patient, day: label.day, receivedOn: outcome.tube?.receivedOn ?? requests.receivedOn ?? labToday() }]);
      // A second reception of the same draw adds no tube to the patient's count.
      if (outcome.ok && outcome.tube?.visitCreated !== false) setPatients(list => {
        const known = list.find(item => item.code.toLowerCase() === label.patient.toLowerCase());
        const next = known ?? { code: label.patient, days: [], pending: 0 };
        const updated = label.day === null ? { ...next, pending: next.pending + 1 } : { ...next, days: next.days.includes(label.day) ? next.days : [...next.days, label.day] };
        return [...list.filter(item => item !== known), updated].sort((a, b) => a.code.localeCompare(b.code, "en", { numeric: true }));
      });
    } catch {
      // The answer was lost: the tube may be saved, so the page never says it was not (review round 2, A28).
      if (ticket === current.current) setResult({ ok: false, error: SAVE_NOT_CONFIRMED });
      else setLateError(LATE_UNCONFIRMED);
    } finally {
      inFlight.current = false;
      setSaving(count => count - 1);
      setDefaultDay(labToday());
    }
  }
  const busy = saving > 0;
  const done = result?.ok ? result : null;
  // The result is the step's end: focus moves to it.
  useEffect(() => { if (done) doneHeading.current?.focus(); }, [done]);
  function another() {
    setResult(null);
    setLateError(null);
    setRound(count => count + 1);
  }
  const receptionDate = () => receivedOn || defaultDay;

  const pending = patients.reduce((sum, patient) => sum + patient.pending, 0);
  // Every code of the client, archived ones too: a person stored the old way (Patient-31, D-24) is found by kind and
  // number and named by its stored spelling; two of them for one standard name are asked about (lib/sample-label.ts).
  const stored = [...patients.map(patient => patient.code), ...archived];
  const spell = (patient: string) => {
    const found = findStoredPerson(patient, stored);
    return found && "code" in found && found.code !== patient ? found.code : patients.find(item => item.code.toLowerCase() === patient.toLowerCase())?.code ?? patient;
  };
  return <div className="detail-grid">
    <section className="panel" aria-labelledby="receive-tube-title">
      <div className="eyebrow">Step 2 of 2 · {client.name}</div>
      <h2 id="receive-tube-title">Tube label</h2>
      <div className="record-form">
        <details className={styles.request} open={requestOpen} onToggle={event => setRequestOpen(event.currentTarget.open)}>
        <summary>
          <span className={styles.requestTitle}>Order and request</span>
          <span className={styles.requestLine}>{`${order || "No order"} · For ${requestedFor.length ? requestedForLabel(requestedFor, requests.partnerRecipient) : "nothing yet"} · Received ${receivedOn || "today"}`}</span>
          <span className={styles.requestChange} aria-hidden="true">Change</span>
        </summary>
        {orders.length > 0 && <div className="field">
          <label className="field-label" htmlFor="receive-tube-order">Arrived with order</label>
          <select id="receive-tube-order" value={order} onChange={event => setOrder(event.target.value)}>
            <option value="">No order yet</option>
            {orders.map(item => <option key={item.code} value={item.code}>{item.code}{item.title ? ` · ${item.title}` : ""}</option>)}
          </select>
          <small className="field-hint">Optional. Its received date lets the clinical workbook give a pending tube its day.</small>
        </div>}
        <fieldset className="field" aria-describedby="receive-tube-request-hint">
          <legend className="field-label">Request</legend>
          <div className="field">
            <label className="field-label" htmlFor="receive-tube-requested-by">Asked for by</label>
            <select id="receive-tube-requested-by" value={requestedBy} onChange={event => setRequestedBy(event.target.value)}>
              <option value="">Not recorded</option>
              {(["lab_staff", "client_member"] as const).map(kind => {
                const people = requesters.filter(person => person.kind === kind);
                return people.length > 0 && <optgroup key={kind} label={kind === "lab_staff" ? "Lab" : client.name}>
                  {people.map(person => <option key={person.userId} value={person.userId}>{person.name}</option>)}
                </optgroup>;
              })}
            </select>
          </div>
          <div className="field" role="group" aria-label="What the tube is for">
            <span className="field-label">For</span>
            {REQUEST_DESTINATIONS.map(item => <label key={item} style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <input type="checkbox" style={{ width: "auto" }} checked={requestedFor.includes(item)}
                onChange={event => setRequestedFor(current => event.target.checked ? [...current, item].sort() : current.filter(other => other !== item))} />
              {destinationLabels[item]}
            </label>)}
          </div>
          {requestedFor.includes("partner_centre") && <div className="field">
            <label className="field-label" htmlFor="receive-tube-recipient">Partner recipient</label>
            <input id="receive-tube-recipient" value={recipient} maxLength={200} onChange={event => setRecipient(event.target.value)} />
            <small>The centre or person the tube goes to. Never a record number.</small>
          </div>}
          <div className="field">
            <label className="field-label" htmlFor="receive-tube-received-on">Reception date</label>
            <input id="receive-tube-received-on" type="date" value={receivedOn || defaultDay} onFocus={() => setDefaultDay(labToday())}
              onChange={event => setReceivedOn(event.target.value)} />
            <small id="receive-tube-request-hint">Today in New York unless you change it. A second tube of the same draw keeps the date of the first.</small>
          </div>
        </fieldset>
        </details>
        {done ? <TubeDone ref={doneHeading} client={client.id} result={done} names={names} saveComment={saveComment} onAnother={another} /> : <LabelCapture
          key={round} focusFirst={round > 0}
          kinds={{ initial: lastKind(draws), suggest: kind => suggestCode(kind, patients.map(patient => patient.code), [...archived, ...taken]) }}
          saving={busy} offer={result && !result.ok ? result.suggested ?? null : null}
          sameDraw={(patient, day) => sameDrawNotice(patient, day, draws, receptionDate(), defaultDay)}
          onConfirm={label => { void confirm(label); }}
          suggestDay={patient => suggestDay(patient, patients, gap)}
          spell={spell} choices={patient => storedSpellings(patient, stored)} whole={text => wholeStoredCode(text, stored)}
          readPhoto={readPhoto ? async photo => {
            // Small and upright first (lib/photo-shrink.ts); a photo still over the reader's limit says so here.
            const image = await shrinkPhoto(photo);
            if (image.size > PHOTO_MAX_BYTES) return { error: PHOTO_TOO_BIG };
            const form = new FormData();
            form.set("image", image);
            return readPhoto(form);
          } : undefined}
          onRead={() => { current.current++; setResult(null); }}
        />}
        {busy && <p className="field-hint" role="status">Recording the tube…</p>}
        {result && !result.ok && <p className="field-error" role="alert">{result.error}</p>}
        {lateError && <p className="field-error" role="alert">{lateError}</p>}
      </div>
    </section>
    <section className="panel" aria-labelledby="receive-tube-patients">
      <div className="eyebrow">Patients of {client.name} · <Link href={`/patients?client=${encodeURIComponent(client.id)}`}>See all patients</Link></div>
      <h2 id="receive-tube-patients">{plural(patients.length, "patient")}</h2>
      <p className="field-hint">Usual gap between visits: {gap === null ? "not known yet" : plural(gap, "day")}{pending ? ` · ${plural(pending, "tube")} with day pending` : ""}.</p>
      {patients.length
        ? <dl className="facts" aria-label="Patients and their tubes">
          {patients.map(patient => <div className="fact-row" key={patient.code}>
            <dt className="mono"><Link href={patientHref(client.id, patient.code)}>{patient.code}</Link></dt>
            <dd>{patient.days.length + patient.pending
              ? [patient.days.length ? `Days ${[...patient.days].sort((a, b) => a - b).join(", ")}` : null, plural(patient.days.length + patient.pending, "tube"),
                patient.pending ? `${plural(patient.pending, "day")} pending` : null].filter(Boolean).join(" · ")
              : "No tube yet"}</dd>
          </div>)}
        </dl>
        : <p className="empty-state">No patient yet: the first tube creates one.</p>}
    </section>
  </div>;
}

// The step's end (U2): "Tube recorded" and what was recorded (patient or donor, day, reception date, requested for),
// a second reception's notice, the Atlas token and the movie's file name (or why it is not offered), the tube's comment,
// then "Receive another tube" (the one filled button), "Open <code>" and "Print label" (a new tab). A pending day is
// "Pending", and the file name never carries a day. The patient is named only by its stored code; when that could not be read back the receipt says
// the tube was saved and names no code (review round 2, A4), and offers no link and no comment.
type DoneProps = { client: string; result: { message: string; tube?: TubeResult }; names: ReadonlyMap<string, string>; saveComment?: SaveComment; onAnother: () => void; ref: React.Ref<HTMLHeadingElement> };
function TubeDone({ client, result, names, saveComment, onAnother, ref }: DoneProps) {
  const tube = result.tube;
  const code = tube?.patient ?? null;
  const heading = tube ? (tube.patient ? `${tube.patient} · ${dayHeading(tube.day)}` : dayHeading(tube.day)) : result.message;
  return <section className={`${styles.receipt} ${styles.done} ${styles.wrap}`} aria-label={`Recorded tube ${heading}`}>
    <h3 ref={ref} tabIndex={-1}><svg className={styles.doneCheck} viewBox="0 0 32 32" aria-hidden="true" focusable="false"><circle cx="16" cy="16" r="16" /><path d="M9 16.5l4.8 4.8L23 11.5" /></svg>Tube recorded</h3>
    {tube && !tube.patient && <p className="field-hint" role="status">The tube was saved. Its stored patient code could not be read back.</p>}
    {tube && !tube.visitCreated && <p className="notice warning" role="status">
      <strong>Second reception of this draw.</strong> One more reception of {heading} is recorded on the same visit{tube.receivedOn ? `: its reception date stays ${tube.receivedOn}` : ""}{tube.token ? <> and it keeps its token <span className="mono">{tube.token}</span></> : null}.
    </p>}
    {tube ? <dl className={styles.requests}>
      {tube.patient && <div><dt>{kindLabel(patientKind(tube.patient))}</dt><dd className="mono">{tube.patient}</dd></div>}
      <div><dt>Day</dt><dd>{tube.day === null ? "Pending" : tube.day}</dd></div>
      <div><dt>Received</dt><dd>{tube.receivedOn ?? "Date not recorded"}</dd></div>
      <div><dt>Requested for</dt><dd>{tube.requestedFor ? requestedForLabel(tube.requestedFor, null) : "Could not be read back"}</dd></div>
    </dl> : <p>{result.message}</p>}
    {/* The same rule as the patient page: a file name only while the Atlas request is active, built only from what the
        database stored (review A4, A7, S2, S4). */}
    {tube?.token && <AtlasFileName key={tube.token} token={tube.token} patientCode={tube.storedCode ?? ""} receivedOn={tube.receivedOn ?? null}
      withheld={fileNameWithheld({ requestedFor: tube.requestedFor, readBack: tube.readBack !== false && tube.storedCode != null })} />}
    {tube?.visitId && tube.storedCode && <TubeCommentField client={client} patient={tube.storedCode} visit={tube.visitId} label="Add a comment"
      initial={tube.comment} names={names} save={saveComment} />}
    <div className={styles.doneActions}>
      <button type="button" className="button" onClick={onAnother}>Receive another tube</button>
      {code && <Link className={`button secondary ${styles.wrap}`} href={patientHref(client, code)}>Open {code}</Link>}
      {/* Print label (2026-12-04): the tube's label page in a new tab, for the browser's print dialog. */}
      {tube?.visitId && <Link className="button secondary" href={`/receive/label?visit=${encodeURIComponent(tube.visitId)}`} target="_blank" rel="noopener noreferrer"
        aria-label={printLabelName(code, tube.day, tube.receivedOn)}>Print label</Link>}
    </div>
  </section>;
}
