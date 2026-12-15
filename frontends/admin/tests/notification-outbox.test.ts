// @vitest-environment node
// The email outbox (0085 and its review, 0086, campaign "sample sync risks" W4a): risk 9 (a restart between queueing and sending loses
// nothing; two workers at once send each email once; a provider success whose log row failed is not sent twice), ASTR2
// (the results check claims each order right before its send, with a key per order and recipient), the withdrawn-dataset
// and shared-file emails (risk 24, F12), the worker's cron route and its timer unit; 0086: ASTR3, 5, 7, 8, 12, 13, 15,
// 17. Fakes only: the outbox is tests/helpers/fake-outbox.ts, Resend a fake that keeps an Idempotency-Key as Resend
// does (24 hours of the fake clock; the same key with another email answers 409). Synthetic data only.
import { execFile, type ExecFileException } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cookies, headers } from "next/headers";
import { after } from "next/server";
import { drainOutbox, notify, runResultsMissingCheck } from "@/lib/data/notifications";
import { getEnvironment } from "@/lib/environment";
import { ALREADY_ACCEPTED, AUDIENCE_PAGE, buildMessage, runOutboxRow, type AudiencePerson, type LogEntry, type NotificationEvent, type NotifyConfig, OFF_REASON, type OutboxRow } from "@/lib/notifications";
import { createServiceClient } from "@/lib/supabase/service";
import { createFakeOutbox, type FakeOutbox } from "./helpers/fake-outbox";

vi.mock("next/headers", () => ({ cookies: vi.fn(), headers: vi.fn() }));
vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("@/lib/environment", () => ({ getEnvironment: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: vi.fn(), createAnonAuthClient: vi.fn() }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: vi.fn() }));

type Row = Record<string, unknown>;
// By user id, as admin.notification_audience_page walks them (0086).
const audienceRows = () => [
  { user_id: "u-1-owner", email: "owner@lab.example.test", lab_role: "owner", client_role: null, off: [] as string[] },
  { user_id: "u-2-operator", email: "operator@lab.example.test", lab_role: "operator", client_role: null, off: [] as string[] },
  { user_id: "u-3-admin", email: "admin@lab.example.test", lab_role: "admin", client_role: null, off: [] as string[] },
  { user_id: "u-4-rowan", email: "rowan@cedar.example.test", lab_role: null, client_role: "requester", off: [] as string[], client_id: "c-1" },
  { user_id: "u-5-sky", email: "sky@cedar.example.test", lab_role: null, client_role: "client_admin", off: [] as string[], client_id: "c-1" },
  { user_id: "u-6-quinn", email: "quinn@cedar.example.test", lab_role: null, client_role: "viewer", off: [] as string[], client_id: "c-1" },
];
const run = (counts: Partial<{ claimed: number; done: number; retry: number; postponed: number; released: number; lost: number; failed: string[] }> = {}) =>
  ({ claimed: 0, done: 0, retry: 0, postponed: 0, released: 0, lost: 0, failed: [], ...counts });
const requested: NotificationEvent = { kind: "order_requested", orderId: "o-60", code: "ORD060", title: "Plasma", clientId: "c-1", clientName: "Example Cedar" };

let box: FakeOutbox;
let scheduled: (() => Promise<void>)[];
let rpc: ReturnType<typeof vi.fn>;
// Resend as the fake knows it (ASTR17): what it delivered, by key, with the fake clock. A key it accepted less than 24
// hours ago is answered without sending for the same email, and 409 for another one (another address or text); an
// older key is forgotten, as Resend forgets it.
let delivered: { to: string; key: string | null; subject: string; body: string; at: number }[];
let resendSlow = 0;
const resend = async (_url: string, init: RequestInit) => {
  const body = JSON.parse(String(init.body)) as { to: string[]; subject: string };
  const key = (init.headers as Record<string, string>)["Idempotency-Key"] ?? null;
  if (resendSlow) await new Promise(resolve => setTimeout(resolve, resendSlow));
  const held = key ? delivered.find(item => item.key === key && item.at > box.clock - 24 * 3_600_000) : undefined;
  if (held && held.body !== String(init.body)) return new Response(JSON.stringify({ name: "invalid_idempotent_request" }), { status: 409 });
  if (!held) delivered.push({ to: body.to[0], key, subject: body.subject, body: String(init.body), at: box.clock });
  return new Response(JSON.stringify({ id: "email-1" }), { status: 200 });
};
const fetchSpy = vi.fn(resend);
const sendingOn = () => { for (const [name, value] of [["ADMIN_NOTIFY_ENABLED", "true"], ["RESEND_API_KEY", "re_test"], ["ADMIN_MAIL_FROM", "lab@lab.example.test"]]) vi.stubEnv(name, value); };

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchSpy);
  for (const name of ["ADMIN_NOTIFY_ENABLED", "ADMIN_NOTIFY_ALLOW", "RESEND_API_KEY", "ADMIN_MAIL_FROM", "ADMIN_PUBLIC_ORIGIN", "ADMIN_CRON_SECRET"]) vi.stubEnv(name, "");
  vi.mocked(getEnvironment).mockReturnValue({ mock: false, url: "https://example.supabase.co", anonKey: "public-example" });
  vi.mocked(cookies).mockResolvedValue({ get: () => undefined, set: () => undefined } as never);
  vi.mocked(headers).mockResolvedValue(new Headers() as never);
  scheduled = [];
  vi.mocked(after).mockImplementation(task => { scheduled.push(task as () => Promise<void>); });
  delivered = [];
  resendSlow = 0;
  box = createFakeOutbox(audienceRows());
  rpc = vi.fn(async () => ({ data: null, error: null }));
  vi.mocked(createServiceClient).mockReturnValue(box.wrap({
    rpc: (...args: unknown[]) => rpc(...args),
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }),
  }) as never);
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe("risk 9: an email survives a restart", () => {
  it("a restart between queueing and sending: the next run sends it, once", async () => {
    sendingOn();
    await notify(requested);
    expect(box.pending()).toHaveLength(1);
    expect(fetchSpy).not.toHaveBeenCalled();
    scheduled = []; // the process stopped before its after() ran
    expect(await drainOutbox()).toEqual(run({ claimed: 1, done: 1 }));
    expect(delivered.map(item => item.to)).toEqual(["owner@lab.example.test", "operator@lab.example.test", "admin@lab.example.test"]);
    expect(box.log.map(row => [row.user_id, row.status, row.outbox_id])).toEqual([["u-1-owner", "sent", box.rows[0].id], ["u-2-operator", "sent", box.rows[0].id], ["u-3-admin", "sent", box.rows[0].id]]);
    expect(await drainOutbox()).toEqual(run());
    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });

  it("a stop in the middle of a row: the next run, once the reservation ran out, emails only who was not logged yet", async () => {
    sendingOn();
    const id = box.add(requested);
    // The first worker sent to the Owner and logged it, then stopped (its reservation stays until it runs out).
    const [claimed] = box.rpc("take_notification_outbox_row", {})!.data as Row[];
    box.insertLog({ kind: "order_requested", user_id: "u-1-owner", status: "sent", outbox_id: id });
    expect(claimed.id).toBe(id);
    expect(await drainOutbox()).toEqual(run());
    box.expire(id);
    expect(await drainOutbox()).toEqual(run({ claimed: 1, done: 1 }));
    expect(delivered.map(item => item.to)).toEqual(["operator@lab.example.test", "admin@lab.example.test"]);
  });

  it("two workers at once (the timer and a request's after()): each email is sent once", async () => {
    sendingOn();
    resendSlow = 5;
    for (const code of ["ORD060", "ORD061", "ORD062"]) box.add({ ...requested, code });
    const [a, b] = await Promise.all([drainOutbox(), drainOutbox()]);
    expect(a.claimed + b.claimed).toBe(3);
    expect(a.claimed).toBeGreaterThan(0);
    expect(b.claimed).toBeGreaterThan(0);
    expect(fetchSpy).toHaveBeenCalledTimes(9);
    expect(new Set(delivered.map(item => item.key)).size).toBe(9);
    expect(box.log.filter(row => row.status === "sent")).toHaveLength(9);
    expect(box.pending()).toEqual([]);
  });

  it("a provider success whose log row could not be written is retried with the same key: the provider does not send it twice", async () => {
    sendingOn();
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const id = box.add(requested);
    box.failLogInserts = 1; // the Owner's email went out, its log row failed
    expect(await drainOutbox()).toEqual(run({ claimed: 1, retry: 1 }));
    expect(box.log.map(row => row.user_id)).toEqual(["u-2-operator", "u-3-admin"]);
    box.clock += 15 * 60_000;
    expect(await drainOutbox()).toEqual(run({ claimed: 1, done: 1 }));
    // Resend got the Owner's email twice with one key, and delivered it once; the log has one sent row each.
    const keys = fetchSpy.mock.calls.map(([, init]) => (init.headers as Record<string, string>)["Idempotency-Key"]);
    expect(keys).toEqual([`${id}:u-1-owner`, `${id}:u-2-operator`, `${id}:u-3-admin`, `${id}:u-1-owner`]);
    expect(delivered.map(item => item.to)).toEqual(["owner@lab.example.test", "operator@lab.example.test", "admin@lab.example.test"]);
    expect(box.log.map(row => [row.user_id, row.status])).toEqual([["u-2-operator", "sent"], ["u-3-admin", "sent"], ["u-1-owner", "sent"]]);
    expect(error.mock.calls.map(([text]) => String(text))).toEqual(["[notifications] order_requested: the send log could not be written (insert failed (57014))"]);
    error.mockRestore();
  });

  it("a queueing failure is reported and never fails the action; nothing is scheduled", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.mocked(createServiceClient).mockReturnValue(null);
    await expect(notify(requested)).resolves.toBeUndefined();
    expect(after).not.toHaveBeenCalled();
    expect(error.mock.calls.map(([text]) => String(text))).toEqual(["[notifications] order_requested: not queued (this server has no service key)"]);
    error.mockRestore();
  });
});

describe("runOutboxRow (pure)", () => {
  const people: AudiencePerson[] = audienceRows().map(row => ({ userId: row.user_id, email: row.email, labRole: row.lab_role, clientRole: row.client_role, off: row.off }));
  const on: NotifyConfig = { send: true, offReason: OFF_REASON, allow: null, apiKey: "re_test", from: "Lab <lab@lab.example.test>", origin: null };
  const row = (doneUsers: string[] = [], event: NotificationEvent = requested): OutboxRow =>
    ({ id: "ob-1", kind: event.kind, event, attempts: 1, claimToken: "t", claimedUntil: Date.now() + 15 * 60_000, doneUsers, idemKey: "order_requested:o-60" });
  const recorded: LogEntry[] = [];
  const deps = (overrides: Partial<Parameters<typeof runOutboxRow>[1]> = {}, everyone: AudiencePerson[] = people) => ({
    audiencePage: async (_client: string | null, after: string | null) => after ? [] : everyone,
    recipient: async (_row: OutboxRow, _client: string | null, userId: string) => ({ held: true as const, fresh: true as const, rule: null, rows: everyone.filter(person => person.userId === userId) }),
    config: on, transport: async () => undefined, report: () => undefined,
    record: async (entry: LogEntry) => { recorded.push(entry); return "recorded" as const; }, ...overrides,
  });
  beforeEach(() => { recorded.length = 0; });

  it("sends each recipient with its key, skips the ones already logged, and is done when nobody failed", async () => {
    const keys: (string | undefined)[] = [];
    const result = await runOutboxRow(row(["u-1-owner"]), deps({ transport: async mail => { keys.push(mail.idempotencyKey); } }));
    expect(keys).toEqual(["order_requested:o-60:u-2-operator", "order_requested:o-60:u-3-admin"]);
    expect(result.result).toBe("done");
    expect(recorded.map(entry => [entry.userId, entry.status])).toEqual([["u-2-operator", "sent"], ["u-3-admin", "sent"]]);
  });

  it("a failed send or log row leaves the row to retry; a person already logged by another worker counts as logged; nobody to email is done", async () => {
    expect((await runOutboxRow(row(), deps({ transport: async () => { throw new Error("Resend answered 503"); } }))).result).toBe("retry");
    expect((await runOutboxRow(row(), deps({ record: async () => { throw new Error("insert failed (57014)"); } }))).result).toBe("retry");
    expect((await runOutboxRow(row(), deps({ record: async () => "duplicate" }))).result).toBe("done");
    expect((await runOutboxRow(row(["u-1-owner", "u-2-operator", "u-3-admin"]), deps())).result).toBe("done");
    expect((await runOutboxRow(row(), deps({ audiencePage: async () => { throw new Error("notification_audience_page failed (57014)"); } }))).result).toBe("retry");
  });

  it("sending off: every recipient is logged skipped and the row is done (as before the outbox)", async () => {
    const result = await runOutboxRow(row(), deps({ config: { ...on, send: false } }));
    expect(result).toMatchObject({ result: "done" });
    expect(recorded.map(entry => [entry.status, entry.error])).toEqual(Array(3).fill(["skipped", OFF_REASON]));
  });

  it("ASTR3: a results reminder while sending is off is postponed, with nothing logged", async () => {
    const late: NotificationEvent = { kind: "results_missing", orderId: "o-59", code: "ORD059", title: null, clientId: "c-1", clientName: "Example Cedar", requestedBy: null, days: 3, acquiredAt: "2026-12-01T09:00:00Z" };
    expect(await runOutboxRow(row([], late), deps({ config: { ...on, send: false } }))).toEqual({ entries: [], result: "postpone" });
    expect(recorded).toEqual([]);
  });

  it("ASTR5: the audience is walked page after page until a short page", async () => {
    const many: AudiencePerson[] = Array.from({ length: AUDIENCE_PAGE + 3 }, (_, i) => ({ userId: `u-${String(i).padStart(4, "0")}`, email: `staff${i}@lab.example.test`, labRole: "owner", clientRole: null, off: [] }));
    const pages: (string | null)[] = [];
    const sent: string[] = [];
    const result = await runOutboxRow(row(), deps({
      audiencePage: async (_client, after) => { pages.push(after); const rest = many.filter(person => !after || person.userId > after); return rest.slice(0, AUDIENCE_PAGE); },
      transport: async mail => { sent.push(mail.to); },
    }, many));
    expect(pages).toEqual([null, `u-${String(AUDIENCE_PAGE - 1).padStart(4, "0")}`]);
    expect(sent).toHaveLength(AUDIENCE_PAGE + 3);
    expect(result.result).toBe("done");
  });

  it("ASTR15: no email starts within a minute of the reservation's end, nor once the database says it no longer holds", async () => {
    const sent: string[] = [];
    const transport = async (mail: { to: string }) => { sent.push(mail.to); };
    const late = { ...row(), claimedUntil: Date.now() + 30_000 };
    expect((await runOutboxRow(late, deps({ transport }))).result).toBe("release");
    let checks = 0;
    const lapsed = await runOutboxRow(row(), deps({ transport, recipient: async (_row, _client, userId) => (++checks > 1 ? { held: false } : { held: true, fresh: true, rule: null, rows: people.filter(person => person.userId === userId) }) }));
    expect(lapsed.result).toBe("release");
    expect(sent).toEqual(["owner@lab.example.test"]);
  });

  it("ASTR13: a clinical workbook email logs the client id as its reference, never the client's name", async () => {
    const clinical: NotificationEvent = { kind: "clinical_workbook_changed", orderId: null, code: "Lab of someone@example.test", clientId: "c-1", clientName: "Lab of someone@example.test", sync: "session_refused" };
    const rule = { kind: "clinical_workbook_changed" as const, labRoles: ["owner" as const], stepOwner: false, clientAdmin: false, requester: false, clientMembers: false, days: null };
    await runOutboxRow(row([], clinical), deps({ rule: async () => rule, recipient: async (_row, _client, userId) => ({ held: true, fresh: true, rule, rows: people.filter(person => person.userId === userId) }) }));
    expect(recorded.map(entry => entry.reference)).toEqual(["c-1"]);
  });
});

describe("ASTR5, ASTR15: each recipient read again when taken, while the reservation holds", () => {
  it("someone removed, readdressed or turned off during the run is read as they are now", async () => {
    sendingOn();
    box.add({ ...requested, kind: "dataset_released", datasetId: "d-1", version: 2 } as unknown as Row);
    box.beforeRecipient = (userId) => {
      if (userId !== "u-1-owner") return;
      box.audience.splice(box.audience.findIndex(person => person.user_id === "u-6-quinn"), 1);
      box.audience.find(person => person.user_id === "u-5-sky")!.email = "sky.new@cedar.example.test";
      box.audience.find(person => person.user_id === "u-4-rowan")!.off = ["dataset_released"];
    };
    box.audience.find(person => person.user_id === "u-1-owner")!.lab_role = "operator";
    expect(await drainOutbox()).toEqual(run({ claimed: 1, done: 1 }));
    expect(delivered.map(item => item.to)).toEqual(["owner@lab.example.test", "operator@lab.example.test", "sky.new@cedar.example.test"]);
    expect(box.log.map(item => [item.user_id, item.status])).toEqual([["u-1-owner", "sent"], ["u-2-operator", "sent"], ["u-4-rowan", "skipped"], ["u-5-sky", "sent"]]);
  });

  it("a reservation that lapses during the run stops the worker and gives the row back; the next run sends the rest", async () => {
    sendingOn();
    box.add(requested as unknown as Row);
    box.beforeRecipient = (userId) => { if (userId === "u-2-operator") box.clock += 15 * 60_000; };
    expect(await drainOutbox()).toEqual(run({ claimed: 1, released: 1 }));
    expect(delivered.map(item => item.to)).toEqual(["owner@lab.example.test"]);
    box.beforeRecipient = null;
    expect(await drainOutbox()).toEqual(run({ claimed: 1, done: 1 }));
    expect(delivered.map(item => item.to)).toEqual(["owner@lab.example.test", "operator@lab.example.test", "admin@lab.example.test"]);
  });
});

describe("ASTR3, ASTR12: the state SQL left, given-up and expired rows reported by id", () => {
  it("a results reminder taken while sending is off is postponed, not logged, and goes once sending is on", async () => {
    box.add({ kind: "results_missing", orderId: "o-59", code: "ORD059", title: null, clientId: "c-1", clientName: "Example Cedar", requestedBy: null, days: 3, acquiredAt: "2026-12-01T09:00:00Z" });
    expect(await drainOutbox()).toEqual(run({ claimed: 1, postponed: 1 }));
    expect(box.log).toEqual([]);
    sendingOn();
    box.clock += 15 * 60_000;
    expect(await drainOutbox()).toEqual(run({ claimed: 1, done: 1 }));
    expect(box.rows[0]).toMatchObject({ attempts: 1, outcome: "done" });
  });

  it("the sixth failure is counted given up, a late close by a stale worker is lost, and the timer's run reports expired rows", async () => {
    sendingOn();
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    fetchSpy.mockImplementation(async () => new Response("{}", { status: 500 }));
    const failing = box.add(requested as unknown as Row);
    box.rows[0].attempts = 5;
    box.rows[0].firstClaimedAt = box.clock;
    // 0087 (ASTR12): the gave-up row is pending alert in the database; the timer's run reports it.
    expect(await drainOutbox()).toEqual(run({ claimed: 1 }));
    fetchSpy.mockImplementation(resend);
    const stale = box.add({ ...requested, code: "ORD061" } as unknown as Row);
    box.rows[1].attempts = 1;
    box.rows[1].firstClaimedAt = box.clock - 23 * 3_600_000 - 60_000;
    expect(await drainOutbox()).toEqual(run());
    expect(await drainOutbox({ expire: true })).toEqual(run({ failed: [`${failing}:gave_up`, `${stale}:expired`] }));
    const ids = error.mock.calls.map(([text]) => String(text));
    expect(ids).toEqual([`[notifications] outbox: row ${failing} (order_requested) given up after its last attempt`,
      `[notifications] outbox: row ${failing} (order_requested) given up after its last attempt`, `[notifications] outbox: row ${stale} (order_requested) expired unsent`]);
    expect(ids.join(" ")).not.toMatch(/@/);
    error.mockRestore();
  });
});

describe("ASTR17: Resend's idempotency key", () => {
  it("an email accepted without its log row, retried after the address changed: Resend answers 409, nothing is sent again, the person is settled", async () => {
    sendingOn();
    const id = box.add({ ...requested, clientId: "c-1" } as unknown as Row);
    box.failLogInserts = 1;
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await drainOutbox()).toEqual(run({ claimed: 1, retry: 1 }));
    box.audience.find(person => person.user_id === "u-1-owner")!.email = "owner.new@lab.example.test";
    box.clock += 15 * 60_000;
    expect(await drainOutbox()).toEqual(run({ claimed: 1, done: 1 }));
    expect(delivered.map(item => item.to)).toEqual(["owner@lab.example.test", "operator@lab.example.test", "admin@lab.example.test"]);
    expect(box.log.filter(item => item.outbox_id === id).map(item => [item.user_id, item.status, item.error])).toEqual([
      ["u-2-operator", "sent", null], ["u-3-admin", "sent", null], ["u-1-owner", "skipped", ALREADY_ACCEPTED],
    ]);
    error.mockRestore();
  });

  it("Resend forgets a key after 24 hours: a row first taken 23 hours ago is never taken again, so the forgotten key is never reused", async () => {
    sendingOn();
    const id = box.add(requested as unknown as Row);
    box.failLogInserts = 1;
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await drainOutbox()).toEqual(run({ claimed: 1, retry: 1 }));
    box.clock += 23 * 3_600_000 + 60_000;
    expect(await drainOutbox()).toEqual(run());
    expect(await drainOutbox({ expire: true })).toEqual(run({ failed: [`${id}:expired`] }));
    box.clock += 3_600_000;
    // The double would send the Owner's email again with that key now; nobody asks it to.
    expect(delivered.map(item => item.to)).toEqual(["owner@lab.example.test", "operator@lab.example.test", "admin@lab.example.test"]);
    error.mockRestore();
  });
});

describe("ASTR2: the results check claims each order right before its send", () => {
  const due = (orderId: string, code: string) => ({ kind: "results_missing", orderId, code, title: null, clientId: "c-1", clientName: "Example Cedar", requestedBy: null, acquiredAt: "2026-12-01T09:00:00Z", days: 3 });

  it("one claim per order, between the sends; a key per order and recipient", async () => {
    sendingOn();
    rpc = vi.fn(async (fn: string) => {
      if (fn === "queue_results_missing") { box.add(due("o-59", "ORD059")); box.add(due("o-61", "ORD061")); return { data: 2, error: null }; }
      return { data: null, error: null };
    });
    const steps: string[] = [];
    const claim = box.rpc.bind(box);
    vi.spyOn(box, "rpc").mockImplementation((fn: string, args?: Row) => { if (fn === "take_notification_outbox_row") steps.push("claim"); return claim(fn, args); });
    fetchSpy.mockImplementation(async (url, init) => { steps.push(`send ${JSON.parse(String(init.body)).subject}`); return resend(url, init); });
    const result = await runResultsMissingCheck().finally(() => fetchSpy.mockImplementation(resend));
    expect(result).toEqual({ claimed: 2, sent: 2, retry: 0 });
    expect(rpc.mock.calls.map(([fn]) => fn)).toEqual(["queue_results_missing"]);
    const send = (code: string) => `send No results TXT for ${code} after 3 days`;
    expect(steps.filter((step, i) => step !== steps[i - 1] || step === "claim")).toEqual(["claim", send("ORD059"), "claim", send("ORD061"), "claim"]);
    const keys = fetchSpy.mock.calls.map(([, init]) => (init.headers as Record<string, string>)["Idempotency-Key"]);
    expect(keys).toEqual([`${box.rows[0].id}:u-2-operator`, `${box.rows[0].id}:u-3-admin`, `${box.rows[1].id}:u-2-operator`, `${box.rows[1].id}:u-3-admin`]);
  });
});

describe("risk 24 and F12: the withdrawn-dataset and shared-file emails", () => {
  const withdrawn: NotificationEvent = { kind: "dataset_withdrawn", datasetId: "d-1", orderId: "o-59", code: "ORD059", clientId: "c-1", clientName: "Example Cedar", requestedBy: "u-4-rowan", version: 2, reason: "Wrong normalisation", filesHidden: true };

  it("the withdrawal tells the reason and that the order's own files were hidden; the release email's audience", async () => {
    sendingOn();
    const message = buildMessage(withdrawn, "https://lipidomics.example.org", "/admin");
    expect(message.subject).toBe("Dataset withdrawn: ORD059 version 2");
    expect(message.text).toContain("The lab withdrew version 2 of the dataset for order ORD059 of Example Cedar.");
    expect(message.text).toContain("The lab's reason: Wrong normalisation");
    expect(message.text).toContain("The order's own files (those not part of a dataset version) are hidden from the client as well");
    expect(message.text).toContain("https://lipidomics.example.org/admin/orders/ORD059");
    expect(buildMessage({ ...withdrawn, filesHidden: false }, null).text).not.toContain("own files");
    // As the database hands it out (0086's notification_outbox_event): the Operators, the client's admins, the requester and members.
    box.add(withdrawn as unknown as Row);
    expect(await drainOutbox()).toEqual(run({ claimed: 1, done: 1 }));
    expect(box.log.map(row => [row.user_id, row.kind, row.dataset_id])).toEqual([
      ["u-2-operator", "dataset_withdrawn", "d-1"], ["u-4-rowan", "dataset_withdrawn", "d-1"], ["u-5-sky", "dataset_withdrawn", "d-1"], ["u-6-quinn", "dataset_withdrawn", "d-1"],
    ]);
  });

  it("ASTR7: a withdrawn version the client may not read (scope lab) reaches the lab only", async () => {
    sendingOn();
    box.add({ ...withdrawn, scope: "lab" } as unknown as Row);
    expect(await drainOutbox()).toEqual(run({ claimed: 1, done: 1 }));
    expect(box.log.map(row => row.user_id)).toEqual(["u-2-operator"]);
  });

  it("the share email lists the files shown together (the first 20, then how many more)", async () => {
    const one: NotificationEvent = { kind: "files_shared", orderId: "o-59", code: "ORD059", title: "Plasma lipids", clientId: "c-1", clientName: "Example Cedar", requestedBy: null, files: ["Study report"], count: 1 };
    expect(buildMessage(one, null)).toMatchObject({ subject: "New file on ORD059" });
    expect(buildMessage(one, null).text).toContain("The lab shared a file on order ORD059 (Plasma lipids) of Example Cedar: Study report.");
    const many = { ...one, files: Array.from({ length: 20 }, (_, i) => `Figure ${i + 1}`), count: 23 };
    expect(buildMessage(many, null).subject).toBe("23 new files on ORD059");
    expect(buildMessage(many, null).text).toContain("Figure 19, Figure 20 and 3 more.");
  });
});

describe("POST /api/cron/notification-outbox", () => {
  const call = async (secret?: string) => (await import("@/app/api/cron/notification-outbox/route")).POST(new Request("http://localhost/admin/api/cron/notification-outbox", { method: "POST", headers: secret === undefined ? {} : { authorization: `Bearer ${secret}` } }));

  it("404 without a configured secret, 401 with a wrong one, 200 with what SQL did on one line; 500 when a take fails", async () => {
    box.add(requested as unknown as Row);
    expect((await call("x")).status).toBe(404);
    vi.stubEnv("ADMIN_CRON_SECRET", "synthetic-cron-secret-0002");
    expect((await call()).status).toBe(401);
    expect((await call("wrong")).status).toBe(401);
    expect(box.pending()).toHaveLength(1);
    const ok = await call("synthetic-cron-secret-0002");
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe('{"claimed":1,"done":1,"retry":0,"postponed":0,"released":0,"lost":0,"failed":[]}');
    // 0087 (ASTR12): the alert is read after the rows, so a row given up in this run is in this run's failed.
    expect(box.calls.at(-1)).toBe("expire_notification_outbox");
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.mocked(createServiceClient).mockReturnValue({ rpc: async () => ({ data: null, error: { code: "42501" } }) } as never);
    expect((await call("synthetic-cron-secret-0002")).status).toBe(500);
    expect(error.mock.calls.map(([text]) => String(text))).toEqual(["[notifications] outbox: the alert was not read (expire_notification_outbox failed (42501))",
      "[notifications] outbox: run failed (take_notification_outbox_row failed (42501))"]);
    error.mockRestore();
  });

  it("ASTR8: 503 incomplete_configuration without Supabase settings, without a service key, and in the example workspace; never 200 with zeros", async () => {
    vi.stubEnv("ADMIN_CRON_SECRET", "synthetic-cron-secret-0002");
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    for (const environment of [{ mock: true }, { mock: true, adminMock: true }]) {
      vi.mocked(getEnvironment).mockReturnValue(environment as never);
      const answer = await call("synthetic-cron-secret-0002");
      expect([answer.status, await answer.text()]).toEqual([503, '{"error":"incomplete_configuration"}']);
    }
    vi.mocked(getEnvironment).mockReturnValue({ mock: false, url: "https://example.supabase.co", anonKey: "public-example" });
    vi.mocked(createServiceClient).mockReturnValue(null);
    expect((await call("synthetic-cron-secret-0002")).status).toBe(503);
    error.mockRestore();
  });
});

describe("the outbox timer (frontends/deploy/notification-outbox)", () => {
  const deploy = join(__dirname, "..", "..", "deploy");
  const read = (...parts: string[]) => readFileSync(join(deploy, ...parts), "utf8").replace(/\r\n/g, "\n");
  const CRON = "synthetic-cron-value";
  const ID = "00000000-0000-4000-8000-000000000042";
  const command = () => {
    const line = read("notification-outbox", "admin-notification-outbox@.service").split("\n").find(item => item.startsWith("ExecStart="))!;
    return /^ExecStart=\/bin\/sh -c '(.*)'$/.exec(line)![1].replace(/\\\\/g, "\\").replace(/\$\$/g, "$").replace(/%%/g, "%");
  };
  let state: string;
  beforeEach(() => { state = mkdtempSync(join(tmpdir(), "outbox-unit-")); });
  afterEach(() => { rmSync(state, { recursive: true, force: true }); });
  async function run(answer: ((request: IncomingMessage, response: ServerResponse) => void) | "closed", stateDirectory: string | null = state) {
    const seen: { method?: string; url?: string; authorization?: string }[] = [];
    const server = createServer((request, response) => { seen.push({ method: request.method, url: request.url, authorization: request.headers.authorization }); if (answer !== "closed") answer(request, response); });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    if (answer === "closed") await new Promise<void>(resolve => server.close(() => resolve()));
    const result = await new Promise<{ code: number; stdout: string; stderr: string }>(resolve => {
      const env = { PATH: process.env.PATH, ADMIN_URL: `http://127.0.0.1:${port}/admin`, ADMIN_CRON_SECRET: CRON, ...(stateDirectory === null ? {} : { STATE_DIRECTORY: stateDirectory }) } as unknown as NodeJS.ProcessEnv;
      // Windows has no /bin/sh: the sh of Git for Windows, on the PATH.
      execFile(process.platform === "win32" ? "sh" : "/bin/sh", ["-c", command()], { env, timeout: 20_000, encoding: "utf8" },
        (error: ExecFileException | null, stdout: string, stderr: string) => resolve({ code: error ? (typeof error.code === "number" ? error.code : 1) : 0, stdout, stderr }));
    });
    if (answer !== "closed") await new Promise<void>(resolve => server.close(() => resolve()));
    return { ...result, seen };
  }
  const raw = (status: number, body: string) => (_: IncomingMessage, response: ServerResponse) => { response.writeHead(status, { "Content-Type": "application/json" }); response.end(body); };
  const json = (status: number, body: unknown) => raw(status, JSON.stringify(body));
  const answer = (counts: Partial<{ claimed: number; done: number; failed: string[] }> = {}) => ({ claimed: 0, done: 0, retry: 0, postponed: 0, released: 0, lost: 0, failed: [], ...counts });

  it("runs every minute, per environment, with the results check's env file and a state directory; SERVER.md names it", () => {
    const timer = read("notification-outbox", "admin-notification-outbox@.timer");
    expect(timer).toMatch(/^OnCalendar=\*-\*-\* \*:\*:00$/m);
    expect(timer).toMatch(/^WantedBy=timers\.target$/m);
    const service = read("notification-outbox", "admin-notification-outbox@.service");
    expect(service).toMatch(/^Type=oneshot$/m);
    expect(service).toMatch(/^EnvironmentFile=%h\/\.config\/admin-results-check\/%i\.env$/m);
    expect(service).toMatch(/^StateDirectory=admin-notification-outbox\/%i$/m);
    expect(service).toContain("--max-redirs 0");
    expect(service).toContain("--config -");
    const server = read("SERVER.md");
    expect(server).toContain("| Email outbox, every minute | `admin-notification-outbox@.service`, `.timer`");
    expect(server).toContain("systemctl --user enable --now admin-notification-outbox@production.timer");
    expect(read("notification-outbox", "README.md")).toContain("onfailure.conf");
  });

  it("succeeds on curl 0, HTTP 200 and the route's one-line answer after one POST with the secret, quietly when nothing was claimed", async () => {
    const ok = await run(json(200, answer({ claimed: 2, done: 2 })));
    expect(ok.code).toBe(0);
    expect(ok.stdout).toBe(`${JSON.stringify(answer({ claimed: 2, done: 2 }))}\n`);
    expect(ok.seen).toEqual([{ method: "POST", url: "/admin/api/cron/notification-outbox", authorization: `Bearer ${CRON}` }]);
    const idle = await run(json(200, answer()));
    expect(idle).toMatchObject({ code: 0, stdout: "" });
  });

  it("ASTR12: rows given up or expired fail the unit with their ids", async () => {
    const failed = await run(json(200, answer({ claimed: 1, failed: [`${ID}:gave_up`] })));
    expect(failed.code).not.toBe(0);
    expect(failed.stdout).toContain(`${ID}:gave_up`);
    expect(failed.stderr).toContain("rows given up, expired or overdue");
    // 0087 (ASTR19): a release or withdrawal email still undelivered is listed as overdue, and fails the unit too.
    const overdue = await run(json(200, answer({ claimed: 0, failed: [`${ID}:overdue`] })));
    expect(overdue.code).not.toBe(0);
    expect(overdue.stdout).toContain(`${ID}:overdue`);
  });

  it("ASTR8 (round 2): without a writable state directory the unit fails, never a count that restarts at zero", async () => {
    const without = await run("closed", null);
    expect(without.code).not.toBe(0);
    expect(without.stderr).toContain("no writable state directory");
    const ok = await run(json(200, answer()), null);
    expect(ok.code).not.toBe(0);
    chmodSync(state, 0o500);
    try {
      // Windows has no read-only directory mode; GitHub runs this check on Linux.
      if (process.platform !== "win32") {
        const readOnly = await run("closed");
        expect(readOnly.code).not.toBe(0);
        expect(readOnly.stderr).toContain("no writable state directory");
      }
    } finally {
      chmodSync(state, 0o700);
    }
    expect((await run("closed")).code).toBe(0);
    expect(readFileSync(join(state, "unavailable"), "utf8").trim()).toBe("1");
  });

  it("ASTR8: the gateway's 502/503 and a refused connection wait for the next run up to 9 times; the 10th fails; Admin's own 503 fails at once", async () => {
    expect((await run("closed")).code).toBe(0);
    for (const status of [502, 503]) expect((await run(json(status, { error: "restarting" }))).code, String(status)).toBe(0);
    for (let i = 0; i < 6; i++) expect((await run(json(503, { error: "restarting" }))).code).toBe(0);
    const tenth = await run(json(503, { error: "restarting" }));
    expect(tenth.code).not.toBe(0);
    expect(tenth.stderr).toContain("has not answered for 10 runs");
    // An answer resets the count.
    expect((await run(json(200, answer()))).code).toBe(0);
    expect((await run(json(503, { error: "restarting" }))).code).toBe(0);
    const unconfigured = await run(json(503, { error: "incomplete_configuration" }));
    expect(unconfigured.code).not.toBe(0);
    expect(unconfigured.stderr).toContain("HTTP status 503");
  });

  it("a redirect, another status, another body, a body of more than one line or a curl failure fails", async () => {
    const redirected = await run((_, response) => { response.writeHead(302, { Location: "/admin/sign-in" }); response.end(); });
    expect(redirected.code).not.toBe(0);
    expect(redirected.seen).toHaveLength(1);
    expect(redirected.stderr).toContain("HTTP status 302");
    for (const reply of [json(500, { error: "failed" }), json(401, {}), json(200, { claimed: 1 }), json(200, { error: "x" }), json(200, { claimed: 0, done: 0, retry: 0 })]) {
      expect((await run(reply)).code).not.toBe(0);
    }
    const twoLines = await run(raw(200, `<html>\n${JSON.stringify(answer())}\n</html>`));
    expect(twoLines.code).not.toBe(0);
    expect(twoLines.stderr).toContain("not one line");
    const cut = await run((_, response) => { response.writeHead(200, { "Content-Type": "application/json", "Content-Length": "500" }); response.end(JSON.stringify(answer())); });
    expect(cut.code).not.toBe(0);
    expect(cut.stderr).toMatch(/curl exit (18|56)/);
  });
});

// 0087 (review round 2, 2026-12-09): ASTR5, ASTR6, ASTR12, ASTR15, ASTR17, ASTR19, ASTR21 and the access declined
// email through the outbox, as the worker sees them.
describe("round 2: right before each email, the identity, the deadline and the alerts", () => {
  const onlyOwners = { kind: "order_requested", lab_roles: ["owner"], step_owner: false, client_admin: false, requester: false, client_members: false, days: null };

  it("ASTR5: a matrix row changed during the row applies to the next recipient at once", async () => {
    sendingOn();
    box.add(requested as unknown as Row);
    box.beforeRecipient = (userId) => { if (userId === "u-1-owner") box.rules.order_requested = onlyOwners; };
    expect(await drainOutbox()).toEqual(run({ claimed: 1, done: 1 }));
    expect(delivered.map(item => item.to)).toEqual(["owner@lab.example.test"]);
  });

  it("ASTR6, ASTR21: an event that changed under the worker (a file hidden, a session no longer refused) is given back, attempt included, and built again", async () => {
    sendingOn();
    const id = box.add(requested as unknown as Row);
    box.beforeRecipient = (userId) => { if (userId === "u-2-operator" && box.rows[0].attempts === 1 && !box.rows[0].event?.rebuilt) box.stale.add(id); };
    expect(await drainOutbox()).toEqual(run({ claimed: 2, released: 1, done: 1 }));
    expect(delivered.map(item => item.to)).toEqual(["owner@lab.example.test", "operator@lab.example.test", "admin@lab.example.test"]);
    expect(box.rows[0]).toMatchObject({ attempts: 1, outcome: "done" });
  });

  it("ASTR17: the provider key is the row's logical identity, kept by a row recreated for the same event", async () => {
    sendingOn();
    box.add(requested as unknown as Row, 0, "order_requested:o-60");
    await drainOutbox();
    expect(delivered.map(item => item.key)).toEqual(["order_requested:o-60:u-1-owner", "order_requested:o-60:u-2-operator", "order_requested:o-60:u-3-admin"]);
  });

  it("ASTR17: a 409 for a request still in flight is a failed send, retried with the same key; only invalid_idempotent_request is an earlier acceptance", async () => {
    sendingOn();
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    let first = true;
    fetchSpy.mockImplementation(async (url: string, init: RequestInit) => {
      if (first) { first = false; return new Response(JSON.stringify({ name: "concurrent_idempotent_requests" }), { status: 409 }); }
      return resend(url, init);
    });
    const id = box.add(requested as unknown as Row);
    expect(await drainOutbox()).toEqual(run({ claimed: 1, retry: 1 }));
    expect(box.log.filter(item => item.outbox_id === id).map(item => [item.user_id, item.status, item.error])).toEqual([
      ["u-1-owner", "failed", "Resend answered 409"], ["u-2-operator", "sent", null], ["u-3-admin", "sent", null]]);
    box.clock += 15 * 60_000;
    expect(await drainOutbox()).toEqual(run({ claimed: 1, done: 1 }));
    expect(delivered.map(item => item.to)).toEqual(["operator@lab.example.test", "admin@lab.example.test", "owner@lab.example.test"]);
    fetchSpy.mockImplementation(resend);
    error.mockRestore();
  });

  it("ASTR15: the reservation is checked after Resend's pause, and no email starts past the run's deadline", async () => {
    const config: NotifyConfig = { send: true, offReason: OFF_REASON, allow: null, apiKey: "re_test", from: "Lab <lab@lab.example.test>", origin: null };
    const people: AudiencePerson[] = audienceRows().map(item => ({ userId: item.user_id, email: item.email, labRole: item.lab_role, clientRole: item.client_role, off: item.off }));
    let clock = 1_000_000;
    const sent: string[] = [];
    const base = {
      config, report: () => undefined, now: () => clock, transport: async (mail: { to: string }) => { sent.push(mail.to); },
      audiencePage: async (_client: string | null, after: string | null) => after ? [] : people,
      recipient: async (_row: OutboxRow, _client: string | null, userId: string) => ({ held: true as const, fresh: true as const, rule: null, rows: people.filter(person => person.userId === userId) }),
      record: async () => "recorded" as const,
    };
    const row: OutboxRow = { id: "ob-1", kind: "order_requested", event: requested, attempts: 1, claimToken: "t", claimedUntil: clock + 15 * 60_000, doneUsers: [], idemKey: "ob-1" };
    // The pause before the second email outlasts the reservation: nothing more is sent.
    const paused = await runOutboxRow(row, { ...base, paced: async () => { if (sent.length) clock += 15 * 60_000; } });
    expect([paused.result, sent]).toEqual(["release", ["owner@lab.example.test"]]);
    sent.length = 0;
    const late = await runOutboxRow({ ...row, claimedUntil: clock + 15 * 60_000 }, { ...base, deadline: clock - 1 });
    expect([late.result, sent]).toEqual(["release", []]);
  });

  it("ASTR12: a row given up by any worker (the results check's too) is reported by every timer run, hourly, until acknowledged", async () => {
    sendingOn();
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    fetchSpy.mockImplementation(async () => new Response("{}", { status: 500 }));
    const id = box.add(requested as unknown as Row);
    box.rows[0].attempts = 5;
    expect(await drainOutbox()).toEqual(run({ claimed: 1 }));
    fetchSpy.mockImplementation(resend);
    expect(await drainOutbox({ expire: true })).toEqual(run({ failed: [`${id}:gave_up`] }));
    expect(await drainOutbox({ expire: true })).toEqual(run());
    box.clock += 60 * 60_000;
    expect(await drainOutbox({ expire: true })).toEqual(run({ failed: [`${id}:gave_up`] }));
    box.rpc("acknowledge_notification_outbox", { p_ids: [id] });
    box.clock += 60 * 60_000;
    expect(await drainOutbox({ expire: true })).toEqual(run());
    error.mockRestore();
  });

  it("ASTR19: a release email is never given up nor expired: retried, and reported overdue until delivered", async () => {
    sendingOn();
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    fetchSpy.mockImplementation(async () => new Response("{}", { status: 500 }));
    const id = box.add({ kind: "dataset_released", datasetId: "d-1", orderId: "o-60", code: "ORD060", clientId: "c-1", clientName: "Example Cedar", requestedBy: null, version: 2 });
    box.rows[0].attempts = 6;
    box.rows[0].createdAt = box.clock - 8 * 24 * 3_600_000;
    expect(await drainOutbox({ expire: true })).toEqual(run({ claimed: 1, retry: 1, failed: [`${id}:overdue`] }));
    expect(box.rows[0]).toMatchObject({ done: false, attempts: 7 });
    fetchSpy.mockImplementation(resend);
    box.clock += 60 * 60_000;
    expect(await drainOutbox({ expire: true })).toEqual(run({ claimed: 1, done: 1 }));
    expect(box.rows[0]).toMatchObject({ done: true, outcome: "done" });
    error.mockRestore();
  });

  it("access declined: sent from the outbox to the address read when sent, once, logged without the address", async () => {
    sendingOn();
    const id = box.add({ kind: "access_declined", requestId: "r-1", reference: "AR-0011", note: "Try again next year" }, 0, "access_declined:r-1");
    box.requesters[id] = "robin@larch.example.test";
    expect(await drainOutbox()).toEqual(run({ claimed: 1, done: 1 }));
    expect(delivered.map(item => [item.to, item.key, item.subject])).toEqual([["robin@larch.example.test", "access_declined:r-1:requester", "Your access request to Lipidomics"]]);
    expect(JSON.parse(delivered[0].body).text).toContain("A note from the lab: Try again next year");
    expect(box.log.map(item => [item.kind, item.user_id, item.email, item.status, item.reference, item.outbox_id])).toEqual([
      ["access_declined", null, "the requester of AR-0011", "sent", "AR-0011", id]]);
    // Erased before it went: nothing to send.
    const erased = box.add({ kind: "access_declined", requestId: "r-2", reference: "AR-0012", note: null }, 0, "access_declined:r-2");
    expect(await drainOutbox()).toEqual(run({ claimed: 1, done: 1 }));
    expect(delivered).toHaveLength(1);
    expect(box.rows.find(item => item.id === erased)).toMatchObject({ outcome: "done" });
  });
});
