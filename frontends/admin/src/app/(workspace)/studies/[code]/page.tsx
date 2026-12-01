import type { Metadata } from "next";
import { notFound } from "next/navigation";
import Link from "@/components/app-link";
import { StudyDatasetPanel } from "@/components/study-dataset-panel";
import { StudyMatrix } from "@/components/study-matrix";
import { getStudyDatasets } from "@/lib/data/study-datasets";
import { getStudyOverview } from "@/lib/data/studies";
import { requireWorkspace } from "@/lib/session";

type Props = { params: Promise<{ code: string }>; searchParams?: Promise<{ published?: string }> };
const CODE = /^STD\d{3,}$/i;

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  return { title: `Study ${(await params).code}` };
}

// A follow-up study (0043, 0047): its patients × days coverage, built from the study's orders' samples → their tubes →
// the client's patients, and its study dataset for Nexo (0048). Lab staff only. Tubes are received and clinical data
// comes in per client.
export default async function StudyPage({ params, searchParams }: Props) {
  await requireWorkspace("staff");
  const { code } = await params;
  const published = Number((await searchParams)?.published) || null;
  const overview = CODE.test(code) ? await getStudyOverview(code) : null;
  if (!overview) notFound();
  const datasets = await getStudyDatasets(overview.study.code);
  const orders = [...new Set(overview.samples.map(item => item.orderCode).filter(Boolean))].sort();
  return <>
    <div className="page-heading">
      <div>
        <div className="eyebrow"><Link href="/pipeline">Lab work / Pipeline</Link> / Study</div>
        <h1 className="mono">{overview.study.code}</h1>
        <p>{overview.study.title}{orders.length > 0 && <> · Orders {orders.map((order, i) => <span key={order}>{i > 0 && ", "}<Link className="mono" href={`/orders/${order}`}>{order}</Link></span>)}</>}</p>
      </div>
      <div className="form-row">
        <Link className="button" href={`/receive?client=${encodeURIComponent(overview.study.clientId)}`}>Receive a tube</Link>
        <Link className="button secondary" href={`/clients/${encodeURIComponent(overview.study.clientId)}/clinical`}>Clinical workbook</Link>
      </div>
    </div>
    {published && <p className="notice success" role="status">Study dataset v{published} published. Open it in Nexo from the Study dataset panel below.</p>}
    <section className="panel" aria-labelledby="coverage-title">
      <div className="eyebrow">Coverage</div><h2 id="coverage-title">Patients and days</h2>
      <StudyMatrix overview={overview} />
    </section>
    {datasets && <StudyDatasetPanel view={datasets} />}
  </>;
}
