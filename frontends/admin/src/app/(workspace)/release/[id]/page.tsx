import type { Metadata } from "next";
import Link from "@/components/app-link";
import { Digest } from "@/components/digest";
import { Moment } from "@/components/moment";
import { notFound } from "next/navigation";
import { clientNexoSwitches } from "@/lib/data/clients";
import { listLabPrepares } from "@/lib/data/lab-prepares";
import { DataError, getDataset, readDatasetWorkbook, releasedWorkbookShare, type DatasetFile, type DatasetRecord, type ReleaseView, type WorkbookShare } from "@/lib/data/release";
import { FilesForClientLink, WorkbookWaitingNotice, workbookKept, workbookMissing, workbookWaiting } from "@/components/release-workbook-notice";
import { withBasePath } from "@/lib/base-path";
import { formatLabInstant } from "@/lib/lab-time";
import {
  clientNexoLink, datasetStatusLabels, formatBytes, isEligibleSigner, labPrepareLink, labPrepareTask, labRoleLabels, mayOpenInNexo, nexoAccessSentence, nexoAccessState, nexoDatasetLink, releaseButtonLabel, releaseDestination,
  signerRoleLabels, signerRoles, signersRule, versionTurn, type LabPerson, type NexoAccessState,
} from "@/lib/release";
import { PREVIEW_SHEETS, previewSheet, previewSheetName, type SheetPreview } from "@/lib/workbook-preview";
import { requireWorkspace } from "@/lib/session";
import { ActionForm } from "../action-form";
import { releaseDatasetAction, signDatasetAction, supersedeDatasetAction, withdrawDatasetAction } from "../actions";
import styles from "../release.module.css";
import { publicReasonLabel } from "@/lib/qc-public-reason";

export const metadata: Metadata = { title: "Release dataset" };
type Params = { id: string };
type Query = { built?: string; signed?: string; released?: string; withdrawn?: string; superseded?: string; sheet?: string };

// The outcome of the last action, as a success banner with the next step; the dataset is what the page shows.
// share (A3-17): null cuando el cliente abre la versión en Nexo; si no, dónde está el libro de análisis en Files.
// access (W4d, F1; review ASTR3, ASTR4): how the client opens this version in Nexo, only while it is the order's current
// released version (null otherwise, or for a client without Nexo): open, once the lab has prepared it, or not verified.
// current (second review, ASTR3-D): whether this is still the order's released version; ?released=1 announces nothing
// else for one withdrawn or superseded since.
function Banner({ query, view, met, missing, share, access, current }: { query: Query; view: ReleaseView; met: boolean; missing: number; share: WorkbookShare | null; access: NexoAccessState | null; current: boolean }) {
  const { dataset } = view;
  const next = (href: string, label: string) => <Link className="button secondary" href={href}>{label}</Link>;
  if (query.built) return <p className="notice success" role="status"><strong>Dataset v{dataset.version} built for {dataset.orderCode}.</strong> Three files recorded with their digests. It can now be signed.{next("#signatures-title", "Signatures →")}</p>;
  // P2 of the sweep (2026-12-05): the last signature the policy needs ends the signing, a moment beside the saved drawing.
  if (query.signed && met) return <Moment title={`Signature recorded on dataset v${dataset.version}.`}>The policy count is met; it can be released.{next("#release-actions", "Release it →")}</Moment>;
  if (query.signed) return <p className="notice success" role="status"><strong>Signature recorded on dataset v{dataset.version}.</strong> {met ? "The policy count is met; it can be released." : `${missing} more signature${missing === 1 ? "" : "s"} by a different eligible person before release.`}{met && next("#release-actions", "Release it →")}</p>;
  if (query.released && !current) return <p className="notice" role="status">Dataset v{dataset.version} is no longer the order&apos;s released version.</p>;
  if (query.released && !share && access) return <p className="notice success" role="status"><strong>Dataset v{dataset.version} released.</strong> {dataset.orderCode} is now Released; {nexoAccessSentence[access]}{next(`/datasets?order=${dataset.orderCode}`, "Datasets →")}</p>;
  if (query.released) {
    const files = share === "waiting" ? workbookWaiting : share === "missing" ? workbookMissing : null;
    return <p className="notice success" role="status"><strong>Dataset v{dataset.version} released.</strong> {dataset.orderCode} is now Released.{files && ` ${files}`}
      {files ? <FilesForClientLink orderCode={dataset.orderCode} /> : next(`/datasets?order=${dataset.orderCode}`, "Datasets →")}</p>;
  }
  if (query.withdrawn) return <p className="notice error" role="status"><strong>Dataset v{dataset.version} withdrawn.</strong></p>;
  if (query.superseded) return <p className="notice" role="status">Dataset v{dataset.version} is now superseded.</p>;
  return null;
}

// Demo mode only: whom a form acts as. Live mode has no such choice; the signed-in person acts.
function ActorField({ label, actors, defaultActor }: { label: string; actors: LabPerson[] | null; defaultActor: string }) {
  if (!actors) return null;
  return <label className={styles.actor}>{label}<small> · example workspace: choose which demo person acts</small>
    <select name="actor" defaultValue={defaultActor}>{actors.map(person => <option key={person.userId} value={person.userId}>{person.name} · {labRoleLabels[person.role]}</option>)}</select>
  </label>;
}

// The QC review's decisions in force when this version was built. Recorded only: every sample's data is in the files.
function ExclusionList({ exclusions }: { exclusions: DatasetRecord["exclusions"] }) {
  if (!exclusions.length) return <p className="muted">None recorded when this version was built.</p>;
  return <>
    <p className="muted">Decisions recorded in QC review. They are not applied to the files: every sample&apos;s data is in this version.</p>
    <ul className={styles.signatures} aria-labelledby="exclusions-title">{exclusions.map(item => <li key={item.sampleCode}>
      <span className="check-status fail" aria-hidden="true">✕</span>
      <span><strong className="mono">{item.sampleCode}</strong> · {publicReasonLabel(item.publicReason)} <span className="muted">(the client sees this)</span> · {item.reason}<small>{item.decidedBy ?? "Lab staff"} · {formatLabInstant(item.decidedAt)}</small></span>
    </li>)}</ul>
  </>;
}

function FileRow({ file }: { file: DatasetFile }) {
  return <tr role="row"><td role="cell">{file.label}</td><td role="cell" className={styles.sheets}>{file.sheets.join(", ")}</td><td role="cell"><Digest sha={file.sha256} label={file.label} /></td><td role="cell">{file.sizeBytes ? formatBytes(file.sizeBytes) : "—"}</td></tr>;
}

type Preview = { sheet: SheetPreview } | { problem: string };

// The Excel preview: the stored workbook's sheets as tabs (?sheet=), the first rows and columns of the selected one.
function ExcelPreview({ id, selected, preview, sha256 }: { id: string; selected: string; preview: Preview | null; sha256: string }) {
  return <section className={styles.card} aria-labelledby="preview-title">
    <div className={styles.cardHead}>
      <h2 id="preview-title">Excel preview</h2>
      <nav className={styles.tabs} aria-label="Workbook sheets">{PREVIEW_SHEETS.map(sheet =>
        <Link key={sheet.name} href={`/release/${id}?sheet=${sheet.name}`} scroll={false} aria-current={sheet.name === selected ? "page" : undefined}>{sheet.label}</Link>)}
      </nav>
    </div>
    <div className={styles.cardBody}>
      {!preview || "problem" in preview ? <p className="notice error" role="status">{preview && "problem" in preview ? preview.problem : "The stored workbook could not be read."}</p> : <>
        <div className={styles.scroll}><table className={styles.preview} aria-label={`${selected} sheet, first rows`}>
          <thead><tr>{preview.sheet.header.map((name, index) => <th key={index} scope="col" data-numeric={preview.sheet.numeric[index] || undefined}>{name}</th>)}</tr></thead>
          <tbody>{preview.sheet.rows.map((row, r) => <tr key={r}>{row.map((cell, c) =>
            <td key={c} data-kind={cell.kind} data-numeric={preview.sheet.numeric[c] || undefined} title={cell.kind === "empty" ? "Empty cell" : cell.text.length > 40 ? cell.text : undefined}>{cell.text}</td>)}</tr>)}</tbody>
        </table></div>
        <p className={styles.previewNote}>
          {preview.sheet.rows.length} of {preview.sheet.totalRows} rows · {preview.sheet.header.length} of {preview.sheet.totalColumns} columns · read only, from the stored workbook (SHA-256 <span className="mono">{sha256.slice(0, 12)}…</span>). Values as stored; an empty cell reads NA.
        </p>
      </>}
    </div>
  </section>;
}

export default async function ReleaseDatasetPage({ params, searchParams }: { params: Promise<Params>; searchParams: Promise<Query> }) {
  const session = await requireWorkspace("staff");
  const [{ id }, query] = await Promise.all([params, searchParams]);
  const view = await getDataset(id);
  if (!view) notFound();
  const { dataset, policy, people, me, versions, demoActors } = view;
  const eligible = (person: LabPerson | null | undefined) => isEligibleSigner(policy, person);
  // De quién es el turno (A3-14, revisión u20): la misma regla que la cuenta junto a Release en el menú (versionTurn).
  // Quien entra; en el demo, quien libera (la última persona de ejemplo elegible que firmó) cuando la cuenta se cumple,
  // si no cualquier firmante de ejemplo pendiente. Una versión descartada no es turno de nadie.
  const { progress, turn, pending, signers, releaser: demoReleaser } = versionTurn({ status: dataset.status, archivedAt: dataset.archivedAt, policy, signatures: dataset.signatures, people, me, demoActors });
  const canSignAs = (person: LabPerson) => signers.some(item => item.userId === person.userId);
  const canRetire = dataset.status === "released" && (demoActors ? true : eligible(me));
  const newer = versions.filter(version => version.status === "released" && version.version > dataset.version);
  const eligibleNames = policy.eligibleSigners.length
    ? policy.eligibleSigners.map(userId => people.find(person => person.userId === userId)?.name ?? `${userId.slice(0, 8)}…`).join(", ")
    : "any lab Owner or Admin";
  const nexo = nexoDatasetLink(process.env.NEXT_PUBLIC_NEXO_URL, dataset, mayOpenInNexo(session.view));
  // A3-17: una versión publicada vigente cuyo cliente no abre Nexo dice dónde está su libro de análisis en Files.
  // Revisión u21: la regla de Nexo del portal del cliente (hallazgo 4); una versión que ya no es la vigente dice si su
  // libro sigue en Files (hallazgo 3).
  // W4d (F1): with members_prepare off, the client waits for the lab to prepare this version in Nexo. Review ASTR4: both
  // switches read once. Second review (ASTR4-D): a failed read is "not verified" (opensNexo null), never "no Nexo": it
  // sends nobody to Files. ASTR3: only the order's current released version is announced or offered (the one the
  // client's portal opens). ASTR3-D: access is announced only for a version Nexo's own rule opens to the client
  // (listLabPrepares with anyPreparer: pseudonymised, order and client active); a failed read of it is not verified.
  // ASTR2: the task follows the same conditions.
  const switches = await clientNexoSwitches([dataset.clientId]).then(found => found.get(dataset.clientId) ?? { nexoAccess: false, membersPrepare: false }, () => null);
  const opensNexo = switches ? clientNexoLink(dataset.id, switches.nexoAccess) !== null : null;
  const current = dataset.status === "released" && !dataset.archivedAt && !newer.length;
  const nexoOpens = current && opensNexo ? await listLabPrepares([dataset.id], { anyPreparer: true }).then(rows => rows.some(item => item.datasetId === dataset.id), () => null) : false;
  const access: NexoAccessState | null = opensNexo === null || nexoOpens === null ? "unverified" : nexoOpens ? nexoAccessState(switches) : null;
  const prepare = access === "lab" ? labPrepareLink(dataset.id, { nexoAccess: true, membersPrepare: false }) : null;
  const share = await releasedWorkbookShare(dataset, !newer.length, opensNexo ?? true);
  const sheet = previewSheetName(query.sheet);
  let preview: Preview | null = null;
  let stored: Buffer | null = null;
  try {
    stored = (await readDatasetWorkbook(dataset)).bytes;
  } catch (error) {
    if (!(error instanceof DataError)) throw error;
    preview = { problem: error.message };
  }
  // The bytes matched their digest: Download Excel serves them even when the preview cannot parse them, and a
  // workbook exceljs cannot read (or that lacks the sheet) is reported in the preview instead of failing the page.
  if (stored) {
    try {
      preview = { sheet: await previewSheet(stored, sheet) };
    } catch (error) {
      preview = { problem: error instanceof Error && /^The stored workbook has no /.test(error.message) ? error.message : "The stored workbook could not be read for the preview. Download Excel to open it." };
    }
  }
  const readable = !!stored;
  const facts: [string, string][] = [
    ["Client", dataset.clientName], ["Order", `${dataset.orderCode}${dataset.orderTitle ? ` · ${dataset.orderTitle}` : ""}`], ["Version", `v${dataset.version} of ${versions.length}`],
    ["Built", `${formatLabInstant(dataset.builtAt)}${dataset.builtBy ? ` · ${dataset.builtBy}` : ""}`],
    ["Source TXT", dataset.provenance.sourceSha256 ?? "not recorded"], ["SCIEX OS", dataset.provenance.sciexOsVersion ?? "not provided"], ["Processing method", dataset.provenance.processingMethod ?? "not provided"],
    ...(dataset.provenance.acceptedAt ? [["Results accepted", formatLabInstant(dataset.provenance.acceptedAt)] as [string, string]] : []),
    ...(dataset.provenance.headers ? [["Abundance headers", dataset.provenance.headers] as [string, string]] : []),
    ["Value type", "raw peak area"],
  ];
  const personOf = (userId: string) => people.find(person => person.userId === userId) ?? demoActors?.find(person => person.userId === userId);
  return <>
    <div className="page-heading">
      <div>
        <h1>Release · {dataset.orderCode} · dataset v{dataset.version}</h1>
        <p><span>{releaseDestination(dataset)}</span>{dataset.status !== "built" && <> · <span className={styles.state} data-status={dataset.status}>{datasetStatusLabels[dataset.status]}</span></>}</p>
      </div>
      <div className="heading-actions" id="release-actions">
        {readable ? <a className="button secondary" href={withBasePath(`/release/${dataset.id}/workbook`)} download>Download Excel</a>
          : <span className="button secondary" aria-disabled="true">Download Excel</span>}
        {dataset.status === "built" && <ActionForm action={releaseDatasetAction} submit={releaseButtonLabel(progress, turn.action)} pendingLabel="Releasing…" disabled={turn.action !== "release"} className={styles.headerForm}>
          <input type="hidden" name="datasetId" value={dataset.id} />
          {demoActors && <input type="hidden" name="actor" value={demoReleaser?.userId ?? ""} />}
        </ActionForm>}
        {dataset.status === "released" && nexo && <a className="button" href={nexo} target="_blank" rel="noreferrer">Open in Nexo</a>}
      </div>
    </div>
    <Banner query={query} view={view} met={progress.met} missing={progress.missing} share={share} access={current ? access : null} current={current} />
    {prepare && <p className="notice" role="status"><strong>{labPrepareTask}.</strong> {dataset.clientName}&apos;s people do not prepare data in Nexo, so they can open this version only after the lab prepares it there. If you already did, nothing else is needed.
      <a className="button secondary" href={prepare} target="_blank" rel="noreferrer">Prepare in Nexo</a></p>}
    {share === "waiting" && !query.released && <WorkbookWaitingNotice orderCode={dataset.orderCode} />}
    {share === "kept" && <WorkbookWaitingNotice orderCode={dataset.orderCode} text={workbookKept} />}
    {dataset.status === "withdrawn" && !query.withdrawn && <p className="notice error" role="status"><strong>Withdrawn{dataset.archivedAt ? ` ${formatLabInstant(dataset.archivedAt)}` : ""}.</strong>{dataset.archivedReason ? ` ${dataset.archivedReason}` : ""}</p>}
    {dataset.status === "superseded" && <p className="notice">{dataset.archivedReason ?? "Superseded"}{dataset.archivedAt ? ` · ${formatLabInstant(dataset.archivedAt)}` : ""}.</p>}

    <div className={styles.releaseGrid}>
      <ExcelPreview id={dataset.id} selected={sheet} preview={preview} sha256={dataset.full.sha256} />

      <div className={styles.side}>
        <section className={styles.card} aria-labelledby="signatures-title">
          <div className={styles.cardHead}><h2 id="signatures-title">Signatures</h2><span className={styles.count}>{progress.counted} of {progress.required}</span></div>
          <div className={styles.cardBody}>
            <ul className={styles.signers} aria-label="Signatures">
              {dataset.signatures.map(item => {
                const person = personOf(item.userId);
                return <li key={item.id} aria-label={`${item.name}, signed`}>
                  <span className={styles.mark} data-state="signed" aria-hidden="true">✓</span>
                  <span><strong>{item.name}</strong>{person ? ` · ${labRoleLabels[person.role]}` : ""}
                    <small>signed {formatLabInstant(item.signedAt)} · {signerRoleLabels[item.role]}{item.note ? ` · "${item.note}"` : ""}{eligible(people.find(p => p.userId === item.userId)) ? "" : " · no longer eligible; kept as evidence"}</small></span>
                </li>;
              })}
              {pending.map(person => <li key={person.userId} aria-label={`${person.name}, ${progress.counted ? "countersign" : "signature"} required`}>
                <span className={styles.mark} data-state="pending" aria-hidden="true">○</span>
                <span><strong>{person.name}</strong> · {labRoleLabels[person.role]}<small>{progress.counted ? "countersign required" : "signature required"}</small></span>
                {canSignAs(person) && <ActionForm action={signDatasetAction} submit="Sign" pendingLabel="Signing…" secondary className={styles.signForm}>
                  <input type="hidden" name="datasetId" value={dataset.id} />
                  {demoActors && <input type="hidden" name="actor" value={person.userId} />}
                  <details className={styles.signDetails}><summary>Role and note</summary>
                    <label>Role<select name="role" defaultValue="reviewed">{signerRoles.map(role => <option key={role} value={role}>{signerRoleLabels[role]}</option>)}</select></label>
                    <label>Note (optional)<input name="note" maxLength={2000} placeholder="What you checked" /></label>
                  </details>
                </ActionForm>}
              </li>)}
            </ul>
            {!dataset.signatures.length && !pending.length && <p className="muted">No signature yet.</p>}
            {(!demoActors || dataset.status !== "built") && <p className={styles.turnNote}>{turn.reason}{turn.action === "release" && (opensNexo === null ? " Releasing freezes this version. Whether the client's people can open it in Nexo could not be verified."
              : opensNexo ? switches?.membersPrepare === false ? " Releasing freezes this version. The client's people can open it in Nexo once the lab has prepared it there."
              : " Releasing freezes this version and lets the client's people open it in Nexo."
              : " Releasing freezes this version. The client cannot open Nexo, so its analysis workbook will wait in Files for the client for your confirmation.")}</p>}
            <p className={styles.rule}>{signersRule(policy.requiredSignatures, dataset.version)}</p>
            <p className={styles.eligible}>Eligible under the current policy: {eligibleNames}.{demoActors ? " Example workspace: each Sign button acts as that demo person." : ""}</p>
          </div>
        </section>

        {dataset.status === "released" && <section className="panel" aria-labelledby="withdraw-title">
          <div className="eyebrow">If this version must be pulled</div>
          <h2 id="withdraw-title">Withdraw</h2>
          <p className="muted">Withdrawing freezes this version as withdrawn, with your reason, for everyone who can see it. The client&apos;s people are emailed the reason (the requester, the client&apos;s admins and members, as for a release).</p>
          <ActionForm action={withdrawDatasetAction} submit="Withdraw" pendingLabel="Withdrawing…" disabled={!canRetire} secondary className={styles.form}>
            <input type="hidden" name="datasetId" value={dataset.id} />
            <ActorField label="Withdraw as" actors={demoActors} defaultActor={demoReleaser?.userId ?? ""} />
            <label>Reason<textarea name="reason" maxLength={2000} required placeholder="Why this version is withdrawn" /></label>
            <label><input type="checkbox" name="hideOrderFiles" /> Also hide this order&apos;s own files from the client (files not attached to a version)</label>
          </ActionForm>
          {newer.length > 0 && <ActionForm action={supersedeDatasetAction} submit="Mark as superseded" pendingLabel="Saving…" disabled={!canRetire} secondary className={styles.form}>
            <input type="hidden" name="datasetId" value={dataset.id} />
            <ActorField label="Supersede as" actors={demoActors} defaultActor={demoReleaser?.userId ?? ""} />
            <label>Superseded by<select name="newDatasetId" defaultValue={newer[newer.length - 1].id}>{newer.map(version => <option key={version.id} value={version.id}>v{version.version} · released</option>)}</select></label>
          </ActionForm>}
        </section>}
      </div>
    </div>

    <div className={`detail-grid ${styles.below}`}>
      <section className="panel" aria-labelledby="manifest-title">
        <div className="eyebrow">Manifest</div>
        <h2 id="manifest-title">Files of this version</h2>
        <p className="muted">The analysis file is what Nexo opens; the companion stays in Admin. Signatures freeze all three digests; the release publishes exactly the recorded analysis file.</p>
        {/* A1-11 y A1-13 (auditoría 2026-12-04): apilada en el teléfono con sus roles escritos, en un marco con nombre. */}
        <div className={styles.scroll} role="region" aria-label="Files of this version (scrolls)" tabIndex={0}><table role="table" className={styles.files} aria-label="Files of this version">
          <thead role="rowgroup"><tr role="row"><th role="columnheader" scope="col">File</th><th role="columnheader" scope="col">Sheets</th><th role="columnheader" scope="col">SHA-256</th><th role="columnheader" scope="col">Size</th></tr></thead>
          <tbody role="rowgroup"><FileRow file={dataset.full} /><FileRow file={dataset.analysis} /><FileRow file={dataset.companion} /></tbody>
        </table></div>
        <dl className="facts">{facts.map(([label, value]) => <div className="fact-row" key={label}><dt>{label}</dt><dd>{label === "Source TXT" && dataset.provenance.sourceSha256 ? <Digest sha={value} label="Source TXT" /> : value}</dd></div>)}</dl>
        <h3 className={styles.subhead} id="exclusions-title">Sample exclusions</h3>
        <ExclusionList exclusions={dataset.exclusions} />
      </section>

      <section className="panel" aria-labelledby="versions-title">
        <div className="eyebrow">This order</div>
        <h2 id="versions-title">Versions</h2>
        <ul className="order-list compact" aria-label="Versions of this order">
          {versions.map(version => <li key={version.id}>{version.id === dataset.id
            ? <span className="order-choice" aria-current="true"><span className="order-code">v{version.version}</span>{datasetStatusLabels[version.status]} · this page</span>
            : <Link className="order-choice" href={`/release/${version.id}`}><span className="order-code">v{version.version}</span>{datasetStatusLabels[version.status]}<small>{version.signatures} signature{version.signatures === 1 ? "" : "s"}{version.releasedAt ? ` · released ${formatLabInstant(version.releasedAt)}` : ""}</small></Link>}
          </li>)}
        </ul>
        <div className={styles.links}>
          <Link className="button secondary" href={`/orders/${dataset.orderCode}`}>Order detail</Link>
          <Link className="button secondary" href="/release">← All releases</Link>
        </div>
      </section>
    </div>
  </>;
}
