"use client";

import { useActionState, useId } from "react";
import { requestLipidomicsAction, setVisitReceivedOnAction, setVisitRequestAction, type VisitState } from "@/app/(workspace)/patients/[pseudonym]/actions";
import styles from "./study.module.css";

// requestable: false when the patient code is not a BRIDGE CODE (the database refuses the request): no button, the reason.
// lipidomics: the tube is already requested for Lipidomics (0055): no button then.
type Props = { client: string; patient: string; visit: string; heading: string; requested: boolean; receivedOn: string | null; hasToken: boolean; requestable?: boolean; lipidomics?: boolean };
// Never names the code: it may be one that looks like a record number.
export const NOT_REQUESTABLE = "No Atlas request: the patient code is not an Atlas bridge code (letters, a hyphen and digits; not the donor prefix D; no record number).";

export const REMOVE_REQUEST_HELP = "Only if the request was made by mistake and no file was recorded with this token.";

// A visit's actions on the patient page (0051): request it for the Behaviour Atlas, request it for Lipidomics (0055), and
// correct its reception date (a visit with a token keeps one: the date can be corrected, never emptied). Round 2 of the
// review: a visit whose patient code is not a bridge code is never offered the request (A15), and no correction empties
// a date (A33). U3 (2026-12-04): a tube already requested for the Atlas is excluded from it with a reason
// (AtlasExclusionPanel, the visible action); "Remove the Atlas request" (RemoveAtlasRequest) stays under it, quiet.
export function VisitAtlasActions({ client, patient, visit, heading, requested, receivedOn, requestable = true, lipidomics = false }: Props) {
  const [request, requestAction, requesting] = useActionState<VisitState, FormData>(setVisitRequestAction, {});
  const [omics, omicsAction, asking] = useActionState<VisitState, FormData>(requestLipidomicsAction, {});
  const [date, dateAction, saving] = useActionState<VisitState, FormData>(setVisitReceivedOnAction, {});
  const hidden = <>
    <input type="hidden" name="client" value={client} />
    <input type="hidden" name="patient" value={patient} />
    <input type="hidden" name="visit" value={visit} />
  </>;
  return <div className={styles.visitForms}>
    {!requested && <form action={requestAction} aria-label={`Atlas request of ${heading}`}>
      {hidden}
      <input type="hidden" name="on" value="true" />
      {requestable
        ? <button className="button secondary" disabled={requesting}>Request for the Atlas</button>
        : <span className="field-hint">{NOT_REQUESTABLE}</span>}
      {request.error && <span className={styles.error} role="alert">{request.error}</span>}
    </form>}
    {!lipidomics && <form action={omicsAction} aria-label={`Lipidomics request of ${heading}`}>
      {hidden}
      <button className="button secondary" disabled={asking}>Request for Lipidomics</button>
      {omics.error && <span className={styles.error} role="alert">{omics.error}</span>}
    </form>}
    <form action={dateAction} aria-label={`Reception date of ${heading}`}>
      {hidden}
      <label htmlFor={`received-${visit}`}>Reception date</label>
      <input id={`received-${visit}`} type="date" name="receivedOn" defaultValue={receivedOn ?? ""} required />
      <button className="button secondary" disabled={saving}>Correct the date</button>
      {date.error && <span className={styles.error} role="alert">{date.error}</span>}
    </form>
  </div>;
}

// "Remove the Atlas request" (0051, admin.set_visit_atlas_request off; the token stays and the removal's time is kept):
// the same form and action as before U3, now a quiet text button under "Exclude from the Atlas" with one line of help.
// Decided by the coordinator (2026-12-04): both stay, with different jobs; this one is for a request made by mistake.
export function RemoveAtlasRequest({ client, patient, visit, heading }: Pick<Props, "client" | "patient" | "visit" | "heading">) {
  const help = useId();
  const [request, requestAction, requesting] = useActionState<VisitState, FormData>(setVisitRequestAction, {});
  return <form action={requestAction} aria-label={`Atlas request of ${heading}`} className={styles.quietAction}>
    <input type="hidden" name="client" value={client} />
    <input type="hidden" name="patient" value={patient} />
    <input type="hidden" name="visit" value={visit} />
    <input type="hidden" name="on" value="false" />
    <button className="link-button" disabled={requesting} aria-describedby={help}>Remove the Atlas request</button>
    <small id={help}>{REMOVE_REQUEST_HELP}</small>
    {request.error && <span className={styles.error} role="alert">{request.error}</span>}
  </form>;
}
