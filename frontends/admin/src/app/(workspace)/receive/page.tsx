import type { Metadata } from "next";
import Link from "@/components/app-link";
import { ReceiveTubePanel } from "@/components/receive-tube-panel";
import { freezerCatalog } from "@/lib/data/freezers";
import { getClientIntake } from "@/lib/data/study-intake";
import { ClientPicker } from "@/components/client-picker";
import { requireWorkspace } from "@/lib/session";

export const metadata: Metadata = { title: "Receive a tube" };

type Search = { client?: string | string[]; patient?: string | string[] };
const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? "";

// "Receive a tube" (0045, 0047): a blood tube (the mother sample) of a client's patient. Pick the client (picked
// already when there is only one), then read the patient ID on the label (photo, scan or typed), pick the day or Day
// pending, and Confirm. No study is chosen: the samples the lab derives from the tube go to the client's studies later,
// through their orders. The client is in the URL (?client=…), so a reload keeps it and other pages can preset it.
export default async function ReceivePage({ searchParams }: { searchParams: Promise<Search> }) {
  const session = await requireWorkspace("staff");
  const params = await searchParams;
  const clients = session.clients;
  const wanted = one(params.client);
  const client = clients.find(item => item.id === wanted) ?? (clients.length === 1 ? clients[0] : null);
  const intake = client ? await getClientIntake({ id: client.id, name: client.name }) : null;
  // 0082 (risk 15): the live freezers, for the tube's optional place (a failed read offers none).
  const freezers = intake ? (await freezerCatalog()).freezers.map(item => ({ id: item.id, name: item.name })) : [];

  return <>
    <div className="page-heading">
      <div>
        <div className="eyebrow">Lab work / Receive a tube{client && <> / <Link href={`/clients/${encodeURIComponent(client.id)}`}>{client.name}</Link></>}</div>
        <h1>Receive a tube</h1>
        {/* Step 3 of the prototype plan: one line under the title (the client and Change client); the steps say the rest. */}
        <p>{client ? <>{client.name}{clients.length > 1 && <> · <Link href="/receive">Change client</Link></>}</> : "Choose the client, then read the tube's label and pick the day of the draw. No study is chosen here: the samples derived from the tube go to the client's studies through their orders."}</p>
      </div>
      {/* 0082 (risk 16): what left for the partner centre, one click from here. */}
      <div className="heading-actions"><Link className="button secondary" href="/partner-shipments">Partner shipments</Link></div>
    </div>
    {!client && <section className="panel" aria-labelledby="receive-client-title">
      <div className="eyebrow">Step 1 of 2</div>
      <h2 id="receive-client-title">Client</h2>
      {wanted && <p className="field-error" role="alert">That client is not one you can receive tubes for. Choose one below.</p>}
      {clients.length
        // A select with a search (the project owner, 2026-12-05: buttons do not scale to thousands of clients).
        ? <ClientPicker clients={clients.map(item => ({ id: item.id, name: item.name }))} hrefPrefix="/receive?client=" />
        : <p className="empty-state">No client yet: add one in <Link href="/clients">Clients</Link> first.</p>}
    </section>}
    {intake && <ReceiveTubePanel intake={intake} patient={one(params.patient) || undefined} freezers={freezers} />}
  </>;
}
