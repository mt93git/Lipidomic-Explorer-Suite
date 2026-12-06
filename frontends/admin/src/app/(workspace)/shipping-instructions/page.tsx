import type { Metadata } from "next";
import Link from "@/components/app-link";
import { getClientContact, getShippingInstructions } from "@/lib/data/order-requests";
import { formatLabInstant } from "@/lib/lab-time";
import { requireWorkspace } from "@/lib/session";
import { ContactForm, ShippingForm } from "./shipping-form";

export const metadata: Metadata = { title: "Shipping instructions" };

// The lab's one shipping text, shown to every client on the Accepted step. Lab Owner and Admin edit it
// (set_shipping_instructions); an Operator reads it. Earlier texts are kept in the database and the audit log.
// Next to it, the lab's contact for clients (0023, set_client_contact), stored and edited the same way.
export default async function ShippingInstructionsPage({ searchParams }: { searchParams: Promise<{ saved?: string }> }) {
  const session = await requireWorkspace("staff");
  const { saved } = await searchParams;
  const [current, contact] = await Promise.all([getShippingInstructions(), getClientContact()]);
  // The example workspace edits as the demo lab (like Release policy); live, the session's lab role decides.
  const canEdit = session.mock || session.role === "Owner" || session.role === "Admin";
  return <>
    <div className="page-heading">
      <div>
          <div className="eyebrow">Organization / Shipping instructions</div>
          <h1>Shipping instructions</h1>
          <p>What a client reads once the lab accepts their request: how and when to ship the samples. One text for every client, and below it how clients reach the lab.</p>
      </div>
    </div>
    {saved === "1" && <p className="notice success" role="status"><strong>Shipping instructions saved.</strong> Clients see them on every accepted request from now on.</p>}
    {saved === "cleared" && <p className="notice success" role="status"><strong>Shipping instructions cleared.</strong> Clients read only “ship as agreed with the lab”.</p>}
    {saved === "contact" && <p className="notice success" role="status"><strong>Contact for clients saved.</strong> Clients see it on Request access, on a waiting or declined request and in Your access.</p>}
    {saved === "contact-cleared" && <p className="notice success" role="status"><strong>Contact for clients cleared.</strong> Clients see no contact line.</p>}
    <div className="detail-grid">
      <div>
        <section className="panel" aria-labelledby="shipping-title">
          {/* A1-22 (auditoría 2026-12-04): el encabezado nombra la sección; el estado va debajo. */}
          <div className="eyebrow">Current text</div>
          <h2 id="shipping-title">Shipping instructions</h2>
          <p className="muted"><small>{current ? <>Set. Saved {formatLabInstant(current.setAt)}{session.mock ? ` by ${current.setBy}` : ""}.</> : "Not set."}</small></p>
          {canEdit ? <ShippingForm text={current?.text ?? ""} />
            : <>
              {current ? <p style={{ whiteSpace: "pre-line" }}>{current.text}</p> : <p className="muted">Clients read “Write the order code on every box and ship as agreed with the lab”.</p>}
              <p className="notice">Only a lab Owner or Admin changes the shipping instructions.</p>
            </>}
        </section>
        <section className="panel" aria-labelledby="contact-title">
          <div className="eyebrow">How clients reach the lab</div>
          <h2 id="contact-title">Contact for clients</h2>
          <p className="muted"><small>{contact ? <>Set. Saved {formatLabInstant(contact.setAt)}{session.mock ? ` by ${contact.setBy}` : ""}.</> : "Not set."}</small></p>
          {canEdit ? <ContactForm text={contact?.text ?? ""} />
            : <>
              {contact ? <p style={{ whiteSpace: "pre-line" }}>{contact.text}</p> : <p className="muted">Clients see no contact line.</p>}
              <p className="notice">Only a lab Owner or Admin changes the contact for clients.</p>
            </>}
        </section>
      </div>
      <section className="panel" aria-labelledby="where-title">
        <div className="eyebrow">Where clients see it</div>
        <h2 id="where-title">Step 2 · Accepted</h2>
        <p className="muted">On the client&apos;s order, after the lab accepts the request and before the samples arrive. Requests are answered in <Link href="/pipeline">Pipeline</Link>.</p>
        <div className="eyebrow">Contact for clients</div>
        <p className="muted">On Request access, on a request that is waiting for the lab or was declined, and in Your access on the client&apos;s home.</p>
      </section>
    </div>
  </>;
}
