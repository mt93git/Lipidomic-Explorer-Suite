"use client";

import { useActionState, useEffect } from "react";
import Link from "@/components/app-link";
import { FormAlert } from "@/components/error-summary";
import { leaveApp } from "@/lib/leave-app";
import { signInHref } from "@/lib/return-path";
import { acceptInvitationAction, acceptMyInvitationAction } from "./actions";

// next (both forms): a Nexo path (already checked) to continue to once the invitation is accepted.
export function AcceptForm({ token, email, minPassword, next }: { token: string; email: string; minPassword: number; next?: string }) {
  const [state, action, pending] = useActionState(acceptInvitationAction, {});
  // A3-19: ya dentro, una ruta de Nexo se abre como en el formulario de inicio de sesión (el enlace queda por si no).
  useEffect(() => { if (state.next) leaveApp(state.next); }, [state.next]);
  if (state.next) return <p className="notice success" role="status">Signed in. <a href={state.next}>Continue to Nexo →</a></p>;
  if (state.signIn) return <div role="status">
    {/* Las mismas palabras que PASSWORD_SET (lib/password-reset.ts, que no se importa en el navegador: usa node:crypto). */}
    <p className="notice success">Your password is set. Sign in to continue.</p>
    <Link className="button" href={signInHref(next)}>Sign in →</Link>
  </div>;
  if (state.email) return <div role="status">
    <p className="notice success"><strong>Your account is ready.</strong> Sign in with {state.email} and the password you chose.</p>
    <Link className="button" href={signInHref(next)}>Sign in →</Link>
  </div>;
  return <form action={action} aria-busy={pending}>
    <input type="hidden" name="token" value={token} />
    {next && <input type="hidden" name="next" value={next} />}
    <input type="email" name="username" value={email} autoComplete="username" readOnly hidden />
    {/* F10 (0069): the name orders and Nexo show for this person, instead of their email. */}
    <label className="field"><span className="field-label">Your name</span>
      <input name="name" autoComplete="name" maxLength={120} required aria-describedby="name-help" /></label>
    <p id="name-help" className="muted"><small>As the lab and your team will see it.</small></p>
    <label className="field"><span className="field-label">Password</span>
      <input name="password" type="password" autoComplete="new-password" minLength={minPassword} required aria-describedby="password-help" /></label>
    <label className="field"><span className="field-label">Repeat password</span>
      <input name="confirm" type="password" autoComplete="new-password" minLength={minPassword} required /></label>
    <p id="password-help" className="muted"><small>At least {minPassword} characters.</small></p>
    <button className="button" disabled={pending}>{pending ? "Setting up…" : "Set password and join"}</button>
    {state.error && <FormAlert>{state.error}</FormAlert>}
  </form>;
}

// The invited email already has an account and is signed in on this browser: their name and one button, no password.
export function AcceptMineForm({ token, target, next }: { token: string; target: string; next?: string }) {
  const [state, action, pending] = useActionState(acceptMyInvitationAction, {});
  if (state.email) return <div role="status">
    <p className="notice success"><strong>You have joined as {target}.</strong> Your password has not changed.</p>
    {next ? <a className="button" href={next}>Continue to Nexo →</a> : <Link className="button" href="/">Continue →</Link>}
  </div>;
  return <form action={action} aria-busy={pending}>
    <input type="hidden" name="token" value={token} />
    {/* ASTR38 (0070): the name this membership shows, as on the new-account form. */}
    <label className="field"><span className="field-label">Your name</span>
      <input name="name" autoComplete="name" maxLength={120} required aria-describedby="mine-name-help" /></label>
    <p id="mine-name-help" className="muted"><small>As the lab and your team will see it.</small></p>
    <button className="button" disabled={pending}>{pending ? "Joining…" : "Accept invitation"}</button>
    {state.error && <FormAlert>{state.error}</FormAlert>}
  </form>;
}
