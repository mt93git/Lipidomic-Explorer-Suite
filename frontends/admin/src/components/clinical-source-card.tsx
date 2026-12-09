import Link from "@/components/app-link";
import { setClinicalSourceAction } from "@/app/(workspace)/clients/actions";
import { ActionForm } from "@/app/(workspace)/release/action-form";
import { syncStatusLine, syncWarnings, type SyncState } from "@/lib/clinical-source";
import { formatLabInstant } from "@/lib/lab-time";

// "Clinical metadata source" on the client page (0047): where this client's patients' clinical fields come from. The
// only kind is the hospital workbook, read hourly through the lab's signed-in browser on the RTX: whenever the clinicians
// fill a patient there, the next sync brings it here by itself. A lab Owner or Admin sets the workbook's SharePoint site
// and file ID and turns the sync on or off; everyone on the lab staff sees the status and the last sync.
export function ClinicalSourceCard({ clientId, clientName, state, canEdit, className, formClassName }:
  { clientId: string; clientName: string; state: SyncState | null; canEdit: boolean; className?: string; formClassName?: string }) {
  if (!state) return <section className={className} aria-labelledby="clinical-source"><h2 id="clinical-source">Clinical metadata source</h2><p className="muted">The clinical metadata source could not be read.</p></section>;
  const source = state.source;
  return <section className={className} aria-labelledby="clinical-source"><h2 id="clinical-source">Clinical metadata source</h2>
    <div>
      <p>Hospital workbook read through the lab browser. When the clinicians fill a patient of {clientName} in it, the hourly sync brings the approved fields here; no other column, name or date is ever stored.</p>
      <SyncStatusLine state={state} testId="clinical-source-status" />
      {source && <dl className="facts">
        <div className="fact-row"><dt>Site</dt><dd className="mono">{source.site}</dd></div>
        <div className="fact-row"><dt>File ID</dt><dd className="mono">{source.fileId}</dd></div>
        {source.setAt && <div className="fact-row"><dt>Saved</dt><dd>on {formatLabInstant(source.setAt)}{source.setBy ? ` by ${source.setBy}` : ""}</dd></div>}
      </dl>}
      {canEdit
        ? <ActionForm action={setClinicalSourceAction} submit={source ? "Save source" : "Set source"} pendingLabel="Saving…" secondary keepValues className={formClassName}>
          <input type="hidden" name="clientId" value={clientId} />
          <label className="field"><span className="field-label">Workbook site (SharePoint)</span>
            <input name="site" required defaultValue={source?.site ?? ""} placeholder="https://<tenant>.sharepoint.com/personal/<name>" inputMode="url" autoComplete="off" /></label>
          <label className="field"><span className="field-label">Workbook file ID (GUID)</span>
            <input name="fileId" required defaultValue={source?.fileId ?? ""} placeholder="0a1b2c3d-0000-4000-8000-000000000001" className="mono" autoComplete="off" /></label>
          <label style={{ display: "flex", gap: 8, alignItems: "center" }}><input type="checkbox" name="enabled" defaultChecked={source ? source.enabled : true} /> Sync automatically every hour</label>
        </ActionForm>
        : <p className="muted">Only a lab Owner or Admin can set the clinical metadata source.</p>}
      <p><Link href={`/clients/${encodeURIComponent(clientId)}/clinical`}>Clinical workbook: status and manual upload →</Link></p>
    </div>
  </section>;
}

// The sync's status line, with its amber notes (0069, risks 14 and 23): the last good read is more than 2 hours old, the
// last read stopped at the row limit. now: for tests.
export function SyncStatusLine({ state, testId, now }: { state: SyncState; testId?: string; now?: number }) {
  return <p className="notice" role="status" data-testid={testId}>{syncStatusLine(state, formatLabInstant)}
    {syncWarnings(state, now).map(warning => <span key={warning}> <span className="status-pill" data-tone="wait">{warning}</span></span>)}</p>;
}
