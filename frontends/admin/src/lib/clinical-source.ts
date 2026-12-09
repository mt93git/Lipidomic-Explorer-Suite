// A client's clinical metadata source (0047): where the clinicians fill each patient's clinical fields. The only kind
// for now is the hospital workbook, read hourly through the lab's signed-in browser (lib/workbook-cdp.ts): its
// SharePoint site address and the file's GUID, set on the client page by a lab Owner or Admin. Pure functions; the data
// layer is data/clinical-source.ts. Same rules as admin.set_client_clinical_source and admin.sharepoint_site_ok.
// setBy: the name of the lab staff member who saved it last (null when unknown).
export type ClinicalSource = { clientId: string; kind: "hospital_workbook"; site: string; fileId: string; enabled: boolean; setAt: string | null; setBy?: string | null };

export const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SITE = /^https:\/\/([A-Za-z0-9-]+\.)+sharepoint\.com\/(personal|sites|teams)\/[A-Za-z0-9_.-]+$/;

// The site without a trailing slash, or null when it is not https://<tenant>.sharepoint.com/(personal|sites|teams)/<name>.
export function clinicalSourceSite(site: string | null | undefined): string | null {
  const clean = (site ?? "").trim().replace(/\/+$/, "");
  return clean.length <= 300 && SITE.test(clean) ? clean : null;
}

// The checked site and file ID (lower case), or the first problem in words for the form.
export function clinicalSourceInput(site: string, fileId: string): { site: string; fileId: string } | { error: string } {
  const cleanSite = clinicalSourceSite(site);
  if (!cleanSite) return { error: "The site must be the workbook's SharePoint address, https://<tenant>.sharepoint.com/personal/<name> (or /sites/<name>)." };
  const file = fileId.trim().toLowerCase();
  if (!GUID.test(file)) return { error: "The file ID must be the workbook's GUID, like 0a1b2c3d-0000-4000-8000-000000000001." };
  return { site: cleanSite, fileId: file };
}

// What the client page and the clinical page say about the sync: the source (or none), and from
// admin.client_clinical_sync / admin.clinical_workbook (lab staff read both): the last good read, since when the browser's
// session is refused, and the last workbook the sync applied (applied_by NULL).
// rowsTruncated (0069, risk 23): the last read stopped at the reader's row limit (WORKBOOK_ROW_LIMIT).
export type SyncState = { source: ClinicalSource | null; checkedAt: string | null; refusedSince: string | null; syncAppliedAt: string | null; rowsTruncated?: boolean };

// Rows of a workbook's sheet read (lib/clinical-workbook.ts): a longer sheet is read up to here, and says so.
export const WORKBOOK_ROW_LIMIT = 5000;
// 0069 (risk 14): the hourly sync's last good read (the later of checked_at and the sync's applied_at) older than this is
// said in amber: a run that failed stamps nothing, so "no change" alone could hide hours of failures.
export const STALE_AFTER_MS = 2 * 60 * 60 * 1000;
export const STALE_READ = "Last good read more than 2 hours ago";
export const ROWS_CUT = `Only the first ${WORKBOOK_ROW_LIMIT} rows of the workbook were read`;
// ASTR35 (0070): never a good read, more than 2 hours after the source was set (setAt): a sync failing since it was
// turned on is warned about too.
export const NEVER_GOOD_READ = "No good read in the 2 hours since the sync was set up";
// ASTR35 (0071): the reads of this source only: a read or an apply from before the source was last set (setAt: a new
// workbook, or the sync turned on again) belongs to the previous one and is never shown as this one's.
function currentReads(state: SyncState): { checkedAt: string | null; syncAppliedAt: string | null } {
  const since = state.source?.setAt ? Date.parse(state.source.setAt) : NaN;
  const own = (value: string | null) => value && (!Number.isFinite(since) || Date.parse(value) >= since) ? value : null;
  return { checkedAt: own(state.checkedAt), syncAppliedAt: own(state.syncAppliedAt) };
}
// The amber notes after the status line (none while the sync is not on): the last good read is old (or there was none
// since the source was set), the last read was cut.
export function syncWarnings(state: SyncState, now = Date.now()): string[] {
  if (!state.source?.enabled) return [];
  const own = currentReads(state);
  const reads = [own.checkedAt, own.syncAppliedAt].map(value => value ? Date.parse(value) : NaN).filter(Number.isFinite);
  const last = reads.length ? Math.max(...reads) : NaN;
  const since = Number.isFinite(last) ? last : state.source.setAt ? Date.parse(state.source.setAt) : NaN;
  return [
    ...(Number.isFinite(since) && now - since > STALE_AFTER_MS ? [Number.isFinite(last) ? STALE_READ : NEVER_GOOD_READ] : []),
    ...(state.rowsTruncated && reads.length ? [ROWS_CUT] : []),
  ];
}

// "Synced automatically every hour · last sync Nov 30, 2026, 14:00 EST · no change", "Automatic sync: not set up yet",
// "Automatic sync: off", or "Automatic sync stopped: sign in again in the RTX browser" while the browser's session is
// refused. A run that applied the workbook stamps checked_at with applied_at (0069: the same instant), so the last sync is the later of the
// two; they are compared as instants (the database may write them with other offsets). when: formats an instant.
export function syncStatusLine(state: SyncState, when: (iso: string) => string): string {
  if (!state.source) return "Automatic sync: not set up yet";
  if (!state.source.enabled) return "Automatic sync: off";
  if (state.refusedSince) return "Automatic sync stopped: sign in again in the RTX browser";
  const own = currentReads(state);
  if (!own.checkedAt) return "Synced automatically every hour · no sync yet";
  const checked = Date.parse(own.checkedAt);
  const applied = own.syncAppliedAt ? Date.parse(own.syncAppliedAt) : NaN;
  const changed = applied >= checked;
  return `Synced automatically every hour · last sync ${when(changed ? own.syncAppliedAt! : own.checkedAt)} · ${changed ? "changes applied" : "no change"}`;
}
