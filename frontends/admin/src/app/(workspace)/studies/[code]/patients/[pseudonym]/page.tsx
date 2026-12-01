import type { Metadata } from "next";
import { notFound } from "next/navigation";
import Link from "@/components/app-link";
import { PatientTimeline } from "@/components/patient-timeline";
import { getStudyOverview } from "@/lib/data/studies";
import { requireWorkspace } from "@/lib/session";
import { findPatient } from "@/lib/study-view";

type Props = { params: Promise<{ code: string; pseudonym: string }> };
const CODE = /^STD\d{3,}$/i;

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { code, pseudonym } = await params;
  return { title: `${decodeURIComponent(pseudonym)} · ${code}` };
}

// One pseudonymous patient of a follow-up study: clinical status and the timeline of visits. Lab staff only.
export default async function PatientPage({ params }: Props) {
  await requireWorkspace("staff");
  const { code, pseudonym } = await params;
  const overview = CODE.test(code) ? await getStudyOverview(code) : null;
  const patient = overview && findPatient(overview, decodeURIComponent(pseudonym));
  if (!overview || !patient) notFound();
  return <>
    <div className="page-heading">
      <div>
        <div className="eyebrow"><Link href="/pipeline">Lab work / Pipeline</Link> / <Link href={`/studies/${overview.study.code}`}>Study {overview.study.code}</Link> / Patient</div>
        <h1 className="mono">{patient.code}</h1>
        <p>{overview.study.title}</p>
      </div>
      <div className="heading-actions"><Link className="button secondary" href={`/studies/${overview.study.code}`}>← Study {overview.study.code}</Link></div>
    </div>
    <PatientTimeline overview={overview} patient={patient} />
  </>;
}
