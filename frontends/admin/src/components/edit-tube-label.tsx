"use client";

import { useActionState, useId, useState } from "react";
import { editTubeLabelAction } from "@/app/(workspace)/patients/[pseudonym]/visit-fix-actions";
import type { VisitState } from "@/app/(workspace)/patients/[pseudonym]/visit-action";
import { tubeLabelText } from "@/app/(workspace)/receive/label/label-layout";
import { standardName } from "@/lib/sample-label";
import { patientKind } from "@/lib/study-intake";
import { conditionPieces, conditionsText } from "@/lib/tube-conditions";
import { RENAME_ROLE } from "@/lib/tube-label-edit";
import { parseDay } from "@/lib/visit-fix";
import styles from "./study.module.css";

// "Edit label", the button beside the tube's label (2026-12-16) (0095, admin.edit_tube_label): the patient's name, the day, the reception date and
// the conditions, with the label as it will print and a reason. Only a field that changed has a name, so only it is sent.
// canRename: a lab Owner or Admin (the name is the whole patient's). donor: a donor's tube has no day.
type Props = { client: string; patient: string; visit: string; heading: string; day: number | null; receivedOn: string | null; conditions: readonly string[];
  tubes: number; donor: boolean; canRename: boolean };

export function EditTubeLabel(props: Props) {
  const [state, action, saving] = useActionState<VisitState, FormData>(editTubeLabelAction, {});
  const [open, setOpen] = useState(false);
  const shown = open || Boolean(state.error);
  const panel = useId();
  return <>
    <button type="button" className="button secondary" aria-expanded={shown} aria-controls={shown ? panel : undefined} onClick={() => setOpen(!open)}>Edit label</button>
    {shown && <div id={panel} className={styles.labelPanel}><LabelForm {...props} action={action} saving={saving} error={state.error} /></div>}
  </>;
}

function LabelForm({ client, patient, visit, heading, day, receivedOn, conditions, tubes, donor, canRename, action, saving, error }: Props & {
  action: (form: FormData) => void; saving: boolean; error?: string;
}) {
  const before = { code: patient, day: day === null ? "" : String(day), receivedOn: receivedOn ?? "", conditions: conditionsText(conditions) };
  const [fields, setFields] = useState(before);
  const [reason, setReason] = useState("");
  const changed = (key: keyof typeof before) => fields[key].trim() !== before[key];
  const field = (key: keyof typeof before) => ({
    id: `label-${key}-${visit}`, name: changed(key) ? key : undefined, value: fields[key],
    onChange: (event: { target: { value: string } }) => setFields(current => ({ ...current, [key]: event.target.value })),
  });
  const code = changed("code") ? standardName(fields.code)?.code ?? fields.code.trim() : patient;
  // 0097: a donor renamed to a patient takes a day.
  const noDay = donor && patientKind(code) === "donor";
  const preview = tubeLabelText(code, parseDay(fields.day), conditionPieces(fields.conditions));
  return <form action={action} className={styles.exclusionForm} aria-label={`Edit the label of ${heading}`}>
    <input type="hidden" name="client" value={client} />
    <input type="hidden" name="patient" value={patient} />
    <input type="hidden" name="visit" value={visit} />
    <label className="field-label" htmlFor={`label-code-${visit}`}>Patient name</label>
    <input {...field("code")} className="mono" autoComplete="off" maxLength={80} required disabled={!canRename} aria-describedby={canRename ? undefined : `label-role-${visit}`} />
    {!canRename && <small id={`label-role-${visit}`}>{RENAME_ROLE}</small>}
    {changed("code") && <p className="notice warning" role="status">{patient} becomes {code} on {tubes === 1 ? "its tube" : `all ${tubes} of its tubes`}, and on its samples. Change it in the client&apos;s clinical workbook too, and print the labels again.</p>}
    {!noDay && <>
      <label className="field-label" htmlFor={`label-day-${visit}`}>Day of the draw</label>
      <input {...field("day")} className="mono" inputMode="numeric" pattern="-?[0-9]{1,5}" size={6} required={day !== null} />
    </>}
    <label className="field-label" htmlFor={`label-receivedOn-${visit}`}>Date received</label>
    <input {...field("receivedOn")} type="date" required={receivedOn !== null} />
    <label className="field-label" htmlFor={`label-conditions-${visit}`}>Conditions</label>
    <input {...field("conditions")} className="mono" autoComplete="off" placeholder="e.g. Vehicle TL0259" required={conditions.length > 0} aria-describedby={`label-conditions-hint-${visit}`} />
    <small id={`label-conditions-hint-${visit}`}>Separate them with a space. A combined condition is one: LTB4+RvD4. Letters, digits and + only.</small>
    <p>The label will say <b className={`mono ${styles.wrap}`}>{preview}</b></p>
    <label className="field-label" htmlFor={`label-reason-${visit}`}>Reason for the change</label>
    <textarea id={`label-reason-${visit}`} name="reason" rows={2} maxLength={280} required value={reason} onChange={event => setReason(event.target.value)} aria-describedby={`label-reason-hint-${visit}`} />
    <small id={`label-reason-hint-${visit}`}>At least 10 characters. No names or record numbers.</small>
    <div className={styles.commentActions}><button className="button secondary" disabled={saving || !(["code", "day", "receivedOn", "conditions"] as const).some(changed)}>{saving ? "Saving…" : "Save the label"}</button></div>
    {error && <p className="field-error" role="alert">{error}</p>}
  </form>;
}
