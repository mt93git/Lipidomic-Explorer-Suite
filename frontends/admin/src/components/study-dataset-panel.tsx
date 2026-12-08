import { buildBehaviourDatasetAction, publishStudyDatasetAction, signBehaviourDatasetAction } from "@/app/(workspace)/studies/[code]/actions";
import { ActionForm } from "@/app/(workspace)/release/action-form";
import { withBasePath } from "@/lib/base-path";
import { groupChangeNote } from "@/lib/behaviour-atlas-groups";
import type { BehaviourDatasetView } from "@/lib/data/behaviour-datasets";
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

// "Behaviour dataset" on the study page (phase P3, docs/integration/behaviour-admin.md): the study's behaviour versions
// from the Behaviour Atlas (patients as PX-NN, days as D<day>; counted apart from the lipid versions above). A version is
// built "not signed": lab staff may open it in Nexo, the client's members may not; one lab release signer signs it, and
// that signature releases it to the client (Nexo access on). Changes since the previous version are listed by opaque
// draw id. Lab staff only (the page asks for the staff workspace): the "not signed" status is never shown to a client.
export function BehaviourDatasetPanel({ view, nexoUrl = process.env.NEXT_PUBLIC_NEXO_URL }: { view: BehaviourDatasetView; nexoUrl?: string }) {
  const { study } = view;
  const versions = [...view.versions].sort((a, b) => b.version - a.version);
  const statusOf = (item: BehaviourDatasetView["versions"][number]) => item.status === "built" ? "Not signed"
    : item.status === "released" ? `Signed${item.releasedBy ? ` by ${item.releasedBy}` : ""}${item.releasedAt ? `, ${formatLabInstant(item.releasedAt)}` : ""}` : "Withdrawn";
  return <section className="panel" aria-labelledby="behaviour-dataset-title">
    <div className="eyebrow">Nexo</div><h2 id="behaviour-dataset-title">Behaviour dataset</h2>
    <p>One workbook with the Behaviour Atlas results of {study.code}&apos;s tubes: each patient as PX-NN and each draw by its day. A new version is built &quot;not signed&quot;: lab staff can open it in Nexo; the client sees it only after one lab signature.</p>
    {versions.length
      ? <div className="grid-frame"><div className="grid-scroll" role="region" aria-label={`${study.code} behaviour dataset versions (scrolls)`} tabIndex={0}>
        <table className="registry-table" aria-label={`${study.code} behaviour dataset versions`}>
        <thead><tr><th scope="col" className="pinned">Version</th><th scope="col">Status</th><th scope="col">Built</th><th scope="col">Draws</th><th scope="col">Samples</th><th scope="col">Changes</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
        <tbody>{versions.map(item => {
          const nexo = nexoDatasetLink(nexoUrl, { id: item.id, status: "released" }, item.status !== "withdrawn");
          return <tr key={item.id} data-testid={`behaviour-dataset-v${item.version}`}>
            <td className="mono pinned">v{item.version}</td>
            <td data-testid={`behaviour-status-v${item.version}`}>{statusOf(item)}{item.status === "released" && groupChangeNote(item.atlasGroupChanged)
              && <div className="muted" data-testid={`behaviour-group-changed-v${item.version}`}>{groupChangeNote(item.atlasGroupChanged)}</div>}</td>
            <td>{formatLabInstant(item.builtAt)}{item.builtBy ? ` by ${item.builtBy}` : ""}</td>
            <td>{item.draws}</td>
            <td>{item.samples}</td>
            <td className="mono">{item.changes.length ? item.changes.join("; ") : "–"}</td>
            <td className="form-row">
              {nexo && <a className="button secondary" href={nexo} target="_blank" rel="noreferrer">Open in Nexo</a>}
              {item.status === "built" && view.canSign && <ActionForm action={signBehaviourDatasetAction} submit={`Sign v${item.version}`} pendingLabel="Signing…" secondary>
                <input type="hidden" name="code" value={study.code} />
                <input type="hidden" name="version" value={item.version} />
              </ActionForm>}
            </td>
          </tr>;
        })}</tbody>
      </table></div><p className="grid-hint">↔ 6 more columns · Version stays pinned</p></div>
      : <p className="muted">No behaviour version built yet.</p>}
    {view.leftOut && view.leftOut.visits.length > 0 && <div data-testid="behaviour-left-out">
      <p>Visits of {study.code} with an Atlas tube that v{view.leftOut.version} does not carry (lab only):</p>
      <ul>{view.leftOut.visits.map(line => <li key={line}>{line}</li>)}</ul>
    </div>}
    {versions.some(item => item.status === "built") && !view.canSign && <p className="muted">Only an eligible release signer under the release policy can sign a behaviour version.</p>}
    {view.canBuild
      ? <ActionForm action={buildBehaviourDatasetAction} submit={`Build behaviour version ${view.nextVersion}`} pendingLabel="Building…" secondary>
        <input type="hidden" name="code" value={study.code} />
        <p className="muted" data-testid="behaviour-dataset-plan">Reads the Atlas&apos;s latest behaviour export and the study&apos;s eligible tubes; nothing reaches the client before a signature.</p>
      </ActionForm>
      : <p className="muted">Only a lab Owner, Admin or Operator can build a behaviour dataset version.</p>}
  </section>;
}
