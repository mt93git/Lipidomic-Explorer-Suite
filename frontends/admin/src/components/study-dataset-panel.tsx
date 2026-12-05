import { publishStudyDatasetAction } from "@/app/(workspace)/studies/[code]/actions";
import { ActionForm } from "@/app/(workspace)/release/action-form";
import { withBasePath } from "@/lib/base-path";
import type { StudyDatasetView } from "@/lib/data/study-datasets";
import { formatLabInstant } from "@/lib/lab-time";
import { nexoDatasetLink } from "@/lib/release";
import { sourceLabel } from "@/lib/study-dataset";

// "Study dataset" on the study page (0048): the study's combined workbook by versions, each Open in Nexo (a released,
// unwithdrawn version) and Download, and "Publish version N+1" when an order dataset was released since the latest
// version, saying what it adds. No new signatures: the sources are already signed releases; who published is recorded.
// Lab staff only (the page asks for the staff workspace); publishing needs a lab writer.
export function StudyDatasetPanel({ view, nexoUrl = process.env.NEXT_PUBLIC_NEXO_URL }: { view: StudyDatasetView; nexoUrl?: string }) {
  const { study, plan } = view;
  const versions = [...view.versions].sort((a, b) => b.version - a.version);
  return <section className="panel" aria-labelledby="study-dataset-title">
    <div className="eyebrow">Nexo</div><h2 id="study-dataset-title">Study dataset</h2>
    <p>One workbook with every released order dataset of {study.code}, with each sample&apos;s patient and day for Nexo&apos;s follow-up. Each version only adds: it keeps every sample of the one before.</p>
    {versions.length
      ? <div className="grid-frame"><div className="grid-scroll" role="region" aria-label={`${study.code} study dataset versions (scrolls)`} tabIndex={0}>
        <table className="registry-table" aria-label={`${study.code} study dataset versions`}>
        <thead><tr><th scope="col" className="pinned">Version</th><th scope="col">Published</th><th scope="col">Order datasets</th><th scope="col">Samples</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
        <tbody>{versions.map(item => {
          const nexo = nexoDatasetLink(nexoUrl, { id: item.id, status: item.status === "released" ? "released" : "withdrawn" }, true);
          return <tr key={item.id} data-testid={`study-dataset-v${item.version}`}>
            <td className="mono pinned">v{item.version}{item.status === "withdrawn" && <> · Withdrawn</>}</td>
            <td>{formatLabInstant(item.releasedAt)}{item.releasedBy ? ` by ${item.releasedBy}` : ""}</td>
            <td className="mono">{item.sources.map(sourceLabel).join(", ")}</td>
            <td>{item.samples ?? "–"}</td>
            <td className="form-row">
              {nexo && <a className="button secondary" href={nexo} target="_blank" rel="noreferrer">Open in Nexo</a>}
              <a className="button secondary" href={withBasePath(`/studies/${encodeURIComponent(study.code)}/dataset/${item.version}`)} download>Download</a>
            </td>
          </tr>;
        })}</tbody>
      </table></div><p className="grid-hint">↔ 4 more columns · Version stays pinned</p></div>
      : <p className="muted">No version published yet.</p>}
    {view.canPublish
      ? <ActionForm action={publishStudyDatasetAction} submit={`Publish version ${plan.version}`} pendingLabel="Publishing…" secondary disabled={!plan.enabled}>
        <input type="hidden" name="code" value={study.code} />
        <p className={plan.enabled ? "notice" : "muted"} data-testid="study-dataset-plan">{plan.reason}</p>
      </ActionForm>
      : <p className="muted">Only a lab Owner, Admin or Operator can publish a study dataset version. {plan.reason}</p>}
  </section>;
}
