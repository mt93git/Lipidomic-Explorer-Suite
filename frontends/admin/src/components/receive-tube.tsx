"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { printLabelName } from "@/app/(workspace)/receive/label/label-layout";
import Link from "@/components/app-link";
import { AtlasFileName } from "@/components/atlas-file-name";
import { Spot } from "@/components/spot";
import { LabelCapture, type ConfirmedLabel } from "@/components/label-capture";
import { TubeCommentField, type SaveComment } from "@/components/tube-comment";
import { destinationLabels, fileNameWithheld, REQUEST_DESTINATIONS, receptionProblem, requestedForLabel, SAVE_NOT_CONFIRMED, type RequestDestination, type Requester } from "@/lib/atlas-request";
import { labToday } from "@/lib/lab-time";
import { PHOTO_MAX_BYTES, PHOTO_TOO_BIG, shrinkPhoto } from "@/lib/photo-shrink";
import { rememberKind, rememberedKind, subscribeKind } from "@/lib/receive-kind-memory";
import { plural } from "@/lib/samples";
import { donorWithoutDay, kindLabel, lastKind, NO_DAY_DONOR, patientKind, type PatientKind, sameDrawNotice, suggestCode, suggestDay, usualGap, type IntakeDraw, type IntakeOrder, type IntakePatient, type TubeResult } from "@/lib/study-intake";
import { findStoredPerson, parseSampleLabel, storedSpellings, wholeStoredCode, wholeStoredVariant } from "@/lib/sample-label";
import { dayHeading, patientHref } from "@/lib/study-view";
import { conditionsText } from "@/lib/tube-conditions";
import { locationText, readLocation } from "@/lib/tube-location";
import styles from "./study.module.css";

// "5 Dec 2026" for a reception date (an ISO day, read as that calendar day), as the patient page writes it.
const dayFormat = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const showDay = (iso: string) => { const value = new Date(`${iso}T00:00:00Z`); return Number.isNaN(value.getTime()) ? iso : dayFormat.format(value); };

const LATE_REFUSAL = "A tube confirmed earlier was not recorded. Look at the patients list before receiving it again.";
// El campo de la petición que corrige cada negativa de receptionProblem (lib/atlas-request.ts); null: su mensaje.
const requestField = (problem: string) => problem.startsWith("Choose who asked") ? "receive-tube-requested-by"
  : problem.startsWith("Enter the reception date") ? "receive-tube-received-on" : /recipient/i.test(problem) ? "receive-tube-recipient" : null;
const LATE_UNCONFIRMED = "The save of a tube confirmed earlier could not be confirmed. Look at the patients list before receiving it again.";

// suggested: the suggested code was used meanwhile (create-only) and this is the next free one, offered at the review.
// confirmNew: refused because a live patient of the client is stored only as the bare number; the page offers Confirm
// a new person, which sends the same tube again with confirmNew (review_u16 item 4). existing (0069, risk 6): refused
// because a live patient of the client has this code up to leading zeros; "Use <existing>" (in the review) confirms that
// patient with the day and conditions on screen at that moment (ASTR30, 0070).
export type ReceiveResult = { ok: true; message: string; tube?: TubeResult } | { ok: false; error: string; suggested?: string; confirmNew?: true; existing?: string };
// createOnly: only when the code is the page's suggestion; the server records it only if it is still new.
// kind: Patient or Donor as chosen, sent with the label (a bare number is read with it again on the server). chosen: the
// stored person picked in "Which person is this tube?", only from that step (second review). requestKey: this
// confirmation's idempotency key (0061): the same tube confirmed again after a lost answer sends the same key, so the
// database records it once; the next tube gets a new one.
export type ReceiveInput = {
  client: string; order: string | null; patient: string; day: number | null; kind?: PatientKind; chosen?: string;
  requestedBy: string | null; requestedFor: string[]; partnerRecipient: string | null; receivedOn: string | null; createOnly?: boolean;
  requestKey?: string; confirmNew?: true; conditions?: string[];
  // 0082 (risk 15): where the tube is put, only when a freezer, a box and a position were chosen.
  location?: { freezerId: string; box: string; position: string };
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
  // Receive a tube for one patient (the patient page's button): its stored code, read as the first label.
  preset?: string;
  // 0082 (risk 15): the live freezers (Storage's catalog); none: no "Where it is stored".
  freezers?: readonly { id: string; name: string }[];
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
// Step 3 of the prototype plan (2026-12-05): numbered steps, the day as buttons, "Ready to save" beside the form with
// Confirm (a bar at the bottom on a phone), a green receipt with the next tube, and the client's tubes received today
// in place of the whole patients list (See all patients stays).
export function ReceiveTube({ client, orders, patients: initial, receive, readPhoto, requesters = [], today, draws: initialDraws = [], saveComment, archived = [], preset, freezers = [] }: Props) {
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
  // 0082 (risk 15): where the tube goes (optional). The freezer and the box stay for the next tube; the position empties.
  const [freezer, setFreezer] = useState("");
  const [box, setBox] = useState("");
  const [position, setPosition] = useState("");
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
  // A1-15 (auditoría 2026-12-04): el código escrito cuyo guardado no se pudo confirmar; "Find patient" abre la lista de
  // pacientes del cliente filtrada a ese código, para mirar antes de recibir el tubo otra vez.
  const [unsure, setUnsure] = useState<string | null>(null);
  const [saving, setSaving] = useState(0);
  // The tube on screen: each Confirm and each label read takes a new number, so an answer for an earlier tube never
  // shows its receipt or file name next to another tube (review A3).
  const current = useRef(0);
  // The idempotency key of the confirmation not yet saved, with what it sent (0061).
  const pendingKey = useRef<{ payload: string; key: string } | null>(null);
  // The label of the last Confirm, for Confirm a new person after a bare-number refusal (review_u16 item 4).
  const lastLabel = useRef<ConfirmedLabel | null>(null);
  const gap = usualGap(patients);
  // Where "Ready to save" goes: beside the form, except on a phone (Confirm stays in the bar under the thumb).
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const [phone, setPhone] = useState(false);
  useEffect(() => {
    const query = typeof window.matchMedia === "function" ? window.matchMedia("(max-width: 760px)") : null;
    if (!query) return;
    const update = () => setPhone(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  const requestBox = useRef<HTMLDetailsElement>(null);
  // A1-04 (auditoría 2026-12-04): una negativa lleva el foco a su mensaje, o al campo de la petición que hay que corregir
  // cuando la página la rechaza antes de guardar (el botón Confirm se desactiva al guardar y el foco se perdía).
  const errorLine = useRef<HTMLParagraphElement>(null);
  const fixField = useRef<string | null>(null);
  useEffect(() => {
    if (!result || result.ok) return;
    const field = fixField.current ? document.getElementById(fixField.current) : null;
    fixField.current = null;
    (field ?? errorLine.current)?.focus();
  }, [result]);
  // The last Patient or Donor chosen for this client in this browser (the project owner, 2026-12-05: "Remember last
  // choice"); none: the kind of the client's last reception, as before.
  const remembered = useSyncExternalStore(subscribeKind, () => rememberedKind(client.id), () => null);

  const requests = {
    requestedBy: requestedBy || null, requestedFor, receivedOn: receivedOn || null,
    partnerRecipient: requestedFor.includes("partner_centre") ? recipient.trim() || null : null,
  };
  async function confirm(label: ConfirmedLabel, confirmNew = false) {
    // One tube at a time: a second Confirm before the answer records nothing.
    if (inFlight.current) return;
    const problem = receptionProblem(requests);
    if (problem) { fixField.current = requestField(problem); setResult({ ok: false, error: problem }); setRequestOpen(true); return; }
    const place = readLocation({ freezerId: freezer, box, position });
    if (!place.ok) { fixField.current = !freezer ? "receive-tube-freezer" : !box.trim() ? "receive-tube-box" : "receive-tube-position"; setResult({ ok: false, error: place.error }); setRequestOpen(true); return; }
    inFlight.current = true;
    lastLabel.current = label;
    const ticket = ++current.current;
    setSaving(count => count + 1);
    setResult(null);
    setLateError(null);
    try {
      // ASTR29 (0071): a label read as a person and a day, with nobody choosing between readings (no person picked, no
      // stored twin offered), goes with the reception: the database checks it again inside the write.
      const split = !label.checked && !label.chosen && !label.suggested && label.raw && parseSampleLabel(label.raw)?.day !== undefined ? label.raw : null;
      const input = { client: client.id, order: order || null, patient: label.patient, day: label.day, ...(split ? { label: split } : {}), ...(label.kind ? { kind: label.kind } : {}), ...(label.chosen ? { chosen: label.chosen } : {}), ...(label.conditions ? { conditions: label.conditions } : {}), ...requests, ...(label.suggested ? { createOnly: true } : {}), ...(confirmNew ? { confirmNew: true as const } : {}), ...(place.location ? { location: place.location } : {}) };
      // The same confirmation as the last unanswered or refused one keeps its key; any other gets a new one.
      const payload = JSON.stringify(input);
      if (pendingKey.current?.payload !== payload) pendingKey.current = typeof crypto?.randomUUID === "function" ? { payload, key: crypto.randomUUID() } : null;
      const outcome = await receive({ ...input, ...(pendingKey.current ? { requestKey: pendingKey.current.key } : {}) });
      if (outcome.ok) pendingKey.current = null;
      if (outcome.ok && place.location) setPosition("");
      // A1-15 (revisión u20): un guardado incierto devuelto (no solo uno que rechaza) también ofrece "Find patient".
      const unconfirmed = !outcome.ok && outcome.error === SAVE_NOT_CONFIRMED;
      if (unconfirmed) setUnsure(label.patient);
      if (ticket === current.current) setResult(outcome);
      else if (!outcome.ok) setLateError(unconfirmed ? LATE_UNCONFIRMED : LATE_REFUSAL);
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
      setUnsure(label.patient);
      if (ticket === current.current) setResult({ ok: false, error: SAVE_NOT_CONFIRMED });
      else setLateError(LATE_UNCONFIRMED);
    } finally {
      inFlight.current = false;
      setSaving(count => count - 1);
      setDefaultDay(labToday());
    }
  }
  const busy = saving > 0;
  const findPatient = unsure && <Link href={`/patients?client=${encodeURIComponent(client.id)}&q=${encodeURIComponent(unsure)}`}>Find patient</Link>;
  const done = result?.ok ? result : null;
  // The result is the step's end: focus moves to it.
  useEffect(() => { if (done) doneHeading.current?.focus(); }, [done]);
  function another() {
    setResult(null);
    setLateError(null);
    setRound(count => count + 1);
  }
  const receptionDate = () => receivedOn || defaultDay;

  // The days offered as buttons: day 0 and the suggested day with the one after it, or the client's usual schedule for
  // a person with no day yet (0, one gap, two gaps).
  const dayChoices = (patient: string, suggested: number | null) => suggested !== null
    ? [0, suggested, ...(gap ? [suggested + gap] : [])]
    : [0, ...(gap && !patients.some(item => item.code.toLowerCase() === patient.toLowerCase() && item.days.length) ? [gap, gap * 2] : [])];
  const describe = (patient: string) => {
    const known = patients.find(item => item.code.toLowerCase() === patient.toLowerCase());
    const kind = kindLabel(patientKind(patient));
    return known ? `Known ${kind.toLowerCase()} · ${plural(known.days.length + known.pending, "tube")} so far` : `New ${kind.toLowerCase()} for ${client.name}`;
  };
  const requestLabel = requestedFor.length ? requestedForLabel(requestedFor, requests.partnerRecipient) : "Nothing yet";
  const receivedLabel = receivedOn && receivedOn !== defaultDay ? showDay(receivedOn) : `Today, ${showDay(defaultDay)}`;
  function changeRequest() {
    setRequestOpen(true);
    requestBox.current?.scrollIntoView?.({ block: "nearest" });
    requestBox.current?.querySelector<HTMLElement>("summary")?.focus();
  }
  // Every code of the client, archived ones too: a person stored the old way (Patient-31, D-24) is found by kind and
  // number and named by its stored spelling; two of them for one standard name are asked about (lib/sample-label.ts).
  const stored = [...patients.map(patient => patient.code), ...archived];
  const spell = (patient: string) => {
    const found = findStoredPerson(patient, stored);
    return found && "code" in found && found.code !== patient ? found.code : patients.find(item => item.code.toLowerCase() === patient.toLowerCase())?.code ?? patient;
  };
  const requestLine = <details ref={requestBox} className={styles.request} open={requestOpen} onToggle={event => setRequestOpen(event.currentTarget.open)}>
    <summary>
      <span className={styles.requestTitle}>Order and request</span>
      <span className={styles.requestLine}>{`${order || "No order"} · For ${requestedFor.length ? requestedForLabel(requestedFor, requests.partnerRecipient) : "nothing yet"} · Received ${receivedOn || "today"}${box.trim() && position.trim() ? ` · Box ${box.trim()} ${position.trim()}` : ""}`}</span>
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
    {freezers.length > 0 && <fieldset className="field" aria-describedby="receive-tube-place-hint">
      <legend className="field-label">Where it is stored</legend>
      <div className="field">
        <label className="field-label" htmlFor="receive-tube-freezer">Freezer</label>
        <select id="receive-tube-freezer" value={freezer} onChange={event => setFreezer(event.target.value)}>
          <option value="">Not recorded</option>
          {freezers.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </div>
      <div className="field">
        <label className="field-label" htmlFor="receive-tube-box">Box</label>
        <input id="receive-tube-box" value={box} maxLength={120} onChange={event => setBox(event.target.value)} />
      </div>
      <div className="field">
        <label className="field-label" htmlFor="receive-tube-position">Position</label>
        <input id="receive-tube-position" className="mono" value={position} maxLength={40} onChange={event => setPosition(event.target.value)} />
        <small id="receive-tube-place-hint">Optional: the freezer, the box and the position, or none. One tube per position. The freezer and the box stay for the next tube.</small>
      </div>
    </fieldset>}
  </details>;
  return <div className={styles.receiveGrid}>
    <section className={done ? styles.receiveDone : `panel ${styles.receiveForm}`} aria-labelledby="receive-tube-title">
      <h2 id="receive-tube-title" className="sr-only">Tube label</h2>
      {done ? <TubeDone ref={doneHeading} client={client.id} result={done} names={names} saveComment={saveComment} onAnother={another} request={requestLine} /> : <LabelCapture
        key={round} focusFirst={round > 0} initial={round === 0 ? preset : undefined} conditions
        kinds={{ initial: remembered ?? lastKind(draws), suggest: kind => suggestCode(kind, patients.map(patient => patient.code), [...archived, ...taken]), remember: kind => rememberKind(client.id, kind) }}
        saving={busy} offer={result && !result.ok ? result.suggested ?? null : null} existing={result && !result.ok ? result.existing ?? null : null}
        sameDraw={(patient, day) => sameDrawNotice(patient, day, draws, receptionDate(), defaultDay)}
        onConfirm={label => { void confirm(label); }}
        suggestDay={patient => suggestDay(patient, patients, gap)} dayChoices={dayChoices} describe={describe}
        footer={requestLine} readySlot={phone ? null : slot} ready={{ request: requestLabel, received: receivedLabel, onChange: changeRequest }}
        spell={spell} choices={patient => storedSpellings(patient, stored)} whole={text => wholeStoredCode(text, stored)} variant={text => wholeStoredVariant(text, stored)}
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
      {result && !result.ok && <p ref={errorLine} tabIndex={-1} className="field-error" role="alert">{result.error}</p>}
      {result && !result.ok && result.error === SAVE_NOT_CONFIRMED && findPatient && <p className="field-hint">{findPatient}</p>}
      {result && !result.ok && result.confirmNew && !busy
        && <button type="button" className="button secondary" onClick={() => { if (lastLabel.current) void confirm(lastLabel.current, true); }}>Confirm a new person</button>}
      {lateError && <p className="field-error" role="alert">{lateError}</p>}
      {lateError === LATE_UNCONFIRMED && findPatient && <p className="field-hint">{findPatient}</p>}
    </section>
    <div className={styles.receiveSide}>
      <div ref={setSlot} className={styles.readySlot} />
      <TubesToday client={client} draws={draws} today={defaultDay} patients={patients.length} />
    </div>
  </div>;
}

// The client's tubes received today (in place of the whole patients list), newest last, each opening its patient; the
// count of the client's patients and "See all patients".
function TubesToday({ client, draws, today, patients }: { client: { id: string; name: string }; draws: readonly IntakeDraw[]; today: string; patients: number }) {
  // A second reception of the same draw is one tube here, as on the patient page.
  const list = draws.filter((draw, index) => draw.receivedOn === today
    && draws.findIndex(other => other.code.toLowerCase() === draw.code.toLowerCase() && other.day === draw.day && other.receivedOn === draw.receivedOn) === index);
  return <section className={`panel ${styles.today}`} aria-labelledby="receive-today-title">
    <h2 id="receive-today-title">{client.name} today</h2>
    <p className="field-hint">{plural(list.length, "tube")} received · {plural(patients, "patient")}</p>
    {list.length
      ? <ul className={styles.todayList} aria-label="Tubes received today">{list.map((draw, index) => <li key={`${draw.code}-${draw.day}-${index}`}>
        <Link className="mono" href={patientHref(client.id, draw.code)}>{draw.code}</Link>
        <span>{patientKind(draw.code) === "donor" && draw.day === 0 ? "Donor" : donorWithoutDay(draw.code, draw.day) ? NO_DAY_DONOR : dayHeading(draw.day)}</span>
      </li>)}</ul>
      : <p className="empty-state">No tube received today yet.</p>}
    <Link className={styles.seeAll} href={`/patients?client=${encodeURIComponent(client.id)}`}>See all patients</Link>
  </section>;
}

// The step's end (U2): "Tube saved" (step 3 of the prototype plan: a green banner, then "Next tube") and what was recorded (patient or donor, day, reception date, requested for),
// a second reception's notice, the Atlas token and the movie's file name (or why it is not offered), the tube's comment,
// then "Receive another tube" (the one filled button), "Open <code>" and "Print label" (a new tab). A pending day is
// "Pending", and the file name never carries a day. The patient is named only by its stored code; when that could not be read back the receipt says
// the tube was saved and names no code (review round 2, A4), and offers no link and no comment.
// request: the order and request line, at the end of the Next tube card (what it sets stays for the next tube).
type DoneProps = { client: string; result: { message: string; tube?: TubeResult }; names: ReadonlyMap<string, string>; saveComment?: SaveComment; onAnother: () => void; ref: React.Ref<HTMLHeadingElement>; request?: React.ReactNode };
function TubeDone({ client, result, names, saveComment, onAnother, ref, request }: DoneProps) {
  const tube = result.tube;
  const code = tube?.patient ?? null;
  // A3-18: el tubo de un donante no tiene día ("No day (donor)"), no está pendiente.
  const noDay = !!tube?.patient && donorWithoutDay(tube.patient, tube.day);
  const day = tube ? (noDay ? NO_DAY_DONOR : dayHeading(tube.day)) : "";
  const heading = tube ? (tube.patient ? `${tube.patient} · ${day}` : day) : result.message;
  return <section className={`${styles.receipt} ${styles.done} ${styles.wrap}`} aria-label={`Recorded tube ${heading}`}>
    <div className={styles.receiptBanner}>
      <div className={styles.wrap}>
        <h3 ref={ref} tabIndex={-1}>Tube saved</h3>
        {tube ? <dl className={styles.requests}>
          {tube.patient && <div><dt>{kindLabel(patientKind(tube.patient))}</dt><dd className="mono">{tube.patient}</dd></div>}
          <div><dt>Day</dt><dd>{noDay ? NO_DAY_DONOR : tube.day === null ? "Pending" : tube.day}</dd></div>
          <div><dt>Received</dt><dd>{tube.receivedOn ?? "Date not recorded"}</dd></div>
          <div><dt>Requested for</dt><dd>{tube.requestedFor ? requestedForLabel(tube.requestedFor, null) : "Could not be read back"}</dd></div>
          {/* Step 4 (0065): what was stored; a second reception shows the first ones. */}
          {tube.conditions !== undefined && <div><dt>Conditions</dt><dd className="mono">{tube.conditions ? conditionsText(tube.conditions) : "Could not be saved"}</dd></div>}
          {/* 0082: where the tube is, as stored (a second reception of a repeated confirmation shows the first one's place). */}
          {tube.location !== undefined && <div><dt>Stored in</dt><dd>{tube.location ? locationText(tube.location) : "Could not be read back"}</dd></div>}
        </dl> : <p>{result.message}</p>}
      </div>
      <Spot name="saved" className={styles.receiptSpot} />
    </div>
    {tube && !tube.patient && <p className="field-hint" role="status">The tube was saved. Its stored patient code could not be read back.</p>}
    {tube && !tube.visitCreated && <p className="notice warning" role="status">
      <strong>Second reception of this draw.</strong> One more reception of {heading} is recorded on the same visit{tube.receivedOn ? `: its reception date stays ${tube.receivedOn}` : ""}{tube.token ? <> and it keeps its token <span className="mono">{tube.token}</span></> : null}.
    </p>}
    {(tube?.token || (tube?.visitId && tube.storedCode)) && <div className={`panel ${styles.tubeExtras}`}>
    {/* The same rule as the patient page: a file name only while the Atlas request is active, built only from what the
        database stored (review A4, A7, S2, S4). */}
    {tube?.token && <AtlasFileName key={tube.token} token={tube.token} patientCode={tube.storedCode ?? ""} receivedOn={tube.receivedOn ?? null}
      withheld={fileNameWithheld({ requestedFor: tube.requestedFor, readBack: tube.readBack !== false && tube.storedCode != null })} />}
    {tube?.visitId && tube.storedCode && <TubeCommentField client={client} patient={tube.storedCode} visit={tube.visitId} label="Add a comment"
      initial={tube.comment} names={names} save={saveComment} />}
    </div>}
    <div className={`panel ${styles.nextTube}`}>
    <h3>Next tube</h3>
    <p className="field-hint">The client, the request and the reception date stay; the label and the day start empty.</p>
    <div className={styles.doneActions}>
      <button type="button" className="button" onClick={onAnother}>Receive the next tube</button>
      {code && <Link className={`button secondary ${styles.wrap}`} href={patientHref(client, code)}>Open {code}</Link>}
      {/* Print label (2026-12-04): the tube's label page in a new tab, for the browser's print dialog. */}
      {tube?.visitId && <Link className="button secondary" href={`/receive/label?visit=${encodeURIComponent(tube.visitId)}`} target="_blank" rel="noopener noreferrer"
        aria-label={printLabelName(code, tube.day, tube.receivedOn)}>Print label</Link>}
    </div>
    {request}
    </div>
  </section>;
}
