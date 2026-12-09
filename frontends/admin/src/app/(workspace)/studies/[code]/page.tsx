import type { Metadata } from "next";
import { notFound } from "next/navigation";
import Link from "@/components/app-link";
import { BehaviourDatasetPanel, StudyDatasetPanel } from "@/components/study-dataset-panel";
import { StudyMatrix } from "@/components/study-matrix";
import styles from "@/components/study.module.css";
import { atlasStatuses } from "@/lib/atlas-status";
import { readAtlasStatus } from "@/lib/data/atlas-status";
import { getBehaviourDatasets } from "@/lib/data/behaviour-datasets";
import { getStudyDatasets } from "@/lib/data/study-datasets";
import { getStudyOverview } from "@/lib/data/studies";
import { requireWorkspace } from "@/lib/session";
import { studyAtlasDraws } from "@/lib/study-view";

type Props = { params: Promise<{ code: string }>; searchParams?: Promise<{ published?: string; atlas?: string }> };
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
  const query = await searchParams;
  const published = Number(query?.published) || null;
  const atlasOnly = query?.atlas === "1";
  const overview = CODE.test(code) ? await getStudyOverview(code) : null;
  if (!overview) notFound();
  const datasets = await getStudyDatasets(overview.study.code);
  const behaviour = await getBehaviourDatasets(overview.study.code);
  const orders = [...new Set(overview.samples.map(item => item.orderCode).filter(Boolean))].sort();
  // 0051: each Atlas code with its visit's token and the Atlas's status of it (read from its status file, this request only).
  const atlasDraws = atlasOnly ? studyAtlasDraws(overview) : [];
  const tokens = atlasDraws.flatMap(draw => draw.token && draw.issue ? [{ key: draw.code, token: draw.token, issue: draw.issue }] : []);
  const atlas = atlasStatuses(tokens, atlasOnly ? readAtlasStatus(tokens) : { readable: false }, new Date());
  const studyPath = `/studies/${overview.study.code}`;
  return <>
    <div className="page-heading">
      <div>
        <div className="eyebrow">Clients / <Link href="/studies">Studies</Link> / {overview.study.code}</div>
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
      <div className="eyebrow">Coverage</div><h2 id="coverage-title">{atlasOnly ? "Behaviour Atlas" : "Patients and days"}</h2>
      <nav className={`filters ${styles.coverageFilters}`} aria-label="Study coverage">
        <Link className="filter-chip" href={studyPath} aria-current={atlasOnly ? undefined : "page"}>All samples</Link>
        <Link className="filter-chip" href={`${studyPath}?atlas=1`} aria-current={atlasOnly ? "page" : undefined}>Atlas</Link>
      </nav>
      {atlasOnly && atlas.notice && <p className="notice warning" role="status">{atlas.notice}</p>}
      {atlasOnly ? (atlasDraws.length > 0
        ? <ul className={styles.atlasCodes} aria-label="Atlas codes">{atlasDraws.map(draw => <li key={draw.code}>
          <span className="mono">{draw.code}</span>
          {draw.token ? <> · <span className="mono">{draw.token}</span> · {atlas.statuses[draw.code]}</> : <> · No Atlas token: request the visit on the patient page</>}
        </li>)}</ul>
        : <p className="empty-state">No samples in this study are marked for the Atlas.</p>)
        : <StudyMatrix overview={overview} />}
    </section>
    {datasets && <StudyDatasetPanel view={datasets} />}
    {behaviour && <BehaviourDatasetPanel view={behaviour} />}
  </>;
}
