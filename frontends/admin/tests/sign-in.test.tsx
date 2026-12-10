import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DemoEntry, SignInForm } from "@/components/sign-in-form";

vi.mock("@/app/actions", () => ({ signIn: vi.fn(), enterDemo: vi.fn() }));

describe("sign-in form", () => {
  // Step 5 of the prototype plan: no Yale SSO button while SSO is not configured (it was always disabled).
  it("labels email and password (no two-step code) and offers no Yale SSO while it is not configured", () => {
    render(<SignInForm mock={false} />);
    expect(screen.getByLabelText("Email")).toHaveAttribute("type", "email");
    expect(screen.getByLabelText("Password")).toHaveAttribute("type", "password");
    expect(screen.queryByLabelText("Two-step code")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Use Yale SSO" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Enter example workspace" })).not.toBeInTheDocument();
  });
  it("offers a credential-free entry in example mode", () => {
    render(<><SignInForm mock /><DemoEntry /></>);
    expect(screen.getByRole("button", { name: "Enter example workspace" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Sign in" })).toBeDisabled();
  });
});

// Step 5 of the prototype plan (2026-12-05): one filled button, Show password, the demo entries as quiet links.
describe("sign-in as in the mock-up", () => {
  it("Sign in is the one filled button; Show password reveals and hides it", () => {
    const { container } = render(<SignInForm mock={false} />);
    expect([...container.querySelectorAll(".button")].map(button => button.textContent)).toEqual(["Sign in"]);
    const toggle = screen.getByRole("button", { name: "Show password" });
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(toggle);
    expect(screen.getByLabelText("Password")).toHaveAttribute("type", "text");
    fireEvent.click(screen.getByRole("button", { name: "Hide password" }));
    expect(screen.getByLabelText("Password")).toHaveAttribute("type", "password");
  });
  it("the demo entries are quiet links in their own box", () => {
    render(<DemoEntry />);
    const box = screen.getByRole("form", { name: "Demo access" });
    for (const name of ["Enter example workspace", "Enter as an example client"]) expect(within(box).getByRole("button", { name })).toHaveClass("link-button");
  });
  // The project owner, 2026-12-10 ("vuélvela como estaba antes, como fondo"): the art is behind the whole page again,
  // as on the other access pages, with the form on its card; the rest of step 5 stays.
  it("the page puts the art behind the whole page, under the form's card", () => {
    const page = readFileSync(resolve(process.cwd(), "src/app/sign-in/page.tsx"), "utf8");
    expect(page).toMatch(/<main className="auth-page"><Companion screen="sign-in" \/>\s*<section className="auth-card"/);
    expect(page).not.toMatch(/auth-split|auth-art|auth-tagline/);
    const css = readFileSync(resolve(process.cwd(), "src/app/globals.css"), "utf8");
    expect(css).not.toMatch(/\.auth-split|\.auth-art|\.auth-tagline/);
    expect(css).toMatch(/\n\.auth-page \{[^}]*background: var\(--subtle\) var\(--auth-art\) center bottom \/ cover no-repeat;/);
    expect(css).toMatch(/\n\.auth-card \{[^}]*background: var\(--surface\);/);
  });
});
