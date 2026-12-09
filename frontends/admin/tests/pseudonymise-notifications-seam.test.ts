// @vitest-environment node
// The data side of POST /api/cron/pseudonymise-notifications (0075, risk 32): it calls
// admin.pseudonymise_notification_addresses with the service key and answers the count; demo mode does nothing; a
// server without a service key says so; a refusal names only its code. Synthetic values only.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getEnvironment } from "@/lib/environment";
import { createServiceClient } from "@/lib/supabase/service";
import { PSEUDONYMISE_BATCH, PSEUDONYMISE_MAX_BATCHES, pseudonymiseOldNotificationAddresses } from "@/lib/data/notifications";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ cookies: vi.fn(), headers: vi.fn() }));
vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("@/lib/environment", () => ({ getEnvironment: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: vi.fn(), createAnonAuthClient: vi.fn() }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: vi.fn() }));

let rpc: ReturnType<typeof vi.fn>;
// Round 2 (0077, ASTR8): after a batch that was not full the run asks admin.notification_addresses_due; nothing left here.
let due: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getEnvironment).mockReturnValue({ mock: false, url: "https://example.supabase.co", anonKey: "public-example" } as never);
  rpc = vi.fn(async () => ({ data: 3, error: null }));
  due = vi.fn(async () => ({ data: false, error: null }));
  vi.mocked(createServiceClient).mockReturnValue({ rpc: (name: string, ...args: unknown[]) => name === "notification_addresses_due" ? due() : rpc(name, ...args) } as never);
});

describe("pseudonymiseOldNotificationAddresses", () => {
  // ASTR5 (0076): one short transaction per batch of 500 rows, called again while a batch was full.
  it("calls the database function by batches with the service key and answers how many rows changed", async () => {
    expect(await pseudonymiseOldNotificationAddresses()).toEqual({ pseudonymised: 3, more: false });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith("pseudonymise_notification_addresses", { p_limit: PSEUDONYMISE_BATCH });
    rpc = vi.fn(async () => ({ data: 0, error: null }));
    expect(await pseudonymiseOldNotificationAddresses()).toEqual({ pseudonymised: 0, more: false });
    const answers = [PSEUDONYMISE_BATCH, PSEUDONYMISE_BATCH, 7];
    rpc = vi.fn(async () => ({ data: answers.shift(), error: null }));
    expect(await pseudonymiseOldNotificationAddresses()).toEqual({ pseudonymised: 2 * PSEUDONYMISE_BATCH + 7, more: false });
    expect(rpc).toHaveBeenCalledTimes(3);
  });

  it("stops after its last batch of a run and says more rows are due (the next run goes on)", async () => {
    rpc = vi.fn(async () => ({ data: PSEUDONYMISE_BATCH, error: null }));
    expect(await pseudonymiseOldNotificationAddresses()).toEqual({ pseudonymised: PSEUDONYMISE_BATCH * PSEUDONYMISE_MAX_BATCHES, more: true });
    expect(rpc).toHaveBeenCalledTimes(PSEUDONYMISE_MAX_BATCHES);
  });

  // ASTR8 (0076): zero rows only in the explicit demo (ADMIN_MOCK=1); a server whose Supabase settings are missing is
  // not the demo and says so, and an answer that is not a count is an error, never zero.
  it("never answers success in the demo, and says when the configuration is incomplete or there is no service key", async () => {
    // Round 2 (0077, ASTR8): the demo reads no database, so it is never a run that did its work.
    vi.mocked(getEnvironment).mockReturnValue({ mock: true, adminMock: true, url: "https://example.supabase.co", anonKey: "public-example" } as never);
    expect(await pseudonymiseOldNotificationAddresses()).toBe("demo");
    vi.mocked(getEnvironment).mockReturnValue({ mock: true, adminMock: false, url: "", anonKey: "" } as never);
    expect(await pseudonymiseOldNotificationAddresses()).toBe("incomplete_configuration");
    vi.mocked(getEnvironment).mockReturnValue({ mock: true, url: "https://example.supabase.co", anonKey: "" } as never);
    expect(await pseudonymiseOldNotificationAddresses()).toBe("incomplete_configuration");
    expect(createServiceClient).not.toHaveBeenCalled();
    vi.mocked(getEnvironment).mockReturnValue({ mock: false, url: "https://example.supabase.co", anonKey: "public-example" } as never);
    vi.mocked(createServiceClient).mockReturnValue(null);
    expect(await pseudonymiseOldNotificationAddresses()).toBe("no_service_key");
  });

  it("throws on an answer that is not a count of at most one batch", async () => {
    for (const data of [null, undefined, "3", -1, 1.5, PSEUDONYMISE_BATCH + 1, { n: 1 }]) {
      rpc = vi.fn(async () => ({ data, error: null }));
      await expect(pseudonymiseOldNotificationAddresses(), String(data)).rejects.toThrow("pseudonymise_notification_addresses answered an invalid count");
    }
  });

  it("throws with the refusal's code only, never its message", async () => {
    rpc = vi.fn(async () => ({ data: null, error: { code: "42501", message: "permission denied for function synthetic" } }));
    await expect(pseudonymiseOldNotificationAddresses()).rejects.toThrow("pseudonymise_notification_addresses failed (42501)");
    await expect(pseudonymiseOldNotificationAddresses()).rejects.not.toThrow(/permission denied/);
  });
});

// Round 2 (0077, ASTR8): "more: false" only when no old row is left, also none another run holds. A fake email log with
// row locks answers every call from its own state (SKIP LOCKED for the batch, every row for notification_addresses_due);
// nothing is scripted in advance.
describe("ASTR8 round 2: a run never says done while rows are left", () => {
  type FakeRow = { id: number; done: boolean; lockedBy: string | null };
  function fakeLog(count: number) {
    const rows: FakeRow[] = Array.from({ length: count }, (_, i) => ({ id: i, done: false, lockedBy: null }));
    let calls = 0;
    const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0));
    const client = {
      rpc: async (name: string, args?: { p_limit: number }) => {
        if (name === "notification_addresses_due") return { data: rows.some(row => !row.done), error: null };
        const me = `call-${calls++}`;
        const mine = rows.filter(row => !row.done && row.lockedBy === null).slice(0, args!.p_limit);
        for (const row of mine) row.lockedBy = me;
        await tick(); // the call's transaction: other calls run meanwhile
        for (const row of mine) { row.done = true; row.lockedBy = null; }
        return { data: mine.length, error: null };
      },
    };
    return { rows, client, hold: (who: string) => rows.filter(row => !row.done && !row.lockedBy).forEach(row => { row.lockedBy = who; }),
      rollback: (who: string) => rows.filter(row => row.lockedBy === who).forEach(row => { row.lockedBy = null; }) };
  }

  it("another run holds every due row and then fails: this run changes none and says more; the next run does them", async () => {
    const log = fakeLog(7);
    vi.mocked(createServiceClient).mockReturnValue(log.client as never);
    log.hold("other-run");
    expect(await pseudonymiseOldNotificationAddresses()).toEqual({ pseudonymised: 0, more: true });
    log.rollback("other-run");
    expect(await pseudonymiseOldNotificationAddresses()).toEqual({ pseudonymised: 7, more: false });
    expect(log.rows.every(row => row.done)).toBe(true);
  });

  it("two runs at once share the rows, never do one twice, and the last to finish says nothing is left", async () => {
    const log = fakeLog(2 * PSEUDONYMISE_BATCH + 123);
    vi.mocked(createServiceClient).mockReturnValue(log.client as never);
    const [first, second] = await Promise.all([pseudonymiseOldNotificationAddresses(), pseudonymiseOldNotificationAddresses()]);
    if (typeof first === "string" || typeof second === "string") throw new Error("not a count");
    expect(first.pseudonymised + second.pseudonymised).toBe(2 * PSEUDONYMISE_BATCH + 123);
    expect(log.rows.every(row => row.done)).toBe(true);
    expect(await pseudonymiseOldNotificationAddresses()).toEqual({ pseudonymised: 0, more: false });
  });

  it("an invalid or refused answer of notification_addresses_due is an error, never done", async () => {
    due = vi.fn(async () => ({ data: null, error: null }));
    await expect(pseudonymiseOldNotificationAddresses()).rejects.toThrow("notification_addresses_due answered an invalid value");
    due = vi.fn(async () => ({ data: null, error: { code: "42501", message: "permission denied for synthetic" } }));
    await expect(pseudonymiseOldNotificationAddresses()).rejects.toThrow("notification_addresses_due failed (42501)");
  });
});
