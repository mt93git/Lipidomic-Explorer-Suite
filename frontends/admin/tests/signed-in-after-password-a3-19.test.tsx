// A3-19 (auditoría UX del 2026-12-04, decisión del coordinador): tras aceptar una invitación o activar o restablecer la
// contraseña, la persona entra directamente con la contraseña que acaba de elegir, por el mismo código de sesión que el
// inicio de sesión normal (startAppSession, con sus límites), y llega donde llega un inicio de sesión normal. Si esa
// entrada falla por cualquier motivo, vuelve lo de hoy con el aviso "Your password is set. Sign in to continue." La
// contraseña nunca se registra, se repite ni va en una URL. En el demo, lo de hoy. Solo datos sintéticos.
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { headerValues, setCookie, acceptInvitation, leaveApp } = vi.hoisted(() => ({
  headerValues: new Map<string, string>(), setCookie: vi.fn(), acceptInvitation: vi.fn(), leaveApp: vi.fn(),
}));
vi.mock("next/headers", () => ({
  headers: vi.fn(async () => ({ get: (name: string) => headerValues.get(name) ?? null, has: () => false })),
  cookies: vi.fn(async () => ({ set: setCookie, getAll: () => [] })),
}));
let environment = { mock: false, url: "https://example.test", anonKey: "anon-example" };
vi.mock("@/lib/environment", () => ({ getEnvironment: vi.fn(() => environment) }));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: vi.fn(), createAnonAuthClient: vi.fn() }));
vi.mock("@/lib/action-redirect", () => ({ redirectAfterAction: async (url: string) => { throw new Error(`redirect:${url}`); } }));
vi.mock("@/lib/data/people", async (original) => ({ ...await original<object>(), acceptInvitation }));
vi.mock("@/lib/leave-app", () => ({ leaveApp }));

const { resetPasswordAction } = await import("@/app/reset-password/actions");
const { acceptInvitationAction } = await import("@/app/invite/[token]/actions");
const { AcceptForm } = await import("@/app/invite/[token]/accept-form");
const { default: SignInPage } = await import("@/app/sign-in/page");
const { createAdminClient } = await import("@/lib/supabase/server");
const { signInLimits } = await import("@/lib/app-sign-in");
const { PASSWORD_SET } = await import("@/lib/password-reset");

const EMAIL = "kai@cedar.example.test";
const CHOSEN = "synthetic long pass";
const TOKEN = "0123456789abcdef0123456789abcdef0123456789abcdef01234567";
const NEXO = "/nexo/?dataset=44444444-4444-4444-8444-444444444444";

function fakeAuth({ login = null as { status: number; message: string } | null } = {}) {
  const auth = {
    verifyOtp: vi.fn().mockResolvedValue({ data: { user: { id: "example-user", email: EMAIL }, session: {} }, error: null }),
    updateUser: vi.fn().mockResolvedValue({ data: { user: { id: "example-user" } }, error: null }),
    signOut: vi.fn().mockResolvedValue({ error: null }),
    signInWithPassword: vi.fn().mockResolvedValue(login ? { data: {}, error: login } : { data: { session: {} }, error: null }),
    mfa: {
      getAuthenticatorAssuranceLevel: vi.fn().mockResolvedValue({ data: { currentLevel: "aal1", nextLevel: "aal1" }, error: null }),
      listFactors: vi.fn(), challengeAndVerify: vi.fn(),
    },
  };
  vi.mocked(createAdminClient).mockResolvedValue({ auth } as never);
  return auth;
}
const form = (values: Record<string, string>) => { const data = new FormData(); for (const [key, value] of Object.entries(values)) data.set(key, value); return data; };
const resetForm = (extra: Record<string, string> = {}) => form({ token_hash: TOKEN, password: CHOSEN, confirm: CHOSEN, code: "", ...extra });
const inviteForm = (extra: Record<string, string> = {}) => form({ token: "a".repeat(64), name: "Synthetic Person", password: CHOSEN, confirm: CHOSEN, ...extra });
// Nada de lo que la aplicación escribe en la consola lleva la contraseña.
const logged = () => JSON.stringify([...vi.mocked(console.error).mock.calls, ...vi.mocked(console.log).mock.calls, ...vi.mocked(console.warn).mock.calls]);

beforeEach(() => {
  vi.clearAllMocks();
  environment = { mock: false, url: "https://example.test", anonKey: "anon-example" };
  headerValues.clear();
  headerValues.set("x-forwarded-for", "203.0.113.9");
  signInLimits.ip.reset();
  signInLimits.email.reset();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  acceptInvitation.mockResolvedValue({ email: EMAIL });
});

describe("A3-19: reset password and activation sign the person in", () => {
  for (const purpose of ["reset", "activate"]) {
    it(`${purpose}: after the change, signs in with the new password and lands where a sign-in lands`, async () => {
      const auth = fakeAuth();
      await expect(resetPasswordAction({}, resetForm({ purpose }))).rejects.toThrow("redirect:/choose-client");
      expect(auth.signInWithPassword).toHaveBeenCalledWith({ email: EMAIL, password: CHOSEN });
      // Después del cambio y del cierre de sesión en todas partes.
      expect(auth.updateUser.mock.invocationCallOrder[0]).toBeLessThan(auth.signInWithPassword.mock.invocationCallOrder[0]);
      expect(auth.signOut.mock.invocationCallOrder[0]).toBeLessThan(auth.signInWithPassword.mock.invocationCallOrder[0]);
      expect(logged()).not.toContain(CHOSEN);
    });
  }

  it("if the sign-in fails, goes to sign in with the notice, never with the password in the URL", async () => {
    const auth = fakeAuth({ login: { status: 400, message: "Invalid login credentials" } });
    const thrown = await resetPasswordAction({}, resetForm()).catch((error: Error) => error.message);
    expect(thrown).toBe("redirect:/sign-in?password=set");
    expect(auth.updateUser).toHaveBeenCalled();
    render(await SignInPage({ searchParams: Promise.resolve({ password: "set" }) }));
    expect(screen.getByRole("status")).toHaveTextContent("Your password is set. Sign in to continue.");
    expect(PASSWORD_SET).toBe("Your password is set. Sign in to continue.");
  });

  it("the sign-in limits apply: a blocked email is not tried and falls back", async () => {
    const auth = fakeAuth();
    for (let i = 0; i < 5; i++) signInLimits.email.fail(`email:${EMAIL}`);
    await expect(resetPasswordAction({}, resetForm({ purpose: "activate" }))).rejects.toThrow("redirect:/sign-in?password=set");
    expect(auth.signInWithPassword).not.toHaveBeenCalled();
  });

  it("without the account's email (GoTrue did not give it), falls back", async () => {
    const auth = fakeAuth();
    auth.verifyOtp.mockResolvedValue({ data: { user: { id: "example-user" }, session: {} }, error: null });
    await expect(resetPasswordAction({}, resetForm())).rejects.toThrow("redirect:/sign-in?password=set");
    expect(auth.signInWithPassword).not.toHaveBeenCalled();
  });

  it("the demo keeps today's behaviour", async () => {
    environment = { mock: true, url: "", anonKey: "" };
    const { issueDemoResetLink } = await import("@/lib/password-reset");
    const token = new URLSearchParams(issueDemoResetLink().split("?")[1]).get("token_hash") as string;
    await expect(resetPasswordAction({}, resetForm({ token_hash: token }))).rejects.toThrow("redirect:/sign-in?reset=done");
    expect(createAdminClient).not.toHaveBeenCalled();
  });
});

describe("A3-19: accepting an invitation signs the person in", () => {
  it("creates the account, then signs in with the same password and lands where a sign-in lands", async () => {
    const auth = fakeAuth();
    await expect(acceptInvitationAction({}, inviteForm())).rejects.toThrow("redirect:/choose-client");
    expect(acceptInvitation).toHaveBeenCalledWith({ token: "a".repeat(64), password: CHOSEN, name: "Synthetic Person" });
    expect(auth.signInWithPassword).toHaveBeenCalledWith({ email: EMAIL, password: CHOSEN });
    expect(logged()).not.toContain(CHOSEN);
  });

  it("a Nexo next: signed in, the form leaves the app for it, as the sign-in form does", async () => {
    fakeAuth();
    expect(await acceptInvitationAction({}, inviteForm({ next: NEXO }))).toEqual({ email: EMAIL, next: NEXO });
    await expect(acceptInvitationAction({}, inviteForm({ next: "https://evil.example/nexo/" }))).rejects.toThrow("redirect:/choose-client");
  });

  it("if the sign-in fails, says the password is set and offers Sign in", async () => {
    fakeAuth({ login: { status: 400, message: "Invalid login credentials" } });
    const state = await acceptInvitationAction({}, inviteForm());
    expect(state).toEqual({ email: EMAIL, signIn: true });
    expect(JSON.stringify(state)).not.toContain(CHOSEN);
  });

  it("the sign-in limits apply to the invitation too", async () => {
    const auth = fakeAuth();
    for (let i = 0; i < 10; i++) signInLimits.ip.fail("ip:203.0.113.9");
    expect(await acceptInvitationAction({}, inviteForm())).toEqual({ email: EMAIL, signIn: true });
    expect(auth.signInWithPassword).not.toHaveBeenCalled();
  });

  it("the demo keeps today's behaviour", async () => {
    environment = { mock: true, url: "", anonKey: "" };
    expect(await acceptInvitationAction({}, inviteForm())).toEqual({ email: EMAIL });
    expect(createAdminClient).not.toHaveBeenCalled();
  });

  it("the form: the fallback notice with Sign in, and a Nexo next it leaves for", async () => {
    vi.resetModules();
    const accept = vi.fn().mockResolvedValueOnce({ email: EMAIL, signIn: true }).mockResolvedValueOnce({ email: EMAIL, next: NEXO });
    vi.doMock("@/app/invite/[token]/actions", () => ({ acceptInvitationAction: accept, acceptMyInvitationAction: vi.fn() }));
    const { AcceptForm: Form } = await import("@/app/invite/[token]/accept-form");
    const user = userEvent.setup();
    const { unmount } = render(<Form token={TOKEN} email={EMAIL} minPassword={12} />);
    await user.type(screen.getByLabelText("Your name"), "Synthetic Person");
    await user.type(screen.getByLabelText("Password"), CHOSEN);
    await user.type(screen.getByLabelText("Repeat password"), CHOSEN);
    await user.click(screen.getByRole("button", { name: "Set password and join" }));
    expect(await screen.findByText("Your password is set. Sign in to continue.")).toBeVisible();
    expect(screen.getByRole("link", { name: "Sign in →" })).toHaveAttribute("href", "/sign-in");
    unmount();
    render(<Form token={TOKEN} email={EMAIL} minPassword={12} next={NEXO} />);
    expect(document.querySelector("input[name=next]")).toHaveValue(NEXO);
    await user.type(screen.getByLabelText("Your name"), "Synthetic Person");
    await user.type(screen.getByLabelText("Password"), CHOSEN);
    await user.type(screen.getByLabelText("Repeat password"), CHOSEN);
    await user.click(screen.getByRole("button", { name: "Set password and join" }));
    expect(await screen.findByRole("link", { name: "Continue to Nexo →" })).toHaveAttribute("href", NEXO);
    expect(leaveApp).toHaveBeenCalledWith(NEXO);
    vi.doUnmock("@/app/invite/[token]/actions");
  });

  it("the demo form still says the account is ready", async () => {
    vi.resetModules();
    vi.doMock("@/app/invite/[token]/actions", () => ({ acceptInvitationAction: vi.fn().mockResolvedValue({ email: EMAIL }), acceptMyInvitationAction: vi.fn() }));
    const { AcceptForm: Form } = await import("@/app/invite/[token]/accept-form");
    const user = userEvent.setup();
    render(<Form token={TOKEN} email={EMAIL} minPassword={12} />);
    await user.type(screen.getByLabelText("Your name"), "Synthetic Person");
    await user.type(screen.getByLabelText("Password"), CHOSEN);
    await user.type(screen.getByLabelText("Repeat password"), CHOSEN);
    await user.click(screen.getByRole("button", { name: "Set password and join" }));
    expect(await screen.findByText(/Your account is ready\./)).toBeVisible();
    vi.doUnmock("@/app/invite/[token]/actions");
    expect(AcceptForm).toBeTypeOf("function");
  });
});
