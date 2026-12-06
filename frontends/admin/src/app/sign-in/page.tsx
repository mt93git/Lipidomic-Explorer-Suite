import type { Metadata } from "next";
import Link from "@/components/app-link";
import { Companion } from "@/components/companion/Companion";
import { getEnvironment } from "@/lib/environment";
import { DemoEntry, SignInForm } from "@/components/sign-in-form";
import { ACTIVATE_DONE, PASSWORD_SET, RESET_DONE } from "@/lib/password-reset";
import { nexoReturnPath, signInNext } from "@/lib/return-path";
import { LabLogo } from "@/components/lab-logo";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Sign in" };

export default async function SignInPage({ searchParams }: { searchParams: Promise<{ error?: string; next?: string; reset?: string; activated?: string; password?: string }> }) {
  const { mock, adminMock } = getEnvironment();
  const { error, next, reset, activated, password } = await searchParams;
  const returnTo = signInNext(next);
  const nexo = nexoReturnPath(returnTo);
  return <>
    <header className="topbar"><Link className="brand" href="/"><LabLogo /><span className="brand-name">Lipidomic Explorer</span><span className="badge">ADMIN</span></Link></header>
    {/* Step 5 of the prototype plan (2026-12-05): the sign-in art beside the form (a band above it on a phone). */}
    <main className="auth-page auth-split"><Companion screen="sign-in" />
      <div className="auth-art"><p className="auth-tagline"><strong>Lipidomic Explorer</strong>Orders, tubes and results of the lipidomics service, in one place.</p></div>
      <section className="auth-card" aria-labelledby="sign-in-title">
      <div className="eyebrow">Libreros Lab · Lipidomics service</div>{mock && <span className="example-label">Example data</span>}
      <h1 id="sign-in-title">Sign in</h1><p className="muted">Sign in to follow your orders or to work in the lab.</p>
      {error === "sign-out" && <p className="error" role="alert">Sign-out could not be completed. Your session may still be active; return to the workspace and try again.</p>}
      {reset === "done" && <p className="notice success" role="status">{RESET_DONE}</p>}
      {activated === "done" && <p className="notice success" role="status">{ACTIVATE_DONE}</p>}
      {password === "set" && <p className="notice success" role="status">{PASSWORD_SET}</p>}
      {returnTo && !nexo && <p className="notice">Sign in with the invited email address; you will return to the invitation to accept it.</p>}
      {nexo && <p className="notice">Sign in with your lab account; you will return to Nexo.</p>}
      <SignInForm mock={mock} next={returnTo} />
      <hr className="auth-divider" />
      <p className="sso-note auth-switch">New to the lipidomics service? <Link href="/request-access">Request access →</Link></p>
      {mock && <DemoEntry member={adminMock === true} />}
    </section></main>
  </>;
}
