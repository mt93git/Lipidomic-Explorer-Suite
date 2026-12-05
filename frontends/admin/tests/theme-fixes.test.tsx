// Light theme by default with a theme picker, print always light, and the fixes of the review of PR 142 (Sol 6.2,
// 2026-12-04: findings 1, 2, 8 and 9). The project owner: "el tema por defecto debería ser el claro, y se debe poder
// cambiar". Synthetic data only.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppShell } from "@/components/app-shell";
import { ThemeSwitch } from "@/components/theme-switch";
import { demoSession } from "@/lib/demo";
import { themeFrom } from "@/lib/theme";

const pathname = vi.hoisted(() => ({ current: "/pipeline" }));
vi.mock("next/navigation", () => ({ usePathname: () => pathname.current, useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }), useSearchParams: () => new URLSearchParams() }));
vi.mock("@/app/actions", () => ({ signOut: vi.fn(), switchView: vi.fn(), setTheme: vi.fn(async () => undefined) }));

const src = resolve(process.cwd(), "src");
const read = (path: string) => readFileSync(join(src, path), "utf8");
const block = (css: string, start: string) => { const i = css.indexOf(start); if (i < 0) return ""; let depth = 0; for (let j = css.indexOf("{", i); j < css.length; j++) { if (css[j] === "{") depth++; if (css[j] === "}" && --depth === 0) return css.slice(i, j + 1); } return ""; };
const tokens = (css: string) => Object.fromEntries([...css.matchAll(/--([a-z-]+): (#[0-9a-f]{6});/g)].map(m => [m[1], m[2]]));
const lum = (hex: string) => { const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(c => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4); return .2126 * r + .7152 * g + .0722 * b; };
const ratio = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + .05) / (y + .05); };

beforeEach(() => { document.documentElement.removeAttribute("data-theme"); document.cookie = "le-admin-theme=; max-age=0; path=/"; pathname.current = "/pipeline"; });

describe("theme: light by default, chosen per browser", () => {
  it("reads the saved choice and falls back to light", () => {
    expect(themeFrom(undefined)).toBe("light");
    expect(themeFrom("nonsense")).toBe("light");
    for (const value of ["light", "dark", "system"] as const) expect(themeFrom(value)).toBe(value);
  });

  it("the root layout renders the saved theme on <html>, so the first paint already has it", () => {
    const layout = read("app/layout.tsx");
    expect(layout).toMatch(/data-theme=\{theme\}/);
    expect(layout).toMatch(/themeFrom\(\(await cookies\(\)\)\.get\(themeCookie\)\?\.value\)/);
  });

  it("the picker offers Light, Dark and System, applies a choice at once and saves it", async () => {
    const user = userEvent.setup();
    const actions = await import("@/app/actions");
    render(<ThemeSwitch initial="light" />);
    const group = screen.getByRole("radiogroup", { name: "Theme" });
    expect(within(group).getAllByRole("radio").map(radio => radio.textContent)).toEqual(["Light", "Dark", "System"]);
    expect(within(group).getByRole("radio", { name: "Light" })).toHaveAttribute("aria-checked", "true");
    await user.click(within(group).getByRole("radio", { name: "Dark" }));
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(within(group).getByRole("radio", { name: "Dark" })).toHaveAttribute("aria-checked", "true");
    expect(actions.setTheme).toHaveBeenCalledWith("dark");
  });

  it("the picker is compact (three icons, each named), and the top bar's tools keep their width so the search never covers them", () => {
    render(<ThemeSwitch initial="system" />);
    for (const radio of screen.getAllByRole("radio")) expect(radio.querySelector("svg")).not.toBeNull();
    expect(screen.getByRole("radio", { name: "System" })).toHaveAttribute("title", "System");
    expect(read("app/globals.css")).toMatch(/\n\.topbar-tools \{[^}]*flex: 0 0 auto;/);
  });

  it("the picker is in the top bar's tools (the phone Menu on a phone)", () => {
    render(<AppShell session={demoSession}>Board</AppShell>);
    expect(document.getElementById("topbar-menu")).toContainElement(screen.getByRole("radiogroup", { name: "Theme" }));
  });

  it("the night palette applies only to the screen, for Dark, or for System when the system is dark", () => {
    const css = read("app/tokens.css");
    expect(css).not.toMatch(/@media \(prefers-color-scheme: dark\) \{\s*:root \{/);
    const dark = block(css, "@media screen {");
    const system = block(css, "@media screen and (prefers-color-scheme: dark) {");
    expect(dark).toMatch(/:root\[data-theme="dark"\] \{[^}]*color-scheme: dark;[^}]*--surface: #151f29;/);
    expect(system).toMatch(/:root\[data-theme="system"\] \{[^}]*color-scheme: dark;[^}]*--surface: #151f29;/);
    // The same night values in both blocks.
    expect(tokens(dark)).toEqual(tokens(system));
  });
});

describe("print is always light (Sol 1)", () => {
  it("the light palette is also declared on .paper, and both print pages are paper", () => {
    const css = read("app/tokens.css");
    expect(css).toMatch(/:root, \.paper \{[^}]*color-scheme: light;[^}]*--surface: #ffffff;/);
    expect(read("app/globals.css")).toMatch(/\n\.paper \{[^}]*background: var\(--paper\);[^}]*color: var\(--ink\);/);
    expect(read("app/(workspace)/receive-shipment/labels/page.tsx")).toMatch(/className=\{`\$\{styles\.labels\} paper`\}/);
    expect(read("app/(workspace)/storage/print/page.tsx")).toMatch(/className=\{`\$\{styles\.sheet\} paper`\}/);
  });
});

describe("cross-review of PR 144 (2026-12-04)", () => {
  it("the new-version notice never prints, so it cannot cover a sample code on the labels (high)", () => {
    expect(read("components/update-notice.module.css")).toMatch(/@media print \{\s*\.bar \{ display: none !important; \}\s*\}/);
  });
  it("offline builds keep their system fonts", () => {
    expect(read("app/tokens.css")).toMatch(/html\.system-fonts \{[^}]*--font-body: system-ui,/);
  });
});

describe("contrast in both themes (Sol 8 and 9)", () => {
  const css = read("app/tokens.css");
  const light = tokens(block(css, ":root, .paper {"));
  const dark = tokens(block(css, "@media screen {"));
  const night = { ...light, ...dark };
  it("control and state borders reach 3:1 on every surface they sit on", () => {
    for (const [name, palette] of [["light", light], ["dark", night]] as const) {
      for (const surface of ["surface", "paper", "subtle"]) expect(ratio(palette["field-line"], palette[surface]), `${name} field-line on ${surface}`).toBeGreaterThanOrEqual(3);
      for (const [line, tint] of [["accent-line", "tint"], ["ok-line", "ok-tint"], ["warning-line", "warning-tint"], ["danger-line", "danger-tint"]])
        for (const ground of ["surface", tint]) expect(ratio(palette[line], palette[ground]), `${name} ${line} on ${ground}`).toBeGreaterThanOrEqual(3);
    }
  });
  it("popups, the skip link and placeholders use theme colours; secondary buttons have a 3:1 edge", () => {
    const globals = read("app/globals.css");
    expect(globals).toMatch(/\n\.skip-link \{[^}]*background: var\(--surface\);/);
    expect(globals).toMatch(/\n\.scope-menu \{[^}]*background: var\(--surface\);/);
    expect(globals).toMatch(/\n\.topbar \.scope-menu :focus-visible \{ outline-color: var\(--blue\); \}/);
    expect(globals).toMatch(/\ninput::placeholder, textarea::placeholder \{ color: var\(--muted\); opacity: 1; \}/);
    expect(globals).toMatch(/\n\.button\.secondary \{[^}]*border-color: var\(--field-line\);/);
  });
  it("no text or action is faded with opacity where the review measured it", () => {
    expect(read("app/samples.css")).not.toMatch(/\.remove-cell \.link-button \{[^}]*opacity: \.35/);
    expect(read("app/(workspace)/qc-review/qc-review.module.css")).not.toMatch(/opacity: \.75/);
    expect(read("components/deliverables.module.css")).not.toMatch(/data-retired="true"\] \{ opacity/);
    expect(read("components/visual-map.module.css")).not.toMatch(/span\.skip \{ opacity/);
    const companion = read("components/companion/companion.module.css");
    for (const fixed of ["#5b6b78", "#486779", "#f4f7f9", "color:#fff"]) expect(companion, fixed).not.toContain(fixed);
    expect(read("components/update-notice.module.css")).toMatch(/\.reload:hover \{[^}]*color: var\(--on-accent\);/);
  });
});

describe("phone menu as one dialog (Sol 2)", () => {
  it("opening moves focus into the sheet, makes the page inert, and names both parts", async () => {
    const user = userEvent.setup();
    const { container } = render(<AppShell session={demoSession}>Board</AppShell>);
    const button = screen.getByRole("button", { name: "Menu" });
    expect(button.getAttribute("aria-controls")?.split(" ")).toEqual(["topbar-menu", "admin-nav"]);
    await user.click(button);
    const main = container.querySelector("main")!;
    expect(main).toHaveAttribute("inert");
    expect(document.getElementById("topbar-menu")!.contains(document.activeElement) || document.getElementById("admin-nav")!.contains(document.activeElement)).toBe(true);
  });
  it("Escape from anywhere closes it and returns focus to Menu", async () => {
    const user = userEvent.setup();
    render(<AppShell session={demoSession}>Board</AppShell>);
    const button = screen.getByRole("button", { name: "Menu" });
    await user.click(button);
    act(() => { (document.activeElement as HTMLElement | null)?.blur(); });
    await user.keyboard("{Escape}");
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(button).toHaveFocus();
  });
  it("choosing a screen closes it, even the current one, and Back does not reopen it", async () => {
    const user = userEvent.setup();
    const view = render(<AppShell session={demoSession}>Board</AppShell>);
    const button = screen.getByRole("button", { name: "Menu" });
    await user.click(button);
    await user.click(within(screen.getByRole("navigation", { name: "Admin navigation" })).getByRole("link", { name: "Pipeline" }));
    expect(button).toHaveAttribute("aria-expanded", "false");
    await user.click(button);
    pathname.current = "/clients";
    view.rerender(<AppShell session={demoSession}>Board</AppShell>);
    expect(screen.getByRole("button", { name: "Menu" })).toHaveAttribute("aria-expanded", "false");
    pathname.current = "/pipeline";
    view.rerender(<AppShell session={demoSession}>Board</AppShell>);
    expect(screen.getByRole("button", { name: "Menu" })).toHaveAttribute("aria-expanded", "false");
  });
});
