"use client";

import { type FormEvent, useEffect, useRef, useState } from "react";
import { formatSampleLabel, readSampleLabel, type LabelNearMiss, type SampleLabel } from "@/lib/sample-label";

// Reads a tube label by camera (the browser's BarcodeDetector, when it has one) or by typing/pasting, then always shows
// what was read with Confirm / Edit before the caller gets it.
// Privacy: the camera frame is read in the browser only. The detector looks at the live <video>; no frame is drawn,
// stored or uploaded, the camera is stopped as soon as a code is read, and this component makes no network call
// (tests/label-capture.test.tsx checks the source for upload APIs).

type DetectedBarcode = { rawValue: string };
type BarcodeDetectorLike = { detect(source: HTMLVideoElement): Promise<DetectedBarcode[]> };
type BarcodeDetectorCtor = { new (options: { formats: string[] }): BarcodeDetectorLike; getSupportedFormats?(): Promise<string[]> };

const WANTED_FORMATS = ["qr_code", "code_128", "data_matrix"];
const SCAN_INTERVAL_MS = 250;

function barcodeDetector(): BarcodeDetectorCtor | undefined {
  return (globalThis as { BarcodeDetector?: BarcodeDetectorCtor }).BarcodeDetector;
}

export function LabelCapture({ onConfirm }: { onConfirm: (label: SampleLabel) => void }) {
  const [text, setText] = useState("");
  const [review, setReview] = useState<SampleLabel | null>(null);
  const [nearMisses, setNearMisses] = useState<LabelNearMiss[]>([]);
  const [formats, setFormats] = useState<string[]>([]);
  const [scanning, setScanning] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState<string | null>(null);
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const cancelled = useRef(false);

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

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    read(text);
  }

  if (review) return <div className="record-form" aria-live="polite">
    <p className="field-label">Read from the label</p>
    <p><strong>{formatSampleLabel(review)}</strong></p>
    <small className="field-hint">Label text: <span className="mono">{review.raw}</span></small>
    <div className="form-row">
      <button type="button" className="button" onClick={() => { onConfirm(review); setConfirmed(formatSampleLabel(review)); setReview(null); setText(""); setNearMisses([]); }}>Confirm</button>
      <button type="button" className="button secondary" onClick={() => { setText(review.raw); setReview(null); }}>Edit</button>
    </div>
  </div>;

  return <form className="record-form" onSubmit={submit}>
    {confirmed && <p className="notice success" role="status">{confirmed}</p>}
    <div className="field">
      <label className="field-label" htmlFor="label-capture-text">Label text</label>
      <input id="label-capture-text" className="mono" autoComplete="off" value={text} onChange={event => setText(event.target.value)} placeholder="e.g. Yale-003-D5" />
      <small className="field-hint">{formats.length ? "Scan the tube label or type it." : "Type or paste the tube label."}</small>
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
    </div>
  </form>;
}
