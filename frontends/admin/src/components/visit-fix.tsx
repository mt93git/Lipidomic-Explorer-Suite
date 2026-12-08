"use client";

import { useActionState, useState } from "react";
import { mergeVisitsAction, setVisitDayAction } from "@/app/(workspace)/patients/[pseudonym]/visit-fix-actions";
import type { VisitState } from "@/app/(workspace)/patients/[pseudonym]/visit-action";
import { reasonProblem } from "@/lib/visit-fix";
import styles from "./study.module.css";

// The two hand corrections of a tube on the patient page (0066), each behind its own quiet summary in the tube's action
// row, as "Add a comment". "Set day": a tube whose day is pending gets its study day, with a reason. "Merge into...": a
// duplicate tube of the same draw is merged into another tube of the patient, with a reason and a confirm step; the
// database says why it refuses (two days, the Atlas token on the wrong tube, different conditions...).
type Base = { client: string; patient: string; visit: string; heading: string };
const Hidden = ({ client, patient, visit }: Omit<Base, "heading">) => <>
  <input type="hidden" name="client" value={client} />
  <input type="hidden" name="patient" value={patient} />
  <input type="hidden" name="visit" value={visit} />
</>;
const REASON_HINT = "At least 10 characters. No names or record numbers.";

export function SetVisitDay({ client, patient, visit, heading }: Base) {
  const [state, action, saving] = useActionState<VisitState, FormData>(setVisitDayAction, {});
  const [open, setOpen] = useState(false);
  const shown = open || Boolean(state.error);
  // The form is mounted only while open: its fields never add a second "Reason" to the closed tube's row.
  return <details className={styles.edit} open={shown} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Set day</summary>
    {shown && <form action={action} className={styles.exclusionForm} aria-label={`Set the day of ${heading}`}>
      <Hidden client={client} patient={patient} visit={visit} />
      <label className="field-label" htmlFor={`day-${visit}`}>Study day</label>
      <input id={`day-${visit}`} name="day" inputMode="numeric" pattern="-?[0-9]{1,5}" required className="mono" size={6} />
      <label className="field-label" htmlFor={`day-reason-${visit}`}>Reason</label>
      <textarea id={`day-reason-${visit}`} name="reason" rows={2} maxLength={280} required aria-describedby={`day-hint-${visit}`} />
      <small id={`day-hint-${visit}`}>{REASON_HINT}</small>
      <div className={styles.commentActions}><button className="button secondary" disabled={saving}>{saving ? "Saving…" : "Set day"}</button></div>
      {state.error && <p className="field-error" role="alert">{state.error}</p>}
    </form>}
  </details>;
}

// others: the patient's other tubes, by id and heading ("Day 7", "Day pending · received 1 Mar 2099").
export function MergeVisit({ client, patient, visit, heading, others }: Base & { others: { id: string; heading: string }[] }) {
  const [state, action, saving] = useActionState<VisitState, FormData>(mergeVisitsAction, {});
  const [keep, setKeep] = useState("");
  const [reason, setReason] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  if (others.length === 0) return null;
  const target = others.find(item => item.id === keep);
  const next = () => {
    const found = !target ? "Choose the tube that stays." : reasonProblem(reason);
    setProblem(found);
    if (!found) setConfirming(true);
  };
  const error = problem ?? state.error ?? null;
  const shown = open || Boolean(state.error);
  return <details className={styles.edit} open={shown} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Merge into…</summary>
    {shown && <form action={action} className={styles.exclusionForm} aria-label={`Merge ${heading} into another tube`}>
      <Hidden client={client} patient={patient} visit={visit} />
      {!confirming && <>
        <label className="field-label" htmlFor={`keep-${visit}`}>The tube that stays</label>
        <select id={`keep-${visit}`} value={keep} onChange={event => { setKeep(event.target.value); setProblem(null); }}>
          <option value="">Choose a tube</option>
          {others.map(item => <option key={item.id} value={item.id}>{item.heading}</option>)}
        </select>
        <label className="field-label" htmlFor={`merge-reason-${visit}`}>Reason</label>
        <textarea id={`merge-reason-${visit}`} rows={2} maxLength={280} value={reason} aria-describedby={`merge-hint-${visit}`}
          onChange={event => { setReason(event.target.value); setProblem(null); }} />
        <small id={`merge-hint-${visit}`}>{REASON_HINT}</small>
        <div className={styles.commentActions}><button type="button" className="button secondary" onClick={next}>Continue</button></div>
      </>}
      {confirming && target && <div role="group" aria-label={`Confirm the merge of ${heading}`}>
        <input type="hidden" name="keep" value={target.id} />
        <input type="hidden" name="reason" value={reason} />
        <input type="hidden" name="confirm" value="yes" />
        <p>Merge {heading} into {target.heading}? Its samples, comment, conditions and requests move there, and this tube is archived. An Atlas token on this tube is withdrawn.</p>
        <div className={styles.commentActions}>
          <button className="button" disabled={saving}>{saving ? "Merging…" : "Merge"}</button>
          <button type="button" className="button secondary" disabled={saving} onClick={() => setConfirming(false)}>Back</button>
        </div>
      </div>}
      {error && <p className="field-error" role="alert">{error}</p>}
    </form>}
  </details>;
}
