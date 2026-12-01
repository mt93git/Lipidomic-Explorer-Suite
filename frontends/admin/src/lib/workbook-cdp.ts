import "server-only";

// The clinical workbook through the lab's open, signed-in Chrome on the RTX (the Behaviour Atlas's OneDrive pattern):
// that Chrome listens for the DevTools protocol (CDP) on WORKBOOK_CDP_URL. A page script runs INSIDE its SharePoint tab
// and fetches the file by its id with the session the person opened there (credentials: "include"): no token, no
// password and no path lives on this server. The file comes back base64-encoded to memory only; it is never written to
// disk, the database or a log, and the errors below name a status, never a URL with the file or a byte of it.
// The site and the file id come from the environment only (they name a person's OneDrive): nothing of them is in the code.

export class SessionRefused extends Error { name = "SessionRefused"; }
export class ChromeUnreachable extends Error { name = "ChromeUnreachable"; }

type Env = Record<string, string | undefined>;
export const MAX_SYNC_BYTES = 20 * 1024 * 1024;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SITE = /^\/(personal|sites|teams)\/[A-Za-z0-9_.-]+$/;

// origin: the SharePoint tab's origin (https://<tenant>.sharepoint.com); site: its path (/personal/<name>).
export type WorkbookCdpConfig = { cdp: string; origin: string; site: string; fileId: string };

// The configuration, checked before anything goes into the page script. CLINICAL_WORKBOOK_SITE is the OneDrive site's
// address, https://<tenant>.sharepoint.com/personal/<name> (or /sites/<name>); CLINICAL_WORKBOOK_FILE_ID must be a GUID.
export function workbookCdpConfig(env: Env = process.env): WorkbookCdpConfig {
  const cdp = env.WORKBOOK_CDP_URL?.trim() || "http://127.0.0.1:9334";
  const fileId = env.CLINICAL_WORKBOOK_FILE_ID?.trim() ?? "";
  if (!GUID.test(fileId)) throw new Error("CLINICAL_WORKBOOK_FILE_ID is not set to a GUID");
  let site: URL;
  try { site = new URL(env.CLINICAL_WORKBOOK_SITE?.trim() ?? ""); } catch { throw new Error("CLINICAL_WORKBOOK_SITE is not set to the OneDrive site's address"); }
  const path = site.pathname.replace(/\/+$/, "");
  if (site.protocol !== "https:" || !site.hostname.endsWith(".sharepoint.com") || site.port || site.search || site.hash || !SITE.test(path)) {
    throw new Error("CLINICAL_WORKBOOK_SITE is not an https://<tenant>.sharepoint.com/personal/<name> address");
  }
  return { cdp: cdp.replace(/\/+$/, ""), origin: site.origin, site: path, fileId };
}

// The page script: GetFileById(...)/$value with the tab's session; refuses more than 20 MB; answers {b64, modified}
// or {status}. Only checked values are interpolated, through JSON.stringify.
export function workbookScript(config: Pick<WorkbookCdpConfig, "site" | "fileId">): string {
  const url = `${config.site}/_api/web/GetFileById('${config.fileId}')/$value`;
  return `(async () => {
  try {
    const r = await fetch(${JSON.stringify(url)}, { credentials: 'include', cache: 'no-store' });
    if (!r.ok) return JSON.stringify({ status: r.status });
    const size = Number(r.headers.get('content-length') || 0);
    if (size > ${MAX_SYNC_BYTES}) return JSON.stringify({ status: 413 });
    const buf = new Uint8Array(await r.arrayBuffer());
    if (buf.byteLength > ${MAX_SYNC_BYTES}) return JSON.stringify({ status: 413 });
    let bin = '';
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
    return JSON.stringify({ b64: btoa(bin), modified: r.headers.get('last-modified') });
  } catch (e) { return JSON.stringify({ status: 0 }); }
})()`;
}

type Target = { type: string; url: string; webSocketDebuggerUrl: string };
type Deps = { fetch?: typeof fetch; WebSocket?: typeof WebSocket };

async function sharepointTab(cdp: string, origin: string, deps: Deps): Promise<Target> {
  let tabs: Target[];
  try {
    const response = await (deps.fetch ?? fetch)(`${cdp}/json/list`, { signal: AbortSignal.timeout(5000) });
    tabs = (await response.json()) as Target[];
  } catch {
    throw new ChromeUnreachable("Chrome on the RTX does not answer on its debugging port");
  }
  const tab = tabs.find(item => item.type === "page" && item.url.startsWith(`${origin}/`));
  // No SharePoint tab (for example the sign-in page is showing): the session has to be opened again.
  if (!tab) throw new SessionRefused("no signed-in SharePoint tab is open");
  return tab;
}

async function evaluate(tab: Target, expression: string, deps: Deps, timeoutMs = 120_000): Promise<string> {
  const Socket = deps.WebSocket ?? WebSocket;
  const ws = new Socket(tab.webSocketDebuggerUrl);
  try {
    await new Promise<void>((resolve, reject) => {
      ws.onopen = () => resolve();
      ws.onerror = () => reject(new ChromeUnreachable("the debugging connection to Chrome failed"));
    });
    const reply = new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("the page script timed out")), timeoutMs);
      ws.onmessage = event => {
        const message = JSON.parse(String(event.data)) as { id?: number; result?: { result?: { value?: unknown }; exceptionDetails?: unknown } };
        if (message.id !== 1) return;
        clearTimeout(timer);
        if (message.result?.exceptionDetails) reject(new Error("the page script failed"));
        else resolve(String(message.result?.result?.value ?? ""));
      };
    });
    ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
    return await reply;
  } finally {
    ws.close();
  }
}

// The workbook's bytes, in memory. 401/403 (or no SharePoint tab): SessionRefused; no answer from Chrome:
// ChromeUnreachable; anything else: an Error naming the status.
export async function fetchWorkbookBytes(env: Env = process.env, deps: Deps = {}): Promise<{ bytes: Uint8Array; modified: string | null }> {
  const config = workbookCdpConfig(env);
  const tab = await sharepointTab(config.cdp, config.origin, deps);
  const answer = JSON.parse(await evaluate(tab, workbookScript(config), deps)) as { b64?: string; modified?: string | null; status?: number };
  if (answer.b64 !== undefined) {
    const bytes = new Uint8Array(Buffer.from(answer.b64, "base64"));
    if (bytes.byteLength > MAX_SYNC_BYTES) throw new Error("the workbook is larger than 20 MB");
    return { bytes, modified: answer.modified ?? null };
  }
  if (answer.status === 401 || answer.status === 403) throw new SessionRefused(`SharePoint answered ${answer.status}`);
  if (answer.status === 413) throw new Error("the workbook is larger than 20 MB");
  throw new Error(`SharePoint answered ${answer.status ?? "nothing"}`);
}
