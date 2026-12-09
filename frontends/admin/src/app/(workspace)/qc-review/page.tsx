import type { Metadata } from "next";
import Link from "@/components/app-link";
import { Spot } from "@/components/spot";
import { getQcOrder, listQcOrders } from "@/lib/data/qc-review";
import { formatLabInstant } from "@/lib/lab-time";
import { stageNumber, stages } from "@/lib/models";
import { acceptedFilesNote, PROCESSED, QC_REVIEWED, qcOpen, type QcOrder, type QcSample } from "@/lib/qc-review";
import { allows, labRoleKey } from "@/lib/roles";
import { plural } from "@/lib/samples";
import { requireWorkspace } from "@/lib/session";
import { NOTE_STAYS_IN_ADMIN, publicReasonLabel, QC_PUBLIC_REASONS, qcPublicReasonLabels } from "@/lib/qc-public-reason";
import { ActionForm } from "../release/action-form";
import styles from "../release/release.module.css";
import { addExclusionAction, markQcReviewedAction, withdrawExclusionAction } from "./actions";
import qc from "./qc-review.module.css";

export const metadata: Metadata = { title: "QC review" };
type Query = { order?: string; excluded?: string; withdrawn?: string; reviewed?: string };

// A3-20 (revisión u20): el número de la etapa es su lugar en el tablero (stageNumber), no el índice guardado.
const stageIndex = stageNumber;
const StageTag = ({ stage }: { stage: number }) => <span className={styles.state} data-status="stage">{stageIndex(stage)} · {stages[stage] ?? "Released"}</span>;
const resultLine = (order: QcOrder) => (!order.resultFile ? "None accepted"
  : `${order.resultFile.sha256 ? `SHA-256 ${order.resultFile.sha256.slice(0, 12)}…` : "Example file"}${order.resultFile.acceptedAt ? ` · ${formatLabInstant(order.resultFile.acceptedAt)}` : ""}`)
  + acceptedFilesNote(order.acceptedFiles);

function OrderTable({ orders }: { orders: QcOrder[] }) {
  // A1-13 (auditoría 2026-12-04): la tabla ancha en un marco con nombre que el teclado alcanza, como el del registro.
  return <div className={qc.scroll} role="region" aria-label="Orders to review (scrolls)" tabIndex={0}><table className={styles.orders} aria-label="Orders at Processed or QC reviewed">
    <thead><tr><th scope="col">Order</th><th scope="col">Client</th><th scope="col">Stage</th><th scope="col">Results file</th><th scope="col" className="num">Samples</th><th scope="col" className="num">Exclusions</th><th scope="col"><span className="sr-only">Open</span></th></tr></thead>
    <tbody>{orders.map(order => <tr key={order.id}>
      <td><Link className="order-code" href={`/qc-review?order=${order.code}`}>{order.code}</Link><br /><small>{order.title}</small></td>
      <td><span className="client-name"><span className="color-square" data-color={order.clientId.replace(/^example-/, "")} aria-hidden="true" />{order.clientName}</span></td>
      <td><StageTag stage={order.stage} /></td>
      <td><small className="mono">{resultLine(order)}</small></td>
      <td className="num">{order.sampleCount}</td>
      <td className="num">{order.exclusionCount || <span className="muted">None</span>}</td>
      <td><Link className="button secondary" href={`/qc-review?order=${order.code}`} aria-label={`Open ${order.code}`}>Open →</Link></td>
    </tr>)}</tbody>
  </table></div>;
}

// One row per sample: included, or excluded with the recorded decision; a writer excludes or withdraws with a reason.
function SampleRow({ sample, orderCode, canWrite }: { sample: QcSample; orderCode: string; canWrite: boolean }) {
  const excluded = sample.exclusion;
  return <tr role="row" className={qc.row} data-excluded={excluded ? "true" : undefined}>
    <td role="cell" className={`mono ${qc.code}`}>{sample.code}</td>
    <td role="cell" className="mono">{sample.fullName}</td>
    <td role="cell">{excluded
      ? <><span className={qc.excluded}>Excluded</span> {publicReasonLabel(excluded.publicReason)}<span className="muted"> (the client sees this)</span> · {excluded.reason}<br /><small className="muted">{excluded.decidedBy ?? "Lab staff"} · {formatLabInstant(excluded.decidedAt)}</small></>
      : <span className="muted">Included</span>}</td>
    {canWrite && <td role="cell" className={qc.act}>{excluded
      ? <details className={qc.decide}><summary>Withdraw<span className="sr-only"> the exclusion of {sample.code}</span></summary>
        <ActionForm action={withdrawExclusionAction} submit="Withdraw exclusion" pendingLabel="Withdrawing…" secondary keepValues className={styles.form}>
          <input type="hidden" name="orderCode" value={orderCode} /><input type="hidden" name="exclusionId" value={excluded.id} />
          <label>Reason<input name="reason" required maxLength={500} placeholder="Why the sample is included again" /></label>
        </ActionForm></details>
      : <details className={qc.decide}><summary>Exclude<span className="sr-only"> {sample.code}</span></summary>
        <ActionForm action={addExclusionAction} submit="Exclude sample" pendingLabel="Excluding…" keepValues className={styles.form}>
          <input type="hidden" name="orderCode" value={orderCode} /><input type="hidden" name="sampleId" value={sample.id} />
          <label>Reason the client sees<select name="publicReason" required defaultValue="">
            <option value="" disabled>Choose from the list</option>
            {QC_PUBLIC_REASONS.map(item => <option key={item} value={item}>{qcPublicReasonLabels[item]}</option>)}
          </select></label>
          <label>Note for the lab<input name="reason" required maxLength={500} placeholder="What the lab saw" aria-describedby={`note-${sample.id}`} /></label>
          <small id={`note-${sample.id}`} className="muted">{NOTE_STAYS_IN_ADMIN}</small>
        </ActionForm></details>}</td>}
  </tr>;
}

// QC review: the lab records its decisions on an order whose results file was accepted. Exclusions are decisions only
// (the dataset keeps every sample's data and lists them in its processing record); "QC reviewed" is optional.
export default async function QcReviewPage({ searchParams }: { searchParams: Promise<Query> }) {
  const session = await requireWorkspace("staff");
  const query = await searchParams;
  const canWrite = allows("qc_review", labRoleKey(session.role));
  const detail = query.order ? await getQcOrder(query.order) : null;
  const orders = detail ? [] : await listQcOrders();
  const order = detail?.order;
  const open = !!order && qcOpen(order.stage);
  const excluded = detail?.samples.filter(sample => sample.exclusion).length ?? 0;
  return <>
    <div className="page-heading">
      <div>
        <div className="eyebrow"><Link href="/pipeline">Lab work / Pipeline</Link> / {order ? <><Link href="/qc-review">QC review</Link> / {order.code}</> : "QC review"}</div>
        <h1>QC review{order ? ` · ${order.code}` : ""}</h1>
        <p>Record the lab&apos;s decisions on a processed order: exclude samples with a reason, and optionally mark the order QC reviewed. Scientific QC happens in Nexo/R; building the dataset keeps every sample&apos;s data and lists the exclusions in its processing record.</p>
      </div>
      <div className="heading-actions">
        {order && <Link className="button secondary" href="/qc-review">← All orders</Link>}
        <Link className="button secondary" href="/release">Release</Link>
      </div>
    </div>

    {query.order && !detail && <p className="notice" role="status">No order {query.order} was found. Choose one below.</p>}
    {!canWrite && <p className="notice" role="status">You can read QC decisions; recording them needs a lab Owner, Admin or Operator.</p>}
    {order && query.excluded && <p className="notice success" role="status"><strong>Exclusion recorded.</strong> {order.code} now has {plural(excluded, "excluded sample")}; the data stays in the dataset.</p>}
    {order && query.withdrawn && <p className="notice success" role="status"><strong>Exclusion withdrawn.</strong> The decision stays in the audit log.</p>}
    {order && query.reviewed && <p className="notice success" role="status"><strong>{order.code} is QC reviewed.</strong> Build its dataset in Release.<Link className="button" href="/release">Release →</Link></p>}

    {!detail && <section className="panel" aria-labelledby="orders-title">
      <div className="eyebrow">Processed or QC reviewed</div>
      <h2 id="orders-title">Orders to review · {orders.length}</h2>
      {orders.length
        ? <OrderTable orders={orders} />
        // P1 of the sweep (2026-12-05): nothing left to review is a finished state, with the saved tube.
        : <div className="empty-state"><Spot name="saved" /><strong>All reviewed</strong><p>No order is at Processed or QC reviewed. <Link href="/ingest-results">Accept a results file</Link> first.</p></div>}
    </section>}

    {detail && order && <>
      <section className="panel facts-strip" aria-label="Order facts">
        <p className="facts-line"><strong>{order.clientName}</strong> · {order.title}</p>
        <dl className="facts-inline">
          {[["Stage", `${stages[order.stage] ?? "Released"}`], ["Results file", resultLine(order)], ["Samples", String(order.sampleCount)], ["Excluded", String(order.exclusionCount)]]
            .map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
        </dl>
      </section>
      {!open && <p className="notice">{order.code} is {stages[order.stage] ?? "Released"}; its QC decisions are closed. The dataset&apos;s processing record in <Link href="/release">Release</Link> lists the exclusions it was built with.</p>}

      <section className="panel" aria-labelledby="reviewed-title">
        <div className="eyebrow">Optional step</div>
        <h2 id="reviewed-title">QC reviewed</h2>
        {order.stage === PROCESSED
          ? <>
            <p className="muted">Marks that the lab reviewed QC for this order. Release builds the dataset from Processed too.</p>
            {canWrite && <details className={qc.decide}><summary className="button">Mark QC reviewed</summary>
              <p className={qc.confirm}>Move {order.code} from Processed to QC reviewed? A stage does not move back; exclusions can still change until the dataset is built.</p>
              <ActionForm action={markQcReviewedAction} submit="Yes, mark QC reviewed" pendingLabel="Marking…" className={styles.form}>
                <input type="hidden" name="orderCode" value={order.code} /><input type="hidden" name="orderId" value={order.id} />
              </ActionForm>
            </details>}
          </>
          : order.stage > PROCESSED
            ? <p className="muted">{order.stage === QC_REVIEWED
              ? `${order.code} is QC reviewed${detail.reviewed ? ` · ${formatLabInstant(detail.reviewed.at)}${detail.reviewed.by ? ` · ${detail.reviewed.by}` : ""}` : ""}.`
              : `${order.code} is ${stages[order.stage] ?? "Released"}; its dataset is built.`}</p>
            : <p className="muted">{order.code} has no accepted results file yet.</p>}
        <p><Link href="/release">Go to Release →</Link></p>
      </section>
      <section className="panel" aria-labelledby="samples-title">
        <div className="eyebrow">Samples</div>
        <h2 id="samples-title">{plural(detail.samples.length, "sample")} · {excluded} excluded</h2>
        {detail.samples.length
          // A1-11 y A1-13: apilada en el teléfono con sus roles escritos, en un marco con nombre.
          ? <div className={qc.scroll} role="region" aria-label={`Samples of ${order.code} (scrolls)`} tabIndex={0}><table role="table" className={`${styles.orders} ${qc.samples}`} aria-label={`Samples of ${order.code}`}>
            <thead role="rowgroup"><tr role="row"><th role="columnheader" scope="col">Code</th><th role="columnheader" scope="col">FullName</th><th role="columnheader" scope="col">Decision</th>{canWrite && open && <th role="columnheader" scope="col"><span className="sr-only">Action</span></th>}</tr></thead>
            <tbody role="rowgroup">{detail.samples.map(sample => <SampleRow key={sample.id} sample={sample} orderCode={order.code} canWrite={canWrite && open} />)}</tbody>
          </table></div>
          : <p className="empty-state">No live samples are registered for this order.</p>}
      </section>
    </>}
  </>;
}
