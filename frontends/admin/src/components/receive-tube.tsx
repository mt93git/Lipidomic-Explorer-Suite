"use client";

import { useState } from "react";
import Link from "@/components/app-link";
import { LabelCapture, type ConfirmedLabel } from "@/components/label-capture";
import { plural } from "@/lib/samples";
import { suggestDay, usualGap, type IntakeOrder, type IntakePatient } from "@/lib/study-intake";
import { patientHref } from "@/lib/study-view";

export type ReceiveResult = { ok: true; message: string } | { ok: false; error: string };
type Props = {
  client: { id: string; name: string };
  orders: IntakeOrder[];
  patients: IntakePatient[];
  receive: (input: { client: string; order: string | null; patient: string; day: number | null }) => Promise<ReceiveResult>;
  // Only when the server has a vision model configured (a local one or the OpenAI API); see lib/label-vision.ts.
  readPhoto?: (form: FormData) => Promise<{ text: string } | { error: string }>;
};

// "Receive a tube" (0047): read the tube's patient ID (scan, type, or photo read by a vision model), pick the day at
// the confirm step (a suggestion from the patient's last tube and the client's usual gap is one click away) or Day
// pending, optionally the order it arrived with, and Confirm creates the client's patient if new and the tube (visit).
// No study: the tube's derived samples go to the client's studies through their orders. Each confirmed tube updates
// the client's patients beside it and the suggestions for the next one.
export function ReceiveTube({ client, orders, patients: initial, receive, readPhoto }: Props) {
  const [patients, setPatients] = useState(initial);
  const [order, setOrder] = useState("");
  const [result, setResult] = useState<ReceiveResult | null>(null);
  const [busy, setBusy] = useState(false);
  const gap = usualGap(patients);

  async function confirm(label: ConfirmedLabel) {
    setBusy(true);
    setResult(null);
    try {
      const outcome = await receive({ client: client.id, order: order || null, patient: label.patient, day: label.day });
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
      <div className="eyebrow">Step 2 of 2 · {client.name}</div>
      <h2 id="receive-tube-title">Tube label</h2>
      <div className="record-form">
        {orders.length > 0 && <div className="field">
          <label className="field-label" htmlFor="receive-tube-order">Arrived with order</label>
          <select id="receive-tube-order" value={order} onChange={event => setOrder(event.target.value)}>
            <option value="">No order yet</option>
            {orders.map(item => <option key={item.code} value={item.code}>{item.code}{item.title ? ` · ${item.title}` : ""}</option>)}
          </select>
          <small className="field-hint">Optional. Its received date lets the clinical workbook give a pending tube its day.</small>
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
      <div className="eyebrow">Patients of {client.name}</div>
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
