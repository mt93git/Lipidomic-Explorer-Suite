// @vitest-environment node
// The live wiring of the 2026-11-14 corrections (migration 0040): the Client members cell read from the matrix, the
// receipt-discrepancy email after confirm_shipment_receipt, and the results check (the cron route and no lost email;
// through the outbox since 0085). Fakes only: no database (the outbox is tests/helpers/fake-outbox.ts), no Resend (fetch
// is a spy; sending is off unless a test turns it on).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cookies, headers } from "next/headers";
import { after } from "next/server";
import { readDemoNotifications } from "@/lib/data/demo-store";
import { notify } from "@/lib/data/notifications";
import { confirmReceipt, getShipmentCheckin } from "@/lib/data/shipment-checkin";
import { getEnvironment } from "@/lib/environment";
import { DEMO_OFF_REASON } from "@/lib/notifications";
import { createAdminClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { createFakeOutbox, type FakeOutbox } from "./helpers/fake-outbox";
import { fakePostgrest } from "./helpers/fake-postgrest";

vi.mock("next/headers", () => ({ cookies: vi.fn(), headers: vi.fn() }));
vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("@/lib/environment", () => ({ getEnvironment: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: vi.fn(), createAnonAuthClient: vi.fn() }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: vi.fn() }));

type Row = Record<string, unknown>;
// notification_audience_page(c-1) (0086): lab staff and client c-1's members (a viewer among them).
const audienceRows = [
  { user_id: "u-admin", email: "admin@lab.example.test", lab_role: "admin", client_role: null, off: [] },
  { user_id: "u-operator", email: "operator@lab.example.test", lab_role: "operator", client_role: null, off: [] },
  { user_id: "u-rowan", email: "rowan@cedar.example.test", lab_role: null, client_role: "requester", off: [] },
  { user_id: "u-quinn", email: "quinn@cedar.example.test", lab_role: null, client_role: "viewer", off: [] },
];

let scheduled: (() => Promise<void>)[];
let logged: Row[][];
let box: FakeOutbox;
let rules: Record<string, Row>;
let rpc: ReturnType<typeof vi.fn>;
const fetchSpy = vi.fn();
// The worker's audience pages (0086, ASTR5), not the per-recipient checks.
const pageCalls = () => rpc.mock.calls.filter(([fn, args]) => fn === "notification_audience_page" && (args as Row).p_limit === 200).map(([, args]) => args as Row);
const runScheduled = async () => { for (const task of scheduled.splice(0)) await task(); };
const jar = new Map<string, string>();

beforeEach(() => {
  vi.clearAllMocks();
  jar.clear();
  vi.stubGlobal("fetch", fetchSpy);
  for (const name of ["ADMIN_NOTIFY_ENABLED", "ADMIN_NOTIFY_ALLOW", "RESEND_API_KEY", "ADMIN_MAIL_FROM", "ADMIN_PUBLIC_ORIGIN", "ADMIN_CRON_SECRET"]) vi.stubEnv(name, "");
  vi.mocked(getEnvironment).mockReturnValue({ mock: false, url: "https://example.supabase.co", anonKey: "public-example" });
  vi.mocked(cookies).mockResolvedValue({ get: (name: string) => jar.has(name) ? { value: jar.get(name) } : undefined, set: (name: string, value: string) => jar.set(name, value) } as never);
  vi.mocked(headers).mockResolvedValue(new Headers() as never);
  scheduled = [];
  vi.mocked(after).mockImplementation(task => { scheduled.push(task as () => Promise<void>); });
  box = createFakeOutbox();
  logged = box.logged;
  rules = {};
  rpc = vi.fn(async (fn: string) => fn === "notification_audience_page" ? { data: audienceRows, error: null } : { data: null, error: null });
  vi.mocked(createServiceClient).mockReturnValue(box.wrap({
    rpc: (...args: unknown[]) => rpc(...args),
    from: (_table: string) => ({
      select: () => ({ eq: (_column: string, kind: string) => ({ maybeSingle: async () => ({ data: rules[kind] ?? null, error: null }) }) }),
    }),
  }) as never);
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

const released = { kind: "dataset_released", datasetId: "d-1", orderId: "o-59", code: "ORD059", version: 1, clientId: "c-1", clientName: "Example Cedar", requestedBy: "u-rowan" } as const;
const ruleRow = (kind: string, cells: Partial<Row>) => ({ kind, lab_roles: [], step_owner: false, client_admin: false, requester: false, client_members: false, days: null, ...cells });

describe("item 2: Client members, live", () => {
  it("a viewer gets the released dataset (stored row: client_members on); only the order's client is asked for", async () => {
    rules.dataset_released = ruleRow("dataset_released", { lab_roles: ["operator"], client_members: true });
    await notify(released);
    await runScheduled();
    expect(pageCalls()).toEqual([{ p_client_id: "c-1", p_after: null, p_limit: 200 }]);
    expect(logged[0].map(row => row.user_id)).toEqual(["u-operator", "u-rowan", "u-quinn"]);
  });

  it("the Owner turned the column off: the viewer no longer gets it", async () => {
    rules.dataset_released = ruleRow("dataset_released", { lab_roles: ["operator"], client_admin: true, requester: true, client_members: false });
    await notify(released);
    await runScheduled();
    expect(logged[0].map(row => row.user_id)).toEqual(["u-operator", "u-rowan"]);
  });
});

describe("item 3: a receipt with tubes missing or not intact", () => {
  let tables: Record<string, Row[]>;
  let userRpc: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    tables = { order: [
      { id: "o-59", code: "ORD059", title: "Plasma lipids", client_id: "c-1", requested_by: "u-rowan", client: { name: "Example Cedar" }, archived_at: null },
      { id: "o-61", code: "ORD061", title: "Liver", client_id: "c-2", requested_by: "u-ash", client: { name: "Example Larch" }, archived_at: null },
    ] };
    // admin.confirm_shipment_receipt_notify (0086): the counts and, with a discrepancy, the client's email queued by the
    // database (the fake holds the event admin.notification_outbox_event builds, the note read from the shipment).
    userRpc = vi.fn(async (_fn: string, args: Row) => {
      const counts = { expected: 4, checked_in: 3, missing: 1, damaged: 1 };
      const outbox = box.add({ kind: "shipment_received", orderId: "o-59", code: "ORD059", clientId: "c-1", clientName: "Example Cedar", requestedBy: "u-rowan", title: "Plasma lipids",
        boxes: null, condition: null, checkin: { expected: 4, checkedIn: 3, missing: 1, notIntact: 1, note: String(args.p_note).trim() || null } });
      return { data: { ...counts, outbox }, error: null };
    });
    vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ ...fakePostgrest(tables), rpc: userRpc }) } as never);
  });

  it("emails the order's client audience under the Shipment received row (and its lab cells), with the counts and the note", async () => {
    await confirmReceipt("ORD059", "ship-1", "S004 was not in the box; S002 arrived thawed.");
    expect(userRpc).toHaveBeenCalledWith("confirm_shipment_receipt_notify", expect.objectContaining({ p_shipment_id: "ship-1" }));
    await runScheduled();
    expect(pageCalls()).toEqual([{ p_client_id: "c-1", p_after: null, p_limit: 200 }]);
    // Default row: the lab's Admins, the client's admins and the requester (no client admin in c-1 here).
    expect(logged[0].map(row => [row.kind, row.user_id, row.subject, row.order_id])).toEqual([
      ["shipment_received", "u-admin", "Receipt of ORD059: 1 tube missing, 1 not intact", "o-59"],
      ["shipment_received", "u-rowan", "Receipt of ORD059: 1 tube missing, 1 not intact", "o-59"],
    ]);
  });

  it("the lab turned Shipment received off for clients: only the lab cells remain; each person's switch applies", async () => {
    rules.shipment_received = ruleRow("shipment_received", { lab_roles: ["admin"] });
    await confirmReceipt("ORD059", "ship-1", "S004 missing.");
    await runScheduled();
    expect(logged[0].map(row => row.user_id)).toEqual(["u-admin"]);
  });

  it("no discrepancy: no email at all", async () => {
    userRpc.mockResolvedValue({ data: { expected: 4, checked_in: 4, missing: 0, damaged: 0, outbox: null }, error: null });
    await confirmReceipt("ORD059", "ship-1", "");
    expect(after).not.toHaveBeenCalled();
    await runScheduled();
    expect(logged).toEqual([]);
  });

  it("a refused confirmation emails nothing", async () => {
    userRpc.mockResolvedValue({ data: null, error: { code: "55000", message: "the receipt of this shipment of ORD059 is already confirmed" } });
    await expect(confirmReceipt("ORD059", "ship-1", "x")).rejects.toThrow();
    expect(after).not.toHaveBeenCalled();
  });

  it("demo: logs the email as skipped instead of sending it", async () => {
    vi.mocked(getEnvironment).mockReturnValue({ mock: true, url: "", anonKey: "" });
    const view = await getShipmentCheckin("ORD051");
    expect(view).not.toBeNull();
    await confirmReceipt("ORD051", view!.shipment.id, "Nothing checked in yet: synthetic test note.");
    const log = (await readDemoNotifications()).log;
    expect(log.length).toBeGreaterThan(0);
    expect(log.every(row => row.kind === "shipment_received" && row.status === "skipped" && row.error === DEMO_OFF_REASON && row.reference === "ORD051")).toBe(true);
    expect(log[0].subject).toMatch(/^Receipt of ORD051: \d+ tubes missing, 0 not intact$/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("item 4: the results check (through the outbox since 0085)", () => {
  const due = { kind: "results_missing", orderId: "o-59", code: "ORD059", title: "Plasma lipids", clientId: "c-1", clientName: "Example Cedar", requestedBy: "u-rowan", acquiredAt: "2026-11-09T15:00:00Z", days: 3 };
  const call = async (secret?: string) => (await import("@/app/api/cron/results-missing/route")).POST(new Request("http://localhost/admin/api/cron/results-missing", { method: "POST", headers: secret === undefined ? {} : { authorization: `Bearer ${secret}` } }));
  // admin.queue_results_missing as 0085 writes it: a due order is marked announced and queued once (the outbox then
  // retries its emails). `box.clock` stands for the database's now().
  const MINUTE = 60_000;
  const sendingOn = () => { for (const [name, value] of [["ADMIN_NOTIFY_ENABLED", "true"], ["RESEND_API_KEY", "re_test"], ["ADMIN_MAIL_FROM", "lab@example.test"]]) vi.stubEnv(name, value); };
  const queueRpc = () => {
    let announced = false;
    return vi.fn(async (fn: string) => {
      if (fn === "queue_results_missing") { const n = announced ? 0 : 1; if (!announced) box.add(due); announced = true; return { data: n, error: null }; }
      return fn === "notification_audience_page" ? { data: audienceRows, error: null } : { data: null, error: null };
    });
  };

  it("the route: 404 while no secret is configured, 401 without the right secret; nothing is queued", async () => {
    rpc = queueRpc();
    expect((await call("anything")).status).toBe(404);
    vi.stubEnv("ADMIN_CRON_SECRET", "synthetic-cron-secret-0001");
    expect((await call()).status).toBe(401);
    expect((await call("wrong")).status).toBe(401);
    expect(rpc).not.toHaveBeenCalled();
    expect(box.rows).toEqual([]);
  });

  it("the route with the secret queues the order and sends it now", async () => {
    vi.stubEnv("ADMIN_CRON_SECRET", "synthetic-cron-secret-0001");
    sendingOn();
    fetchSpy.mockResolvedValue(new Response("{}", { status: 200 }));
    rpc = queueRpc();
    const response = await call("synthetic-cron-secret-0001");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ claimed: 1, sent: 1, retry: 0 });
    expect([...new Set(rpc.mock.calls.map(([fn]) => fn))]).toEqual(["queue_results_missing", "notification_audience_page"]);
    expect(logged[0].map(row => [row.kind, row.user_id])).toEqual([["results_missing", "u-admin"], ["results_missing", "u-operator"]]);
    expect(box.pending()).toEqual([]);
    expect(after).not.toHaveBeenCalled();
  });

  it("every send failed: the outbox row waits 15 minutes and is sent by the next run after that, once", async () => {
    vi.stubEnv("ADMIN_CRON_SECRET", "synthetic-cron-secret-0001");
    sendingOn();
    fetchSpy.mockResolvedValue(new Response(JSON.stringify({ message: "unavailable" }), { status: 503 }));
    rpc = queueRpc();
    const start = box.clock;
    expect(await (await call("synthetic-cron-secret-0001")).json()).toEqual({ claimed: 1, sent: 0, retry: 1 });
    expect(logged[0].map(row => row.status)).toEqual(["failed", "failed"]);
    // Resend is back. Before the row's wait ran out (minute 14:59) nothing is sent or logged.
    fetchSpy.mockResolvedValue(new Response("{}", { status: 200 }));
    box.clock = start + 15 * MINUTE - 1000;
    expect(await (await call("synthetic-cron-secret-0001")).json()).toEqual({ claimed: 0, sent: 0, retry: 0 });
    expect(box.log).toHaveLength(2);
    // At minute 15 the same row goes out (each person with the same key as before); then never again.
    box.clock = start + 15 * MINUTE;
    expect(await (await call("synthetic-cron-secret-0001")).json()).toEqual({ claimed: 0, sent: 1, retry: 0 });
    box.clock = start + 45 * MINUTE;
    expect(await (await call("synthetic-cron-secret-0001")).json()).toEqual({ claimed: 0, sent: 0, retry: 0 });
    expect(logged.map(rows => rows.map(row => row.status))).toEqual([["failed", "failed", "sent", "sent"]]);
    const keys = fetchSpy.mock.calls.map(([, init]) => (init as RequestInit).headers as Record<string, string>).map(headers => headers["Idempotency-Key"]);
    expect(keys).toHaveLength(4);
    expect(keys.slice(2)).toEqual(keys.slice(0, 2));
  });

  it("sending off (ASTR3): nothing is queued or logged, however often it runs; once sending is on, the next run queues and sends it", async () => {
    vi.stubEnv("ADMIN_CRON_SECRET", "synthetic-cron-secret-0001");
    rpc = queueRpc();
    const start = box.clock;
    for (const minutes of [0, 15, 30, 60 * 24]) {
      box.clock = start + minutes * MINUTE;
      expect(await (await call("synthetic-cron-secret-0001")).json()).toEqual({ claimed: 0, sent: 0, retry: 0, sendingOff: true });
    }
    expect(rpc).not.toHaveBeenCalled();
    expect(logged).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
    sendingOn();
    fetchSpy.mockResolvedValue(new Response("{}", { status: 200 }));
    expect(await (await call("synthetic-cron-secret-0001")).json()).toEqual({ claimed: 1, sent: 1, retry: 0 });
    expect([...new Set(rpc.mock.calls.map(([fn]) => fn))]).toEqual(["queue_results_missing", "notification_audience_page"]);
    expect(logged.map(rows => rows.map(row => row.status))).toEqual([["sent", "sent"]]);
  });

  it("the audience could not be read: nothing sent, the row stays queued", async () => {
    vi.stubEnv("ADMIN_CRON_SECRET", "synthetic-cron-secret-0001");
    sendingOn();
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const queue = queueRpc();
    rpc = vi.fn(async (fn: string) => fn === "queue_results_missing" ? queue(fn) : { data: null, error: { code: "57014" } });
    expect(await (await call("synthetic-cron-secret-0001")).json()).toEqual({ claimed: 1, sent: 0, retry: 1 });
    expect([...new Set(rpc.mock.calls.map(([fn]) => fn))]).toEqual(["queue_results_missing", "notification_audience_page"]);
    expect(box.pending()).toHaveLength(1);
    error.mockRestore();
  });
});
