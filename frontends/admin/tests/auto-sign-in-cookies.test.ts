// @vitest-environment node
// A3-19, revisión u21 (hallazgo 1): una entrada automática que falla o se queda a medias (el código de dos pasos sin
// terminar, un cierre de sesión que GoTrue no contesta, una recuperación que cambió la contraseña con los dos cierres
// fallidos) no deja ninguna cookie de sesión. El camino real: las acciones, startAppSession, authenticate,
// completePasswordReset, el cliente con cookies de la app (@supabase/ssr) y supabase-js; solo GoTrue es falso (fetch).
// Todo es sintético.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";
import { cookies } from "next/headers";

vi.mock("server-only", () => ({}));
const { acceptInvitation } = vi.hoisted(() => ({ acceptInvitation: vi.fn() }));
vi.mock("next/headers", () => ({
  cookies: vi.fn(),
  headers: vi.fn(async () => new Headers({ "x-forwarded-for": "203.0.113.21" })),
}));
vi.mock("@/lib/action-redirect", () => ({ redirectAfterAction: async (url: string) => { throw new Error(`redirect:${url}`); } }));
vi.mock("@/lib/data/people", async (original) => ({ ...await original<object>(), acceptInvitation }));

const { resetPasswordAction } = await import("@/app/reset-password/actions");
const { acceptInvitationAction } = await import("@/app/invite/[token]/actions");
const { signInLimits, startAppSession } = await import("@/lib/app-sign-in");

const GOTRUE = "https://example.supabase.co/auth/v1";
const EMAIL = "sasha@cedar.example.test";
const CHOSEN = "synthetic long pass 21";
const CODE = "482913";
const TOKEN = "0123456789abcdef0123456789abcdef0123456789abcdef01234567";

// Un JWT sin firmar basta: supabase-js solo lee su contenido (aal, exp).
const jwt = (payload: Record<string, unknown>) => ["{\"alg\":\"HS256\",\"typ\":\"JWT\"}", JSON.stringify(payload)].map(part => Buffer.from(part).toString("base64url")).join(".") + ".c2lnbmF0dXJl";
const user = (mfa: boolean) => ({ id: "example-user", aud: "authenticated", role: "authenticated", email: EMAIL,
  factors: mfa ? [{ id: "example-factor", factor_type: "totp", status: "verified", friendly_name: "Example" }] : [] });

type Options = { mfa?: boolean; logout?: number; signInCode?: boolean };
// GoTrue falso: cada sesión lleva su nombre en el refresh token, para saber cuál quedó en la cookie.
function fakeGoTrue({ mfa = false, logout = 500, signInCode = true }: Options = {}) {
  const calls: string[] = [];
  // La sesión que GoTrue dio la última vez (la recuperación o la entrada), que el código de dos pasos eleva a aal2.
  let current = "";
  const session = (name: string, aal: "aal1" | "aal2") => {
    const now = Math.floor(Date.now() / 1000);
    return { access_token: jwt({ sub: "example-user", aud: "authenticated", role: "authenticated", aal, exp: now + 3600, iat: now, session_id: name, amr: [{ method: "password", timestamp: now }] }),
      token_type: "bearer", expires_in: 3600, expires_at: now + 3600, refresh_token: name, user: user(mfa) };
  };
  const json = (status: number, body: unknown) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    const route = `${method} ${url.pathname.replace("/auth/v1", "")}${url.searchParams.get("grant_type") ? `?${url.searchParams.get("grant_type")}` : ""}${url.searchParams.get("scope") ? `?${url.searchParams.get("scope")}` : ""}`;
    calls.push(route);
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, string> : {};
    if (route === "POST /verify") return json(200, session(current = "recovery-session", "aal1"));
    if (route === "POST /token?password") return body.password === CHOSEN ? json(200, session(current = "sign-in-session", "aal1")) : json(400, { code: "invalid_credentials", msg: "Invalid login credentials" });
    if (route === "GET /user" || route === "PUT /user") return json(200, user(mfa));
    if (route === "POST /factors/example-factor/challenge") return json(200, { id: "example-challenge", type: "totp", expires_at: Math.floor(Date.now() / 1000) + 300 });
    if (route === "POST /factors/example-factor/verify") {
      // La recuperación acepta el código bueno; la entrada, según signInCode.
      if (body.code !== CODE || (current === "sign-in-session" && !signInCode)) return json(422, { code: "mfa_verification_failed", msg: "Invalid TOTP code entered" });
      return json(200, session(`${current}-aal2`, "aal2"));
    }
    if (route.startsWith("POST /logout")) return logout === 204 ? json(204, null) : json(logout, { code: "unexpected_failure", msg: "logout failed" });
    return json(404, { code: "not_found", msg: route });
  }));
  return calls;
}

let jar: NextResponse["cookies"];
// Las cookies de sesión que siguen vivas (con valor), y la sesión que guardan (su refresh token).
const live = () => jar.getAll().filter(cookie => cookie.name.startsWith("le-admin-auth") && cookie.value);
function storedSession(): string | null {
  const chunks = live().filter(cookie => /^le-admin-auth(\.\d+)?$/.test(cookie.name)).sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }));
  if (!chunks.length) return null;
  const raw = chunks.map(cookie => cookie.value).join("");
  const text = raw.startsWith("base64-") ? Buffer.from(raw.slice(7), "base64url").toString() : raw;
  return (JSON.parse(text) as { refresh_token: string }).refresh_token;
}
const form = (values: Record<string, string>) => { const data = new FormData(); for (const [key, value] of Object.entries(values)) data.set(key, value); return data; };

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("ADMIN_MOCK", "0");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "public-example-key");
  jar = new NextResponse().cookies;
  vi.mocked(cookies).mockResolvedValue(jar as never);
  signInLimits.ip.reset();
  signInLimits.email.reset();
  acceptInvitation.mockResolvedValue({ email: EMAIL });
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("A3-19 review: no half session after an automatic sign-in", () => {
  it("sign-in: two-step code not given and the logout fails: no session cookie at all", async () => {
    const calls = fakeGoTrue({ mfa: true, logout: 500 });
    const result = await startAppSession(EMAIL, CHOSEN, "", "203.0.113.21");
    expect(result).toMatchObject({ ok: false, reason: "code_required" });
    expect(calls).toContain("POST /logout?local");
    expect(live()).toEqual([]);
  });

  it("sign-in succeeds: the session cookie is written once authentication is complete", async () => {
    fakeGoTrue({ mfa: true });
    fakeGoTrue({ mfa: true });
    expect(await startAppSession(EMAIL, CHOSEN, CODE, "203.0.113.21")).toEqual({ ok: true });
    expect(storedSession()).toBe("sign-in-session-aal2");
    expect(jar.get(live()[0].name)).toMatchObject({ path: "/admin", httpOnly: true, sameSite: "lax" });
  });

  it("verified-MFA reset, both logouts fail, the sign-in code is refused: the fallback and no session cookie", async () => {
    const calls = fakeGoTrue({ mfa: true, logout: 500, signInCode: false });
    await expect(resetPasswordAction({}, form({ token_hash: TOKEN, password: CHOSEN, confirm: CHOSEN, code: CODE }))).rejects.toThrow("redirect:/sign-in?password=set");
    expect(calls).toEqual(expect.arrayContaining(["PUT /user", "POST /logout?global", "POST /logout?local", "POST /token?password"]));
    expect(live()).toEqual([]);
    expect(jar.get("le-admin-demo-signed-out")?.value).toBe("1");
  });

  it("verified-MFA reset, both logouts fail, the sign-in works: only the new sign-in session is kept", async () => {
    fakeGoTrue({ mfa: true, logout: 500 });
    await expect(resetPasswordAction({}, form({ token_hash: TOKEN, password: CHOSEN, confirm: CHOSEN, code: CODE }))).rejects.toThrow("redirect:/choose-client");
    expect(storedSession()).toBe("sign-in-session-aal2");
  });

  it("a refused reset (wrong two-step code) with a failing logout leaves no recovery session", async () => {
    fakeGoTrue({ mfa: true, logout: 500 });
    expect(await resetPasswordAction({}, form({ token_hash: TOKEN, password: CHOSEN, confirm: CHOSEN, code: "000000" }))).toMatchObject({ spent: true });
    expect(live()).toEqual([]);
  });

  it("consumed invitation, the sign-in stops at the two-step code and the logout fails: the notice and no session cookie", async () => {
    fakeGoTrue({ mfa: true, logout: 503 });
    expect(await acceptInvitationAction({}, form({ token: "a".repeat(64), password: CHOSEN, confirm: CHOSEN }))).toEqual({ email: EMAIL, signIn: true });
    expect(live()).toEqual([]);
  });

  it("consumed invitation, the sign-in works: the session cookie is set", async () => {
    fakeGoTrue();
    await expect(acceptInvitationAction({}, form({ token: "a".repeat(64), password: CHOSEN, confirm: CHOSEN }))).rejects.toThrow("redirect:/choose-client");
    expect(storedSession()).toBe("sign-in-session");
  });

  // Revisión u21b (hallazgo 6): el navegador ya tiene una sesión en trozos (y su verificador). Una entrada que GoTrue
  // acepta y luego falla debe borrarlos a mano (dropSession): el cliente preparado aparte no los lee ni los toca, así
  // que sin ese borrado explícito seguirían vivos.
  const seedChunks = () => {
    for (const name of ["le-admin-auth.0", "le-admin-auth.1", "le-admin-auth.2", "le-admin-auth-code-verifier"]) jar.set(name, `example-old-${name}`, { path: "/admin" });
  };
  it("existing session chunks, then a sign-in refused at the two-step code: every chunk is cleared", async () => {
    fakeGoTrue({ mfa: true, logout: 500 });
    seedChunks();
    expect(live()).toHaveLength(4);
    expect(await startAppSession(EMAIL, CHOSEN, "000000", "203.0.113.21")).toMatchObject({ ok: false });
    expect(live()).toEqual([]);
  });

  it("existing session chunks, then a recovery refused at the two-step code: every chunk is cleared", async () => {
    fakeGoTrue({ mfa: true, logout: 500 });
    seedChunks();
    expect(await resetPasswordAction({}, form({ token_hash: TOKEN, password: CHOSEN, confirm: CHOSEN, code: "000000" }))).toMatchObject({ spent: true });
    expect(live()).toEqual([]);
  });

  it("a wrong password keeps the browser's previous session untouched (today's sign-in form)", async () => {
    fakeGoTrue();
    jar.set("le-admin-auth", "example-previous-session", { path: "/admin" });
    expect(await startAppSession(EMAIL, "not the password", "", "203.0.113.21")).toMatchObject({ ok: false, reason: "invalid_credentials" });
    expect(jar.get("le-admin-auth")?.value).toBe("example-previous-session");
  });
});
