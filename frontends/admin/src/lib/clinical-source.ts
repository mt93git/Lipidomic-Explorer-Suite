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
export type SyncState = { source: ClinicalSource | null; checkedAt: string | null; refusedSince: string | null; syncAppliedAt: string | null };

// "Synced automatically every hour · last sync Nov 30, 2026, 14:00 EST · no change", "Automatic sync: not set up yet",
// "Automatic sync: off", or "Automatic sync stopped: sign in again in the RTX browser" while the browser's session is
// refused. A run that applied the workbook stamps checked_at just before applied_at, so the last sync is the later of the
// two; they are compared as instants (the database may write them with other offsets). when: formats an instant.
export function syncStatusLine(state: SyncState, when: (iso: string) => string): string {
  if (!state.source) return "Automatic sync: not set up yet";
  if (!state.source.enabled) return "Automatic sync: off";
  if (state.refusedSince) return "Automatic sync stopped: sign in again in the RTX browser";
  if (!state.checkedAt) return "Synced automatically every hour · no sync yet";
  const checked = Date.parse(state.checkedAt);
  const applied = state.syncAppliedAt ? Date.parse(state.syncAppliedAt) : NaN;
  const changed = applied >= checked;
  return `Synced automatically every hour · last sync ${when(changed ? state.syncAppliedAt! : state.checkedAt)} · ${changed ? "changes applied" : "no change"}`;
}
