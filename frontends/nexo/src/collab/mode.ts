// Real-time collaboration (docs/integration/nexo-collab-plan.md 2.3, flag-off isolation): on only with the build's
// VITE_COLLAB_URL, a ?project=<uuid> to share and no ?collab=0. This module never imports yjs: everything collab is a
// dynamic import behind the decision.
export interface Collab { url: string; project: string }
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function decideCollab({ url, search }: { url?: string; search: string }): Collab | null {
  const params = new URLSearchParams(search), project = params.get('project');
  return url && params.get('collab') !== '0' && project && uuid.test(project) ? { url, project } : null;
}
// Decided once per page load, like readonly.ts.
let decision: Collab | null = null;
export function initCollab(env = { url: import.meta.env.VITE_COLLAB_URL as string | undefined, search: location.search }) {
  decision = decideCollab(env);
}
export const collab = (): Collab | null => decision;

/** Review U12, item 6: whether a dataset open the released-only standalone route refused opens on the project's shared
 *  session instead (collab/session.ts openSharedBoard): only an EXISTING board (`board`, the page's project), only for
 *  lab staff (who keep their boards whatever their source became; the sidecar authorises the connection and rebuilds the
 *  session with the staff reopen read), and only for a source no longer released (dataset_not_found). A fresh load
 *  keeps the released-only check; a client member keeps the refusal (the sidecar would refuse them too). */
// W4e review ASTR1: a client member whose client does not prepare (the API's 403 lab_prepares, which no page's word can
// lift) joins a board the lab prepared on that shared session too: the sidecar admits the person to the project only
// for their own client's workspace and a source they may open. `prepared`: the board has its preparation settings
// (one without them is still the lab's to prepare: the page waits for the lab).
export function opensOnSharedBoard({ board, view, error, prepared = true }: { board: Collab | null; view: string | null; error: unknown; prepared?: boolean }): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return !!board && (view === 'staff' && code === 'dataset_not_found' || view === 'client' && code === 'lab_prepares' && prepared);
}
