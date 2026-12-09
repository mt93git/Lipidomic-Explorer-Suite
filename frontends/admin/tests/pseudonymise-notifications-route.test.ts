// @vitest-environment node
// POST /api/cron/pseudonymise-notifications (0075, risk 32): the server timer's call that replaces the addresses of
// email-log rows older than 12 months by pseudonyms. Protected like the results check (ADMIN_CRON_SECRET); 2xx only
// when the database did it, so the timer's curl --fail alerts otherwise. Synthetic values only.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/cron/pseudonymise-notifications/route";
import { pseudonymiseOldNotificationAddresses } from "@/lib/data/notifications";

vi.mock("@/lib/data/notifications", () => ({ pseudonymiseOldNotificationAddresses: vi.fn() }));

const CRON = "synthetic-cron-value";
const call = (headers: Record<string, string> = { Authorization: `Bearer ${CRON}` }) =>
  POST(new Request("http://localhost/admin/api/cron/pseudonymise-notifications", { method: "POST", headers }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("ADMIN_CRON_SECRET", CRON);
});
afterEach(() => vi.unstubAllEnvs());

describe("POST /api/cron/pseudonymise-notifications", () => {
  it("does not exist without a secret (404) and refuses a missing or wrong one (401), running nothing", async () => {
    vi.stubEnv("ADMIN_CRON_SECRET", "");
    expect((await call()).status).toBe(404);
    vi.stubEnv("ADMIN_CRON_SECRET", CRON);
    expect((await call({})).status).toBe(401);
    expect((await call({ Authorization: "Bearer wrong" })).status).toBe(401);
    expect((await call({ Authorization: CRON })).status).toBe(401);
    expect(pseudonymiseOldNotificationAddresses).not.toHaveBeenCalled();
  });

  it("answers how many rows were pseudonymised, never cached", async () => {
    vi.mocked(pseudonymiseOldNotificationAddresses).mockResolvedValue({ pseudonymised: 3, more: false });
    const response = await call();
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual({ pseudonymised: 3, more: false });
    expect(pseudonymiseOldNotificationAddresses).toHaveBeenCalledTimes(1);
  });

  // ASTR4 (0076): the daily timer may run it again at any time, or twice at once: each call does what is due, by
  // batches, and a run with nothing left answers zero.
  it("is safe to run again: a second run answers what was left", async () => {
    vi.mocked(pseudonymiseOldNotificationAddresses).mockResolvedValueOnce({ pseudonymised: 500, more: true }).mockResolvedValueOnce({ pseudonymised: 0, more: false });
    const [first, second] = await Promise.all([call(), call()]);
    expect([first.status, second.status]).toEqual([200, 200]);
    expect([await first.json(), await second.json()]).toEqual([{ pseudonymised: 500, more: true }, { pseudonymised: 0, more: false }]);
  });

  // ASTR8 (0076): a server that lost its Supabase settings is not the demo: 503, so the timer's curl --fail alerts.
  it("answers 503 when this server's Supabase configuration is incomplete", async () => {
    vi.mocked(pseudonymiseOldNotificationAddresses).mockResolvedValue("incomplete_configuration");
    const response = await call();
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "This server's Supabase configuration is incomplete." });
  });

  // Round 2 (0077, ASTR8): the demo never answers success, so a timer pointed at it fails and alerts.
  it("answers 503 in the demo", async () => {
    vi.mocked(pseudonymiseOldNotificationAddresses).mockResolvedValue("demo");
    const response = await call();
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "This is the example workspace: it has no email log to pseudonymise." });
  });

  // Round 2 (0077, ASTR13): the server log names a failure by its controlled text, never an exception's own words.
  it("logs an unexpected exception as such, without its message", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(pseudonymiseOldNotificationAddresses).mockRejectedValue(new Error('fetch failed for "x"@example.test'));
    expect((await call()).status).toBe(500);
    expect(log).toHaveBeenCalledWith("[notifications] pseudonymise: failed (unexpected error)");
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/example/);
    vi.mocked(pseudonymiseOldNotificationAddresses).mockRejectedValue(new Error("notification_addresses_due answered an invalid value"));
    await call();
    expect(log).toHaveBeenLastCalledWith("[notifications] pseudonymise: failed (notification_addresses_due answered an invalid value)");
  });

  it("answers 503 without a service key and 500 when the database refuses, without its message", async () => {
    vi.mocked(pseudonymiseOldNotificationAddresses).mockResolvedValue("no_service_key");
    const missing = await call();
    expect(missing.status).toBe(503);
    expect(await missing.json()).toEqual({ error: "This server has no service key." });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(pseudonymiseOldNotificationAddresses).mockRejectedValue(new Error("pseudonymise_notification_addresses failed (42501)"));
    const failed = await call();
    expect(failed.status).toBe(500);
    expect(await failed.json()).toEqual({ error: "Pseudonymising old notification addresses failed; see the server log." });
    expect(log).toHaveBeenCalledWith(expect.stringContaining("42501"));
  });
});
