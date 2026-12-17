import type { Metadata } from "next";
import { notFound } from "next/navigation";
import Link from "@/components/app-link";
import { MovePatient } from "@/components/move-patient";
import { PatientTimeline } from "@/components/patient-timeline";
import styles from "@/components/study.module.css";
import { atlasStatuses } from "@/lib/atlas-status";
import { readAtlasStatus } from "@/lib/data/atlas-status";
import { freezerCatalog } from "@/lib/data/freezers";
import { getRequesters } from "@/lib/data/study-intake";
import { getAtlasRegistryLag, getPatientOverview } from "@/lib/data/studies";
import { personDisplay } from "@/lib/sample-label";
import { plural } from "@/lib/samples";
import { requireWorkspace } from "@/lib/session";
import { kindLabel, patientKind } from "@/lib/study-intake";

type Props = { params: Promise<{ pseudonym: string }>; searchParams: Promise<{ client?: string | string[]; edited?: string | string[] }> };
const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? "";

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  return { title: decodeURIComponent((await params).pseudonym) };
}

// One pseudonymous patient of a client (0047): clinical status and fields, then the tubes by day, each with the samples
// derived from it grouped by study and order (a patient is in every study whose orders hold samples of their tubes),
// the Behaviour Atlas mark, and each visit's requests, Atlas token and status (0051). Lab staff only.
export default async function PatientPage({ params, searchParams }: Props) {
  const session = await requireWorkspace("staff");
  const [{ pseudonym }, query] = await Promise.all([params, searchParams]);
  const client = session.clients.find(item => item.id === one(query.client));
  const overview = client ? await getPatientOverview({ id: client.id, name: client.name }, decodeURIComponent(pseudonym)) : null;
  if (!client || !overview) notFound();
  // 0051: the Atlas's status of each visit's token, read from its status file for this request only. 0075, 0076 (ASTR7):
  // with the Admin's current registry revision and the first change after the revision the file says the Atlas read, to
  // warn when that change has waited for more than 2 hours (or that the revision read is unknown).
  const draws = overview.visits.flatMap(visit => visit.tubeToken && visit.tubeIssue ? [{ key: visit.id, token: visit.tubeToken, issue: visit.tubeIssue }] : []);
  const file = readAtlasStatus(draws);
  const registry = draws.length ? await getAtlasRegistryLag(file.readable ? file.registryRevision ?? null : null) : null;
  const atlas = atlasStatuses(draws, file, new Date(), registry);
  const requesters = await getRequesters(client.id);
  // 0082 (risk 15): the live freezers, for each tube's place (a failed read offers none).
  const freezers = (await freezerCatalog()).freezers.map(item => ({ id: item.id, name: item.name }));
  const manager = session.role === "Owner" || session.role === "Admin";
  return <>
    <div className="page-heading">
      <div>
        <div className="eyebrow"><Link href="/patients">Patients</Link> / <Link href={`/patients?client=${encodeURIComponent(client.id)}`}>{client.name}</Link> / Patient</div>
        <h1 className={`mono ${styles.wrap}`}>{personDisplay(overview.patient.code)}</h1>
        <p>{kindLabel(patientKind(overview.patient.code))} · {plural(overview.visits.filter(visit => visit.patientId === overview.patient.id).length, "tube")} · {overview.studies.length ? <>In {overview.studies.map((study, i) => <span key={study.id}>{i > 0 && ", "}<Link className="mono" href={`/studies/${study.code}`}>{study.code}</Link> · {study.title}</span>)}</> : "In no study yet: no sample of its tubes is in an order of a study."}</p>
        {manager && <MovePatient client={client.id} clientName={client.name} patient={overview.patient.code} tubes={overview.visits.filter(visit => visit.patientId === overview.patient.id).length}
          others={session.clients.filter(item => item.id !== client.id).map(item => ({ id: item.id, name: item.name }))} />}
      </div>
      {/* Step 3 of the prototype plan: Receive a tube with this patient already read. */}
      <div className="heading-actions"><Link className={`button ${styles.wrap}`} href={`/receive?client=${encodeURIComponent(client.id)}&patient=${encodeURIComponent(overview.patient.code)}`}>Receive a tube for {personDisplay(overview.patient.code)}</Link></div>
    </div>
    <PatientTimeline overview={overview} atlas={atlas} requesters={requesters} canCorrect={manager} freezers={freezers} edited={one(query.edited)} />
  </>;
}
