"use client";

import { useActionState, useEffect, useId, useState } from "react";
import { enterDemo, signIn } from "@/app/actions";
import Link from "@/components/app-link";
import { FormAlert } from "@/components/error-summary";
import { leaveApp } from "@/lib/leave-app";
import { nexoReturnPath } from "@/lib/return-path";

// next: where to return after signing in, an invitation link or a Nexo path (the server checks it again). A Nexo path
// comes back in the state and the browser leaves the app for it; the link is there if that navigation does not happen.
// Step 5 of the prototype plan (2026-12-05): one filled button (Sign in), Show password, and no Yale SSO button while
// SSO is not configured (it never was: the button was always disabled). The demo entries are DemoEntry, under the form.
export function SignInForm({ mock, next }: { mock: boolean; next?: string }) {
  const [state, action, pending] = useActionState(signIn, {});
  const [shown, setShown] = useState(false);
  const id = useId();
  useEffect(() => { if (state.next) leaveApp(state.next); }, [state.next]);
  const forgot = nexoReturnPath(next);
  return <form action={action}>
    {/* A1-27: la negativa toma el foco; se monta de nuevo tras cada intento, así cada negativa vuelve a enfocarse. */}
    {state.error && !pending && <FormAlert>{state.error}</FormAlert>}
    {state.next && <p className="notice success" role="status">Signed in. <a href={state.next}>Continue to Nexo →</a></p>}
    {next && <input type="hidden" name="next" value={next} />}
    <label className="field"><span className="field-label">Email</span><input name="email" type="email" autoComplete="username" placeholder="you@example.invalid" required disabled={mock || pending} /></label>
    <div className="field">
      <label className="field-label" htmlFor={`${id}-password`}>Password</label>
      <div className="password-field">
        <input id={`${id}-password`} name="password" type={shown ? "text" : "password"} autoComplete="current-password" required disabled={mock || pending} />
        <button type="button" className="password-toggle" aria-controls={`${id}-password`} aria-pressed={shown} aria-label={shown ? "Hide password" : "Show password"}
          disabled={mock || pending} onClick={() => setShown(value => !value)}>{shown ? "Hide" : "Show"}</button>
      </div>
    </div>
    <button className="button" disabled={mock || pending}>{pending ? "Signing in…" : "Sign in"}</button>
    <p className="auth-forgot"><Link href={forgot ? `/forgot-password?next=${encodeURIComponent(forgot)}` : "/forgot-password"}>Forgot your password?</Link></p>
  </form>;
}

// The demo's entries, quiet, in a dashed box at the end of the card (only in the demo).
// member: la entrada como Member del lab, solo con ADMIN_MOCK=1 (A3-12, revisión u20).
export function DemoEntry({ member = false }: { member?: boolean }) {
  return <form action={enterDemo} className="auth-demo" aria-label="Demo access">
    <p>Demo only: <button className="link-button">Enter example workspace</button> or <button className="link-button" name="view" value="client">Enter as an example client</button>{member && <> or <button className="link-button" name="view" value="member">Enter as a lab member</button></>}.</p>
    <p className="sso-note">Demo access needs no email, password, or backend.</p>
  </form>;
}
