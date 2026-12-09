"use client";

import { useActionState, useState } from "react";
import { clearTubeLocationAction, setTubeLocationAction } from "@/app/(workspace)/patients/[pseudonym]/tube-location-actions";
import type { VisitState } from "@/app/(workspace)/patients/[pseudonym]/visit-action";
import type { TubeLocation } from "@/lib/tube-location";
import styles from "./study.module.css";

// "Where it is" on the patient page (0082, risk 15), in the tube's quiet action row as "Set day": the freezer, box and
// position of the mother tube, set or changed (the old place stays in the history), and "Take out of its box" with a
// reason. freezers: the live freezers (Storage's catalog); none: only the place is shown.
// unread (0084, ASTR21): the places could not be read: no form (a save could archive a place the page did not show).
type Props = { client: string; patient: string; visit: string; heading: string; location: TubeLocation | null; unread?: boolean; freezers: readonly { id: string; name: string }[] };
const REASON_HINT = "At least 10 characters. No names or record numbers.";

export function TubeLocationField({ client, patient, visit, heading, location, unread = false, freezers }: Props) {
  const [state, action, saving] = useActionState<VisitState, FormData>(setTubeLocationAction, {});
  const [cleared, clear, clearing] = useActionState<VisitState, FormData>(clearTubeLocationAction, {});
  const [open, setOpen] = useState(false);
  const shown = open || Boolean(state.error) || Boolean(cleared.error);
  const hidden = <>
    <input type="hidden" name="client" value={client} />
    <input type="hidden" name="patient" value={patient} />
    <input type="hidden" name="visit" value={visit} />
  </>;
  if (!freezers.length || unread) return null;
  return <details className={styles.edit} open={shown} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{location ? "Move" : "Where it is"}</summary>
    {shown && <>
      <form action={action} className={styles.exclusionForm} aria-label={`Where ${heading} is stored`}>
        {hidden}
        <label className="field-label" htmlFor={`freezer-${visit}`}>Freezer</label>
        <select id={`freezer-${visit}`} name="freezer" defaultValue={freezers.some(item => item.id === location?.freezerId) ? location!.freezerId : ""} required>
          <option value="">Choose a freezer</option>
          {freezers.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
        <label className="field-label" htmlFor={`box-${visit}`}>Box</label>
        <input id={`box-${visit}`} name="box" defaultValue={location?.box ?? ""} maxLength={120} required />
        <label className="field-label" htmlFor={`position-${visit}`}>Position</label>
        <input id={`position-${visit}`} name="position" className="mono" defaultValue={location?.position ?? ""} maxLength={40} required />
        <small>One tube per position. A box already in another freezer is refused.</small>
        <div className={styles.commentActions}><button className="button secondary" disabled={saving}>{saving ? "Saving…" : "Save place"}</button></div>
        {state.error && <p className="field-error" role="alert">{state.error}</p>}
      </form>
      {location && <form action={clear} className={styles.exclusionForm} aria-label={`Take ${heading} out of its box`}>
        {hidden}
        <label className="field-label" htmlFor={`clear-reason-${visit}`}>Reason it leaves its box</label>
        <textarea id={`clear-reason-${visit}`} name="reason" rows={2} maxLength={280} required aria-describedby={`clear-hint-${visit}`} />
        <small id={`clear-hint-${visit}`}>{REASON_HINT}</small>
        <div className={styles.commentActions}><button className="button secondary" disabled={clearing}>{clearing ? "Saving…" : "Take out of its box"}</button></div>
        {cleared.error && <p className="field-error" role="alert">{cleared.error}</p>}
      </form>}
    </>}
  </details>;
}
