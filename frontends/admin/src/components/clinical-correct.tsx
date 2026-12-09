"use client";

import { useActionState, useState } from "react";
import { correctClinicalAction, type ClinicalCorrectionState } from "@/app/(workspace)/patients/[pseudonym]/actions";
import { PATIENT_FIELD_NAMES, type PatientField } from "@/lib/clinical-sheet";
import styles from "./study.module.css";

// "Correct" next to one clinical field on the patient page (0069, risk 12), for a lab Owner or Admin: the sync only fills
// empty fields, so a wrong stored value is corrected here, with a reason the audit log keeps beside the old and the new
// value. Sex and the yes/no fields are chosen from a list; "Not known" clears the field (the patient may go back to
// pending). The form is mounted only while open, as Set day.
const CHOICES: Partial<Record<PatientField, [string, string][]>> = {
  sex: [["female", "Female"], ["male", "Male"], ["other", "Other"], ["", "Not known"]],
  hospitalized: [["yes", "Yes"], ["no", "No"], ["", "Not known"]],
  died_in_hospital: [["yes", "Yes"], ["no", "No"], ["", "Not known"]],
};
const HINTS: Partial<Record<PatientField, string>> = {
  age: "Whole years; above 89 is kept as 90.", days_to_discharge: "Whole days, 0 to 3650.", care_level: "0, 1 or 2, or the text.",
};

export function ClinicalCorrect({ client, patient, field, current }: { client: string; patient: string; field: PatientField; current: string | number | boolean | null | undefined }) {
  const [state, action, saving] = useActionState<ClinicalCorrectionState, FormData>(correctClinicalAction, {});
  const [open, setOpen] = useState(false);
  const shown = open || Boolean(state.error);
  const name = PATIENT_FIELD_NAMES[field];
  const id = `correct-${field}`;
  const choices = CHOICES[field];
  const initial = current === null || current === undefined ? "" : typeof current === "boolean" ? (current ? "yes" : "no") : String(current);
  return <details className={styles.edit} open={shown} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary aria-label={`Correct ${name}`}>Correct</summary>
    {shown && <form action={action} className={styles.exclusionForm} aria-label={`Correct ${name}`}>
      <input type="hidden" name="client" value={client} />
      <input type="hidden" name="patient" value={patient} />
      <input type="hidden" name="field" value={field} />
      <label className="field-label" htmlFor={`${id}-value`}>{name}</label>
      {choices
        ? <select id={`${id}-value`} name="value" defaultValue={initial}>{choices.map(([value, label]) => <option key={label} value={value}>{label}</option>)}</select>
        : <input id={`${id}-value`} name="value" defaultValue={initial} maxLength={field === "care_level" ? 80 : 120} aria-describedby={HINTS[field] ? `${id}-hint` : undefined} />}
      {HINTS[field] && <small id={`${id}-hint`}>{HINTS[field]}</small>}
      <label className="field-label" htmlFor={`${id}-reason`}>Reason</label>
      <textarea id={`${id}-reason`} name="reason" rows={2} maxLength={500} required aria-describedby={`${id}-reason-hint`} />
      <small id={`${id}-reason-hint`}>Kept in the audit log with the old and the new value. No names or record numbers.</small>
      <div className={styles.commentActions}><button className="button secondary" disabled={saving}>{saving ? "Saving…" : "Save correction"}</button></div>
      {state.error && <p className="field-error" role="alert">{state.error}</p>}
    </form>}
  </details>;
}
