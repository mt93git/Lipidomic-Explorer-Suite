// @vitest-environment node
// Risk 33 (0072): the Request access and Forgot password limits are counted in the database
// (admin.take_public_rate_limit), so a restart of the Admin server does not reset them. This server's own counter is
// only the fallback when the database cannot be asked. Synthetic data only.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const headerValues = new Map<string, string>([["cf-connecting-ip", "198.51.100.7"]]);
vi.mock("next/headers", () => ({ headers: vi.fn(async () => ({ get: (name: string) => headerValues.get(name) ?? null })), cookies: vi.fn() }));
vi.mock("@/lib/environment", () => ({ getEnvironment: () => ({ mock: false, url: "https://example.test", anonKey: "anon-example" }) }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: vi.fn() }));
vi.mock("@/lib/data/access-requests", async () => {
  const pure = await import("@/lib/access-requests");
  const { DataError } = await import("@/lib/samples");
  return { AccessRefusal: pure.AccessRefusal, DataError, submitAccessRequest: vi.fn(async () => "AR-0001") };
});
vi.mock("@/lib/supabase/server", () => ({ createAnonAuthClient: vi.fn(() => null), createAdminClient: vi.fn() }));

const { createServiceClient } = await import("@/lib/supabase/service");

// The database: one fixed-window counter per (scope, key), as 0072 keeps it; it outlives any app process.
const db = new Map<string, number>();
const take = (scope: string, key: string, max: number) => {
  const hits = db.get(`${scope}|${key}`) ?? 0;
  if (hits >= max) return false;
  db.set(`${scope}|${key}`, hits + 1);
  return true;
};
const rpc = vi.fn(async (name: string, args: { p_action: string; p_ip: string; p_email: string }) => {
  if (name !== "take_public_rate_limit") throw new Error(name);
  const ip = take(`${args.p_action}:ip`, args.p_ip, 5), email = take(`${args.p_action}:email`, args.p_email, 3);
  return { data: ip && email, error: null };
});

// A fresh app process: new modules, so new in-memory counters; the database map stays.
async function restartedApp() {
  vi.resetModules();
  return {
    access: (await import("@/app/request-access/actions")).requestAccessAction,
    forgot: (await import("@/app/forgot-password/actions")).forgotPasswordAction,
  };
}
const accessForm = (email: string) => {
  const form = new FormData();
  for (const [k, v] of Object.entries({ fullName: "Robin Example", email, organisation: "Example Larch", kind: "company", message: "" })) form.set(k, v);
  return form;
};

beforeEach(() => {
  db.clear();
  rpc.mockClear();
  vi.mocked(createServiceClient).mockReturnValue({ rpc } as never);
});

describe("public form limits in the database", () => {
  it("Request access: the sixth send from one address is limited even after a restart", async () => {
    let { access } = await restartedApp();
    for (let n = 0; n < 3; n++) expect((await access({}, accessForm(`a${n}@example.test`))).outcome?.kind).toBe("sent");
    ({ access } = await restartedApp());
    for (let n = 3; n < 5; n++) expect((await access({}, accessForm(`a${n}@example.test`))).outcome?.kind).toBe("sent");
    ({ access } = await restartedApp());
    expect((await access({}, accessForm("a5@example.test"))).outcome).toEqual({ kind: "limited" });
    expect(rpc).toHaveBeenLastCalledWith("take_public_rate_limit", { p_action: "access_request", p_ip: "198.51.100.7", p_email: "a5@example.test" });
  });

  it("Forgot password: its own counter, 3 a day for one email, kept across a restart", async () => {
    let { forgot } = await restartedApp();
    for (let n = 0; n < 3; n++) expect((await forgot({}, (() => { const f = new FormData(); f.set("email", "same@example.test"); return f; })())).outcome).not.toBe("limited");
    ({ forgot } = await restartedApp());
    const f = new FormData(); f.set("email", "same@example.test");
    expect((await forgot({}, f)).outcome).toBe("limited");
    expect(rpc).toHaveBeenLastCalledWith("take_public_rate_limit", { p_action: "password_reset", p_ip: "198.51.100.7", p_email: "same@example.test" });
  });

  // Round 2 of the review of 0072 (0074), ASTR13: when the database cannot record an attempt, nothing is sent: the form
  // says it is unavailable. Resets sent during an outage would be unknown to the database's count after it (and to
  // another replica), so the email's quota would be granted again.
  it("an outage sends nothing and says unavailable; after it the database's quota of three is whole and then limited", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const resets = vi.fn(async () => ({ error: null }));
    const { createAnonAuthClient } = await import("@/lib/supabase/server");
    vi.mocked(createAnonAuthClient).mockReturnValue({ auth: { resetPasswordForEmail: resets } } as never);
    const { forgot, access } = await restartedApp();
    const send = () => { const f = new FormData(); f.set("email", "warm@example.test"); return forgot({}, f); };
    const answer = rpc.getMockImplementation()!;
    rpc.mockResolvedValue({ data: null, error: { message: "synthetic outage" } } as never);
    for (let n = 0; n < 3; n++) expect((await send()).outcome).toBe("unavailable");
    expect((await access({}, accessForm("b0@example.test"))).outcome).toEqual({ kind: "unavailable" });
    expect(resets).not.toHaveBeenCalled();
    rpc.mockImplementation(answer);
    for (let n = 0; n < 3; n++) expect((await send()).outcome).toBe("sent");
    expect((await send()).outcome).toBe("limited");
    expect(resets).toHaveBeenCalledTimes(3);
    vi.mocked(createAnonAuthClient).mockReturnValue(null);
    // A new replica asks the same database.
    const { forgot: other } = await restartedApp();
    const f = new FormData(); f.set("email", "warm@example.test");
    expect((await other({}, f)).outcome).toBe("limited");
  });

  it("uses this server's counter only when no service key is configured (no database to ask)", async () => {
    vi.mocked(createServiceClient).mockReturnValue(null);
    const { access } = await restartedApp();
    for (let n = 0; n < 5; n++) expect((await access({}, accessForm(`b${n}@example.test`))).outcome?.kind).toBe("sent");
    expect((await access({}, accessForm("b5@example.test"))).outcome).toEqual({ kind: "limited" });
    const { takePublicLimit } = await import("@/lib/data/public-limits");
    expect(await takePublicLimit("access_request", "198.51.100.7", "x@example.test")).toBeNull();
    vi.mocked(createServiceClient).mockReturnValue({ rpc: async () => ({ data: null, error: { message: "synthetic outage" } }) } as never);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await takePublicLimit("access_request", "198.51.100.7", "x@example.test")).toBe("unavailable");
  });
});
