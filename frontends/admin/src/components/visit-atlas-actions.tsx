"use client";

import { useActionState } from "react";
import { setVisitReceivedOnAction, setVisitRequestAction, type VisitState } from "@/app/(workspace)/patients/[pseudonym]/actions";
import styles from "./study.module.css";

// requestable: false when the patient code is not a BRIDGE CODE (the database refuses the request): no button, the reason.
type Props = { client: string; patient: string; visit: string; heading: string; requested: boolean; receivedOn: string | null; hasToken: boolean; requestable?: boolean };
// Never names the code: it may be one that looks like a record number.
export const NOT_REQUESTABLE = "No Atlas request: the patient code is not an Atlas bridge code (letters, a hyphen and digits; not the donor prefix D; no record number).";

// A visit's two actions on the patient page (0051): request it for the Behaviour Atlas, or remove the request (the
// token stays; the automatic path then leaves it alone until a hand mark), and correct its reception date (a visit with
// a token keeps one: the date can be corrected, never emptied). Round 2 of the review: a visit whose patient code is not a
// bridge code is never offered the request (A15), and no correction empties a date (A33).
export function VisitAtlasActions({ client, patient, visit, heading, requested, receivedOn, requestable = true }: Props) {
  const [request, requestAction, requesting] = useActionState<VisitState, FormData>(setVisitRequestAction, {});
  const [date, dateAction, saving] = useActionState<VisitState, FormData>(setVisitReceivedOnAction, {});
  const hidden = <>
    <input type="hidden" name="client" value={client} />
    <input type="hidden" name="patient" value={patient} />
    <input type="hidden" name="visit" value={visit} />
  </>;
  return <div className={styles.visitForms}>
    <form action={requestAction} aria-label={`Atlas request of ${heading}`}>
      {hidden}
      <input type="hidden" name="on" value={requested ? "false" : "true"} />
      {requested || requestable
        ? <button className="button secondary" disabled={requesting}>{requested ? "Remove the Atlas request" : "Request for the Atlas"}</button>
        : <span className="field-hint">{NOT_REQUESTABLE}</span>}
      {request.error && <span className={styles.error} role="alert">{request.error}</span>}
    </form>
    <form action={dateAction} aria-label={`Reception date of ${heading}`}>
      {hidden}
      <label htmlFor={`received-${visit}`}>Reception date</label>
      <input id={`received-${visit}`} type="date" name="receivedOn" defaultValue={receivedOn ?? ""} required />
      <button className="button secondary" disabled={saving}>Correct the date</button>
      {date.error && <span className={styles.error} role="alert">{date.error}</span>}
    </form>
  </div>;
}
