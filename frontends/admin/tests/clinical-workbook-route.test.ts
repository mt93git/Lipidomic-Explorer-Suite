// @vitest-environment node
// POST /api/cron/clinical-workbook, the route the server's hourly timer calls with curl --fail: it answers 2xx only when
// the pass read every workbook (or no source is on), so that a refused session, an unreachable Chrome or a client's
// error makes the timer's unit fail and its failure alert fire. The body is the pass's result in every case.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/cron/clinical-workbook/route";
import { syncOnce, type SyncResult } from "@/lib/data/clinical-sync";

vi.mock("@/lib/data/clinical-sync", () => ({ syncOnce: vi.fn() }));

const A = "00000000-0000-4000-8000-000000000100";
const CRON = "synthetic-cron-value";
const call = (bearer = CRON) =>
  POST(new Request("http://localhost/admin/api/cron/clinical-workbook", { method: "POST", headers: { Authorization: `Bearer ${bearer}` } }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("ADMIN_CRON_SECRET", CRON);
});
afterEach(() => vi.unstubAllEnvs());

describe("POST /api/cron/clinical-workbook", () => {
  it("does not exist without a secret (404) and refuses a wrong one (401), running nothing", async () => {
    vi.stubEnv("ADMIN_CRON_SECRET", "");
    expect((await call()).status).toBe(404);
    vi.stubEnv("ADMIN_CRON_SECRET", CRON);
    expect((await call("wrong")).status).toBe(401);
    expect(syncOnce).not.toHaveBeenCalled();
  });

  it.each([
    ["off", { status: "off", clients: [] }],
    ["unchanged", { status: "unchanged", clients: [{ clientId: A, status: "unchanged", sha: "0123456789ab" }] }],
    ["applied", { status: "applied", clients: [{ clientId: A, status: "applied", sha: "0123456789ab", patientsUpdated: 1 }] }],
  ] as [string, SyncResult][])("answers 200 when the pass is %s", async (_status, result) => {
    vi.mocked(syncOnce).mockResolvedValue(result);
    const response = await call();
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual(result);
  });

  it.each([
    ["session_refused", 503, { status: "session_refused", clients: [{ clientId: A, status: "session_refused", notified: false }] }],
    ["chrome_unreachable", 503, { status: "chrome_unreachable", clients: [{ clientId: A, status: "chrome_unreachable" }] }],
    ["error", 500, { status: "error", clients: [{ clientId: A, status: "error", error: "Error: the client was not found" }] }],
  ] as [string, number, SyncResult][])("answers an error when the pass is %s, with the result in the body", async (_status, code, result) => {
    vi.mocked(syncOnce).mockResolvedValue(result);
    const response = await call();
    expect(response.status).toBe(code);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual(result);
  });

  it("answers 500 when the pass itself throws", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(syncOnce).mockRejectedValue(new Error("clinical_sync_sources failed (42501)"));
    const response = await call();
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "The clinical workbook sync failed; see the server log." });
  });
});
