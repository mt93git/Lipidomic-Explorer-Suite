// The project owner (2026-12-04): "deberíamos poner iconos en el menú de la barra lateral izquierda". One drawn line icon
// per screen, in the text colour (blue on the current screen), hidden from screen readers (the label names the link).
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AppShell } from "@/components/app-shell";
import { NAV_ICONS } from "@/components/nav-icon";
import { demoSession } from "@/lib/demo";
import { sidebarNavigation } from "@/lib/navigation";

vi.mock("next/navigation", () => ({ usePathname: () => "/pipeline", useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }), useSearchParams: () => new URLSearchParams() }));
vi.mock("@/app/actions", () => ({ signOut: vi.fn(), switchView: vi.fn(), setTheme: vi.fn(async () => undefined) }));

describe("sidebar icons", () => {
  it("every screen of the lab and of the client portal has its own icon", () => {
    const hrefs = [...new Set([...sidebarNavigation("staff", "Owner").groups, ...sidebarNavigation("client", "Client admin").groups]
      .flatMap(group => group.items.map(item => item.href)))];
    expect(hrefs.filter(href => !NAV_ICONS[href])).toEqual([]);
    // No two screens share a drawing (Notifications is the same screen in both views).
    const drawings = Object.values(NAV_ICONS);
    expect(new Set(drawings).size).toBe(drawings.length);
  });
  it("each sidebar link shows its icon, hidden from screen readers, and no diamond", () => {
    render(<AppShell session={demoSession}>Board</AppShell>);
    const links = within(screen.getByRole("navigation", { name: "Admin navigation" })).getAllByRole("link");
    for (const link of links) {
      const icon = link.querySelector("svg.nav-icon");
      expect(icon, link.textContent ?? "").not.toBeNull();
      expect(icon).toHaveAttribute("aria-hidden", "true");
    }
    expect(screen.getByRole("navigation", { name: "Admin navigation" }).textContent).not.toMatch(/[◇▥]/);
  });
  it("the icon takes the text colour, blue on the current screen", () => {
    const css = readFileSync(resolve(process.cwd(), "src/app/globals.css"), "utf8");
    expect(css).toMatch(/\n\.nav-icon \{[^}]*width: 20px;[^}]*color: var\(--muted\);/);
    expect(css).toMatch(/\n\.nav-link\[aria-current="page"\] \.nav-icon \{ color: var\(--blue\); \}/);
  });
});
