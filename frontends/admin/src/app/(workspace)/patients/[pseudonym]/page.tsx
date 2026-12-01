import type { Metadata } from "next";
import { notFound } from "next/navigation";
import Link from "@/components/app-link";
import { PatientTimeline } from "@/components/patient-timeline";
import { getAtlasMovieCounts } from "@/lib/data/atlas-movies";
import { getPatientOverview } from "@/lib/data/studies";
import { requireWorkspace } from "@/lib/session";
import { atlasCode } from "@/lib/study-view";

type Props = { params: Promise<{ pseudonym: string }>; searchParams: Promise<{ client?: string | string[] }> };
const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? "";

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  return { title: decodeURIComponent((await params).pseudonym) };
}

// One pseudonymous patient of a client (0047): clinical status and fields, then the tubes by day, each with the samples
// derived from it grouped by study and order (a patient is in every study whose orders hold samples of their tubes),
// and the Behaviour Atlas mark. Lab staff only.
export default async function PatientPage({ params, searchParams }: Props) {
  const session = await requireWorkspace("staff");
  const [{ pseudonym }, query] = await Promise.all([params, searchParams]);
  const client = session.clients.find(item => item.id === one(query.client));
  const overview = client ? await getPatientOverview({ id: client.id, name: client.name }, decodeURIComponent(pseudonym)) : null;
  if (!client || !overview) notFound();
  const movieCounts = getAtlasMovieCounts(overview.visits.flatMap(visit => {
    const atlas = atlasCode(overview.patient.code, visit.day);
    return atlas.error === null ? [atlas.code] : [];
  }));
  return <>
    <div className="page-heading">
      <div>
        <div className="eyebrow"><Link href={`/clients/${encodeURIComponent(client.id)}`}>{client.name}</Link> / Patient</div>
        <h1 className="mono">{overview.patient.code}</h1>
        <p>{overview.studies.length ? <>In {overview.studies.map((study, i) => <span key={study.id}>{i > 0 && ", "}<Link className="mono" href={`/studies/${study.code}`}>{study.code}</Link> · {study.title}</span>)}</> : "In no study yet: no sample of its tubes is in an order of a study."}</p>
      </div>
      <div className="heading-actions"><Link className="button secondary" href={`/receive?client=${encodeURIComponent(client.id)}`}>Receive a tube</Link></div>
    </div>
    <PatientTimeline overview={overview} movieCounts={movieCounts} />
  </>;
}
