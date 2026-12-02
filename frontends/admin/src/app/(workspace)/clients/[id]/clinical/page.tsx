import type { Metadata } from "next";
import { notFound } from "next/navigation";
import Link from "@/components/app-link";
import { ClinicalImport } from "@/components/clinical-import";
import { PATIENT_FIELD_NAMES } from "@/lib/clinical-sheet";
import { syncStatusLine } from "@/lib/clinical-source";
import { clinicalSnapshot } from "@/lib/data/clinical-import";
import { getClinicalSyncState } from "@/lib/data/clinical-source";
import { formatLabInstant } from "@/lib/lab-time";
import { plural } from "@/lib/samples";
import { requireWorkspace } from "@/lib/session";
import { applyClinicalAction, previewClinicalAction } from "./actions";

export const metadata: Metadata = { title: "Clinical workbook" };

// A client's clinical workbook (0047): the status of its clinical metadata source (set on the client page; the hourly
// sync brings what the clinicians fill), and the manual upload or paste when the sync fails: preview what it changes,
// then Apply. It applies to all the client's patients, whichever studies their samples went to.
export default async function ClientClinicalPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await requireWorkspace("staff");
  const { id } = await params;
  const found = session.clients.find(item => item.id === id);
  if (!found) notFound();
  const client = { id: found.id, name: found.name };
  const [snapshot, state] = await Promise.all([clinicalSnapshot(client), getClinicalSyncState(client.id)]);
  const complete = snapshot.stored.filter(patient => patient.complete).length;
  return <>
    <div className="page-heading">
      <div>
        <div className="eyebrow">Clients / <Link href={`/clients/${encodeURIComponent(client.id)}`}>{client.name}</Link> / Clinical workbook</div>
        <h1>Clinical workbook</h1>
        <p>The hospital&apos;s workbook fills each of {client.name}&apos;s patients&apos; clinical fields and gives tubes received with Day pending their day. Only the approved fields are read: {Object.values(PATIENT_FIELD_NAMES).join(", ").toLowerCase()}, and per draw its day and collection time. ED, collection and discharge dates are only used to count days and are never kept; every other column is never read.</p>
      </div>
      <Link className="button secondary" href={`/clients/${encodeURIComponent(client.id)}#clinical-source`}>Clinical metadata source</Link>
    </div>
    <p className="notice" role="status">{syncStatusLine(state, formatLabInstant)}</p>
    <section className="panel" aria-labelledby="clinical-title">
      <div className="eyebrow">{complete} of {plural(snapshot.stored.length, "patient")} complete · {plural(snapshot.pending.length, "tube")} with day pending</div>
      <h2 id="clinical-title">Manual upload (only if the sync fails)</h2>
      <ClinicalImport client={client.id} preview={previewClinicalAction} apply={applyClinicalAction} />
    </section>
  </>;
}
