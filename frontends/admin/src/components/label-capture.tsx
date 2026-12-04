"use client";

import { type FormEvent, useEffect, useRef, useState } from "react";
import { looksLikeRecordNumber } from "@/lib/atlas-file-name";
import { formatSampleLabel, readSampleLabel, type LabelNearMiss, type SampleLabel } from "@/lib/sample-label";
import { kindLabel, patientKind, type PatientKind } from "@/lib/study-intake";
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
// Each photo or barcode read has an attempt number; typing, the suggestion, Change ID and Stop camera start a new one,
// so a late answer of an older read is dropped and never replaces the label under review (U2's review).

// What Confirm hands over: the label with the day picked (null = Day pending); suggested: it is the caller's suggested
// code ("Use suggested: X"), so the caller records it only if it is still new (create-only).
export type ConfirmedLabel = Omit<SampleLabel, "day"> & { day: number | null; suggested?: true };
export type DaySuggestion = { day: number | null; note: string };
type Props = {
  onConfirm: (label: ConfirmedLabel) => void;
  suggestDay?: (patient: string) => DaySuggestion;
  // The stored spelling of a patient already known (matched ignoring case); a new one keeps what was typed.
  spell?: (patient: string) => string;
  readPhoto?: (photo: File) => Promise<{ text: string } | { error: string }>;
  // onRead: the next label was read (the caller drops what it shows of the previous tube).
  onRead?: () => void;
  // U2: "Patient" or "Donor" before the label (initial: the kind of the client's last reception, or none), and the next
  // code of that kind one click away (suggest; null without history). A code against the chosen kind is not refused:
  // the confirm step says so.
  kinds?: { initial: PatientKind | null; suggest: (kind: PatientKind) => string | null };
  // U2: the confirm step's notice when the label and day picked are a draw already received (null when new).
  sameDraw?: (patient: string, day: number | null) => string | null;
  // Focus the first field once shown (after "Receive another tube").
  focusFirst?: boolean;
  // The caller is saving the label confirmed: the review stays on screen with "Saving...", and nothing can be confirmed,
  // changed or read until the answer (then the caller ends the step, or the review is intact with its error).
  saving?: boolean;
  // A code offered by the caller in place of the one under review (its suggested code was used meanwhile).
  offer?: string | null;
};
const PATTERN: Record<PatientKind, string> = { patient: "e.g. Yale-012", donor: "e.g. Donor-01" };
const DAY_TEXT = /^-?\d{1,5}$/;

type DetectedBarcode = { rawValue: string };
type BarcodeDetectorLike = { detect(source: HTMLVideoElement): Promise<DetectedBarcode[]> };
type BarcodeDetectorCtor = { new (options: { formats: string[] }): BarcodeDetectorLike; getSupportedFormats?(): Promise<string[]> };

const WANTED_FORMATS = ["qr_code", "code_128", "data_matrix"];
const SCAN_INTERVAL_MS = 250;

function barcodeDetector(): BarcodeDetectorCtor | undefined {
  return (globalThis as { BarcodeDetector?: BarcodeDetectorCtor }).BarcodeDetector;
}

export function LabelCapture({ onConfirm, suggestDay, spell, readPhoto, onRead, kinds, sameDraw, focusFirst, saving = false, offer = null }: Props) {
  const [text, setText] = useState("");
  const [kind, setKind] = useState<PatientKind | null>(kinds?.initial ?? null);
  const kindGroup = useRef<HTMLFieldSetElement>(null);
  const textInput = useRef<HTMLInputElement>(null);
  const suggested = kind && kinds ? kinds.suggest(kind) : null;
  const [review, setReviewState] = useState<SampleLabel | null>(null);
  // The label under review is the caller's suggested code (create-only when confirmed).
  const [fromSuggestion, setFromSuggestion] = useState(false);
  // The current photo or barcode read: an answer of an older one is dropped.
  const attempt = useRef(0);
  const [dayText, setDayText] = useState("");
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
    const label = read && spell ? { ...read, patient: spell(read.patient) } : read;
    setPreview(null);
    setReviewState(label);
    setFromSuggestion(suggested && label !== null);
    setPending(false);
    setDayError(null);
    if (!label) return;
    onRead?.();
    setDayText(label.day === undefined ? "" : String(label.day));
  }
  const suggestion = review && review.day === undefined ? suggestDay?.(review.patient) ?? null : null;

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
  function read(value: string, typed = false, suggested = false) {
    const reading = readSampleLabel(value);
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
  function confirm(label: SampleLabel) {
    if (saving) return;
    const day = pending ? null : dayText.trim();
    if (day !== null && !DAY_TEXT.test(day)) { setDayError("Enter the study day (a whole number) or choose Day pending."); return; }
    const confirmedLabel: ConfirmedLabel = { ...label, day: day === null ? null : Number(day), ...(fromSuggestion ? { suggested: true as const } : {}) };
    onConfirm(confirmedLabel);
  }

  // The day as picked right now (null: Day pending; undefined: none yet), for the notice of a draw already received.
  const dayPicked = pending ? null : DAY_TEXT.test(dayText.trim()) ? Number(dayText.trim()) : undefined;
  if (review) {
    const readKind = patientKind(review.patient);
    const again = dayPicked !== undefined ? sameDraw?.(review.patient, dayPicked) ?? null : null;
    return <div className="record-form" aria-live="polite">
      <p className="field-label">Read from the label</p>
      <p><strong className={styles.wrap}>{formatSampleLabel(review).replace(/^Patient /, `${kindLabel(readKind)} `)}</strong></p>
      {kind && kind !== readKind && <p className="field-hint">You chose {kindLabel(kind)}, but this code reads as a {readKind}.</p>}
      <small className="field-hint">Label text: <span className={`mono ${styles.wrap}`}>{review.raw}</span></small>
      {preview && <figure style={{ margin: 0 }}>
        {/* A blob: URL of the photo just taken: next/image cannot load it. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={preview} alt="The photo of the label" style={{ display: "block", maxWidth: "100%", maxHeight: 300, borderRadius: 6 }} onError={() => setPreview(null)} />
        <figcaption className="field-hint">Check the ID against the photo before you confirm.</figcaption>
      </figure>}
      <div className="field">
        <label className="field-label" htmlFor="label-capture-day">Day of the visit</label>
        <input id="label-capture-day" type="number" inputMode="numeric" step={1} value={pending ? "" : dayText} disabled={pending || saving}
          onChange={event => { setDayText(event.target.value); setDayError(null); }} aria-describedby="label-capture-day-hint" />
        {suggestion?.day != null && !pending && <div className="form-row">
          <button type="button" className="button secondary" disabled={saving} onClick={() => { setDayText(String(suggestion.day)); setDayError(null); }}>Use suggested: {suggestion.day}</button>
          <small className="field-hint">{suggestion.note}</small>
        </div>}
        <small className="field-hint" id="label-capture-day-hint">{review.day !== undefined ? "Read from the label." : suggestion?.day == null ? suggestion?.note ?? "Enter the day of this visit." : "Enter the day of this visit."}</small>
        <label style={{ display: "flex", gap: 8, alignItems: "center" }}><input type="checkbox" style={{ width: "auto" }} checked={pending} disabled={saving} onChange={event => { setPending(event.target.checked); setDayError(null); }} /> Day pending (the clinical workbook gives it later)</label>
        {dayError && <p className="field-error" role="alert">{dayError}</p>}
      </div>
      {again && <p className="notice warning" role="status">{again}</p>}
      <div className="form-row">
        <button type="button" className="button" disabled={saving || (!pending && !dayText.trim())} onClick={() => confirm(review)}>{saving ? "Saving..." : "Confirm"}</button>
        <button type="button" className="button secondary" disabled={saving} onClick={() => { supersede(); setText(review.raw); setReview(null); }}>Change ID</button>
        {offer && !saving && <button type="button" className="button secondary" onClick={() => { supersede(); read(offer, true, true); }}>Use suggested: {offer}</button>}
      </div>
    </div>;
  }

  return <form className="record-form" onSubmit={submit}>
    {kinds && <fieldset ref={kindGroup} className="field" role="radiogroup" aria-label="Patient or donor">
      <legend className="field-label">Patient or donor</legend>
      {(["patient", "donor"] as const).map(item => <label key={item} style={{ display: "inline-flex", gap: 8, alignItems: "center", marginRight: 18, minHeight: 44 }}>
        <input type="radio" name="label-capture-kind" style={{ width: "auto" }} checked={kind === item} onChange={() => setKind(item)} /> {kindLabel(item)}
      </label>)}
    </fieldset>}
    <div className="field">
      <label className="field-label" htmlFor="label-capture-text">Label text</label>
      <input id="label-capture-text" ref={textInput} className="mono" autoComplete="off" value={text} onChange={event => { supersede(); setText(event.target.value); }}
        placeholder={suggested ? `e.g. ${suggested}` : PATTERN[kind ?? "patient"]} />
      <small className="field-hint">Type or paste the patient ID on the tube, or scan its barcode.</small>
      {/* Typed text always wins: the suggestion is offered only while the field is empty, and goes to the same confirm step. */}
      {suggested && !text.trim() && <button type="button" className="button secondary" style={{ marginTop: 8 }} onClick={() => { supersede(); read(suggested, true, true); }}>Use suggested: {suggested}</button>}
    </div>
    {nearMisses.length > 0 && <ul className="notice" aria-live="polite">
      {nearMisses.map(miss => <li key={miss.message}>{miss.message}
        {miss.suggestion && <button type="button" className="button secondary" onClick={() => { supersede(); setReview(miss.suggestion!); setNearMisses([]); }}>Use {formatSampleLabel(miss.suggestion)}</button>}
      </li>)}
    </ul>}
    {cameraError && <p className="field-error" role="alert">{cameraError}</p>}
    <video ref={video} hidden={!scanning} muted playsInline aria-label="Camera preview" style={{ maxWidth: "100%" }} />
    <div className="form-row">
      <button className="button">Use this ID</button>
      {formats.length > 0 && (scanning
        ? <button type="button" className="button secondary" onClick={() => { supersede(); stopCamera(); }}>Stop camera</button>
        : <button type="button" className="button secondary" onClick={scan}>Scan barcode</button>)}
      {readPhoto && <>
        <button type="button" className="button secondary" disabled={reading} onClick={() => photoInput.current?.click()}>{reading ? "Reading photo…" : "Photo (optional)"}</button>
        <input ref={photoInput} type="file" accept="image/*" capture="environment" hidden aria-label="Label photo" onChange={event => photo(event.target.files?.[0])} />
      </>}
    </div>
    {readPhoto && <small className="field-hint">Photo: one tube, with the label text level (not sideways or upside down).</small>}
  </form>;
}
