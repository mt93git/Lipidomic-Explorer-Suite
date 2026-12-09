"use client";

import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";
import { Waiting } from "@/components/waiting";
import { PATIENT_FIELD_NAMES, previewSummary, type ClinicalPreview, type PatientField } from "@/lib/clinical-sheet";

type PreviewState = { ok: true; preview: ClinicalPreview; sha256: string } | { ok: false; error: string };
type ApplyState = { ok: true; message: string } | { ok: false; error: string };
type Props = {
  client: string;
  preview: (form: FormData) => Promise<PreviewState>;
  apply: (input: { client: string; rows: unknown; sha256: string | null }) => Promise<ApplyState>;
};

const fieldName = (field: string) => PATIENT_FIELD_NAMES[field as PatientField] ?? field.replace(/_/g, " ").replace(/^./, first => first.toUpperCase());

// The clinical workbook import: upload the .xlsx (or paste its rows; the fallback when the hourly sync cannot read it), see what would
// change — "N patients updated, M visits get a day, K conflicts" — then Apply. Conflicts are never applied: a stored
// value stays as it is. The preview holds only the approved fields; the page never shows a dropped column's values.
export function ClinicalImport({ client, preview, apply }: Props) {
  const [state, setState] = useState<PreviewState | null>(null);
  const [applied, setApplied] = useState<ApplyState | null>(null);
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(false);
  const router = useRouter();

  async function run(form: FormData) {
    setBusy(true);
    setReading(true);
    setApplied(null);
    try { setState(await preview(form)); } catch { setState({ ok: false, error: "The workbook could not be read. Try again." }); } finally { setBusy(false); setReading(false); }
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    form.set("client", client);
    void run(form);
    event.currentTarget.reset(); // the file and the paste are not kept in the page
  }
  async function confirm(current: Extract<PreviewState, { ok: true }>) {
    setBusy(true);
    try {
      const outcome = await apply({ client, rows: current.preview.rows, sha256: current.sha256 });
      setApplied(outcome);
      setState(null);
      if (outcome.ok) router.refresh(); // the counts above the form
    }
    catch { setApplied({ ok: false, error: "The clinical data could not be applied. Try again." }); }
    finally { setBusy(false); }
  }

  const ready = state?.ok ? state : null;
  const nothing = ready && !(ready.preview.patientsUpdated + ready.preview.visitsDated + ready.preview.timesSet + ready.preview.complete);
  return <div className="record-form">
    <form className="record-form" onSubmit={submit} aria-label="Clinical workbook">
      <div className="field">
        <label className="field-label" htmlFor="clinical-workbook-file">Workbook (.xlsx)</label>
        <input id="clinical-workbook-file" name="workbook" type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" />
        <small className="field-hint">Read in memory on the server and dropped; only its fingerprint (SHA-256) is kept, to tell when it changes.</small>
      </div>
      <div className="field">
        <label className="field-label" htmlFor="clinical-workbook-paste">Or paste the rows from Excel</label>
        <textarea id="clinical-workbook-paste" name="paste" rows={5} className="mono" placeholder="Patient ID	Disease category	…" />
      </div>
      <div className="form-row">
        <button className={ready ? "button secondary" : "button"} disabled={busy}>{busy ? "Reading…" : "Preview"}</button>
        {reading && <Waiting label="Reading the workbook" />}
      </div>
    </form>

    {state && !state.ok && <p className="field-error" role="alert">{state.error}</p>}
    {applied && (applied.ok ? <p className="notice success" role="status">{applied.message}</p> : <p className="field-error" role="alert">{applied.error}</p>)}

    {ready && <section aria-labelledby="clinical-preview-title">
      <h3 id="clinical-preview-title">{previewSummary(ready.preview)}</h3>
      {/* 0069 (risk 23): a sheet longer than the reader's limit is read up to it, and says so. */}
      {ready.preview.rowLimit ? <p className="notice" role="status"><span className="status-pill" data-tone="wait">Only the first {ready.preview.rowLimit} rows of the workbook were read</span> The rows after them are not in this preview.</p> : null}
      <p className="field-hint">
        {ready.preview.complete ? `${ready.preview.complete} ${ready.preview.complete === 1 ? "patient becomes" : "patients become"} complete. ` : ""}
        {ready.preview.timesSet ? `${ready.preview.timesSet} collection ${ready.preview.timesSet === 1 ? "time is" : "times are"} set. ` : ""}
        Conflicts are not applied: what is stored stays as it is.
      </p>
      {/* A1-13 (auditoría 2026-12-04): el marco de desplazamiento del registro, con nombre y alcanzable con el teclado. */}
      {ready.preview.conflicts.length > 0 && <div className="grid-frame"><div className="grid-scroll" role="region" aria-label="Workbook conflicts (scrolls)" tabIndex={0}><table className="registry-table">
        <caption>Conflicts</caption>
        <thead><tr><th scope="col">Patient</th><th scope="col">Field</th><th scope="col">Values</th><th scope="col">Why</th></tr></thead>
        <tbody>{ready.preview.conflicts.map((conflict, index) => <tr key={`${conflict.patient}-${conflict.field}-${index}`}>
          <td className="mono">{conflict.patient}</td><td>{fieldName(conflict.field)}</td><td>{conflict.values?.join(" / ") ?? "—"}</td><td>{conflict.message}</td>
        </tr>)}</tbody>
      </table></div></div>}
      {ready.preview.conflicts.length > 0 && <p className="field-hint">The workbook never overwrites a stored value. If the stored one is wrong, use Correct next to the field on the patient&apos;s page (lab Owner or Admin).</p>}
      {ready.preview.unknownPatients.length > 0 && <p className="field-hint">Not a patient of this client (nothing is created from the workbook): {ready.preview.unknownPatients.join(", ")}.</p>}
      {ready.preview.dateColumns.length > 0 && <p className="field-hint">Dates used only to count days, never kept: {ready.preview.dateColumns.join(", ")}.</p>}
      {ready.preview.ignoredColumns.length > 0 && <p className="field-hint">{ready.preview.ignoredColumns.length} {ready.preview.ignoredColumns.length === 1 ? "column" : "columns"} ignored on purpose (never read): {ready.preview.ignoredColumns.join(", ")}.</p>}
      {ready.preview.skippedRows.length > 0 && <ul className="notice">{ready.preview.skippedRows.map((row, index) => <li key={`${row.row}-${index}`}>Row {row.row}: {row.reason}.</li>)}</ul>}
      <div className="form-row">
        <button type="button" className="button" disabled={busy || !!nothing} onClick={() => void confirm(ready)}>Apply</button>
        <button type="button" className="button secondary" disabled={busy} onClick={() => setState(null)}>Cancel</button>
      </div>
    </section>}
  </div>;
}
