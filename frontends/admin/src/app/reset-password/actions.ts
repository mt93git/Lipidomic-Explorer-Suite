"use server";

import { cookies, headers } from "next/headers";
import { clientIp } from "@/lib/access-requests";
import { redirectAfterAction } from "@/lib/action-redirect";
import { dropSession, stagedSession, startAppSession } from "@/lib/app-sign-in";
import { clientCookie, preferenceCookieOptions, signedOutCookie, viewCookie } from "@/lib/auth-cookies";
import { completePasswordReset } from "@/lib/auth-service";
import { getEnvironment } from "@/lib/environment";
import { isTokenHash, spendDemoResetLink, validateNewPassword } from "@/lib/password-reset";

// expired: the link cannot be used (show the way back to Forgot password); spent: it was used up by this attempt.
export type ResetState = { error?: string; expired?: boolean; spent?: boolean; attempt?: number };
const expired: ResetState = { expired: true };

// The Reset password form's POST (and the Activate page's, purpose=activate: the same link and steps, only the words and
// the sign-in banner differ): the only place the link's token is checked and spent. The password rules come
// first so a typo does not use up the link. The password goes to GoTrue only and is never stored or logged.
// A3-19 (decisión del coordinador): en vivo, con la contraseña ya cambiada, la persona entra con ella por el mismo código
// que el inicio de sesión normal (startAppSession: sus límites, su código de dos pasos) y llega donde llega ese inicio
// (/choose-client, que lleva al personal a /home). Si falla por lo que sea, lo de hoy con el aviso PASSWORD_SET. La
// contraseña solo pasa a GoTrue dentro de esta petición; nunca va a una URL ni a un registro. El demo no cambia.
// Revisión u21 (hallazgo 1): la sesión de recuperación nunca llega al navegador (stagedSession); con el enlace aceptado,
// el navegador queda sin ninguna cookie de sesión aunque GoTrue no conteste a los cierres, y solo una entrada completa
// (startAppSession) escribe la suya.
export async function resetPasswordAction(previous: ResetState, form: FormData): Promise<ResetState> {
  const attempt = (previous.attempt ?? 0) + 1;
  const token = form.get("token_hash");
  if (!isTokenHash(token)) return { ...expired, attempt };
  const password = String(form.get("password") ?? "");
  const problem = validateNewPassword(password, String(form.get("confirm") ?? ""));
  if (problem) return { error: problem, attempt };
  const mock = getEnvironment().mock;
  let signedIn = false;
  if (mock) {
    if (!spendDemoResetLink(token)) return { ...expired, attempt };
  } else {
    const session = await stagedSession();
    if (!session) return { error: "Password reset is unavailable right now. Please try again in a few minutes.", attempt };
    const code = String(form.get("code") ?? "").trim();
    const result = await completePasswordReset(session.client, token, password, code);
    if (result.ok || result.reason === "spent") await dropSession(session.staged);
    if (!result.ok) return result.reason === "expired" ? { ...expired, attempt } : { error: result.error, spent: result.reason === "spent", attempt };
    if (result.email) signedIn = (await startAppSession(result.email, password, code, clientIp(await headers())).catch(() => null))?.ok === true;
  }
  if (signedIn) return redirectAfterAction("/choose-client");
  // Signed out on this browser too (the demo's session is these cookies), with no client or view left over.
  const store = await cookies();
  store.set(signedOutCookie, "1", preferenceCookieOptions);
  store.set(clientCookie, "", { ...preferenceCookieOptions, maxAge: 0 });
  store.set(viewCookie, "", { ...preferenceCookieOptions, maxAge: 0 });
  if (!mock) return redirectAfterAction("/sign-in?password=set");
  return redirectAfterAction(form.get("purpose") === "activate" ? "/sign-in?activated=done" : "/sign-in?reset=done");
}
