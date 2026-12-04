"use client";

import { type FormEvent, useEffect, useRef, useState } from "react";
import { looksLikeRecordNumber } from "@/lib/atlas-file-name";
import { formatSampleLabel, readSampleLabel, type LabelNearMiss, type SampleLabel } from "@/lib/sample-label";

// Reads a tube label by camera (the browser's BarcodeDetector, when it has one) or by typing/pasting, then always shows
// what was read with Confirm / Change ID before the caller gets it. The confirm step has a day picker: the label's day,
// else empty with the caller's suggestion one click away ("Use suggested: 21"), or "Day pending" (day null); Confirm
// waits for one of them. last: the caller's one line on the previous tube, shown above the label field.
// Privacy: the camera frame is read in the browser only. The detector looks at the live <video>; no frame is drawn,
// stored or uploaded, the camera is stopped as soon as a code is read, and this component makes no network call
// (tests/label-capture.test.tsx checks the source for upload APIs). "Take photo" appears only when the caller passes
// readPhoto (the server has a vision model, lib/label-vision.ts): the chosen photo is handed to it and whatever comes
// back goes through the same reader and confirm step. "Photo (optional)" is that button. The photo is then shown beside
// what was read, so a misread ID is seen before Confirm: it stays in this page's memory only (an object URL, dropped at
// Confirm, at Change ID and at the next label), is never stored and is not sent anywhere from here. Text that came from
// a photo or a barcode and looks like a medical record number is never put on screen.

// What Confirm hands over: the label with the day picked (null = Day pending).
export type ConfirmedLabel = Omit<SampleLabel, "day"> & { day: number | null };
export type DaySuggestion = { day: number | null; note: string };
type Props = {
  onConfirm: (label: ConfirmedLabel) => void;
  suggestDay?: (patient: string) => DaySuggestion;
  // The stored spelling of a patient already known (matched ignoring case); a new one keeps what was typed.
  spell?: (patient: string) => string;
  readPhoto?: (photo: File) => Promise<{ text: string } | { error: string }>;
  // The caller's line on the last tube recorded ("Last recorded: Yale-012 · day pending"), and onRead to clear it when
  // the next label is read.
  last?: string | null;
  onRead?: () => void;
};
const DAY_TEXT = /^-?\d{1,5}$/;

type DetectedBarcode = { rawValue: string };
type BarcodeDetectorLike = { detect(source: HTMLVideoElement): Promise<DetectedBarcode[]> };
type BarcodeDetectorCtor = { new (options: { formats: string[] }): BarcodeDetectorLike; getSupportedFormats?(): Promise<string[]> };

const WANTED_FORMATS = ["qr_code", "code_128", "data_matrix"];
const SCAN_INTERVAL_MS = 250;

function barcodeDetector(): BarcodeDetectorCtor | undefined {
  return (globalThis as { BarcodeDetector?: BarcodeDetectorCtor }).BarcodeDetector;
}

export function LabelCapture({ onConfirm, suggestDay, spell, readPhoto, last, onRead }: Props) {
  const [text, setText] = useState("");
  const [review, setReviewState] = useState<SampleLabel | null>(null);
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
  function setReview(read: SampleLabel | null) {
    const label = read && spell ? { ...read, patient: spell(read.patient) } : read;
    setPreview(null);
    setReviewState(label);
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
  // Leaving the page mid-scan still turns the camera off.
  useEffect(() => () => { cancelled.current = true; stream.current?.getTracks().forEach(track => track.stop()); if (previewUrl.current) URL.revokeObjectURL(previewUrl.current); }, []);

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
  function read(value: string, typed = false) {
    const reading = readSampleLabel(value);
    setReview(reading.label);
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
    try {
      stream.current = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
      video.current.srcObject = stream.current;
      await video.current.play();
      const detector = new Detector({ formats });
      while (!cancelled.current) {
        const [code] = await detector.detect(video.current);
        if (code?.rawValue) { stopCamera(); read(code.rawValue); break; }
        await new Promise(resolve => setTimeout(resolve, SCAN_INTERVAL_MS));
      }
    } catch {
      setCameraError("The camera could not read a label here. Type or paste the label text instead.");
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
    try {
      const result = await readPhoto(file);
      if ("error" in result) setCameraError(result.error);
      else if (read(result.text)) setPreview(file);
    } catch {
      setCameraError("The photo could not be read here. Type or paste the label text instead.");
    } finally {
      setReading(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    read(text, true);
  }

  function confirm(label: SampleLabel) {
    const day = pending ? null : dayText.trim();
    if (day !== null && !DAY_TEXT.test(day)) { setDayError("Enter the study day (a whole number) or choose Day pending."); return; }
    const confirmedLabel: ConfirmedLabel = { ...label, day: day === null ? null : Number(day) };
    onConfirm(confirmedLabel);
    setReview(null);
    setText("");
    setNearMisses([]);
  }

  if (review) return <div className="record-form" aria-live="polite">
    <p className="field-label">Read from the label</p>
    <p><strong>{formatSampleLabel(review)}</strong></p>
    <small className="field-hint">Label text: <span className="mono">{review.raw}</span></small>
    {preview && <figure style={{ margin: 0 }}>
      {/* A blob: URL of the photo just taken: next/image cannot load it. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={preview} alt="The photo of the label" style={{ display: "block", maxWidth: "100%", maxHeight: 300, borderRadius: 6 }} onError={() => setPreview(null)} />
      <figcaption className="field-hint">Check the ID against the photo before you confirm.</figcaption>
    </figure>}
    <div className="field">
      <label className="field-label" htmlFor="label-capture-day">Day of the visit</label>
      <input id="label-capture-day" type="number" inputMode="numeric" step={1} value={pending ? "" : dayText} disabled={pending}
        onChange={event => { setDayText(event.target.value); setDayError(null); }} aria-describedby="label-capture-day-hint" />
      {suggestion?.day != null && !pending && <div className="form-row">
        <button type="button" className="button secondary" onClick={() => { setDayText(String(suggestion.day)); setDayError(null); }}>Use suggested: {suggestion.day}</button>
        <small className="field-hint">{suggestion.note}</small>
      </div>}
      <small className="field-hint" id="label-capture-day-hint">{review.day !== undefined ? "Read from the label." : suggestion?.day == null ? suggestion?.note ?? "Enter the day of this visit." : "Enter the day of this visit."}</small>
      <label style={{ display: "flex", gap: 8, alignItems: "center" }}><input type="checkbox" style={{ width: "auto" }} checked={pending} onChange={event => { setPending(event.target.checked); setDayError(null); }} /> Day pending (the clinical workbook gives it later)</label>
      {dayError && <p className="field-error" role="alert">{dayError}</p>}
    </div>
    <div className="form-row">
      <button type="button" className="button" disabled={!pending && !dayText.trim()} onClick={() => confirm(review)}>Confirm</button>
      <button type="button" className="button secondary" onClick={() => { setText(review.raw); setReview(null); }}>Change ID</button>
    </div>
  </div>;

  return <form className="record-form" onSubmit={submit}>
    {last && <p className="notice success" role="status">{last}</p>}
    <div className="field">
      <label className="field-label" htmlFor="label-capture-text">Label text</label>
      <input id="label-capture-text" className="mono" autoComplete="off" value={text} onChange={event => setText(event.target.value)} placeholder="e.g. Yale-012" />
      <small className="field-hint">Type or paste the patient ID on the tube, or scan its barcode.</small>
    </div>
    {nearMisses.length > 0 && <ul className="notice" aria-live="polite">
      {nearMisses.map(miss => <li key={miss.message}>{miss.message}
        {miss.suggestion && <button type="button" className="button secondary" onClick={() => { setReview(miss.suggestion!); setNearMisses([]); }}>Use {formatSampleLabel(miss.suggestion)}</button>}
      </li>)}
    </ul>}
    {cameraError && <p className="field-error" role="alert">{cameraError}</p>}
    <video ref={video} hidden={!scanning} muted playsInline aria-label="Camera preview" style={{ maxWidth: "100%" }} />
    <div className="form-row">
      <button className="button">Use this ID</button>
      {formats.length > 0 && (scanning
        ? <button type="button" className="button secondary" onClick={stopCamera}>Stop camera</button>
        : <button type="button" className="button secondary" onClick={scan}>Scan barcode</button>)}
      {readPhoto && <>
        <button type="button" className="button secondary" disabled={reading} onClick={() => photoInput.current?.click()}>{reading ? "Reading photo…" : "Photo (optional)"}</button>
        <input ref={photoInput} type="file" accept="image/*" capture="environment" hidden aria-label="Label photo" onChange={event => photo(event.target.files?.[0])} />
      </>}
    </div>
    {readPhoto && <small className="field-hint">Photo: one tube, with the label text level (not sideways or upside down).</small>}
  </form>;
}
