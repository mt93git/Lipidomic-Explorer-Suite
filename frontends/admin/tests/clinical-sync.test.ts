// @vitest-environment node
// The automatic clinical workbook sync (0046): one pass of syncOnce with a fake getBytes (a synthetic workbook built
// here, in memory), a fake database (the 0046 functions) and a fake notify. Unchanged does nothing; a new workbook
// applies the non-conflicting values and lists the conflicts by pseudonym and field name; a refused session is
// announced once; Chrome unreachable says so. No cell value reaches a log line. Synthetic data only.
import ExcelJS from "exceljs";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { syncOnce, syncStatusLine, type SyncLine } from "@/lib/data/clinical-sync";
import { getEnvironment } from "@/lib/environment";
import { buildMessage, type NotificationEvent } from "@/lib/notifications";
import { ChromeUnreachable, fetchWorkbookBytes, SessionRefused, workbookCdpConfig, workbookScript } from "@/lib/workbook-cdp";

vi.mock("@/lib/environment", () => ({ getEnvironment: vi.fn() }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: vi.fn() }));
vi.mock("@/lib/data/notifications", () => ({ notifyNow: vi.fn() }));

const STUDY_ID = "00000000-0000-4000-8000-000000000115";
const blank = { disease_category: null, diagnosis: null, age: null, sex: null, hospitalized: null, care_level: null, died_in_hospital: null, days_to_discharge: null };
// The study as admin.clinical_sync_snapshot returns it: SYN-002's age was entered by the lab (38).
const snapshot = {
  study: { id: STUDY_ID, client_id: "c-1", code: "STD004", title: "Synthetic follow-up" }, client_name: "Synthetic Lab Alpha",
  patients: [
    { id: "p-1", code: "SYN-001", status: "pending_clinical", ...blank },
    { id: "p-2", code: "SYN-002", status: "pending_clinical", ...blank, age: 38 },
    { id: "p-3", code: "SYN-003", status: "pending_clinical", ...blank },
  ],
  visits: [{ id: "v-1", patient_id: "p-1", day: 0, collection_time: null, order_id: null, received_at: null }],
};

// Values that must never leave the parser or reach a log line.
const PRIVATE = /MRN-SYN|Synthetic Person|Synthetic history|1931|Type Q|Type R|Type A|\b47\b|\b40\b/;
let workbook: Uint8Array;
beforeAll(async () => {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("Clinical");
  sheet.addRow(["MRN", "Patient ID", "Name", "Birth date", "History", "Disease category", "Age", "Sex"]);
  sheet.addRow(["MRN-SYN-50001", "SYN-001", "Synthetic Person", "1931-02-03", "Synthetic history", "Type A", 47, "F"]);
  sheet.addRow(["MRN-SYN-50002", "SYN-002", "Synthetic Person", null, null, null, 40, "M"]); // age differs from the lab's 38
  sheet.addRow(["MRN-SYN-50003", "SYN-003", null, null, null, "Type Q", null, null]);
  sheet.addRow(["MRN-SYN-50003", "SYN-003", null, null, null, "Type R", null, null]); // two values for one field
  workbook = new Uint8Array(await book.xlsx.writeBuffer());
});

function fakeDb(options: { changed?: boolean; refusedFirst?: boolean } = {}) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  type Answer = { data: unknown; error: { code?: string; message: string } | null };
  const rpc = vi.fn(async (fn: string, args: Record<string, unknown>): Promise<Answer> => {
    calls.push({ fn, args });
    if (fn === "clinical_sync_snapshot") return { data: snapshot, error: null };
    if (fn === "note_clinical_sync") return { data: options.changed ?? true, error: null };
    if (fn === "note_clinical_sync_refused") return { data: options.refusedFirst ?? true, error: null };
    if (fn === "sync_clinical_workbook") return { data: { unchanged: false, completed: [], patients_updated: 2, visits_dated: 0, times_set: 0, conflicts: 1, complete: 0, unknown: 0 }, error: null };
    return { data: null, error: { code: "42883", message: "unknown function" } };
  });
  return { rpc, calls };
}
const env = { CLINICAL_WORKBOOK_STUDY: "STD004" };

beforeEach(() => { vi.mocked(getEnvironment).mockReturnValue({ mock: false, url: "https://db.example.test", anonKey: "anon" }); });

describe("clinical workbook sync, one pass", () => {
  it("is off without CLINICAL_WORKBOOK_STUDY, and an unchanged workbook does nothing", async () => {
    const log = vi.fn(), notify = vi.fn();
    expect(await syncOnce({ env: {}, log, notify })).toEqual({ status: "off" });
    const { rpc, calls } = fakeDb({ changed: false });
    const getBytes = vi.fn(async () => workbook);
    const result = await syncOnce({ env, rpc, getBytes, notify, log });
    expect(result).toEqual({ status: "unchanged", sha: expect.stringMatching(/^[0-9a-f]{12}$/) });
    expect(calls.map(call => call.fn)).toEqual(["clinical_sync_snapshot", "note_clinical_sync"]);
    expect(calls[1].args).toEqual({ p_study_id: STUDY_ID, p_sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(calls[1].args.p_sha256).toMatch(new RegExp(`^${result.sha}`));
    expect(notify).not.toHaveBeenCalled();
    expect(log).toHaveBeenLastCalledWith({ event: "clinical-workbook-sync", status: "unchanged", sha: result.sha });
  });

  it("a changed workbook applies the non-conflicting values and emails the conflicts by pseudonym and field only", async () => {
    const lines: SyncLine[] = [];
    const notify = vi.fn();
    const consoles = [vi.spyOn(console, "log"), vi.spyOn(console, "error"), vi.spyOn(console, "warn"), vi.spyOn(console, "info")];
    const { rpc, calls } = fakeDb({ changed: true });
    const result = await syncOnce({ env, rpc, getBytes: async () => workbook, notify, log: line => lines.push(line) });

    expect(result).toMatchObject({ status: "applied", patientsUpdated: 2, visitsDated: 0, timesSet: 0, conflicts: 2, complete: 0, notified: true });
    const sync = calls.find(call => call.fn === "sync_clinical_workbook")!;
    expect(sync.args.p_study_id).toBe(STUDY_ID);
    const rows = sync.args.p_rows as Record<string, unknown>[];
    expect(rows.find(row => row.patient === "SYN-001")).toMatchObject({ disease_category: "Type A", age: 47, sex: "female" });
    expect(rows.find(row => row.patient === "SYN-003")).toMatchObject({ disease_category: null }); // two values: not applied
    expect(JSON.stringify(rows)).not.toMatch(/MRN-SYN|Synthetic Person|Synthetic history|1931/); // dropped columns never leave the parser

    const event = notify.mock.calls[0][0] as NotificationEvent;
    expect(event).toEqual({ kind: "clinical_workbook_changed", orderId: null, code: "STD004", title: "Synthetic follow-up", clientId: "c-1", clientName: "Synthetic Lab Alpha",
      sync: "applied", patients: 2, visits: 0, times: 0, completed: [], conflicts: [{ patient: "SYN-002", fields: ["Age"] }, { patient: "SYN-003", fields: ["Disease category"] }] });
    expect(JSON.stringify(event)).not.toMatch(PRIVATE);
    const message = buildMessage(event, "https://admin.example.test");
    expect(message.subject).toBe("Clinical workbook synced for STD004");
    expect(message.text).toContain("SYN-002 (Age); SYN-003 (Disease category)");
    expect(message.text).not.toMatch(PRIVATE);

    // The log: one JSON line of counts and a 12-character hash prefix; no cell value anywhere, nothing else printed.
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ event: "clinical-workbook-sync", status: "applied", sha: expect.stringMatching(/^[0-9a-f]{12}$/) });
    expect(JSON.stringify(lines)).not.toMatch(PRIVATE);
    for (const spy of consoles) expect(spy).not.toHaveBeenCalled();
  });

  it("lists the patients made complete", async () => {
    const notify = vi.fn();
    const { rpc } = fakeDb();
    rpc.mockImplementation(async (fn: string) => fn === "sync_clinical_workbook"
      ? { data: { unchanged: false, completed: ["SYN-001"], patients_updated: 1, visits_dated: 1, times_set: 0, conflicts: 0, complete: 1, unknown: 0 }, error: null }
      : { data: fn === "clinical_sync_snapshot" ? snapshot : true, error: null });
    await syncOnce({ env, rpc, getBytes: async () => workbook, notify, log: () => {} });
    const message = buildMessage(notify.mock.calls[0][0] as NotificationEvent, null);
    expect(message.text).toContain("Now complete: SYN-001.");
    expect(message.text).toContain("1 patient updated, 1 visit got its day, 0 collection times set.");
  });

  it("a refused session asks lab staff to sign in again in the RTX browser, once; Chrome unreachable says so", async () => {
    const notify = vi.fn(), lines: SyncLine[] = [];
    const refused = async () => { throw new SessionRefused("SharePoint answered 401"); };
    const first = fakeDb({ refusedFirst: true });
    expect(await syncOnce({ env, rpc: first.rpc, getBytes: refused, notify, log: line => lines.push(line) })).toEqual({ status: "session_refused", notified: true });
    expect(first.calls.map(call => call.fn)).toEqual(["clinical_sync_snapshot", "note_clinical_sync_refused"]);
    const event = notify.mock.calls[0][0] as NotificationEvent;
    expect(event).toMatchObject({ kind: "clinical_workbook_changed", sync: "session_refused", code: "STD004" });
    expect(buildMessage(event, null).subject).toBe("Clinical workbook: sign in again in the RTX browser");

    const again = fakeDb({ refusedFirst: false });
    expect(await syncOnce({ env, rpc: again.rpc, getBytes: refused, notify, log: () => {} })).toEqual({ status: "session_refused", notified: false });
    expect(notify).toHaveBeenCalledTimes(1);

    const down = fakeDb();
    expect(await syncOnce({ env, rpc: down.rpc, getBytes: async () => { throw new ChromeUnreachable("no answer"); }, notify, log: () => {} })).toEqual({ status: "chrome_unreachable" });
    expect(down.calls.map(call => call.fn)).toEqual(["clinical_sync_snapshot"]);
    expect(lines).toEqual([{ event: "clinical-workbook-sync", status: "session_refused", notified: true }]);
  });
});

describe("the workbook through the RTX's Chrome (fake CDP: no browser, no network)", () => {
  const cdpEnv = { CLINICAL_WORKBOOK_SITE: "https://synthetic-my.sharepoint.com/personal/synthetic_person_example", CLINICAL_WORKBOOK_FILE_ID: "0A1B2C3D-0000-4000-8000-000000000001" };

  it("checks the site and the file id before they reach the page script", () => {
    expect(workbookCdpConfig(cdpEnv)).toEqual({ cdp: "http://127.0.0.1:9334", origin: "https://synthetic-my.sharepoint.com", site: "/personal/synthetic_person_example", fileId: cdpEnv.CLINICAL_WORKBOOK_FILE_ID });
    expect(() => workbookCdpConfig({ ...cdpEnv, CLINICAL_WORKBOOK_FILE_ID: "x'); alert(1); ('" })).toThrow(/GUID/);
    expect(() => workbookCdpConfig({ ...cdpEnv, CLINICAL_WORKBOOK_SITE: "https://evil.example.com/personal/a" })).toThrow(/sharepoint/);
    expect(() => workbookCdpConfig({ CLINICAL_WORKBOOK_FILE_ID: cdpEnv.CLINICAL_WORKBOOK_FILE_ID })).toThrow(/CLINICAL_WORKBOOK_SITE/);
    const script = workbookScript(workbookCdpConfig(cdpEnv));
    expect(script).toContain(`"/personal/synthetic_person_example/_api/web/GetFileById('${cdpEnv.CLINICAL_WORKBOOK_FILE_ID}')/$value"`);
    expect(script).toContain("credentials: 'include'");
    expect(script).toContain(String(20 * 1024 * 1024));
  });

  function fakeChrome(tabs: { type: string; url: string }[], answer: object) {
    const fetch = vi.fn(async () => new Response(JSON.stringify(tabs.map(tab => ({ ...tab, webSocketDebuggerUrl: "ws://127.0.0.1:9334/devtools/page/1" })))));
    class Socket {
      onopen?: () => void; onerror?: () => void; onmessage?: (event: { data: string }) => void;
      constructor() { setTimeout(() => this.onopen?.(), 0); }
      send(raw: string) {
        const { id, method } = JSON.parse(raw) as { id: number; method: string };
        expect(method).toBe("Runtime.evaluate");
        setTimeout(() => this.onmessage?.({ data: JSON.stringify({ id, result: { result: { value: JSON.stringify(answer) } } }) }), 0);
      }
      close() {}
    }
    return { fetch: fetch as unknown as typeof globalThis.fetch, WebSocket: Socket as unknown as typeof globalThis.WebSocket };
  }
  const tab = { type: "page", url: "https://synthetic-my.sharepoint.com/personal/synthetic_person_example/_layouts/15/onedrive.aspx" };

  it("returns the bytes the page fetched; 401 or no SharePoint tab is SessionRefused; no answer is ChromeUnreachable", async () => {
    const bytes = new Uint8Array([80, 75, 3, 4, 1, 2, 3]);
    const read = await fetchWorkbookBytes(cdpEnv, fakeChrome([tab], { b64: Buffer.from(bytes).toString("base64"), modified: "Mon, 30 Nov 2026 10:00:00 GMT" }));
    expect(read).toEqual({ bytes, modified: "Mon, 30 Nov 2026 10:00:00 GMT" });
    await expect(fetchWorkbookBytes(cdpEnv, fakeChrome([tab], { status: 401 }))).rejects.toBeInstanceOf(SessionRefused);
    await expect(fetchWorkbookBytes(cdpEnv, fakeChrome([{ type: "page", url: "https://login.example.test/" }], {}))).rejects.toBeInstanceOf(SessionRefused);
    await expect(fetchWorkbookBytes(cdpEnv, fakeChrome([tab], { status: 413 }))).rejects.toThrow(/20 MB/);
    await expect(fetchWorkbookBytes(cdpEnv, { fetch: (async () => { throw new TypeError("connect refused"); }) as unknown as typeof fetch })).rejects.toBeInstanceOf(ChromeUnreachable);
  });
});

describe("the workbook page's status line", () => {
  it("says whether the sync is set up, stopped on a refused session, or when it last ran and what it did", () => {
    const on = { configured: true, refusedSince: null };
    expect(syncStatusLine({ configured: false, checkedAt: null, refusedSince: null, syncAppliedAt: null })).toBe("Automatic sync: not set up yet");
    expect(syncStatusLine({ ...on, refusedSince: "2026-11-30T15:00:00Z", checkedAt: "2026-11-30T13:00:00Z", syncAppliedAt: null })).toBe("Automatic sync stopped: sign in again in the RTX browser");
    expect(syncStatusLine({ ...on, checkedAt: "2026-11-30T19:00:00Z", syncAppliedAt: "2026-11-30T19:00:02Z" })).toBe("Synced automatically every hour · last sync Nov 30, 2026, 14:00 EST · changes applied");
    expect(syncStatusLine({ ...on, checkedAt: "2026-11-30T20:00:00Z", syncAppliedAt: "2026-11-30T19:00:02Z" })).toBe("Synced automatically every hour · last sync Nov 30, 2026, 15:00 EST · no change");
  });
});
