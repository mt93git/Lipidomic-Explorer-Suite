"use client";

import { useState } from "react";
import { LabelCapture, type ConfirmedLabel } from "@/components/label-capture";
import { suggestDay, usualGap, type IntakeOrder, type IntakePatient } from "@/lib/study-intake";

export type ReceiveResult = { ok: true; message: string } | { ok: false; error: string };
type Props = {
  study: string;
  orders: IntakeOrder[];
  patients: IntakePatient[];
  receive: (input: { study: string; order: string | null; patient: string; day: number | null }) => Promise<ReceiveResult>;
  // Only when the server has a vision model configured (a local one or the OpenAI API); see lib/label-vision.ts.
  readPhoto?: (form: FormData) => Promise<{ text: string } | { error: string }>;
};

// "Receive a tube" on a study: read the tube's patient ID (scan, type, or photo read by a vision model), pick the day at
// the confirm step (suggested from the patient's last visit and the study's usual gap) or Day pending, choose the
// order it arrived with, and Confirm creates the patient if new and the visit. Each confirmed tube updates the
// suggestions for the next one.
export function ReceiveTube({ study, orders, patients: initial, receive, readPhoto }: Props) {
  const [patients, setPatients] = useState(initial);
  const [order, setOrder] = useState(orders[0]?.code ?? "");
  const [result, setResult] = useState<ReceiveResult | null>(null);
  const [busy, setBusy] = useState(false);
  const gap = usualGap(patients);

  async function confirm(label: ConfirmedLabel) {
    setBusy(true);
    setResult(null);
    try {
      const outcome = await receive({ study, order: order || null, patient: label.patient, day: label.day });
      setResult(outcome);
      if (outcome.ok) setPatients(current => {
        const known = current.find(item => item.code.toLowerCase() === label.patient.toLowerCase());
        const next = known ?? { code: label.patient, days: [], pending: 0 };
        const updated = label.day === null ? { ...next, pending: next.pending + 1 } : { ...next, days: next.days.includes(label.day) ? next.days : [...next.days, label.day] };
        return [...current.filter(item => item !== known), updated];
      });
    } catch {
      setResult({ ok: false, error: "The tube could not be recorded. Try again." });
    } finally {
      setBusy(false);
    }
  }

  return <div className="record-form">
    {orders.length > 0 && <div className="field">
      <label className="field-label" htmlFor="receive-tube-order">Arrived with order</label>
      <select id="receive-tube-order" value={order} onChange={event => setOrder(event.target.value)}>
        {orders.map(item => <option key={item.code} value={item.code}>{item.code}{item.title ? ` · ${item.title}` : ""}</option>)}
        <option value="">No order yet</option>
      </select>
      <small className="field-hint">Its received date lets the clinical workbook give a pending visit its day.</small>
    </div>}
    <LabelCapture
      onConfirm={label => { void confirm(label); }}
      suggestDay={patient => suggestDay(patient, patients, gap)}
      spell={patient => patients.find(item => item.code.toLowerCase() === patient.toLowerCase())?.code ?? patient}
      readPhoto={readPhoto ? async photo => { const form = new FormData(); form.set("image", photo); return readPhoto(form); } : undefined}
    />
    {busy && <p className="field-hint" role="status">Recording the tube…</p>}
    {result && (result.ok
      ? <p className="notice success" role="status">Recorded: {result.message}</p>
      : <p className="field-error" role="alert">{result.error}</p>)}
  </div>;
}
