"use client";

import { useActionState } from "react";
import { archivePartnerShipmentAction, confirmPartnerReceiptAction, createPartnerShipmentAction, type PartnerShipmentState } from "@/app/(workspace)/partner-shipments/actions";
import type { Requester } from "@/lib/atlas-request";
import { shownRecipient, type ShipmentCandidate } from "@/lib/partner-shipments";

// Record a shipment to the partner centre (0082, risk 16): the partner centre, the date sent, the carrier and its
// tracking number, who packed it, and its contents: the tubes asked for the partner centre that have not left yet
// (ticked) and aliquot codes (typed). A refusal keeps what was typed and the tubes ticked (0083, ASTR7).
export function RecordShipmentForm({ candidates, packers, today }: { candidates: readonly ShipmentCandidate[]; packers: readonly Requester[]; today: string }) {
  const [state, action, saving] = useActionState<PartnerShipmentState, FormData>(createPartnerShipmentAction, {});
  const v = state.values ?? {};
  const ticked = new Set(state.visitIds ?? []);
  return <form action={action} aria-label="Record a shipment">
    <div className="field">
      <label className="field-label" htmlFor="shipment-partner">Partner centre</label>
      <input id="shipment-partner" name="partner" maxLength={200} required defaultValue={v.partner ?? ""} />
      <small>The centre the tubes go to. Never a record number.</small>
    </div>
    <div className="field">
      <label className="field-label" htmlFor="shipment-sent-on">Date sent</label>
      <input id="shipment-sent-on" name="sentOn" type="date" max={today} required defaultValue={v.sentOn ?? today} />
    </div>
    <div className="field">
      <label className="field-label" htmlFor="shipment-carrier">Carrier</label>
      <input id="shipment-carrier" name="carrier" maxLength={80} required defaultValue={v.carrier ?? ""} />
    </div>
    <div className="field">
      <label className="field-label" htmlFor="shipment-tracking">Tracking number</label>
      <input id="shipment-tracking" name="trackingNumber" className="mono" maxLength={40} defaultValue={v.trackingNumber ?? ""} />
      <small>Optional. Letters, digits, spaces and hyphens.</small>
    </div>
    <div className="field">
      <label className="field-label" htmlFor="shipment-packed-by">Packed by</label>
      <select id="shipment-packed-by" name="packedBy" required defaultValue={v.packedBy ?? ""}>
        <option value="">Choose who packed it</option>
        {packers.map(person => <option key={person.userId} value={person.userId}>{person.name}</option>)}
      </select>
    </div>
    <fieldset className="field">
      <legend className="field-label">Tubes asked for the partner centre</legend>
      {candidates.length === 0
        ? <p className="field-hint">No tube asked for the partner centre is waiting to leave.</p>
        : candidates.map(tube => <label key={tube.visitId} style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <input type="checkbox" name="tube" value={tube.visitId} defaultChecked={ticked.has(tube.visitId)} style={{ width: "auto" }} />
          <span>{tube.label}{tube.partnerRecipient ? ` · for ${shownRecipient(tube.partnerRecipient)}` : ""}</span>
        </label>)}
    </fieldset>
    <div className="field">
      <label className="field-label" htmlFor="shipment-aliquots">Aliquots</label>
      <textarea id="shipment-aliquots" name="aliquots" rows={3} className="mono" defaultValue={v.aliquots ?? ""} aria-describedby="shipment-aliquots-hint" />
      <small id="shipment-aliquots-hint">Optional. Aliquot codes, one per line (like ORD041-S001-A1).</small>
    </div>
    <div><button className="button" disabled={saving}>{saving ? "Saving…" : "Record shipment"}</button></div>
    {state.error && <p className="field-error" role="alert">{state.error}</p>}
  </form>;
}

// The partner confirmed the receipt: the date and who confirmed it (a name or a desk, as they said it).
export function ConfirmReceiptForm({ shipment, label, today }: { shipment: string; label: string; today: string }) {
  const [state, action, saving] = useActionState<PartnerShipmentState, FormData>(confirmPartnerReceiptAction, {});
  const v = state.values ?? {};
  return <form action={action} aria-label={`Confirm the receipt of ${label}`} style={{ display: "grid", gap: 6 }}>
    <input type="hidden" name="shipment" value={shipment} />
    <label className="field-label" htmlFor={`received-on-${shipment}`}>Date received</label>
    <input id={`received-on-${shipment}`} name="receivedOn" type="date" max={today} required defaultValue={v.receivedOn ?? today} />
    <label className="field-label" htmlFor={`confirmed-by-${shipment}`}>Who confirmed it</label>
    <input id={`confirmed-by-${shipment}`} name="confirmedBy" maxLength={200} required defaultValue={v.confirmedBy ?? ""} />
    <div><button className="button secondary" disabled={saving}>{saving ? "Saving…" : "Confirm receipt"}</button></div>
    {state.error && <p className="field-error" role="alert">{state.error}</p>}
  </form>;
}

// 0089: a shipment recorded by mistake, not confirmed yet, is archived with a reason. Folded away so the receipt stays
// the usual action; opened again after a refusal, with the reason typed.
export function ArchiveShipmentForm({ shipment, label }: { shipment: string; label: string }) {
  const [state, action, saving] = useActionState<PartnerShipmentState, FormData>(archivePartnerShipmentAction, {});
  const v = state.values ?? {};
  // Spaced and styled as the tube page's own folded actions (study.module.css .edit).
  return <details open={!!state.error} style={{ marginTop: 12 }}>
    <summary style={{ display: "inline-flex", alignItems: "center", minHeight: 44, cursor: "pointer", color: "var(--blue)", fontWeight: 700, fontSize: "var(--text-sm)" }}>Recorded by mistake?</summary>
    <form action={action} aria-label={`Archive ${label}`} style={{ display: "grid", gap: 6 }}>
      <input type="hidden" name="shipment" value={shipment} />
      <label className="field-label" htmlFor={`archive-reason-${shipment}`}>Why it is archived</label>
      <input id={`archive-reason-${shipment}`} name="reason" maxLength={200} required defaultValue={v.reason ?? ""} aria-describedby={`archive-hint-${shipment}`} />
      <small id={`archive-hint-${shipment}`}>Its tubes can then be placed again from their tube page and its aliquots wait for a box in Storage; each may be recorded in another shipment. Never a record number.</small>
      <div><button className="button secondary" disabled={saving}>{saving ? "Archiving…" : "Archive shipment"}</button></div>
      {state.error && <p className="field-error" role="alert">{state.error}</p>}
    </form>
  </details>;
}
