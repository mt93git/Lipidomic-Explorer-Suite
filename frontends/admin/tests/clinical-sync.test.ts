// @vitest-environment node
// The automatic clinical workbook sync (0046; per client source since 0047): one pass of syncOnce with a fake getBytes
// (synthetic workbooks built here, in memory), a fake database (the 0047 service-role functions) and a fake notify. It
// runs once per client whose source is on, with that source's site and file; unchanged does nothing; a new workbook
// applies the non-conflicting values to the client's patients and lists the conflicts by pseudonym and field name; a
// refused session is announced once; Chrome unreachable says so; one client's failure does not stop another's. No cell
// value reaches a log line. Synthetic data only.
import ExcelJS from "exceljs";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { syncStatusLine as statusLine, type SyncState } from "@/lib/clinical-source";
import { syncOnce, type SyncLine } from "@/lib/data/clinical-sync";
import { getEnvironment } from "@/lib/environment";
import { formatLabInstant } from "@/lib/lab-time";
import { buildMessage, type NotificationEvent } from "@/lib/notifications";
import { ChromeUnreachable, fetchWorkbookBytes, SessionRefused, workbookCdpConfig, workbookScript } from "@/lib/workbook-cdp";

vi.mock("@/lib/environment", () => ({ getEnvironment: vi.fn() }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: vi.fn() }));
vi.mock("@/lib/data/notifications", () => ({ drainOutbox: vi.fn() }));

const A = "00000000-0000-4000-8000-000000000100", B = "00000000-0000-4000-8000-000000000200";
// Two clients' sources as admin.client_clinical_source holds them; B's is off.
const SOURCES = [
  { client_id: A, client_name: "Synthetic Lab Alpha", site: "https://synthetic-my.sharepoint.com/personal/synthetic_alpha", file_id: "0a1b2c3d-0000-4000-8000-000000000001", enabled: true },
  { client_id: B, client_name: "Synthetic Company Beta", site: "https://synthetic-my.sharepoint.com/personal/synthetic_beta", file_id: "0a1b2c3d-0000-4000-8000-000000000002", enabled: false },
];
const blank = { disease_category: null, diagnosis: null, age: null, sex: null, hospitalized: null, care_level: null, died_in_hospital: null, days_to_discharge: null };
// Client A as admin.clinical_sync_snapshot returns it: its patients, whichever studies their samples went to; SYN-002's
// age was entered by the lab (38).
const snapshot = {
  client: { id: A, name: "Synthetic Lab Alpha" },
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

// The 0047 functions: clinical_sync_sources lists the sources that are on (as the database does); the rest answer for
// client A, and record their arguments.
const OUTBOX = "00000000-0000-4000-8000-0000000000cc";
function fakeDb(options: { changed?: boolean; refusedFirst?: boolean; sources?: typeof SOURCES; snapshot?: Record<string, unknown> } = {}) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  type Answer = { data: unknown; error: { code?: string; message: string } | null };
  const rpc = vi.fn(async (fn: string, args: Record<string, unknown>): Promise<Answer> => {
    calls.push({ fn, args });
    if (fn === "clinical_sync_sources") return { data: (options.sources ?? SOURCES).filter(item => item.enabled).map(({ client_id, client_name, site, file_id }) => ({ client_id, client_name, site, file_id })), error: null };
    if (fn === "clinical_sync_snapshot") return { data: args.p_client_id === A ? options.snapshot ?? snapshot : null, error: null };
    if (fn === "note_clinical_sync") return { data: options.changed ?? true, error: null };
    // 0086 (ASTR11): the first refusal's outbox row, null after.
    if (fn === "queue_clinical_sync_refused") return { data: options.refusedFirst ?? true ? "00000000-0000-4000-8000-0000000000bb" : null, error: null };
    // 0069: the row-limit flag after each read (risk 23) and the good read that needed no apply (risk 14).
    if (fn === "note_clinical_sync_rows" || fn === "note_clinical_sync_ok") return { data: null, error: null };
    // 0087 (ASTR1, ASTR9): the apply and its email by reference, in one transaction: outbox is the row it queued.
    if (fn === "sync_clinical_workbook_notify") return { data: { unchanged: false, completed: [], patients_updated: 2, visits_dated: 0, times_set: 0, conflicts: 1, complete: 0, unknown: 0, outbox: OUTBOX }, error: null };
    return { data: null, error: { code: "42883", message: "unknown function" } };
  });
  return { rpc, calls };
}

beforeEach(() => { vi.mocked(getEnvironment).mockReturnValue({ mock: false, url: "https://db.example.test", anonKey: "anon" }); });

describe("clinical workbook sync, the same workbook read again", () => {
  it("is applied again when a patient registered after it has fields to fill, and says so once", async () => {
    const send = vi.fn();
    const lines: SyncLine[] = [];
    // The workbook has not changed (changed: false), but SYN-001 and SYN-003 were registered after it was applied.
    const { rpc, calls } = fakeDb({ changed: false });
    const result = await syncOnce({ rpc, getBytes: async () => workbook, send, log: line => lines.push(line) });
    expect(result.status).toBe("applied");
    const sync = calls.find(call => call.fn === "sync_clinical_workbook_notify")!;
    expect(sync.args).toMatchObject({ p_client_id: A, p_force: true, p_sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect((sync.args.p_rows as Record<string, unknown>[]).find(row => row.patient === "SYN-001")).toMatchObject({ disease_category: "Type A", age: 47 });
    expect(send).toHaveBeenCalledWith(OUTBOX);
    expect(JSON.stringify(lines)).not.toMatch(PRIVATE);
  });

  it("stays unchanged when the database says the second application changed nothing", async () => {
    const send = vi.fn();
    const base = fakeDb({ changed: false });
    const rpc = vi.fn(async (fn: string, args: Record<string, unknown>) => fn === "sync_clinical_workbook_notify" ? { data: { unchanged: true }, error: null } : base.rpc(fn, args));
    const result = await syncOnce({ rpc, getBytes: async () => workbook, send, log: vi.fn() });
    expect(result).toEqual({ status: "unchanged", clients: [{ clientId: A, status: "unchanged", sha: expect.stringMatching(/^[0-9a-f]{12}$/) }] });
    expect(send).not.toHaveBeenCalled();
  });

  it("does not announce again the conflicts of a workbook that did not change", async () => {
    const send = vi.fn();
    // Nothing to fill but the application fills one collection time: applied, announced for the time, not for the old conflicts.
    const base = fakeDb({ changed: false });
    const rpc = vi.fn(async (fn: string, args: Record<string, unknown>) => fn === "sync_clinical_workbook_notify"
      ? { data: { unchanged: false, completed: [], patients_updated: 0, visits_dated: 0, times_set: 0, conflicts: 2, complete: 0, unknown: 0 }, error: null } : base.rpc(fn, args));
    const result = await syncOnce({ rpc, getBytes: async () => workbook, send, log: vi.fn() });
    expect(result.clients[0]).toMatchObject({ status: "applied", notified: false });
    expect(send).not.toHaveBeenCalled();
  });
});

describe("clinical workbook sync, one pass", () => {
  it("runs per source that is on (two clients, one on): reads that client's workbook once; an unchanged workbook with nothing left to fill writes nothing", async () => {
    const log = vi.fn(), send = vi.fn();
    // Every patient already holds what the workbook gives it (SYN-002's age and SYN-003's category stay as conflicts).
    const filled = { ...snapshot, patients: [
      { ...snapshot.patients[0], disease_category: "Type A", age: 47, sex: "female" },
      { ...snapshot.patients[1], sex: "male" },
      snapshot.patients[2],
    ] };
    const { rpc, calls } = fakeDb({ changed: false, snapshot: filled });
    const getBytes = vi.fn(async () => workbook);
    const result = await syncOnce({ env: {}, rpc, getBytes, send, log });
    expect(result).toEqual({ status: "unchanged", clients: [{ clientId: A, status: "unchanged", sha: expect.stringMatching(/^[0-9a-f]{12}$/) }] });
    expect(getBytes).toHaveBeenCalledTimes(1);
    expect(getBytes).toHaveBeenCalledWith({ site: SOURCES[0].site, fileId: SOURCES[0].file_id }); // B's workbook is never read
    // 0069: the read's row-limit flag (risk 23), and the good read stamped only now, nothing being left to apply (risk 14).
    expect(calls.map(call => call.fn)).toEqual(["clinical_sync_sources", "note_clinical_sync", "clinical_sync_snapshot", "note_clinical_sync_rows", "note_clinical_sync_ok"]);
    expect(calls[3].args).toEqual({ p_client_id: A, p_truncated: false });
    expect(calls[4].args).toEqual({ p_client_id: A });
    expect(calls[1].args).toEqual({ p_client_id: A, p_sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(send).not.toHaveBeenCalled();
    expect(log).toHaveBeenLastCalledWith({ event: "clinical-workbook-sync", clientId: A, status: "unchanged", sha: result.clients[0].sha });

    // No source on: off, nothing read. Demo mode: off.
    const none = fakeDb({ sources: SOURCES.map(item => ({ ...item, enabled: false })) });
    expect(await syncOnce({ rpc: none.rpc, getBytes, send, log })).toEqual({ status: "off", clients: [] });
    vi.mocked(getEnvironment).mockReturnValue({ mock: true, url: "", anonKey: "" });
    expect(await syncOnce({ rpc: none.rpc, getBytes, send, log })).toEqual({ status: "off", clients: [] });
    expect(getBytes).toHaveBeenCalledTimes(1);
  });

  it("a changed workbook applies the non-conflicting values to the client's patients and emails the conflicts by pseudonym and field only", async () => {
    const lines: SyncLine[] = [];
    const send = vi.fn();
    const consoles = [vi.spyOn(console, "log"), vi.spyOn(console, "error"), vi.spyOn(console, "warn"), vi.spyOn(console, "info")];
    const { rpc, calls } = fakeDb({ changed: true });
    const result = await syncOnce({ rpc, getBytes: async () => workbook, send, log: line => lines.push(line) });

    expect(result.status).toBe("applied");
    expect(result.clients).toEqual([expect.objectContaining({ clientId: A, status: "applied", patientsUpdated: 2, visitsDated: 0, timesSet: 0, conflicts: 2, complete: 0, notified: true })]);
    const sync = calls.find(call => call.fn === "sync_clinical_workbook_notify")!;
    expect(sync.args.p_client_id).toBe(A);
    expect(sync.args.p_force).toBe(false); // a new workbook is applied as always
    const rows = sync.args.p_rows as Record<string, unknown>[];
    expect(rows.find(row => row.patient === "SYN-001")).toMatchObject({ disease_category: "Type A", age: 47, sex: "female" });
    expect(rows.find(row => row.patient === "SYN-003")).toMatchObject({ disease_category: null }); // two values: not applied
    expect(JSON.stringify(rows)).not.toMatch(/MRN-SYN|Synthetic Person|Synthetic history|1931/); // dropped columns never leave the parser

    // 0087 (ASTR9): the conflicts go to the database with the apply, by pseudonym and field name only; the database keeps
    // patient ids and field names, and the email (built when sent) is the one below, its code the client id (ASTR13).
    expect(sync.args.p_conflicts).toEqual([{ patient: "SYN-002", fields: ["Age"] }, { patient: "SYN-003", fields: ["Disease category"] }]);
    expect(send).toHaveBeenCalledWith(OUTBOX);
    const event: NotificationEvent = { kind: "clinical_workbook_changed", orderId: null, code: A, clientId: A, clientName: "Synthetic Lab Alpha",
      sync: "applied", patients: 2, visits: 0, times: 0, completed: [], conflicts: [{ patient: "SYN-002", fields: ["Age"] }, { patient: "SYN-003", fields: ["Disease category"] }], completedMore: 0, conflictsMore: 0 };
    expect(JSON.stringify(sync.args.p_conflicts)).not.toMatch(PRIVATE);
    const message = buildMessage(event, "https://admin.example.test");
    expect(message.subject).toBe("Clinical workbook synced for Synthetic Lab Alpha");
    expect(message.text).toContain("SYN-002 (Age); SYN-003 (Disease category)");
    expect(message.text).toContain(`/clients/${A}/clinical`);
    expect(message.text).not.toMatch(PRIVATE);

    // The log: one JSON line per client, of counts and a 12-character hash prefix; no cell value, nothing else printed.
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ event: "clinical-workbook-sync", clientId: A, status: "applied", sha: expect.stringMatching(/^[0-9a-f]{12}$/) });
    expect(JSON.stringify(lines)).not.toMatch(PRIVATE);
    for (const spy of consoles) expect(spy).not.toHaveBeenCalled();
  });

  it("one client's failure does not stop another's; the run says error", async () => {
    const both = SOURCES.map(item => ({ ...item, enabled: true }));
    const { rpc } = fakeDb({ sources: both });
    const lines: SyncLine[] = [];
    // B has no snapshot (null): its pass fails after the hash; A's applies.
    const result = await syncOnce({ rpc, getBytes: async () => workbook, send: vi.fn(), log: line => lines.push(line) });
    expect(result.status).toBe("error");
    expect(result.clients.map(item => [item.clientId, item.status])).toEqual([[A, "applied"], [B, "error"]]);
    expect(result.clients[1].error).toBe("Error: the client was not found");
    expect(JSON.stringify(lines)).not.toMatch(PRIVATE);
  });

  it("ASTR9: a send that fails never undoes the applied workbook: queued with it, the outbox timer sends it", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { rpc, calls } = fakeDb({ changed: true });
    const result = await syncOnce({ rpc, getBytes: async () => workbook, send: async () => { throw new Error("take_notification_outbox_row failed (57014)"); }, log: vi.fn() });
    expect(result.clients[0]).toMatchObject({ status: "applied", notified: true });
    expect(calls.filter(call => call.fn.startsWith("sync_clinical_workbook")).map(call => call.fn)).toEqual(["sync_clinical_workbook_notify"]);
    expect(calls.map(call => call.fn)).not.toContain("queue_notification");
    expect(error.mock.calls.map(([text]) => String(text))).toEqual(["[clinical-sync] the email was not sent now (Error); the outbox timer sends it"]);
    error.mockRestore();
  });

  it("lists the patients made complete", async () => {
    const send = vi.fn();
    const { rpc } = fakeDb();
    const base = rpc.getMockImplementation()!;
    rpc.mockImplementation(async (fn: string, args: Record<string, unknown>) => fn === "sync_clinical_workbook_notify"
      ? { data: { unchanged: false, completed: ["SYN-001"], patients_updated: 1, visits_dated: 1, times_set: 0, conflicts: 0, complete: 1, unknown: 0, outbox: OUTBOX }, error: null }
      : base(fn, args));
    await syncOnce({ rpc, getBytes: async () => workbook, send, log: () => {} });
    expect(send).toHaveBeenCalledTimes(1);
    // The email the database builds when it is sent (codes read then), with 3 more completed past the first 200.
    const message = buildMessage({ kind: "clinical_workbook_changed", orderId: null, code: A, clientId: A, clientName: "Synthetic Lab Alpha", sync: "applied",
      patients: 1, visits: 1, times: 0, completed: ["SYN-001"], conflicts: [], completedMore: 3, conflictsMore: 0 }, null);
    expect(message.text).toContain("Now complete: SYN-001, and 3 more.");
    expect(message.text).toContain("1 patient updated, 1 visit got its day, 0 collection times set.");
  });

  it("a refused session asks lab staff to sign in again in the RTX browser, once; Chrome unreachable says so", async () => {
    const send = vi.fn(), lines: SyncLine[] = [];
    const refused = async () => { throw new SessionRefused("SharePoint answered 401"); };
    const first = fakeDb({ refusedFirst: true });
    expect(await syncOnce({ rpc: first.rpc, getBytes: refused, send, log: line => lines.push(line) })).toEqual({ status: "session_refused", clients: [{ clientId: A, status: "session_refused", notified: true }] });
    expect(first.calls.map(call => call.fn)).toEqual(["clinical_sync_sources", "queue_clinical_sync_refused"]);
    expect(first.calls[1].args).toEqual({ p_client_id: A });
    // 0085: the database queues the email in the same transaction as the first mark (the outbox sends it, even after a
    // failed send or a restart): the sync itself sends nothing, so the mark never counts without the email.
    expect(send).not.toHaveBeenCalled();
    // 0086 (ASTR13): the code is the client id, never the client's free name.
    const event: NotificationEvent = { kind: "clinical_workbook_changed", orderId: null, code: A, clientId: A, clientName: "Example Cedar", sync: "session_refused" };
    expect(buildMessage(event, null).subject).toBe("Clinical workbook: sign in again in the RTX browser");

    const again = fakeDb({ refusedFirst: false });
    expect((await syncOnce({ rpc: again.rpc, getBytes: refused, send, log: () => {} })).clients).toEqual([{ clientId: A, status: "session_refused", notified: false }]);
    expect(send).not.toHaveBeenCalled();

    const down = fakeDb();
    expect(await syncOnce({ rpc: down.rpc, getBytes: async () => { throw new ChromeUnreachable("no answer"); }, send, log: () => {} })).toEqual({ status: "chrome_unreachable", clients: [{ clientId: A, status: "chrome_unreachable" }] });
    expect(down.calls.map(call => call.fn)).toEqual(["clinical_sync_sources"]);
    expect(lines).toEqual([{ event: "clinical-workbook-sync", clientId: A, status: "session_refused", notified: true }]);
  });
});

describe("the workbook through the RTX's Chrome (fake CDP: no browser, no network)", () => {
  // The client's source row (0047): the site and file come from the database, only the CDP address from the environment.
  const source = { site: "https://synthetic-my.sharepoint.com/personal/synthetic_person_example/", fileId: "0A1B2C3D-0000-4000-8000-000000000001" };

  it("checks the source's site and file id before they reach the page script", () => {
    expect(workbookCdpConfig(source, {})).toEqual({ cdp: "http://127.0.0.1:9334", origin: "https://synthetic-my.sharepoint.com", site: "/personal/synthetic_person_example", fileId: source.fileId });
    expect(workbookCdpConfig(source, { WORKBOOK_CDP_URL: "http://127.0.0.1:9999/" }).cdp).toBe("http://127.0.0.1:9999");
    expect(() => workbookCdpConfig({ ...source, fileId: "x'); alert(1); ('" })).toThrow(/GUID/);
    expect(() => workbookCdpConfig({ ...source, site: "https://evil.example.com/personal/a" })).toThrow(/sharepoint/);
    expect(() => workbookCdpConfig({ ...source, site: "https://synthetic.sharepoint.com.evil.example/personal/a" })).toThrow(/sharepoint/);
    expect(() => workbookCdpConfig({ ...source, site: "" })).toThrow(/sharepoint/);
    const script = workbookScript(workbookCdpConfig(source));
    expect(script).toContain(`"/personal/synthetic_person_example/_api/web/GetFileById('${source.fileId}')/$value"`);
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
    const read = await fetchWorkbookBytes(source, {}, fakeChrome([tab], { b64: Buffer.from(bytes).toString("base64"), modified: "Mon, 30 Nov 2026 10:00:00 GMT" }));
    expect(read).toEqual({ bytes, modified: "Mon, 30 Nov 2026 10:00:00 GMT" });
    await expect(fetchWorkbookBytes(source, {}, fakeChrome([tab], { status: 401 }))).rejects.toBeInstanceOf(SessionRefused);
    await expect(fetchWorkbookBytes(source, {}, fakeChrome([{ type: "page", url: "https://login.example.test/" }], {}))).rejects.toBeInstanceOf(SessionRefused);
    await expect(fetchWorkbookBytes(source, {}, fakeChrome([tab], { status: 413 }))).rejects.toThrow(/20 MB/);
    await expect(fetchWorkbookBytes(source, {}, { fetch: (async () => { throw new TypeError("connect refused"); }) as unknown as typeof fetch })).rejects.toBeInstanceOf(ChromeUnreachable);
  });
});

describe("the client's sync status line", () => {
  it("says whether the source is set and on, stopped on a refused session, or when it last ran and what it did", () => {
    const SOURCE = { clientId: A, kind: "hospital_workbook" as const, site: SOURCES[0].site, fileId: SOURCES[0].file_id, enabled: true, setAt: null };
    const syncStatusLine = (state: SyncState) => statusLine(state, formatLabInstant);
    const on = { source: SOURCE, refusedSince: null };
    expect(syncStatusLine({ source: null, checkedAt: null, refusedSince: null, syncAppliedAt: null })).toBe("Automatic sync: not set up yet");
    expect(syncStatusLine({ ...on, source: { ...SOURCE, enabled: false }, checkedAt: null, syncAppliedAt: null })).toBe("Automatic sync: off");
    expect(syncStatusLine({ ...on, checkedAt: null, syncAppliedAt: null })).toBe("Synced automatically every hour · no sync yet");
    expect(syncStatusLine({ ...on, refusedSince: "2026-11-30T15:00:00Z", checkedAt: "2026-11-30T13:00:00Z", syncAppliedAt: null })).toBe("Automatic sync stopped: sign in again in the RTX browser");
    expect(syncStatusLine({ ...on, checkedAt: "2026-11-30T19:00:00Z", syncAppliedAt: "2026-11-30T19:00:02Z" })).toBe("Synced automatically every hour · last sync Nov 30, 2026, 14:00 EST · changes applied");
    expect(syncStatusLine({ ...on, checkedAt: "2026-11-30T20:00:00Z", syncAppliedAt: "2026-11-30T19:00:02Z" })).toBe("Synced automatically every hour · last sync Nov 30, 2026, 15:00 EST · no change");
  });

  it("names the latest successful sync, never an older one, comparing instants rather than text", () => {
    const SOURCE = { clientId: A, kind: "hospital_workbook" as const, site: SOURCES[0].site, fileId: SOURCES[0].file_id, enabled: true, setAt: null };
    const line = (checkedAt: string, syncAppliedAt: string | null) => statusLine({ source: SOURCE, refusedSince: null, checkedAt, syncAppliedAt }, formatLabInstant);
    // The run that applied the workbook ended after the recorded check: its time is the last sync.
    expect(line("2026-11-30T19:00:00Z", "2026-11-30T20:00:02Z")).toBe("Synced automatically every hour · last sync Nov 30, 2026, 15:00 EST · changes applied");
    // The same instants written with other offsets (the database's session zone): no change since 15:00:00.
    expect(line("2026-11-30T15:00:00-05:00", "2026-11-30T19:30:00Z")).toBe("Synced automatically every hour · last sync Nov 30, 2026, 15:00 EST · no change");
    expect(line("2026-11-30T20:00:00+00:00", "2026-11-30T15:00:01-05:00")).toBe("Synced automatically every hour · last sync Nov 30, 2026, 15:00 EST · changes applied");
  });
});
