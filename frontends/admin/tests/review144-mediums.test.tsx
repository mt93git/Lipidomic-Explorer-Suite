// The medium findings of the cross-review of PR 144 (2026-12-04), fixed with step 2: a modal phone menu, the page never
// left inert after widening, arrow keys in the theme picker, readable skipped wells, 3:1 edges on controls drawn with
// --line, and print pages light in every state. Synthetic data only.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppShell } from "@/components/app-shell";
import { ThemeSwitch } from "@/components/theme-switch";
import { demoSession } from "@/lib/demo";

const pathname = vi.hoisted(() => ({ current: "/pipeline" }));
vi.mock("next/navigation", () => ({ usePathname: () => pathname.current, useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }), useSearchParams: () => new URLSearchParams() }));
vi.mock("@/app/actions", () => ({ signOut: vi.fn(), switchView: vi.fn(), setTheme: vi.fn(async () => undefined) }));

const src = resolve(process.cwd(), "src");
const read = (path: string) => readFileSync(join(src, path), "utf8");
const rules = (css: string) => [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m => ({ selector: m[1].trim(), body: m[2] }));
const rule = (css: string, selector: string) => rules(css).filter(item => item.selector === selector).map(item => item.body).join(" ");

let wide: ((event: { matches: boolean }) => void) | null = null;
beforeEach(() => {
  pathname.current = "/pipeline";
  wide = null;
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({ matches: false, media: query, addEventListener: (_: string, fn: (event: { matches: boolean }) => void) => { wide = fn; }, removeEventListener: vi.fn() })) as never;
});

describe("phone menu as a modal (cross-review medium)", () => {
  it("while open, everything outside the sheet and Menu is inert: brand, search, skip link and the page", async () => {
    const user = userEvent.setup();
    const { container } = render(<AppShell session={demoSession}>Board</AppShell>);
    await user.click(screen.getByRole("button", { name: "Menu" }));
    for (const element of [container.querySelector(".brand"), container.querySelector(".search"), container.querySelector(".skip-link"), container.querySelector("main")]) expect(element).toHaveAttribute("inert");
    expect(screen.getByRole("button", { name: "Menu" })).not.toHaveAttribute("inert");
  });
  // Step 5 of the prototype plan: the account band comes after the screens, so the last control is in it (Sign out).
  it("Shift+Tab from Menu wraps to the last control of the sheet; the backdrop takes no focus", async () => {
    const user = userEvent.setup();
    const { container } = render(<AppShell session={demoSession}>Board</AppShell>);
    const button = screen.getByRole("button", { name: "Menu" });
    await user.click(button);
    expect(container.querySelector(".menu-backdrop")).toHaveAttribute("tabindex", "-1");
    button.focus();
    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    expect(document.activeElement?.closest("#admin-nav, #topbar-menu")).not.toBeNull();
  });
  it("choosing the current screen closes it and returns focus to Menu", async () => {
    const user = userEvent.setup();
    render(<AppShell session={demoSession}>Board</AppShell>);
    const button = screen.getByRole("button", { name: "Menu" });
    await user.click(button);
    await user.click(within(screen.getByRole("navigation", { name: "Admin navigation" })).getByRole("link", { name: "Pipeline" }));
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(button).toHaveFocus();
  });
  it("widening past the phone layout closes it, so the page is never left inert", async () => {
    const user = userEvent.setup();
    const { container } = render(<AppShell session={demoSession}>Board</AppShell>);
    await user.click(screen.getByRole("button", { name: "Menu" }));
    expect(container.querySelector("main")).toHaveAttribute("inert");
    act(() => wide?.({ matches: true }));
    expect(container.querySelector("main")).not.toHaveAttribute("inert");
    expect(screen.getByRole("button", { name: "Menu" })).toHaveAttribute("aria-expanded", "false");
  });
});

describe("theme picker keyboard (cross-review medium)", () => {
  it("one tab stop; arrow keys move and choose", () => {
    render(<ThemeSwitch initial="light" />);
    const [light, dark, system] = screen.getAllByRole("radio");
    expect([light, dark, system].map(radio => radio.getAttribute("tabindex"))).toEqual(["0", "-1", "-1"]);
    light.focus();
    fireEvent.keyDown(light, { key: "ArrowRight" });
    expect(dark).toHaveAttribute("aria-checked", "true");
    expect(dark).toHaveFocus();
    fireEvent.keyDown(dark, { key: "ArrowLeft" });
    expect(light).toHaveAttribute("aria-checked", "true");
    fireEvent.keyDown(light, { key: "ArrowLeft" });
    expect(system).toHaveAttribute("aria-checked", "true");
    expect(document.documentElement.dataset.theme).toBe("system");
  });
});

describe("contrast and print (cross-review mediums)", () => {
  it("a skipped well keeps its readable fill and is marked by a dashed ring", () => {
    const body = rule(read("components/visual-map.module.css"), ".well > span.skip");
    expect(body).not.toMatch(/color-mix|opacity/);
    expect(body).toMatch(/dashed/);
  });
  it("edges that identify a control use --field-line", () => {
    const globals = read("app/globals.css");
    for (const selector of [".filter-chip", ".summary-tile", ".client-row", ".menu summary"]) expect(rule(globals, selector), selector).toMatch(/border: 1px solid var\(--field-line\);/);
    expect(rule(read("components/directory.module.css"), ".filter summary")).toMatch(/border: 1px solid var\(--field-line\);/);
    expect(read("app/samples.css")).toMatch(/::file-selector-button \{[^}]*border: 1px solid var\(--field-line\);/);
    expect(read("components/companion/companion.module.css")).toMatch(/\.tipActions \.ghost\{[^}]*border:1px solid var\(--field-line\)/);
  });
  it("every print page is paper in every state, and printing any page leaves the app's chrome out", () => {
    expect(read("app/(workspace)/receive-shipment/labels/page.tsx")).toMatch(/return <div className="paper">/);
    const print = read("app/(workspace)/storage/print/page.tsx");
    expect(print).not.toMatch(/className=\{styles\.sheet\}/);
    expect(read("app/globals.css")).toMatch(/@media print \{\s*\.topbar, \.sidebar, \.skip-link, \.example-banner, \.menu-backdrop \{ display: none !important; \}/);
  });
});

describe("short cross-review of PR 145 (2026-12-04)", () => {
  it("no select's own padding lets the drawn chevron cover its text", () => {
    expect(rule(read("app/globals.css"), "select")).toMatch(/padding-right: 40px !important;/);
  });
  it("a skipped well has its own high-contrast dashed ring", () => {
    expect(rule(read("components/visual-map.module.css"), ".well > span.skip")).toMatch(/border: 2px dashed var\(--ink\);/);
  });
  it("the client guide never prints over a page", () => {
    expect(read("components/companion/companion.module.css")).toMatch(/@media print\{\.dock,\.fly,\.pop,\.ring,\.tip\{display:none!important\}\}/);
  });
  it("the logo is one responsive image that keeps its name on a phone", () => {
    const logo = read("components/lab-logo.tsx");
    expect(logo).toMatch(/<picture className="lab-logo">/);
    expect(logo).toMatch(/<source media="\(max-width: 760px\)"/);
    expect(logo.match(/alt=/g)).toHaveLength(1);
  });
});
