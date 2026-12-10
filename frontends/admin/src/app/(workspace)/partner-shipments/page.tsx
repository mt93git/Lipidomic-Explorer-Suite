import type { Metadata } from "next";
import Link from "@/components/app-link";
import { ArchiveShipmentForm, ConfirmReceiptForm, RecordShipmentForm } from "@/components/partner-shipments";
import { getPartnerShipments } from "@/lib/data/partner-shipments";
import { labToday } from "@/lib/lab-time";
import { unconfirmed, type PartnerShipment } from "@/lib/partner-shipments";
import { plural } from "@/lib/samples";
import { requireWorkspace } from "@/lib/session";

export const metadata: Metadata = { title: "Partner shipments" };

// Shipments to the partner centre (0082, risk 16), lab staff only: the shipments whose receipt is not confirmed yet
// (each with Confirm receipt, and Archive when it was recorded by mistake, 0089), Record a shipment (what left, when,
// how, who packed it), and the confirmed ones. A tube asked for the partner centre at Receive a tube (0051) is offered
// until it leaves. Clients never see this page.
export default async function PartnerShipmentsPage({ searchParams }: { searchParams: Promise<{ done?: string }> }) {
  const session = await requireWorkspace("staff");
  const { done } = await searchParams;
  const view = await getPartnerShipments(session.clients);
  const today = labToday();
  const names = new Map(view.packers.map(person => [person.userId, person.name]));
  const waiting = unconfirmed(view.shipments);
  const confirmed = view.shipments.filter(item => item.receiptConfirmedOn);
  const contents = (item: PartnerShipment) => [...item.tubes, ...item.aliquots].join("; ") || "Nothing listed";
  const summary = (item: PartnerShipment) => `${item.partner}, sent ${item.sentOn}`;
  const row = (item: PartnerShipment) => <div className="fact-row" key={item.id}>
    <dt>{summary(item)}</dt>
    <dd>
      <p>{item.carrier}{item.trackingNumber ? <> · tracking <span className="mono">{item.trackingNumber}</span></> : " · no tracking number"} · packed by {names.get(item.packedBy) ?? "someone no longer listed"}</p>
      <p>{plural(item.tubes.length, "tube")}, {plural(item.aliquots.length, "aliquot")}: {contents(item)}</p>
      <p>{item.receiptConfirmedOn ? `Received ${item.receiptConfirmedOn}, confirmed by ${item.receiptConfirmedBy}` : "Not confirmed yet"}</p>
    </dd>
  </div>;
  return <>
    <div className="page-heading">
      <div>
        <div className="eyebrow">Lab work / <Link href="/receive">Receive a tube</Link> / Partner shipments</div>
        <h1>Partner shipments</h1>
        <p>What left for the partner centre, when and how, and whether the partner confirmed it arrived. Lab staff only.</p>
      </div>
    </div>
    {done === "recorded" && <p className="notice success" role="status"><strong>Shipment recorded.</strong> It waits for the partner&apos;s confirmation below.</p>}
    {done === "confirmed" && <p className="notice success" role="status"><strong>Receipt confirmed.</strong></p>}
    {done === "archived" && <p className="notice success" role="status"><strong>Shipment archived.</strong> Its tubes can be placed again from their tube page, and its aliquots wait for a box in <Link href="/storage">Storage</Link>; each may be recorded in another shipment.</p>}
    <section className="panel" aria-labelledby="unconfirmed-title">
      <h2 id="unconfirmed-title">Not confirmed yet</h2>
      {waiting.length === 0 ? <p className="empty-state">Every shipment&apos;s receipt is confirmed.</p>
        : <dl aria-label="Shipments not confirmed yet">{waiting.map(item => <div key={item.id}>
          {row(item)}
          <ConfirmReceiptForm shipment={item.id} label={summary(item)} today={today} />
          <ArchiveShipmentForm shipment={item.id} label={summary(item)} />
        </div>)}</dl>}
    </section>
    <section className="panel" aria-labelledby="record-title">
      <h2 id="record-title">Record a shipment</h2>
      <RecordShipmentForm candidates={view.candidates} packers={view.packers} today={today} />
    </section>
    <section className="panel" aria-labelledby="confirmed-title">
      <h2 id="confirmed-title">Confirmed</h2>
      {confirmed.length === 0 ? <p className="empty-state">No confirmed shipment yet.</p>
        : <dl aria-label="Confirmed shipments">{confirmed.map(row)}</dl>}
    </section>
  </>;
}
