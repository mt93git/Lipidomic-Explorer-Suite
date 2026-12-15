"use client";

import { useActionState, useState } from "react";
import { movePatientAction } from "@/app/(workspace)/patients/[pseudonym]/move-action";
import type { VisitState } from "@/app/(workspace)/patients/[pseudonym]/visit-action";
import { MOVE_CHOOSE } from "@/lib/move-patient";
import { plural } from "@/lib/samples";
import { reasonProblem } from "@/lib/visit-fix";
import styles from "./study.module.css";

// "Move to another client" under the patient's name (0096; a lab Owner or Admin): the new client and a reason, then a
// confirm step that says what moves. others: the session's other clients.
export function MovePatient({ client, clientName, patient, tubes, others }: { client: string; clientName: string; patient: string; tubes: number; others: readonly { id: string; name: string }[] }) {
  const [state, action, saving] = useActionState<VisitState, FormData>(movePatientAction, {});
  const [open, setOpen] = useState(false);
  const [to, setTo] = useState("");
  const [reason, setReason] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  if (others.length === 0) return null;
  const target = others.find(item => item.id === to);
  const next = () => {
    const found = !target ? MOVE_CHOOSE : reasonProblem(reason);
    setProblem(found);
    if (!found) setConfirming(true);
  };
  const error = problem ?? state.error ?? null;
  const shown = open || Boolean(state.error);
  return <details className={styles.edit} open={shown} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Move to another client</summary>
    {shown && <form action={action} className={styles.exclusionForm} aria-label={`Move ${patient} to another client`}>
      <input type="hidden" name="client" value={client} />
      <input type="hidden" name="patient" value={patient} />
      {!confirming && <>
        <label className="field-label" htmlFor="move-client">New client</label>
        <select id="move-client" value={to} onChange={event => { setTo(event.target.value); setProblem(null); }}>
          <option value="">Choose a client</option>
          {others.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
        <label className="field-label" htmlFor="move-reason">Reason for the move</label>
        <textarea id="move-reason" rows={2} maxLength={280} value={reason} aria-describedby="move-hint" onChange={event => { setReason(event.target.value); setProblem(null); }} />
        <small id="move-hint">At least 10 characters. No names or record numbers.</small>
        <div className={styles.commentActions}><button type="button" className="button secondary" onClick={next}>Continue</button></div>
      </>}
      {confirming && target && <div role="group" aria-label={`Confirm the move of ${patient}`}>
        <input type="hidden" name="to" value={target.id} />
        <input type="hidden" name="reason" value={reason} />
        <input type="hidden" name="confirm" value="yes" />
        <p>Move {patient} and its {plural(tubes, "tube")} from {clientName} to {target.name}? Days, conditions, comments, places, clinical data and Atlas tokens go along. A tube that came with an order of {clientName} leaves that order.</p>
        <div className={styles.commentActions}>
          <button className="button" disabled={saving}>{saving ? "Moving…" : "Move the patient"}</button>
          <button type="button" className="button secondary" disabled={saving} onClick={() => setConfirming(false)}>Back</button>
        </div>
      </div>}
      {error && <p className="field-error" role="alert">{error}</p>}
    </form>}
  </details>;
}
