// Lote C de las auditorías UX del 2026-12-04 (A3-16, A3-09, A3-14): la portada del personal del laboratorio en /home,
// la tarjeta "Received this week" del Pipeline y la cuenta de versiones que esperan la firma de quien entra, junto a
// Release en el menú. Solo datos sintéticos.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { useState } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppShell } from "@/components/app-shell";
import { withBasePath } from "@/lib/base-path";
import { Pipeline } from "@/components/pipeline";
import { demoClients, demoOrders, demoSession } from "@/lib/demo";
import { labToday } from "@/lib/lab-time";
import type { Order } from "@/lib/models";
import { navLocation, sidebarNavigation } from "@/lib/navigation";
import { emptyFilters, focusKeys, focusLabels, matchesFocus, receivedWithin, scopeToAudience, type PipelineFilters } from "@/lib/pipeline-filters";
import { demoDefaultPolicy, demoLabStaff } from "@/lib/release-demo";
import { staffHome, waitingForSignature, weekSummary, type StaffHomeInput } from "@/lib/staff-home";
import { StaffHome } from "@/app/(workspace)/home/./staff-home";

const pathname = vi.hoisted(() => ({ current: "/home" }));
const redirect = vi.hoisted(() => vi.fn((to: string) => { throw new Error(`redirect:${to}`); }));
vi.mock("next/navigation", () => ({ usePathname: () => pathname.current, useSearchParams: () => new URLSearchParams(), useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }), redirect, notFound: vi.fn() }));
vi.mock("@/app/actions", () => ({ signOut: vi.fn(), switchView: vi.fn(), setTheme: vi.fn(async () => undefined) }));
const session = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/session", () => ({ requireWorkspace: vi.fn(async () => session.current), requireSession: vi.fn(async () => session.current) }));
vi.mock("@/lib/data/orders", () => ({ listOrders: vi.fn(), listClients: vi.fn() }));
vi.mock("@/lib/data/shipment-checkin", () => ({ listAwaitingCheckin: vi.fn() }));
vi.mock("@/lib/data/release", () => ({ listSignaturesWaiting: vi.fn() }));
vi.mock("@/lib/data/study-intake", () => ({ getRecentTubes: vi.fn() }));
vi.mock("@/lib/data/access-requests", () => ({ pendingAccessCount: vi.fn(async () => 0) }));
vi.mock("next/headers", () => ({ cookies: vi.fn(async () => ({ get: () => undefined })) }));

const { listOrders, listClients } = await import("@/lib/data/orders");
const { listAwaitingCheckin } = await import("@/lib/data/shipment-checkin");
const { listSignaturesWaiting } = await import("@/lib/data/release");
const { getRecentTubes } = await import("@/lib/data/study-intake");

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
// Una semana de laboratorio fija: "ahora" es el 10 de marzo de 2099 a mediodía en Nueva York.
const now = new Date("2099-03-10T12:00:00-05:00");
const daysAgo = (days: number) => labToday(new Date(now.getTime() - days * 24 * 60 * 60 * 1000));
const order = (code: string, extra: Partial<Order> = {}): Order => ({ ...demoOrders[0], code, clientId: "example-cedar", released: false, releasedAt: undefined, received: "", gates: [{ label: "Check", status: "pending" }], ...extra });

beforeEach(() => {
  pathname.current = "/home";
  session.current = demoSession;
  redirect.mockClear();
});

describe("A3-09: Received this week on Pipeline", () => {
  it("an order whose arrival falls in the same rolling 7 days as Released is received this week", () => {
    expect(focusKeys).toContain("received");
    expect(focusLabels.received.label).toBe("Received this week");
    expect(receivedWithin(order("ORD101", { received: daysAgo(0) }), now)).toBe(true);
    expect(receivedWithin(order("ORD102", { received: daysAgo(6) }), now)).toBe(true);
    expect(receivedWithin(order("ORD103", { received: daysAgo(9) }), now)).toBe(false);
    expect(receivedWithin(order("ORD104", { received: "" }), now)).toBe(false);
    // Un día que aún no llegó (los datos de ejemplo de 2099) no es "esta semana".
    expect(receivedWithin(order("ORD105", { received: "2099-03-12" }), now)).toBe(false);
    expect(matchesFocus(order("ORD106", { received: daysAgo(2), released: true, releasedAt: now.toISOString() }), "received", now)).toBe(true);
  });

  it("an arrival with its receipt instant uses the same instant window as Released", () => {
    const hoursAgo = (hours: number) => new Date(now.getTime() - hours * 60 * 60 * 1000).toISOString();
    // Hace 7 días y 2 horas: el día del laboratorio aún toca la ventana, el instante ya no (como Released).
    const late = hoursAgo(7 * 24 + 2);
    expect(receivedWithin(order("ORD107", { received: labToday(new Date(late)), receivedAt: late }), now)).toBe(false);
    const inside = hoursAgo(7 * 24 - 1);
    expect(receivedWithin(order("ORD108", { received: labToday(new Date(inside)), receivedAt: inside }), now)).toBe(true);
    expect(receivedWithin(order("ORD109", { received: labToday(now), receivedAt: hoursAgo(-2) }), now)).toBe(false);
  });

  function Harness({ orders }: { orders: Order[] }) {
    const [filters, setFilters] = useState<PipelineFilters>(emptyFilters);
    return <Pipeline data={scopeToAudience(orders, demoClients, "staff")} filters={filters} onChange={setFilters} now={now} />;
  }
  it("shows a Received this week tile that filters the board to those orders", () => {
    render(<Harness orders={[order("ORD101", { received: daysAgo(1), description: "Arrived this week" }), order("ORD103", { received: daysAgo(20), description: "Arrived long ago" })]} />);
    const tiles = screen.getByRole("group", { name: "Attention states" });
    expect(within(tiles).getAllByRole("button")).toHaveLength(7);
    const tile = within(tiles).getByRole("button", { name: /Received this week/ });
    expect(tile).toHaveTextContent("1");
    fireEvent.click(tile);
    expect(tile).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("Arrived this week")).toBeInTheDocument();
    expect(screen.queryByText("Arrived long ago")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove filter: Received this week" })).toBeInTheDocument();
  });

  it("seven tiles keep one row on a wide screen (the grid follows the count)", () => {
    expect(read("src/components/pipeline.module.css")).toMatch(/repeat\(7, minmax\(0, ?1fr\)\)/);
  });
});

describe("A3-14: versions waiting for your signature next to Release", () => {
  const built = (id: string, signatures: string[], extra: { status?: "built" | "released"; archivedAt?: string | null } = {}) =>
    ({ id, status: extra.status ?? "built", archivedAt: extra.archivedAt ?? null, signatures: signatures.map(userId => ({ userId })) });
  const reviewerA = demoLabStaff.find(person => person.userId === "example-reviewer-a")!;
  const operator = demoLabStaff.find(person => person.userId === "example-staff")!;

  it("counts the built versions this person may sign and has not signed", () => {
    const datasets = [built("v1", []), built("v2", ["example-reviewer-a"]), built("v3", ["example-reviewer-b"]), built("v4", [], { status: "released" }),
      built("v5", [], { archivedAt: "2099-03-01T00:00:00Z" }), built("v6", ["example-reviewer-a", "example-reviewer-b"])];
    expect(waitingForSignature(datasets, demoDefaultPolicy, demoLabStaff, reviewerA).map(item => item.id)).toEqual(["v1", "v3"]);
    // Quien no firma según la política no tiene nada esperando su firma.
    expect(waitingForSignature(datasets, demoDefaultPolicy, demoLabStaff, operator)).toEqual([]);
    expect(waitingForSignature(datasets, demoDefaultPolicy, demoLabStaff, null)).toEqual([]);
  });

  it("the Release entry shows the count in the sidebar count style, and nothing at zero", () => {
    pathname.current = "/pipeline";
    const { rerender } = render(<AppShell session={demoSession} counts={{ "/release": 2 }}>Board</AppShell>);
    const release = within(screen.getByRole("navigation", { name: "Admin navigation" })).getByRole("link", { name: /^Release/ });
    expect(release.querySelector(".nav-count")).toHaveTextContent("2");
    expect(release).toHaveTextContent("2 versions waiting for your signature");
    rerender(<AppShell session={demoSession} counts={{ "/release": 0 }}>Board</AppShell>);
    expect(within(screen.getByRole("navigation", { name: "Admin navigation" })).getByRole("link", { name: /^Release/ }).querySelector(".nav-count")).toBeNull();
  });

  it("the workspace layout passes the signed-in person's count for /release", async () => {
    vi.mocked(listSignaturesWaiting).mockResolvedValue([{ id: "v1", orderCode: "ORD101", version: 1, clientName: "Example Cedar" }, { id: "v2", orderCode: "ORD102", version: 2, clientName: "Example Cedar" }]);
    const { default: WorkspaceLayout } = await import("@/app/(workspace)/layout");
    pathname.current = "/pipeline";
    render(await WorkspaceLayout({ children: <p>Board</p> }));
    const release = within(screen.getByRole("navigation", { name: "Admin navigation" })).getByRole("link", { name: /^Release/ });
    expect(release.querySelector(".nav-count")).toHaveTextContent("2");
    // Una lectura que falla no rompe ninguna página: no hay cuenta.
    vi.mocked(listSignaturesWaiting).mockRejectedValue(new Error("refused"));
    render(await WorkspaceLayout({ children: <p>Board</p> }));
    expect(within(screen.getAllByRole("navigation", { name: "Admin navigation" })[1]).getByRole("link", { name: /^Release/ }).querySelector(".nav-count")).toBeNull();
  });

  it("a slow count never holds the page: after about 1.5 s the badge is simply absent", async () => {
    vi.useFakeTimers();
    try {
      vi.mocked(listSignaturesWaiting).mockReturnValue(new Promise(() => {}));
      const { default: WorkspaceLayout } = await import("@/app/(workspace)/layout");
      pathname.current = "/pipeline";
      let done = false;
      const layout = WorkspaceLayout({ children: <p>Board</p> }).then(element => { done = true; return element; });
      await vi.advanceTimersByTimeAsync(1000);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(600);
      expect(done).toBe(true);
      render(await layout);
      expect(within(screen.getByRole("navigation", { name: "Admin navigation" })).getByRole("link", { name: /^Release/ }).querySelector(".nav-count")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("A3-16: the staff home", () => {
  const input = (extra: Partial<StaffHomeInput> = {}): StaffHomeInput => ({
    now, clients: demoClients,
    orders: [
      order("ORD101", { request: { status: "pending", requestedAt: "2099-03-08T10:00:00Z", requestedBy: "Requester", notes: null, billingRef: null, panelId: null, reviewedAt: null, reason: null }, clientId: "example-harbor", stage: 0 }),
      order("ORD102", { received: daysAgo(1), clientId: "example-cedar", gates: [{ label: "Checked", status: "ok" }] }),
      order("ORD103", { received: daysAgo(3), clientId: "example-cedar" }),
      order("ORD104", { released: true, releasedAt: new Date(now.getTime() - 2 * 24 * 60 * 60 * 1000).toISOString(), clientId: "example-atlas", stage: 9 }),
      order("ORD105", { received: daysAgo(30), clientId: "example-meridian" }),
    ],
    checkins: [
      { orderCode: "ORD102", shipmentId: "s-new", description: "", clientName: "Example Cedar", receivedAt: "2099-03-09T15:00:00Z" },
      { orderCode: "ORD103", shipmentId: "s-old", description: "", clientName: "Example Cedar", receivedAt: "2099-03-07T15:00:00Z" },
    ],
    signatures: [{ id: "ds-1", orderCode: "ORD099", version: 2, clientName: "Example Juniper" }],
    tubes: [{ client: { id: "example-cedar", name: "Example Cedar" }, draws: [
      { visitId: "v-1", code: "P-001", day: 0, receivedOn: daysAgo(2) }, { visitId: "v-2", code: "P-002", day: null, receivedOn: daysAgo(1) }, { visitId: "v-3", code: "P-003", day: 7, receivedOn: daysAgo(40) },
    ] }],
    ...extra,
  });

  it("lists what waits for this person, one line each, each a link to the exact screen with the item chosen", () => {
    const home = staffHome(input());
    expect(home.waiting.map(line => [line.label, line.href, line.detail])).toEqual([
      ["1 client request to answer", "/orders/ORD101", "ORD101 · Example Harbor"],
      ["2 shipments to check in", "/receive-shipment?order=ORD103&shipment=s-old", "Oldest: ORD103 · Example Cedar"],
      ["1 version waiting for your signature", "/release/ds-1", "ORD099 v2 · Example Juniper"],
      ["1 tube with day pending", "/patients/P-002?client=example-cedar#visit-v-2", "P-002 · Example Cedar"],
      ["1 order ready to advance", "/pipeline?focus=ready", null],
    ]);
    expect(home.unread).toEqual([]);
  });

  it("hides a line whose count is zero, and names a count it could not read", () => {
    const home = staffHome(input({ checkins: [], signatures: null, tubes: [{ client: { id: "example-cedar", name: "Example Cedar" }, draws: null }], orders: [order("ORD105", { received: daysAgo(30) })] }));
    expect(home.waiting).toEqual([]);
    expect(home.unread).toEqual(["versions waiting for your signature", "tubes of Example Cedar"]);
  });

  it("this week: orders and tubes received and datasets released in the last 7 days, by client", () => {
    const home = staffHome(input());
    expect(home.week.map(row => [row.client.id, weekSummary(row)])).toEqual([
      ["example-atlas", "1 dataset released"],
      ["example-cedar", "2 orders received · 2 tubes received"],
    ]);
  });

  it("renders search, Waiting for you, This week and the two actions in that order", () => {
    render(<StaffHome data={staffHome(input())} />);
    const search = screen.getByRole("search");
    expect(search).toHaveAttribute("action", withBasePath("/pipeline"));
    expect(search).toHaveAttribute("method", "get");
    expect(within(search).getByRole("searchbox", { name: "Find an order or a patient" })).toHaveAttribute("name", "q");
    const waiting = screen.getByRole("region", { name: "Waiting for you" });
    expect(within(waiting).getByRole("link", { name: /2 shipments to check in/ })).toHaveAttribute("href", "/receive-shipment?order=ORD103&shipment=s-old");
    expect(within(waiting).getByRole("link", { name: /1 order ready to advance/ })).toHaveAttribute("href", "/pipeline?focus=ready");
    const week = screen.getByRole("region", { name: "This week" });
    expect(within(week).getByRole("link", { name: /Example Cedar/ })).toHaveAttribute("href", "/clients/example-cedar");
    const start = screen.getByRole("region", { name: "Start something" });
    const receive = within(start).getByRole("link", { name: "Receive a tube" });
    const create = within(start).getByRole("link", { name: "New order" });
    expect(receive).toHaveAttribute("href", "/receive");
    expect(create).toHaveAttribute("href", "/new-order");
    // Una sola acción llena por pantalla: New order desde 768 px, Receive a tube por debajo (la hoja del módulo lo cambia).
    expect(create).toHaveClass("button");
    expect(create).not.toHaveClass("secondary");
    expect(receive).toHaveClass("button", "secondary");
    const order = [search, waiting, week, start];
    for (let i = 1; i < order.length; i++) expect(order[i - 1].compareDocumentPosition(order[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("swaps the filled action at 768 px with the existing button tokens", () => {
    const css = read("src/app/(workspace)/home/./home.module.css");
    expect(css).toMatch(/@media \(max-width: 767\.98px\)/);
    expect(css).toContain("var(--blue)");
    expect(css).toContain("var(--on-accent)");
    expect(css).toContain("var(--field-line)");
  });

  it("when nothing waits and nothing came in, one empty state offers the two actions", () => {
    render(<StaffHome data={{ waiting: [], week: [], unread: [] }} />);
    expect(screen.getByRole("search")).toBeInTheDocument();
    const empty = screen.getByRole("status");
    expect(empty).toHaveTextContent("Nothing is waiting for you.");
    expect(within(empty).getByRole("link", { name: "Receive a tube" })).toHaveAttribute("href", "/receive");
    expect(within(empty).getByRole("link", { name: "New order" })).toHaveAttribute("href", "/new-order");
    expect(screen.queryByRole("region", { name: "Waiting for you" })).not.toBeInTheDocument();
  });

  it("says when nothing waits but the week has news, and when a count could not be read", () => {
    const home = staffHome(input({ checkins: [], signatures: null, orders: [order("ORD104", { released: true, releasedAt: now.toISOString(), clientId: "example-atlas" })], tubes: [] }));
    render(<StaffHome data={home} />);
    expect(screen.getByRole("region", { name: "Waiting for you" })).not.toHaveTextContent("Nothing is waiting for you.");
    expect(screen.getByText("Some counts could not be read: versions waiting for your signature.")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "This week" })).toHaveTextContent("1 dataset released");
  });

  it("the page reads the existing data functions for the signed-in staff member", async () => {
    vi.mocked(listOrders).mockResolvedValue(input().orders!);
    vi.mocked(listClients).mockResolvedValue(demoClients);
    vi.mocked(listAwaitingCheckin).mockResolvedValue(input().checkins!);
    vi.mocked(listSignaturesWaiting).mockResolvedValue(input().signatures!);
    vi.mocked(getRecentTubes).mockImplementation(async client => client.id === "example-cedar" ? [{ visitId: "v-2", code: "P-002", day: null, receivedOn: labToday() }] : []);
    const { default: HomePage } = await import("@/app/(workspace)/home/./page");
    render(await HomePage({ searchParams: Promise.resolve({}) }));
    expect(screen.getByRole("heading", { level: 1, name: "Home" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /1 tube with day pending/ })).toHaveAttribute("href", "/patients/P-002?client=example-cedar#visit-v-2");
    expect(screen.getByRole("link", { name: /1 version waiting for your signature/ })).toHaveAttribute("href", "/release/ds-1");
    // Una lectura acotada por cliente (día pendiente o recibido en los últimos 7 días), no el cargador entero de Receive a tube.
    expect(getRecentTubes).toHaveBeenCalledTimes(demoSession.clients.length);
    expect(vi.mocked(getRecentTubes).mock.calls[0][1]).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("each count source is read and caught on its own: a failed one hides only its own line", async () => {
    const { default: HomePage } = await import("@/app/(workspace)/home/./page");
    vi.mocked(listOrders).mockRejectedValue(new Error("orders refused"));
    vi.mocked(listClients).mockRejectedValue(new Error("clients refused"));
    vi.mocked(listAwaitingCheckin).mockResolvedValue(input().checkins!);
    vi.mocked(listSignaturesWaiting).mockResolvedValue(input().signatures!);
    // Un cliente cuyo tubo no se lee esconde solo sus números; los demás siguen.
    vi.mocked(getRecentTubes).mockImplementation(async client => {
      if (client.id === "example-atlas") throw new Error("tubes refused");
      return client.id === "example-cedar" ? [{ visitId: "v-2", code: "P-002", day: null, receivedOn: labToday() }] : [];
    });
    render(await HomePage({ searchParams: Promise.resolve({}) }));
    const waiting = screen.getByRole("region", { name: "Waiting for you" });
    expect(within(waiting).getByRole("link", { name: /2 shipments to check in/ })).toBeInTheDocument();
    expect(within(waiting).getByRole("link", { name: /1 version waiting for your signature/ })).toBeInTheDocument();
    expect(within(waiting).getByRole("link", { name: /1 tube with day pending/ })).toHaveAttribute("href", "/patients/P-002?client=example-cedar#visit-v-2");
    expect(within(waiting).getByText("Some counts could not be read: orders, tubes of Example Atlas.")).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "This week" })).getByRole("link", { name: /Example Cedar/ })).toHaveTextContent("1 tube received");
  });

  it("never says nothing is waiting when a count could not be read", async () => {
    const { default: HomePage } = await import("@/app/(workspace)/home/./page");
    vi.mocked(listOrders).mockResolvedValue([]);
    vi.mocked(listClients).mockResolvedValue(demoClients);
    vi.mocked(listAwaitingCheckin).mockResolvedValue([]);
    vi.mocked(listSignaturesWaiting).mockRejectedValue(new Error("refused"));
    vi.mocked(getRecentTubes).mockResolvedValue([]);
    render(await HomePage({ searchParams: Promise.resolve({}) }));
    expect(screen.queryByText("Nothing is waiting for you.")).toBeNull();
    expect(within(screen.getByRole("region", { name: "Waiting for you" })).getByText("Some counts could not be read: versions waiting for your signature.")).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "This week" })).getByText("Some counts could not be read.")).toBeInTheDocument();
  });

  it("a slow Release count never holds Home: after about 1.5 s it reads as a count that could not be read", async () => {
    vi.useFakeTimers();
    try {
      const { default: HomePage } = await import("@/app/(workspace)/home/./page");
      vi.mocked(listOrders).mockResolvedValue([]);
      vi.mocked(listClients).mockResolvedValue(demoClients);
      vi.mocked(listAwaitingCheckin).mockResolvedValue([]);
      vi.mocked(listSignaturesWaiting).mockReturnValue(new Promise(() => {}));
      vi.mocked(getRecentTubes).mockResolvedValue([]);
      let done = false;
      const page = HomePage({ searchParams: Promise.resolve({}) }).then(element => { done = true; return element; });
      await vi.advanceTimersByTimeAsync(1000);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(600);
      expect(done).toBe(true);
      render(await page);
      expect(within(screen.getByRole("region", { name: "Waiting for you" })).getByText("Some counts could not be read: versions waiting for your signature.")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("a demo can preview the quiet state; a live workspace ignores the preview", async () => {
    vi.mocked(listOrders).mockResolvedValue(input().orders!);
    vi.mocked(listClients).mockResolvedValue(demoClients);
    vi.mocked(listAwaitingCheckin).mockResolvedValue([]);
    vi.mocked(listSignaturesWaiting).mockResolvedValue([]);
    vi.mocked(getRecentTubes).mockResolvedValue([]);
    const { default: HomePage } = await import("@/app/(workspace)/home/./page");
    render(await HomePage({ searchParams: Promise.resolve({ example: "quiet" }) }));
    expect(screen.getByRole("status")).toHaveTextContent("Nothing is waiting for you.");
    session.current = { ...demoSession, mock: false };
    render(await HomePage({ searchParams: Promise.resolve({ example: "quiet" }) }));
    expect(screen.getAllByRole("region", { name: "Waiting for you" })).toHaveLength(1);
  });

  it("staff land on /home and clients keep /client/home", async () => {
    const { default: Root } = await import("@/app/page");
    await expect(Root()).rejects.toThrow("redirect:/home");
    session.current = { ...demoSession, view: "client" };
    await expect(Root()).rejects.toThrow("redirect:/client/home");
  });

  it("Home is the first menu entry for staff, with its own house icon, and the brand goes there", () => {
    for (const role of ["Owner", "Admin", "Operator"]) expect(sidebarNavigation("staff", role).groups[0].items[0]).toMatchObject({ label: "Home", href: "/home" });
    expect(sidebarNavigation("client", "Requester").groups.flatMap(group => group.items.map(item => item.href))).not.toContain("/home");
    expect(navLocation("/home", "staff", "Operator")).toEqual({ href: "/home", current: "page" });
    render(<AppShell session={demoSession}>Home</AppShell>);
    const nav = screen.getByRole("navigation", { name: "Admin navigation" });
    const home = within(nav).getAllByRole("link")[0];
    expect(home).toHaveTextContent("Home");
    expect(home).toHaveAttribute("aria-current", "page");
    expect(home.querySelector("svg.nav-icon path")).not.toBeNull();
    expect(screen.getByRole("link", { name: /Lipidomic Explorer/ })).toHaveAttribute("href", "/home");
  });
});
