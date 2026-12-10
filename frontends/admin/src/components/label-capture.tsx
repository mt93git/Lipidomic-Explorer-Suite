"use client";

import { type FormEvent, type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { looksLikeRecordNumber } from "@/lib/atlas-file-name";
import { formatSampleLabel, readSampleLabel, type LabelNearMiss, type LabelReading, type SampleLabel } from "@/lib/sample-label";
import { kindLabel, NO_DAY_DONOR, patientKind, type PatientKind } from "@/lib/study-intake";
import { conditionPieces, conditionsText, readConditions } from "@/lib/tube-conditions";
import styles from "./study.module.css";

// Reads a tube label by camera (the browser's BarcodeDetector, when it has one) or by typing/pasting, then always shows
// what was read with Confirm / Change ID before the caller gets it. The confirm step has a day picker: the label's day,
// else empty with the caller's suggestion one click away ("Use suggested: 21"), or "Day pending" (day null); Confirm
// waits for one of them.
// Privacy: the camera frame is read in the browser only. The detector looks at the live <video>; no frame is drawn,
// stored or uploaded, the camera is stopped as soon as a code is read, and this component makes no network call
// (tests/label-capture.test.tsx checks the source for upload APIs). "Take photo" appears only when the caller passes
// readPhoto (the server has a vision model, lib/label-vision.ts): the chosen photo is handed to it and whatever comes
// back goes through the same reader and confirm step. "Photo (optional)" is that button. The photo is then shown beside
// what was read, so a misread ID is seen before Confirm: it stays in this page's memory only (an object URL, dropped when
// the tube is recorded, at Change ID and at the next label), is never stored and is not sent anywhere from here. Text
// that came from a photo or a barcode and looks like a medical record number is never put on screen.
// Each photo or barcode read has an attempt number; typing, the suggestion, Change ID, Stop camera and a change of
// Patient or Donor start a new one, so a late answer of an older read is dropped and never replaces the label under
// review, nor is read with a kind changed meanwhile (U2's review, second review).
// A3-18 (decisión del coordinador): el tubo de un donante no tiene día. Cuando el código bajo revisión es de un donante
// (el tipo sale del código, como en todas partes), el paso del día es una sola línea "No day (donor)", Confirm dice
// "Confirm <code> · no day" y entrega day null; el foco va a Confirm, así Enter lo guarda.

// What Confirm hands over: the label with the day picked (null = Day pending); suggested: it is the caller's suggested
// code ("Use suggested: X"), so the caller records it only if it is still new (create-only).
// kind: Patient or Donor as chosen (the server reads a bare number with it again). chosen: the stored person picked in
// "Which person is this tube?", set only by that step (second review: the server takes a stored spelling as a choice
// only with it).
// conditions: the tube's conditions as read by step 4 (only when the caller asks for them).
export const LABEL_TWIN_HIDDEN = "This label may be another stored patient whose ID looks like a medical record number, so it is not shown. Ask a lab Owner or Admin which patient this is.";
export type ConfirmedLabel = Omit<SampleLabel, "day"> & { day: number | null; suggested?: true; kind?: PatientKind; chosen?: string; conditions?: string[] };
export type DaySuggestion = { day: number | null; note: string };
type Props = {
  onConfirm: (label: ConfirmedLabel) => void;
  suggestDay?: (patient: string) => DaySuggestion;
  // The stored spelling of a patient already known (matched ignoring case, or by kind and number for a patient or a
  // donor stored the old way: Patient-31 for P-31); a new one keeps the standard name read.
  spell?: (patient: string) => string;
  // The stored people the label names when two or more are one under the standard (Patient-31 and P-31): the confirm
  // step asks which one, and Confirm waits for the answer.
  choices?: (patient: string) => readonly string[];
  // The caller's stored code that is the whole label (P31D5), looked up before a day is read off it (second review).
  whole?: (text: string) => string | null;
  // ASTR29 (0070): the caller's stored code that is the whole label up to separators and leading zeros (P31D5 for
  // P31D05). When the label also reads as a person and a day, nothing is reviewed until the operator picks one of the two.
  variant?: (text: string) => string | null;
  readPhoto?: (photo: File) => Promise<{ text: string } | { error: string }>;
  // onRead: the next label was read (the caller drops what it shows of the previous tube).
  onRead?: () => void;
  // U2: "Patient" or "Donor" before the label (initial: the kind of the client's last reception, or none), and the next
  // code of that kind one click away (suggest; null without history). A code against the chosen kind is not refused:
  // the confirm step says so.
  // remember: the kind chosen with the switch, kept by the caller for the next tube of this client (in this browser).
  kinds?: { initial: PatientKind | null; suggest: (kind: PatientKind) => string | null; remember?: (kind: PatientKind) => void };
  // U2: the confirm step's notice when the label and day picked are a draw already received (null when new).
  sameDraw?: (patient: string, day: number | null) => string | null;
  // Focus the first field once shown (after "Receive another tube").
  focusFirst?: boolean;
  // The caller is saving the label confirmed: the review stays on screen with "Saving...", and nothing can be confirmed,
  // changed or read until the answer (then the caller ends the step, or the review is intact with its error).
  saving?: boolean;
  // A code offered by the caller in place of the one under review (its suggested code was used meanwhile).
  offer?: string | null;
  // ASTR30 (0070): the stored code a refusal named (Yale-99 for Yale-099): "Use <existing>" confirms it with the day and
  // the conditions on screen now, never those of the refused Confirm.
  existing?: string | null;
  // Step 3 of the prototype plan (2026-12-05, the project owner's yes to "Day buttons, Receive for this patient, Tubes
  // received today"): the days offered as buttons for this person (the suggested one is marked), a line under the code
  // read ("Known patient · 2 tubes so far"), the patient to start with (Receive a tube for SYN-001), what sits between
  // the steps and Confirm (the request line), and the "Ready to save" card's place beside the form (desktop) with what
  // it lists of the request. Without readySlot, Confirm stays under the steps (a bar at the bottom on a phone).
  dayChoices?: (patient: string, suggested: number | null) => readonly number[];
  describe?: (patient: string) => string;
  initial?: string;
  footer?: ReactNode;
  readySlot?: HTMLElement | null;
  ready?: { request: string; received: string; onChange: () => void };
  // Step 4 (the project owner, 2026-12-07): "Conditions", after the day, required: Confirm waits for at least one valid
  // condition (lib/tube-conditions.ts), and hands them over with the label. Each tube starts with the field empty.
  conditions?: boolean;
};
const PATTERN: Record<PatientKind, string> = { patient: "e.g. Yale-012", donor: "e.g. Donor-1" };
// The time a day key was typed (P4): two digits within 0.8 s are one day.
const clock = () => Date.now();
const DAY_TEXT = /^-?\d{1,5}$/;

type DetectedBarcode = { rawValue: string };
type BarcodeDetectorLike = { detect(source: HTMLVideoElement): Promise<DetectedBarcode[]> };
type BarcodeDetectorCtor = { new (options: { formats: string[] }): BarcodeDetectorLike; getSupportedFormats?(): Promise<string[]> };

const WANTED_FORMATS = ["qr_code", "code_128", "data_matrix"];
const SCAN_INTERVAL_MS = 250;

function barcodeDetector(): BarcodeDetectorCtor | undefined {
  return (globalThis as { BarcodeDetector?: BarcodeDetectorCtor }).BarcodeDetector;
}

export function LabelCapture({ onConfirm, suggestDay, spell, choices, whole, variant, readPhoto, onRead, kinds, sameDraw, focusFirst, saving = false, offer = null, existing = null,
  dayChoices, describe, initial, footer, readySlot = null, ready, conditions: askConditions = false }: Props) {
  // Step 4 as tags (the project owner, 2026-12-10): the conditions added one at a time, and the one still being typed,
  // which counts too, so nothing typed is lost. The same reading as before decides (lib/tube-conditions.ts).
  const [conditionTags, setConditionTags] = useState<string[]>([]);
  const [conditionText, setConditionText] = useState("");
  const conditionInput = useRef<HTMLInputElement>(null);
  const conditionError = useRef<HTMLParagraphElement>(null);
  const conditionReading = askConditions ? readConditions(conditionsText([...conditionTags, ...conditionPieces(conditionText)])) : null;
  const addConditions = () => {
    if (!conditionPieces(conditionText).length) return;
    // A condition that cannot be added shows its reason in view; on a phone above the sticky Confirm bar (2026-12-10).
    if (!conditionReading?.ok) { conditionError.current?.scrollIntoView?.({ block: "nearest" }); return; }
    setConditionTags(conditionReading.conditions);
    setConditionText("");
  };
  const removeCondition = (index: number) => {
    setConditionTags(tags => tags.filter((_, at) => at !== index));
    conditionInput.current?.focus();
  };
  const onConditionKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter" || event.key === ",") { event.preventDefault(); addConditions(); }
    else if (event.key === "Backspace" && !conditionText && conditionTags.length) { event.preventDefault(); setConditionTags(tags => tags.slice(0, -1)); }
  };
  // What a text reads as for this client: a stored code that is the whole label first (P31D5 is not P-31 on day 5), else
  // the label reader with the kind chosen; and a label named by its stored spelling.
  // ASTR29 (0070): a stored code that is the label up to leading zeros (P31D5 for P31D05) while the label also reads as
  // a person and a day (P-31 on day 5): both are offered, neither is guessed.
  const lookUp = (value: string, as: PatientKind | null): LabelReading => {
    const stored = looksLikeRecordNumber(value) ? null : whole?.(value) ?? null;
    if (stored) return { label: { patient: stored, raw: value }, nearMisses: [] };
    const reading = readSampleLabel(value, { kind: as });
    const twin = reading.label?.day !== undefined && !looksLikeRecordNumber(value) ? variant?.(value) ?? null : null;
    if (!twin || !reading.label) return reading;
    // ASTR34 (0071): the stored code shown is checked, not only the label typed: a twin whose code looks like a record
    // number is never printed, and nothing is offered (the lab decides which patient it is).
    if (looksLikeRecordNumber(twin)) return { label: null, nearMisses: [{ message: LABEL_TWIN_HIDDEN }] };
    const split = spelled(reading.label) as SampleLabel;
    return { label: null, nearMisses: [
      { message: `This label may be the stored patient ${twin} (the same code up to leading zeros).`, suggestion: { patient: twin, raw: value } },
      // ASTR29 (0071): chosen knowing the twin: not checked again inside the write.
      { message: `Or ${formatSampleLabel(split)}, as read.`, suggestion: { ...reading.label, checked: true } },
    ] };
  };
  const spelled = (read: SampleLabel | null) => read && spell ? { ...read, patient: spell(read.patient) } : read;
  // Receive a tube for one patient (the patient page's button): that patient's code is read as if typed, on the first
  // screen, so the review opens with it.
  const [start] = useState(() => initial ? spelled(lookUp(initial, patientKind(initial)).label) : null);
  const [text, setText] = useState("");
  // The kind: the one chosen with the switch, else the patient read first (Receive a tube for one patient), else the
  // caller's (the remembered choice for this client, or the kind of its last reception), which can arrive after mount.
  const [chosenKind, setChosenKind] = useState<PatientKind | null>(null);
  const kind = chosenKind ?? (initial ? patientKind(initial) : kinds?.initial ?? null);
  const kindGroup = useRef<HTMLFieldSetElement>(null);
  const textInput = useRef<HTMLInputElement>(null);
  const suggested = kind && kinds ? kinds.suggest(kind) : null;
  const [review, setReviewState] = useState<SampleLabel | null>(start);
  // The stored person picked when the label names two (choices).
  const [picked, setPicked] = useState<string | null>(null);
  // The label under review is the caller's suggested code (create-only when confirmed).
  const [fromSuggestion, setFromSuggestion] = useState(false);
  // The current photo or barcode read: an answer of an older one is dropped.
  const attempt = useRef(0);
  // The day: a day button (chip) or the "Other" field (otherText); one clears the other.
  const [chip, setChip] = useState<number | null>(start?.day ?? null);
  const [otherText, setOtherText] = useState("");
  const dayText = chip !== null ? String(chip) : otherText;
  const [pending, setPending] = useState(false);
  const [dayError, setDayError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [nearMisses, setNearMisses] = useState<LabelNearMiss[]>([]);
  const [formats, setFormats] = useState<string[]>([]);
  const [scanning, setScanning] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const cancelled = useRef(false);
  const photoInput = useRef<HTMLInputElement>(null);
  // The photo the label on screen was read from (an object URL), to compare before Confirm.
  const [preview, setPreviewState] = useState<string | null>(null);
  const previewUrl = useRef<string | null>(null);
  function setPreview(photo: File | null) {
    if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
    previewUrl.current = photo && typeof URL.createObjectURL === "function" ? URL.createObjectURL(photo) : null;
    setPreviewState(previewUrl.current);
  }

  // A label to confirm: the day field starts at the label's day, else empty (the suggestion is a button, never pre-filled).
  function setReview(read: SampleLabel | null, suggested = false) {
    const label = spelled(read);
    setPreview(null);
    setReviewState(label);
    setPicked(null);
    setFromSuggestion(suggested && label !== null);
    setPending(false);
    setDayError(null);
    if (!label) return;
    onRead?.();
    setChip(label.day === undefined ? null : label.day);
    setOtherText("");
  }
  // The person under review: the one picked among the stored ones the label names, else the name read.
  const among = review ? choices?.(review.patient) ?? [] : [];
  const person = review ? (among.length > 1 ? picked : review.patient) : null;
  const suggestion = review && person && review.day === undefined ? suggestDay?.(person) ?? null : null;

  // Feature check after mount (no window on the server): the Scan button only appears when it can work.
  useEffect(() => {
    const Detector = barcodeDetector();
    if (!Detector || !navigator.mediaDevices?.getUserMedia) return;
    let live = true;
    Promise.resolve(Detector.getSupportedFormats?.() ?? WANTED_FORMATS)
      .then(supported => { if (live) setFormats(WANTED_FORMATS.filter(format => supported.includes(format))); })
      .catch(() => {});
    return () => { live = false; };
  }, []);
  // The first field of the label area: the kind chosen (or the first one), else the label text.
  useEffect(() => {
    if (!focusFirst) return;
    const radio = kindGroup.current?.querySelector<HTMLInputElement>("input:checked") ?? kindGroup.current?.querySelector<HTMLInputElement>("input");
    (radio ?? textInput.current)?.focus();
  }, [focusFirst]);
  // Leaving the page mid-scan still turns the camera off.
  useEffect(() => () => { cancelled.current = true; stream.current?.getTracks().forEach(track => track.stop()); if (previewUrl.current) URL.revokeObjectURL(previewUrl.current); }, []);

  // A new attempt: whatever an earlier photo or barcode read answers from now on is dropped.
  function supersede() {
    attempt.current++;
    setReading(false);
  }

  function stopCamera() {
    cancelled.current = true;
    stream.current?.getTracks().forEach(track => track.stop());
    stream.current = null;
    if (video.current) video.current.srcObject = null;
  }

  // Every label read is the next tube, also one that is only suggested ("SYN-002 extra"): the caller drops what it shows
  // of the previous tube (review round 2, A3).
  // typed: the text is the person's own. What a photo or a barcode gave is not put in the field when it looks like a
  // medical record number (the notice says so without repeating it). Answers whether a label was read.
  // The kind chosen reads a bare number (31 is P-31 or Donor-31); a prefix says the kind itself (lib/sample-label.ts).
  // A stored code that is the whole label is that person (P31D5 is not P-31 on day 5): looked up first.
  function read(value: string, typed = false, suggested = false) {
    const reading = lookUp(value, kind);
    setReview(reading.label, suggested);
    setNearMisses(reading.nearMisses);
    if (!reading.label) { setText(typed || !looksLikeRecordNumber(value) ? value : ""); onRead?.(); }
    return reading.label !== null;
  }

  async function scan() {
    const Detector = barcodeDetector();
    if (!Detector || !video.current) return;
    setCameraError(null);
    setScanning(true);
    cancelled.current = false;
    const mine = ++attempt.current;
    try {
      stream.current = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
      video.current.srcObject = stream.current;
      await video.current.play();
      const detector = new Detector({ formats });
      while (!cancelled.current) {
        const [code] = await detector.detect(video.current);
        if (code?.rawValue) { stopCamera(); if (mine === attempt.current) read(code.rawValue); break; }
        await new Promise(resolve => setTimeout(resolve, SCAN_INTERVAL_MS));
      }
    } catch {
      if (mine === attempt.current) setCameraError("The camera could not read a label here. Type or paste the label text instead.");
    } finally {
      stopCamera();
      setScanning(false);
    }
  }

  // The photo goes to the caller (the server's vision model) and is dropped here at once; its text is read as typed.
  async function photo(file: File | undefined) {
    if (photoInput.current) photoInput.current.value = "";
    if (!file || !readPhoto) return;
    setCameraError(null);
    setReading(true);
    const mine = ++attempt.current;
    try {
      const result = await readPhoto(file);
      if (mine !== attempt.current) return;
      if ("error" in result) setCameraError(result.error);
      else if (read(result.text)) setPreview(file);
    } catch {
      if (mine === attempt.current) setCameraError("The photo could not be read here. Type or paste the label text instead.");
    } finally {
      if (mine === attempt.current) setReading(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    supersede();
    read(text, true);
  }

  // The review stays on screen while the caller saves it (saving), so an error keeps it intact; the caller ends the step.
  // instead (ASTR30): the stored code a refusal named, confirmed with what the form shows now (the day, Day pending, the
  // conditions); never create-only, no person picked. The review then shows that code.
  function confirm(label: SampleLabel, instead?: string) {
    const who = instead ?? person;
    if (saving || !who) return;
    const day = pending || patientKind(who) === "donor" ? null : dayText.trim();
    if (day !== null && !DAY_TEXT.test(day)) { setDayError("Enter the study day (a whole number) or choose Day pending."); return; }
    if (conditionReading && !conditionReading.ok) return;
    const confirmedLabel: ConfirmedLabel = { ...label, patient: who, day: day === null ? null : Number(day), ...(kind ? { kind } : {}),
      ...(!instead && among.length > 1 && picked ? { chosen: picked } : {}), ...(!instead && fromSuggestion ? { suggested: true as const } : {}),
      ...(conditionReading?.ok ? { conditions: conditionReading.conditions } : {}) };
    if (instead) { setReviewState({ ...label, patient: instead }); setPicked(null); setFromSuggestion(false); }
    onConfirm(confirmedLabel);
  }

  // The day as picked right now (null: Day pending; undefined: none yet), for the notice of a draw already received.
  const dayPicked = pending ? null : DAY_TEXT.test(dayText.trim()) ? Number(dayText.trim()) : undefined;
  const pickChip = (day: number) => { setChip(day); setOtherText(""); setDayError(null); };
  // P4 of the sweep (2026-12-05): Receive a tube without the mouse. After a label is read, focus goes to the day (the
  // one picked, else the suggested one, else the first); digits typed there pick a day button (1 then 4 within 0.8 s
  // is 14) or, without one, go to Other; Enter confirms once a day is picked. Scan, day, Enter: three actions a tube.
  const dayGroup = useRef<HTMLFieldSetElement>(null);
  const confirmButton = useRef<HTMLButtonElement>(null);
  const typedDay = useRef({ text: "", at: 0 });
  // A1-04 (auditoría 2026-12-04): "Type it" quita la revisión; el foco va al campo del código, que vuelve con el texto.
  const typeAgain = useRef(false);
  useEffect(() => {
    if (!review && typeAgain.current) { typeAgain.current = false; textInput.current?.focus(); }
  }, [review]);
  useEffect(() => {
    if (!review) return;
    const radios = [...(dayGroup.current?.querySelectorAll<HTMLInputElement>('input[type="radio"]') ?? [])];
    // Sin paso del día (un donante): el foco va a Confirm.
    (radios.find(radio => radio.checked) ?? radios.find(radio => radio.dataset.suggested) ?? radios[0] ?? confirmButton.current)?.focus();
  }, [review]);

  // The photo goes through the same input in both states ("Photo (optional)", then "Retake").
  const photoField = readPhoto ? <input ref={photoInput} type="file" accept="image/*" capture="environment" hidden aria-label="Label photo" onChange={event => photo(event.target.files?.[0])} /> : null;
  // Step 1: Patient or Donor, a two-way switch. Changing it on the review reads the label again with the new kind.
  const kindStep = kinds ? <Step n={1} done={kind !== null} title="Who is the tube from?" hint="A donor's movies also go to the Atlas, as a healthy donor.">
    <fieldset ref={kindGroup} className={styles.segmented} role="radiogroup" aria-label="Patient or donor">
      {(["patient", "donor"] as const).map(item => <label key={item} className={styles.segment}>
        <input type="radio" name="label-capture-kind" checked={kind === item} disabled={saving} onChange={() => {
          supersede(); setChosenKind(item); kinds?.remember?.(item);
          if (review) { setText(review.raw); setReview(null); }
        }} /> <span>{kindLabel(item)}</span>
      </label>)}
    </fieldset>
  </Step> : null;
  const first = kinds ? 2 : 1;

  if (review) {
    const shown = person ?? review.patient;
    const readKind = patientKind(shown);
    const noDay = readKind === "donor";
    const dayChosen = noDay ? null : dayPicked;
    const again = person && dayChosen !== undefined ? sameDraw?.(person, dayChosen) ?? null : null;
    // The name is the standard one (or the stored spelling): the text as read is one quiet line, only when it differs.
    const asRead = review.raw.replace(/\s+/g, " ").trim();
    const days = [...new Set([...(person ? dayChoices?.(person, suggestion?.day ?? null) ?? [0, ...(suggestion?.day != null ? [suggestion.day] : [])] : []),
      ...(review.day !== undefined ? [review.day] : [])])].sort((a, b) => a - b);
    const dayLabel = noDay ? NO_DAY_DONOR : pending ? "Day pending" : dayPicked !== undefined ? `D${dayPicked}` : "Choose a day";
    const confirmText = saving ? "Saving..." : `Confirm${person ? ` ${person}` : ""}${noDay ? " · no day" : pending ? " · day pending" : dayPicked !== undefined ? ` · D${dayPicked}` : ""}`;
    const canConfirm = !saving && !!person && (noDay || pending || !!dayText.trim()) && (!conditionReading || conditionReading.ok);
    const onDayKey = (event: KeyboardEvent<HTMLFieldSetElement>) => {
      if (!/^\d$/.test(event.key) || (event.target as HTMLElement).matches('input:not([type="radio"])') || pending || saving) return;
      event.preventDefault();
      const now = clock();
      const text = now - typedDay.current.at < 800 ? (typedDay.current.text + event.key).slice(-5) : event.key;
      typedDay.current = { text, at: now };
      const day = Number(text);
      if (days.includes(day)) {
        pickChip(day);
        dayGroup.current?.querySelector<HTMLInputElement>(`input[value="${day}"]`)?.focus();
      } else { setOtherText(text); setChip(null); setDayError(null); }
    };
    const onReviewKey = (event: KeyboardEvent<HTMLDivElement>) => {
      if (event.key !== "Enter" || event.defaultPrevented) return;
      const target = event.target as HTMLElement;
      if (target.closest("button, a, textarea, select, summary, details")) return;
      event.preventDefault();
      if (canConfirm) confirm(review);
    };
    const confirmRow = <div className={`form-row ${styles.confirmRow}`}>
      <button ref={confirmButton} type="button" className="button" disabled={!canConfirm} onClick={() => confirm(review)}>{confirmText}</button>
      {offer && !saving && <button type="button" className="button secondary" onClick={() => { supersede(); read(offer, true, true); }}>Use suggested: {offer}</button>}
      {existing && !saving && <button type="button" className="button secondary" onClick={() => confirm(review, existing)}>Use {existing}</button>}
    </div>;
    // Desktop: "Ready to save" beside the form lists what Confirm records and holds Confirm (its label repeats it).
    const readyCard = <section className={`panel ${styles.ready}`} aria-labelledby="label-capture-ready">
      <h2 id="label-capture-ready">Ready to save</h2>
      <ul className={styles.readyList}>
        <li><span>Tube</span><b className={`mono ${styles.wrap}`}>{person ?? "Choose the person"}</b></li>
        <li><span>Day</span><b>{dayLabel}</b></li>
        {conditionReading && <li><span>Conditions</span><b className={styles.wrap}>{conditionReading.ok ? conditionsText(conditionReading.conditions) : "Type the conditions"}</b></li>}
        {ready &&<li><span>Request</span><b className={styles.wrap}>{ready.request}</b></li>}
        {ready && <li><span>Received</span><b>{ready.received}</b></li>}
      </ul>
      {ready && <button type="button" className="link-button" onClick={ready.onChange}>Change the request</button>}
      {confirmRow}
    </section>;
    return <div className={styles.steps} aria-live="polite" onKeyDown={onReviewKey}>
      {kindStep}
      <Step n={first} done title="Label" hint={preview ? "Read from your photo. Check it against the tube." : "Check it against the tube."}>
        <div className={styles.labelCard} data-photo={preview ? "true" : undefined}>
          {preview && <figure className={styles.labelThumb}>
            {/* A blob: URL of the photo just taken: next/image cannot load it. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={preview} alt="The photo of the label" onError={() => setPreview(null)} />
            <figcaption className="sr-only">Check the ID against the photo before you confirm.</figcaption>
          </figure>}
          <div className={styles.labelRead}>
            <p className="sr-only">Read from the label</p>
            {(() => {
              // The code large; its kind ("Patient ", "Donor ") is said to screen readers and written in the line under it.
              const named = formatSampleLabel({ ...review, patient: shown }).replace(/^Patient /, `${kindLabel(readKind)} `);
              const prefix = `${kindLabel(readKind)} `;
              return <p className={styles.labelCode}>
                <strong className={`sr-only ${styles.wrap} ${styles.standardName}`}>{named}</strong>
                <strong className={`${styles.wrap} ${styles.standardName}`} aria-hidden="true">{named.startsWith(prefix) ? named.slice(prefix.length) : named}</strong>
              </p>;
            })()}
            {person && describe && <p className={styles.labelNote}>{describe(person)}</p>}
            {kind && kind !== readKind && <p className="field-hint">Read as a {readKind}</p>}
            {asRead !== shown && <small className="field-hint">Label text: <span className={`mono ${styles.wrap}`}>{review.raw}</span></small>}
            <div className={styles.labelActions}>
              {readPhoto && <button type="button" className="link-button" disabled={saving || reading} onClick={() => photoInput.current?.click()}>{reading ? "Reading photo…" : "Retake"}</button>}
              <button type="button" className="link-button" disabled={saving} onClick={() => { supersede(); setText(review.raw); typeAgain.current = true; setReview(null); }}>Type it</button>
            </div>
          </div>
        </div>
        {photoField}
        {among.length > 1 && <fieldset className="field" role="radiogroup" aria-label="Which person is this tube?" aria-describedby="label-capture-person-hint">
          <legend className="field-label">Which person is this tube?</legend>
          <small className="field-hint" id="label-capture-person-hint">{among.join(" and ")} are both {review.patient} for this client.</small>
          {among.map(code => <label key={code} style={{ display: "inline-flex", gap: 8, alignItems: "center", marginRight: 18, minHeight: 44 }}>
            <input type="radio" name="label-capture-person" style={{ width: "auto" }} checked={picked === code} disabled={saving} onChange={() => setPicked(code)} /> <span className="mono">{code}</span>
          </label>)}
        </fieldset>}
      </Step>
      {noDay ? <Step n={first + 1} done title={NO_DAY_DONOR}>
        {again && <p className="notice warning" role="status">{again}</p>}
      </Step> : <Step n={first + 1} done={dayPicked !== undefined} title="Day of the draw"
        hint={<span id="label-capture-day-hint">{review.day !== undefined ? "Read from the label." : suggestion?.note ?? "Enter the day of this visit."}</span>}>
        <fieldset ref={dayGroup} className={styles.dayChips} role="radiogroup" aria-label="Day of the draw" aria-describedby="label-capture-day-hint" onKeyDown={onDayKey}>
          {days.map(day => <label key={day} className={styles.dayChip}>
            <input type="radio" name="label-capture-day-chip" value={day} data-suggested={suggestion?.day === day && review.day === undefined ? "true" : undefined}
              checked={!pending && chip === day} disabled={pending || saving} onChange={() => pickChip(day)} />
            <span>D{day}{suggestion?.day === day && review.day === undefined && <small> suggested</small>}</span>
          </label>)}
          <input className={styles.dayOther} type="number" inputMode="numeric" step={1} placeholder="Other" aria-label="Day of the visit"
            value={pending ? "" : otherText} disabled={pending || saving} aria-describedby="label-capture-day-hint"
            onChange={event => { setOtherText(event.target.value); setChip(null); setDayError(null); }} />
        </fieldset>
        <label className={styles.pendingChoice}><input type="checkbox" checked={pending} disabled={saving} onChange={event => { setPending(event.target.checked); setDayError(null); }} /> Day pending, the clinical workbook gives it later</label>
        {dayError && <p className="field-error" role="alert">{dayError}</p>}
        {again && <p className="notice warning" role="status">{again}</p>}
      </Step>}
      {conditionReading && <Step n={first + 2} done={conditionReading.ok} title={<label htmlFor="label-capture-conditions">Conditions</label>}
        hint={<span id="label-capture-conditions-hint">The assay&apos;s conditions, printed on the label. Add them one at a time with Enter or Add. A combined condition is one: LTB4+RvD4. Letters, digits and + only.</span>}>
        <div className={styles.conditionRow}>
          <div className={styles.conditionField}>
            <ul className={styles.conditionTags} aria-label="Conditions added">
              {conditionTags.map((condition, index) => <li key={`${index}-${condition}`} className={styles.conditionTag}>
                <span className="mono">{condition}</span>
                <button type="button" aria-label={`Remove ${condition}`} disabled={saving} onClick={() => removeCondition(index)}><span aria-hidden="true">×</span></button>
              </li>)}
            </ul>
            <input id="label-capture-conditions" ref={conditionInput} className="mono" autoComplete="off" value={conditionText} disabled={saving}
              placeholder={conditionTags.length ? "Add another" : "e.g. Vehicle"} enterKeyHint="enter"
              aria-describedby="label-capture-conditions-hint" aria-invalid={!conditionReading.ok && !!conditionText.trim()}
              onChange={event => setConditionText(event.target.value)} onKeyDown={onConditionKey} />
          </div>
          <button type="button" className="button secondary" aria-label="Add condition" disabled={saving || !conditionText.trim()} onClick={addConditions}>Add</button>
        </div>
        {!conditionReading.ok && conditionText.trim() && <p ref={conditionError} className={`field-error ${styles.conditionError}`} role="alert">{conditionReading.error}</p>}
      </Step>}
      {footer}
      {readySlot ? createPortal(readyCard, readySlot) : confirmRow}
    </div>;
  }

  return <form className={styles.steps} onSubmit={submit}>
    {kindStep}
    <Step n={first} done={false} title={<label htmlFor="label-capture-text">Label</label>} hint={`Type or paste the ${kind === "donor" ? "donor" : "patient"} ID on the tube, or scan its barcode.`}>
      {/* One grid of two equal columns (the project owner, 2026-12-05: "no se ve un buen padding"): the field and its
          suggestion, Use this ID and Scan barcode, Photo and its note; 12 px apart and 48 px tall; one column on a phone. */}
      <div className={styles.entryGrid} data-suggested={suggested && !text.trim() ? "true" : undefined}>
      <input id="label-capture-text" ref={textInput} className={`mono ${styles.entryInput}`} autoComplete="off" value={text} onChange={event => { supersede(); setText(event.target.value); }}
        placeholder={suggested ? `e.g. ${suggested}` : PATTERN[kind ?? "patient"]} aria-label="Label text" />
      {/* Typed text always wins: the suggestion is offered only while the field is empty, and goes to the same confirm step. */}
      {suggested && !text.trim() && <button type="button" className={`button secondary ${styles.suggestButton}`} onClick={() => { supersede(); read(suggested, true, true); }}>Use suggested: {suggested}</button>}
      {nearMisses.length > 0 && <ul className="notice" aria-live="polite">
        {nearMisses.map(miss => <li key={miss.message}>{miss.message}
          {miss.suggestion && <button type="button" className="button secondary" onClick={() => { supersede(); setReview(miss.suggestion!); setNearMisses([]); }}>Use {formatSampleLabel(miss.suggestion)}</button>}
        </li>)}
      </ul>}
      {cameraError && <p className="field-error" role="alert">{cameraError}</p>}
      <video ref={video} hidden={!scanning} muted playsInline aria-label="Camera preview" style={{ maxWidth: "100%" }} />
      <div className={styles.captureRow}>
        <button className="button">Use this ID</button>
        {formats.length > 0 && (scanning
          ? <button type="button" className="button secondary" onClick={() => { supersede(); stopCamera(); }}>Stop camera</button>
          : <button type="button" className="button secondary" onClick={scan}>Scan barcode</button>)}
        {readPhoto && <button type="button" className={`button secondary ${styles.photoButton}`} disabled={reading} onClick={() => photoInput.current?.click()}>{reading ? "Reading photo…" : "Photo (optional)"}</button>}
      </div>
      {readPhoto && <small className={`field-hint ${styles.photoHint}`}>Photo: one tube, with the label text level (not sideways or upside down).</small>}
      </div>
      {photoField}
    </Step>
    {kind === "donor" ? <Step n={first + 1} done={false} title={NO_DAY_DONOR} quiet />
      : <Step n={first + 1} done={false} title="Day of the draw" hint="Chosen once the label is read." quiet />}
    {askConditions && <Step n={first + 2} done={false} title="Conditions" hint="Typed once the label is read." quiet />}
    {footer}
  </form>;
}

// One numbered step of Receive a tube (the prototype's steps): its number (green once answered), its question and help.
function Step({ n, done, title, hint, quiet = false, children }: { n: number; done: boolean; title: ReactNode; hint?: ReactNode; quiet?: boolean; children?: ReactNode }) {
  return <div className={styles.step} data-quiet={quiet ? "true" : undefined}>
    <span className={styles.stepNum} data-done={done ? "true" : undefined} aria-hidden="true">{n}</span>
    <div className={styles.stepBody}>
      <h3 className={styles.stepTitle}>{title}</h3>
      {hint && <p className={styles.stepHint}>{hint}</p>}
      {children}
    </div>
  </div>;
}
