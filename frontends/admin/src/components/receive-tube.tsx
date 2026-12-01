"use client";

import { useState } from "react";
import { LabelCapture, type ConfirmedLabel } from "@/components/label-capture";
import { plural } from "@/lib/samples";
import { suggestDay, usualGap, type IntakeOrder, type IntakePatient } from "@/lib/study-intake";

export type ReceiveResult = { ok: true; message: string } | { ok: false; error: string };
type Props = {
  study: string;
  title: string;
  orders: IntakeOrder[];
  patients: IntakePatient[];
  receive: (input: { study: string; order: string | null; patient: string; day: number | null }) => Promise<ReceiveResult>;
  // Only when the server has a vision model configured (a local one or the OpenAI API); see lib/label-vision.ts.
  readPhoto?: (form: FormData) => Promise<{ text: string } | { error: string }>;
};

// "Receive a study tube": read the tube's patient ID (scan, type, or photo read by a vision model), pick the day at
// the confirm step (a suggestion from the patient's last visit and the study's usual gap is one click away) or Day
// pending, choose the order it arrived with, and Confirm creates the patient if new and the visit. Each confirmed tube
// updates the "In this study" panel beside it and the suggestions for the next one.
export function ReceiveTube({ study, title, orders, patients: initial, receive, readPhoto }: Props) {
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
        return [...current.filter(item => item !== known), updated].sort((a, b) => a.code.localeCompare(b.code, "en", { numeric: true }));
      });
    } catch {
      setResult({ ok: false, error: "The tube could not be recorded. Try again." });
    } finally {
      setBusy(false);
    }
  }

  const pending = patients.reduce((sum, patient) => sum + patient.pending, 0);
  return <div className="detail-grid">
    <section className="panel" aria-labelledby="receive-tube-title">
      <div className="eyebrow">{study} · {title}</div>
      <h2 id="receive-tube-title">Tube label</h2>
      <div className="record-form">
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
          last={result?.ok ? `Last recorded: ${result.message}` : null}
          onRead={() => setResult(null)}
        />
        {busy && <p className="field-hint" role="status">Recording the tube…</p>}
        {result && !result.ok && <p className="field-error" role="alert">{result.error}</p>}
      </div>
    </section>
    <section className="panel" aria-labelledby="receive-tube-patients">
      <div className="eyebrow">In this study</div>
      <h2 id="receive-tube-patients">{plural(patients.length, "patient")}</h2>
      <p className="field-hint">Usual gap between visits: {gap === null ? "not known yet" : plural(gap, "day")}{pending ? ` · ${plural(pending, "visit")} with day pending` : ""}.</p>
      {patients.length
        ? <dl className="facts" aria-label="Patients and visit days">
          {patients.map(patient => <div className="fact-row" key={patient.code}>
            <dt className="mono">{patient.code}</dt>
            <dd>{patient.days.length
              ? `Days ${[...patient.days].sort((a, b) => a - b).join(", ")}${patient.pending ? ` · ${patient.pending} pending` : ""}`
              : patient.pending ? `${plural(patient.pending, "visit")}, day pending` : "No visit yet"}</dd>
          </div>)}
        </dl>
        : <p className="empty-state">No patient yet: the first tube creates one.</p>}
    </section>
  </div>;
}
