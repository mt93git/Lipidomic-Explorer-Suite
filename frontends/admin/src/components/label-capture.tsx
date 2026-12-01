"use client";

import { type FormEvent, useEffect, useRef, useState } from "react";
import { formatSampleLabel, readSampleLabel, type LabelNearMiss, type SampleLabel } from "@/lib/sample-label";

// Reads a tube label by camera (the browser's BarcodeDetector, when it has one) or by typing/pasting, then always shows
// what was read with Confirm / Edit before the caller gets it. The confirm step has a day picker: the label's day, else
// the caller's suggestion (suggestDay: the patient's next day), else empty; or "Day pending" (day null).
// Privacy: the camera frame is read in the browser only. The detector looks at the live <video>; no frame is drawn,
// stored or uploaded, the camera is stopped as soon as a code is read, and this component makes no network call
// (tests/label-capture.test.tsx checks the source for upload APIs). "Take photo" appears only when the caller passes
// readPhoto (the server has a local vision model, LABEL_VISION_URL): the chosen photo is handed to it as is, never kept
// here, and whatever comes back goes through the same reader and confirm step.

// What Confirm hands over: the label with the day picked (null = Day pending).
export type ConfirmedLabel = Omit<SampleLabel, "day"> & { day: number | null };
export type DaySuggestion = { day: number | null; note: string };
type Props = {
  onConfirm: (label: ConfirmedLabel) => void;
  suggestDay?: (patient: string) => DaySuggestion;
  // The stored spelling of a patient already known (matched ignoring case); a new one keeps what was typed.
  spell?: (patient: string) => string;
  readPhoto?: (photo: File) => Promise<{ text: string } | { error: string }>;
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

export function LabelCapture({ onConfirm, suggestDay, spell, readPhoto }: Props) {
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
  const [confirmed, setConfirmed] = useState<string | null>(null);
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const cancelled = useRef(false);
  const photoInput = useRef<HTMLInputElement>(null);

  // A label to confirm: the day field starts at the label's day, else the suggestion for that patient, else empty.
  function setReview(read: SampleLabel | null) {
    const label = read && spell ? { ...read, patient: spell(read.patient) } : read;
    setReviewState(label);
    setPending(false);
    setDayError(null);
    if (!label) return;
    const day = label.day ?? suggestDay?.(label.patient).day ?? null;
    setDayText(day === null ? "" : String(day));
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
  useEffect(() => () => { cancelled.current = true; stream.current?.getTracks().forEach(track => track.stop()); }, []);

  function stopCamera() {
    cancelled.current = true;
    stream.current?.getTracks().forEach(track => track.stop());
    stream.current = null;
    if (video.current) video.current.srcObject = null;
  }

  function read(value: string) {
    const reading = readSampleLabel(value);
    setConfirmed(null);
    setReview(reading.label);
    setNearMisses(reading.nearMisses);
    if (!reading.label) setText(value);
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

  // The photo goes to the caller (a local model on the server) and is dropped here at once; its text is read as typed.
  async function photo(file: File | undefined) {
    if (photoInput.current) photoInput.current.value = "";
    if (!file || !readPhoto) return;
    setCameraError(null);
    setReading(true);
    try {
      const result = await readPhoto(file);
      if ("error" in result) setCameraError(result.error);
      else read(result.text);
    } catch {
      setCameraError("The photo could not be read here. Type or paste the label text instead.");
    } finally {
      setReading(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    read(text);
  }

  function confirm(label: SampleLabel) {
    const day = pending ? null : dayText.trim();
    if (day !== null && !DAY_TEXT.test(day)) { setDayError("Enter the study day (a whole number) or choose Day pending."); return; }
    const confirmedLabel: ConfirmedLabel = { ...label, day: day === null ? null : Number(day) };
    onConfirm(confirmedLabel);
    setConfirmed(`${formatSampleLabel(confirmedLabel)}${day === null ? " · Day pending" : ""}`);
    setReview(null);
    setText("");
    setNearMisses([]);
  }

  if (review) return <div className="record-form" aria-live="polite">
    <p className="field-label">Read from the label</p>
    <p><strong>{formatSampleLabel(review)}</strong></p>
    <small className="field-hint">Label text: <span className="mono">{review.raw}</span></small>
    <div className="field">
      <label className="field-label" htmlFor="label-capture-day">Study day</label>
      <input id="label-capture-day" type="number" inputMode="numeric" step={1} value={pending ? "" : dayText} disabled={pending}
        onChange={event => { setDayText(event.target.value); setDayError(null); }} aria-describedby="label-capture-day-hint" />
      <small className="field-hint" id="label-capture-day-hint">{review.day !== undefined ? "Read from the label." : suggestion?.note ?? "Enter the day of this draw."}</small>
      <label style={{ display: "flex", gap: 8, alignItems: "center" }}><input type="checkbox" style={{ width: "auto" }} checked={pending} onChange={event => { setPending(event.target.checked); setDayError(null); }} /> Day pending (the clinical workbook gives it later)</label>
      {dayError && <p className="field-error" role="alert">{dayError}</p>}
    </div>
    <div className="form-row">
      <button type="button" className="button" onClick={() => confirm(review)}>Confirm</button>
      <button type="button" className="button secondary" onClick={() => { setText(review.raw); setReview(null); }}>Edit</button>
    </div>
  </div>;

  return <form className="record-form" onSubmit={submit}>
    {confirmed && <p className="notice success" role="status">{confirmed}</p>}
    <div className="field">
      <label className="field-label" htmlFor="label-capture-text">Label text</label>
      <input id="label-capture-text" className="mono" autoComplete="off" value={text} onChange={event => setText(event.target.value)} placeholder="e.g. Yale-012" />
      <small className="field-hint">{formats.length ? "Scan the tube label or type the patient ID." : "Type or paste the patient ID on the tube."}</small>
    </div>
    {nearMisses.length > 0 && <ul className="notice" aria-live="polite">
      {nearMisses.map(miss => <li key={miss.message}>{miss.message}
        {miss.suggestion && <button type="button" className="button secondary" onClick={() => { setReview(miss.suggestion!); setNearMisses([]); }}>Use {formatSampleLabel(miss.suggestion)}</button>}
      </li>)}
    </ul>}
    {cameraError && <p className="field-error" role="alert">{cameraError}</p>}
    <video ref={video} hidden={!scanning} muted playsInline aria-label="Camera preview" style={{ maxWidth: "100%" }} />
    <div className="form-row">
      <button className="button">Read label</button>
      {formats.length > 0 && (scanning
        ? <button type="button" className="button secondary" onClick={stopCamera}>Stop camera</button>
        : <button type="button" className="button secondary" onClick={scan}>Scan label</button>)}
      {readPhoto && <>
        <button type="button" className="button secondary" disabled={reading} onClick={() => photoInput.current?.click()}>{reading ? "Reading photo…" : "Take photo"}</button>
        <input ref={photoInput} type="file" accept="image/*" capture="environment" hidden aria-label="Label photo" onChange={event => photo(event.target.files?.[0])} />
      </>}
    </div>
  </form>;
}
