// Lote A de las auditorías UX del 2026-12-04 (A1-07, A1-09, A1-16, A1-23, A3-06 en parte): el menú en tres grupos con
// cada ajuste a un clic dentro de su pantalla de tarea, el lugar actual marcado en cada ruta, la búsqueda de la barra que
// sigue montada y lleva a un paciente cuando ningún pedido coincide, y el salto de etapa del Pipeline que mueve el foco.
// Solo datos sintéticos.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { useState } from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppShell } from "@/components/app-shell";
import { Pipeline } from "@/components/pipeline";
import { PipelineOverview } from "@/components/pipeline-overview";
import { demoClients, demoOrders, demoSession } from "@/lib/demo";
import { navigation, sidebarNavigation } from "@/lib/navigation";
import { emptyFilters, scopeToAudience, type PipelineFilters } from "@/lib/pipeline-filters";
import { installHistorySync, navigateOnLinkClick } from "./helpers/url-state";

const pathname = vi.hoisted(() => ({ current: "/pipeline" }));
vi.mock("next/navigation", async () => {
  const { useSearchParamsMock } = await import("./helpers/url-state");
  return { useSearchParams: useSearchParamsMock, usePathname: () => pathname.current, useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) };
});
vi.mock("@/app/actions", () => ({ signOut: vi.fn(), switchView: vi.fn(), setTheme: vi.fn(async () => undefined) }));

installHistorySync();
beforeEach(() => { pathname.current = "/pipeline"; window.history.replaceState(null, "", "/pipeline"); });

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
const nav = () => screen.getByRole("navigation", { name: "Admin navigation" });
const hrefs = (role: string, view: "staff" | "client" = "staff") => sidebarNavigation(view, role).groups.map(group => [group.title, group.items.map(item => item.href)]);

describe("A1-09: the menu in three groups", () => {
  it("lab staff see Lab work, Clients and Settings, with every role the same list", () => {
    const expected = [
      ["LAB WORK", ["/home", "/pipeline", "/receive-shipment", "/receive", "/sample-registry", "/storage", "/batch-run", "/ingest-results", "/qc-review", "/release"]],
      ["CLIENTS", ["/clients", "/patients", "/studies", "/people"]],
      ["SETTINGS", ["/instruments-panels", "/shipping-instructions", "/notifications", "/audit-log"]],
    ];
    for (const role of ["Owner", "Admin", "Operator"]) expect(hrefs(role)).toEqual(expected);
  });

  it("every screen left out of the menu is one click inside its task home, and that home links to it", () => {
    const homes: Record<string, string> = {
      "/new-order": "/pipeline", "/batch-builder": "/batch-run", "/name-dictionary": "/ingest-results",
      "/datasets": "/release", "/release-policy": "/release", "/roles-permissions": "/people",
      // 0082 (risk 16): Partner shipments, one click inside Receive a tube.
      "/partner-shipments": "/receive",
    };
    const shown = sidebarNavigation("staff", "Operator").groups.flatMap(group => group.items.map(item => item.href));
    const inside = navigation.flatMap(group => group.items).filter(item => item.inside);
    expect(Object.fromEntries(inside.map(item => [item.href, item.inside]))).toEqual(homes);
    const pageOf: Record<string, string> = {
      "/pipeline": "src/components/pipeline.tsx", "/batch-run": "src/app/(workspace)/batch-run/page.tsx",
      "/ingest-results": "src/app/(workspace)/ingest-results/results-form.tsx", "/release": "src/app/(workspace)/release/page.tsx",
      "/people": "src/app/(workspace)/people/page.tsx", "/receive": "src/app/(workspace)/receive/page.tsx",
    };
    for (const [href, home] of Object.entries(homes)) {
      expect(shown, href).not.toContain(href);
      expect(shown, home).toContain(home);
      expect(read(pageOf[home]), `${home} links to ${href}`).toContain(`href="${href}"`);
    }
  });

  it("client roles keep their rules, and the client home is named as its page is", () => {
    const labels = (role: string) => sidebarNavigation("client", role).groups.flatMap(group => group.items.map(item => item.label));
    expect(labels("Client admin")).toEqual(["Your orders", "Request an order", "Notifications"]);
    expect(labels("Requester")).toEqual(["Your orders", "Request an order", "Notifications"]);
    expect(labels("Viewer")).toEqual(["Your orders", "Notifications"]);
  });
});

describe("A1-16: the current place for every route", () => {
  const marked = () => within(nav()).getAllByRole("link").filter(link => link.hasAttribute("aria-current")).map(link => [link.textContent, link.getAttribute("aria-current")]);
  it("marks the exact screen as page and, for a detail or inside screen, its menu home as location", () => {
    const cases: [string, string, "page" | "location"][] = [
      ["/pipeline", "Pipeline", "page"], ["/orders/ORD044", "Pipeline", "location"], ["/new-order", "Pipeline", "location"],
      ["/samples/ORD044-S001", "Sample registry", "location"], ["/batch-builder", "Batch run", "location"], ["/batch-run/B2026-031", "Batch run", "location"],
      ["/storage/print", "Storage", "location"], ["/receive-shipment/labels", "Receive shipment", "location"], ["/name-dictionary", "Ingest results", "location"],
      ["/release/v-1", "Release", "location"], ["/datasets", "Release", "location"], ["/release-policy", "Release", "location"],
      ["/clients/example-cedar", "Clients", "location"], ["/clients/example-cedar/clinical", "Clients", "location"], ["/patients/SYN-001", "Patients", "location"],
      ["/studies", "Studies", "page"], ["/studies/STD001", "Studies", "location"], ["/roles-permissions", "People", "location"],
    ];
    for (const [path, label, kind] of cases) {
      pathname.current = path;
      const view = render(<AppShell session={demoSession}>Page</AppShell>);
      expect(marked(), path).toEqual([[label, kind]]);
      view.unmount();
    }
  });
  it("a client's order marks Your orders as its location", () => {
    pathname.current = "/orders/ORD044";
    render(<AppShell session={{ ...demoSession, view: "client", role: "Client admin", selectedClient: demoSession.clients[0] }}>Order</AppShell>);
    expect(marked()).toEqual([["Your orders", "location"]]);
  });
  it("opening the phone Menu on a detail page focuses its menu home", async () => {
    pathname.current = "/samples/ORD044-S001";
    const user = userEvent.setup();
    render(<AppShell session={demoSession}>Sample</AppShell>);
    await user.click(screen.getByRole("button", { name: "Menu" }));
    expect(within(nav()).getByRole("link", { name: "Sample registry" })).toHaveFocus();
  });
  it("draws the location like the current screen", () => {
    const css = read("src/app/globals.css");
    expect(css).toMatch(/\n\.nav-link\[aria-current="page"\], \.nav-link\[aria-current="location"\] \{ background: var\(--tint\); color: var\(--blue\);/);
    expect(css).toMatch(/\n\.nav-link\[aria-current="location"\] \.nav-icon \{ color: var\(--blue\); \}/);
  });
});

describe("A1-07: the header search", () => {
  const App = () => <div onClickCapture={navigateOnLinkClick}><AppShell session={demoSession}><PipelineOverview orders={demoOrders} clients={demoClients} today="2026-11-07T12:00:00Z" /></AppShell></div>;
  it("keeps the same input while the board's search changes, and shows the board's query", () => {
    render(<App />);
    const header = screen.getByRole("searchbox", { name: "Search orders" });
    fireEvent.change(screen.getByRole("searchbox", { name: "Search orders in the overview" }), { target: { value: "pilot" } });
    expect(screen.getByRole("searchbox", { name: "Search orders" })).toBe(header);
    expect(header).toHaveValue("pilot");
  });
  it("never replaces what a person is typing in it", async () => {
    const user = userEvent.setup();
    render(<App />);
    const header = screen.getByRole("searchbox", { name: "Search orders" });
    await user.click(header);
    await user.type(header, "ORD0");
    act(() => window.history.replaceState(null, "", "/pipeline?q=other"));
    expect(screen.getByRole("searchbox", { name: "Search orders" })).toBe(header);
    expect(header).toHaveValue("ORD0");
  });
});

const now = new Date("2026-11-07T12:00:00Z");
function Harness({ initial = emptyFilters }: { initial?: PipelineFilters }) {
  const [filters, setFilters] = useState(initial);
  return <Pipeline data={scopeToAudience(demoOrders, demoClients, "staff")} filters={filters} onChange={setFilters} now={now} />;
}

describe("A1-07 and A3-06: no order matches a search", () => {
  it("says so in plain words and offers the patient with that code", () => {
    render(<Harness initial={{ ...emptyFilters, query: " SYN-001 " }} />);
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("No orders match “SYN-001”. Clear filters or try an order code.");
    expect(status).not.toHaveTextContent("Nothing contains");
    expect(within(status).getByRole("link", { name: "Find patient SYN-001" })).toHaveAttribute("href", "/patients?q=SYN-001");
  });
  it("offers no patient link when the search is empty", () => {
    render(<Harness initial={{ ...emptyFilters, focus: "blocked", clients: ["example-atlas"], stages: [0] }} />);
    expect(within(screen.getByRole("status")).queryByRole("link", { name: /Find patient/ })).not.toBeInTheDocument();
  });
});

describe("A1-23: the stage jump", () => {
  it("scrolls to the chosen stage and puts focus on its heading", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const board = screen.getByRole("region", { name: "Order pipeline" });
    const column = within(board).getByRole("region", { name: "Excel built" });
    column.scrollIntoView = vi.fn();
    screen.getByRole("button", { name: /^Stage 09 Excel built,/ }).focus();
    await user.keyboard("{Enter}");
    expect(column.scrollIntoView).toHaveBeenCalledWith({ block: "nearest", inline: "nearest" });
    expect(within(column).getByRole("heading", { level: 2, name: "Excel built" })).toHaveFocus();
    // El tablero sigue siendo una sola región enfocable; al título se llega con el salto, no con Tab.
    expect(board).toHaveAttribute("tabindex", "0");
    expect(within(column).getByRole("heading", { level: 2 })).toHaveAttribute("tabindex", "-1");
  });
});

// La pantalla de envío vive en el grupo Settings del menú (auditoría del 12-04, A1-16): ninguna página dice ya Organization.
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
describe("no page heading still says Organization", () => {
  it("every eyebrow uses the menu's group names", () => {
    const root = join(__dirname, "..", "src", "app");
    const files: string[] = [];
    const walk = (dir: string) => { for (const name of readdirSync(dir)) { const path = join(dir, name); if (statSync(path).isDirectory()) walk(path); else if (path.endsWith(".tsx")) files.push(path); } };
    walk(root);
    const offenders = files.filter(file => /className="eyebrow">Organization/.test(readFileSync(file, "utf8")));
    expect(offenders).toEqual([]);
  });
});
