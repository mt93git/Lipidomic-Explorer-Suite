"use server";

import { headers } from "next/headers";
import { clientIp } from "@/lib/access-requests";
import { redirectAfterAction } from "@/lib/action-redirect";
import { startAppSession } from "@/lib/app-sign-in";
import { acceptInvitation, acceptMyInvitation, DataError } from "@/lib/data/people";
import { getEnvironment } from "@/lib/environment";
import { nexoReturnPath } from "@/lib/return-path";

// next: signed in, a Nexo path the form leaves the app for (A3-19). signIn: the account is ready but the automatic
// sign-in did not work: the page says the password is set and offers Sign in.
export type AcceptState = { error?: string; email?: string; next?: string; signIn?: true };

// The public last step of an invitation: the person gives their name (F10) and sets a password; the server creates the account and accepts.
// The password goes to GoTrue only (live) and is never stored or logged by the app.
// A3-19 (decisión del coordinador): en vivo, con la cuenta creada, la persona entra con esa misma contraseña por el
// código del inicio de sesión normal (startAppSession, con sus límites) y llega donde llega ese inicio: /choose-client, o
// la ruta de Nexo (next, comprobada otra vez aquí) que el formulario abre. Si falla, signIn: el aviso y Sign in. La
// contraseña no sale de esta petición (ni en el estado ni en una URL). El demo no cambia.
export async function acceptInvitationAction(_previous: AcceptState, form: FormData): Promise<AcceptState> {
  const token = String(form.get("token") ?? "");
  const password = String(form.get("password") ?? "");
  if (password !== String(form.get("confirm") ?? "")) return { error: "The two passwords do not match." };
  let email: string;
  try {
    email = (await acceptInvitation({ token, password, name: String(form.get("name") ?? "").slice(0, 500) })).email;
  } catch (error) {
    if (error instanceof DataError) return { error: error.message };
    throw error;
  }
  if (getEnvironment().mock) return { email };
  const session = await startAppSession(email, password, "", clientIp(await headers())).catch(() => null);
  if (!session?.ok) return { email, signIn: true };
  const next = nexoReturnPath(form.get("next"));
  if (next) return { email, next };
  return redirectAfterAction("/choose-client");
}

// A person who already has an account, signed in as the invited email: the role is added, the password untouched; the
// name they give goes on that new membership (ASTR38).
export async function acceptMyInvitationAction(_previous: AcceptState, form: FormData): Promise<AcceptState> {
  try {
    return { email: (await acceptMyInvitation(String(form.get("token") ?? ""), String(form.get("name") ?? "").slice(0, 500))).email };
  } catch (error) {
    if (error instanceof DataError) return { error: error.message };
    throw error;
  }
}
