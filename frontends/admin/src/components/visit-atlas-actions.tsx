"use client";

import { useActionState, useId } from "react";
import { requestLipidomicsAction, setVisitRequestAction, type VisitState } from "@/app/(workspace)/patients/[pseudonym]/actions";
import styles from "./study.module.css";

// requestable: false when the patient code is not a BRIDGE CODE (the database refuses the request): no button, the reason.
type Props = { client: string; patient: string; visit: string; heading: string; requestable?: boolean };
// Never names the code: it may be one that looks like a record number.
export const NOT_REQUESTABLE = "No Atlas request: the patient code is not an Atlas bridge code (letters, a hyphen and digits; not the donor prefix D; no record number).";

export const REMOVE_REQUEST_HELP = "Only if the request was made by mistake and no file was recorded with this token.";

const Hidden = ({ client, patient, visit }: Pick<Props, "client" | "patient" | "visit">) => <>
  <input type="hidden" name="client" value={client} />
  <input type="hidden" name="patient" value={patient} />
  <input type="hidden" name="visit" value={visit} />
</>;

// The action of the tube's Atlas row (0051): request it for the Behaviour Atlas. Round 2 of the review: a visit whose
// patient code is not a bridge code is never offered the request (A15): the reason instead. The reception date is
// corrected in Edit label (2026-12-16), with the rest of what the label says.
export function RequestAtlas({ client, patient, visit, heading, requestable = true }: Props) {
  const [request, requestAction, requesting] = useActionState<VisitState, FormData>(setVisitRequestAction, {});
  return <form action={requestAction} className={styles.rowForm} aria-label={`Atlas request of ${heading}`}>
    <Hidden client={client} patient={patient} visit={visit} />
    <input type="hidden" name="on" value="true" />
    {requestable
      ? <button className="button secondary" aria-label="Request for the Atlas" disabled={requesting}>Request</button>
      : <span className="field-hint">{NOT_REQUESTABLE}</span>}
    {request.error && <span className={styles.error} role="alert">{request.error}</span>}
  </form>;
}

// The action of the tube's Lipidomics row (0055): who and when are stamped once.
export function RequestLipidomics({ client, patient, visit, heading }: Props) {
  const [omics, omicsAction, asking] = useActionState<VisitState, FormData>(requestLipidomicsAction, {});
  return <form action={omicsAction} className={styles.rowForm} aria-label={`Lipidomics request of ${heading}`}>
    <Hidden client={client} patient={patient} visit={visit} />
    <button className="button secondary" aria-label="Request for Lipidomics" disabled={asking}>Request</button>
    {omics.error && <span className={styles.error} role="alert">{omics.error}</span>}
  </form>;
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
