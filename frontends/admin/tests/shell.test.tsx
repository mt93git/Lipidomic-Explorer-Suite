import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { AppShell } from "@/components/app-shell";
import { demoSession } from "@/lib/demo";

const pathname = vi.hoisted(() => ({ current: "/pipeline" }));
vi.mock("next/navigation", () => ({ usePathname: () => pathname.current, useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }), useSearchParams: () => new URLSearchParams("client=example-cedar") }));
vi.mock("@/app/actions", () => ({ signOut: vi.fn(), switchView: vi.fn() }));

const nav = () => screen.getByRole("navigation", { name: "Admin navigation" });
const groupLinks = (title: string) => within(within(nav()).getByText(title).closest(".nav-group") as HTMLElement).getAllByRole("link").map(link => link.getAttribute("href"));

describe("app shell", () => {
  it("shows the brand, client scope, staff role, example label, and the working screens grouped by the flow", () => {
    render(<AppShell session={demoSession}><h1>Pipeline content</h1></AppShell>);
    expect(screen.getByText("Lipidomic Explorer")).toBeVisible();
    expect(screen.getByText("ADMIN")).toBeVisible();
    expect(screen.getByText("Example data")).toBeVisible();
    expect(screen.getByText("Operator")).toBeVisible();
    expect(screen.getByRole("searchbox", { name: "Search orders" })).toBeVisible();
    expect(groupLinks("LAB WORK")).toEqual(["/pipeline", "/new-order", "/receive-shipment", "/receive", "/sample-registry", "/batch-builder", "/storage", "/batch-run", "/ingest-results", "/name-dictionary", "/qc-review", "/release", "/datasets"]);
    expect(groupLinks("CLIENTS")).toEqual(["/clients", "/patients"]);
    expect(groupLinks("ORGANIZATION")).toEqual(["/people", "/roles-permissions", "/audit-log", "/release-policy", "/shipping-instructions", "/instruments-panels", "/notifications"]);
    for (const name of ["Pipeline", "Receive shipment", "Sample registry", "Ingest results", "Name dictionary", "Release", "Datasets", "Audit log"]) expect(within(nav()).getByRole("link", { name })).toBeVisible();
    expect(within(nav()).getByRole("link", { name: "Release policy" })).toHaveAttribute("href", "/release-policy");
    expect(within(nav()).getByRole("link", { name: "Pipeline" })).toHaveAttribute("aria-current", "page");
    for (const gone of ["Sign in", "Choose client", "Order detail", "Sample detail", "Client detail"]) expect(within(nav()).queryByRole("link", { name: gone })).not.toBeInTheDocument();
    expect(within(nav()).queryByText("ACCESS")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Lab staff" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("main")).toHaveTextContent("Pipeline content");
  });
  it("shows no Coming next group once every screen is ready", () => {
    render(<AppShell session={demoSession}>Board</AppShell>);
    expect(within(nav()).queryByText(/Coming next/)).not.toBeInTheDocument();
  });
  it("reflects the overview's client filter in the top-bar scope and links every client into it", () => {
    render(<AppShell session={demoSession}>Board</AppShell>);
    const scope = screen.getByRole("group", { name: "Client scope" });
    expect(screen.getByText(/^Example Cedar/, { selector: "summary" })).toBeVisible();
    expect(within(scope).getByRole("link", { name: "All clients" })).toHaveAttribute("href", "/pipeline");
    expect(within(scope).getByRole("link", { name: "Example Cedar" })).toHaveAttribute("aria-current", "true");
    expect(within(scope).getByRole("link", { name: "Example Atlas" })).toHaveAttribute("href", "/pipeline?client=example-cedar&client=example-atlas");
    expect(screen.queryByRole("link", { name: /Choose client/ })).not.toBeInTheDocument();
  });
  it("shows only the portal navigation for a client, with the client chooser in the top bar", () => {
    render(<AppShell session={{ ...demoSession, view: "client", role: "Client admin", selectedClient: demoSession.clients[0] }}>Portal</AppShell>);
    expect(screen.getByRole("link", { name: /Example Atlas/ })).toHaveAttribute("href", "/choose-client");
    expect(screen.queryByRole("group", { name: "Client scope" })).not.toBeInTheDocument();
    expect(within(nav()).getAllByRole("link").map(link => link.getAttribute("href"))).toEqual(["/client/home", "/client/request-order", "/notifications"]);
    expect(within(nav()).getByRole("link", { name: "Home" })).toBeVisible();
    expect(within(nav()).queryByText(/Coming next/)).not.toBeInTheDocument();
    expect(screen.queryByText("ORGANIZATION")).not.toBeInTheDocument();
  });
  it("never offers the mock view switch or example label in live mode", () => {
    render(<AppShell session={{ ...demoSession, mock: false }}>Live</AppShell>);
    expect(screen.queryByRole("button", { name: "Lab staff" })).not.toBeInTheDocument();
    expect(screen.queryByText("Example data")).not.toBeInTheDocument();
  });
});

describe("phone top bar menu", () => {
  const menu = () => document.getElementById("topbar-menu") as HTMLElement;
  it("renders a Menu button that starts collapsed and controls the panel holding the tools", () => {
    render(<AppShell session={demoSession}>Board</AppShell>);
    const button = screen.getByRole("button", { name: "Menu" });
    expect(button).toHaveAttribute("aria-expanded", "false");
    // One dialog on a phone: the tools and the screens (review of PR 142, finding 2).
    expect(button).toHaveAttribute("aria-controls", "topbar-menu admin-nav");
    expect(menu()).not.toHaveAttribute("data-open");
    // brand and search stay in the bar itself, the rest moves into the panel
    expect(menu()).not.toContainElement(screen.getByRole("searchbox", { name: "Search orders" }));
    expect(menu()).not.toContainElement(screen.getByText("Lipidomic Explorer"));
    for (const control of [screen.getByRole("button", { name: "Lab staff" }), screen.getByRole("button", { name: "Client" }), screen.getByRole("group", { name: "Client scope" }), screen.getByText("Operator"), screen.getByRole("button", { name: "Sign out" })]) expect(menu()).toContainElement(control);
  });
  it("toggles open and closed from the button", async () => {
    const user = userEvent.setup();
    render(<AppShell session={demoSession}>Board</AppShell>);
    const button = screen.getByRole("button", { name: "Menu" });
    await user.click(button);
    expect(button).toHaveAttribute("aria-expanded", "true");
    expect(menu()).toHaveAttribute("data-open", "true");
    await user.click(button);
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(menu()).not.toHaveAttribute("data-open");
  });
  it("closes on Escape and returns focus to the button", async () => {
    const user = userEvent.setup();
    render(<AppShell session={demoSession}>Board</AppShell>);
    const button = screen.getByRole("button", { name: "Menu" });
    await user.click(button);
    screen.getByRole("button", { name: "Sign out" }).focus();
    await user.keyboard("{Escape}");
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(menu()).not.toHaveAttribute("data-open");
    expect(button).toHaveFocus();
  });
  it("leaves Escape alone while the menu is closed", async () => {
    const user = userEvent.setup();
    render(<AppShell session={demoSession}>Board</AppShell>);
    screen.getByRole("button", { name: "Sign out" }).focus();
    await user.keyboard("{Escape}");
    expect(screen.getByRole("button", { name: "Sign out" })).toHaveFocus();
  });
  it("still posts sign-out and the view switch to the same server actions", async () => {
    const user = userEvent.setup();
    const actions = await import("@/app/actions");
    render(<AppShell session={demoSession}>Board</AppShell>);
    await user.click(screen.getByRole("button", { name: "Menu" }));
    await user.click(screen.getByRole("button", { name: "Sign out" }));
    await waitFor(() => expect(actions.signOut).toHaveBeenCalledTimes(1));
    await user.click(screen.getByRole("button", { name: "Client" }));
    await waitFor(() => expect(actions.switchView).toHaveBeenCalledTimes(1));
    expect((vi.mocked(actions.switchView).mock.calls[0][0] as FormData).get("view")).toBe("client");
  });
  // P7 of the visual proposal (2026-12-04): on a phone the screens live in the Menu sheet, not in a sideways strip that
  // hid the current screen; a backdrop over the page closes it.
  it("opens the screens' navigation with the tools, over a backdrop that closes it", async () => {
    const user = userEvent.setup();
    const { container } = render(<AppShell session={demoSession}>Board</AppShell>);
    const workspace = container.querySelector(".workspace") as HTMLElement;
    expect(workspace).not.toHaveAttribute("data-menu-open");
    expect(screen.queryByRole("button", { name: "Close menu" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Menu" }));
    expect(workspace).toHaveAttribute("data-menu-open", "true");
    await user.click(screen.getByRole("button", { name: "Close menu" }));
    expect(workspace).not.toHaveAttribute("data-menu-open");
    expect(screen.getByRole("button", { name: "Menu" })).toHaveFocus();
  });
  it("closes on Escape from inside the navigation too", async () => {
    const user = userEvent.setup();
    render(<AppShell session={demoSession}>Board</AppShell>);
    const button = screen.getByRole("button", { name: "Menu" });
    await user.click(button);
    within(nav()).getByRole("link", { name: "Clients" }).focus();
    await user.keyboard("{Escape}");
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(button).toHaveFocus();
  });
  it("on a phone hides the sideways strip and shows the navigation only as the open sheet", () => {
    const css = readFileSync(resolve(process.cwd(), "src/app/globals.css"), "utf8");
    const phone = css.slice(css.indexOf("@media (max-width: 760px) {"));
    expect(phone).toMatch(/\n  \.sidebar \{ display: none; \}/);
    expect(phone).toMatch(/\n  \.workspace\[data-menu-open\] > \.sidebar \{ display: block; position: absolute;/);
    expect(phone).toMatch(/\n  \.workspace\[data-menu-open\] > \.menu-backdrop \{ display: block;/);
    expect(phone).not.toMatch(/\.sidebar nav \{ display: flex; gap: 14px; width: max-content; \}/);
  });
  it("offers the client chooser and no view switch in a live client session", () => {
    render(<AppShell session={{ ...demoSession, mock: false, view: "client", role: "Client admin", selectedClient: demoSession.clients[0] }}>Portal</AppShell>);
    expect(menu()).toContainElement(screen.getByRole("link", { name: /Example Atlas/ }));
    expect(screen.queryByRole("button", { name: "Lab staff" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Menu" })).toBeInTheDocument();
  });
});

describe("Skip to content", () => {
  // Hidden by clipping (as .sr-only) until keyboard focus, not by an offset that large text or zoom can outgrow.
  it("is the first link and stays clipped until it has keyboard focus", () => {
    render(<AppShell session={demoSession}><p>Page</p></AppShell>);
    expect(screen.getAllByRole("link")[0]).toHaveTextContent("Skip to content");
    expect(screen.getByRole("link", { name: "Skip to content" })).toHaveAttribute("href", "#main-content");
    const css = readFileSync(resolve(process.cwd(), "src/app/globals.css"), "utf8");
    expect(css).toMatch(/\n\.skip-link:not\(:focus-visible\) \{[^}]*clip: rect\(0,0,0,0\);[^}]*\}/);
    expect(css).not.toMatch(/\.skip-link \{[^}]*top: -\d/);
  });
});

// Step 5 of the prototype plan (2026-12-05): on a phone the open menu shows the screens first and the account band at
// the bottom; focus goes to the current screen and Tab follows that order.
describe("phone menu: screens first, account at the bottom", () => {
  it("opening focuses the current screen; Tab from the last screen goes to the account band", async () => {
    pathname.current = "/clients";
    const user = userEvent.setup();
    render(<AppShell session={demoSession}>Board</AppShell>);
    await user.click(screen.getByRole("button", { name: "Menu" }));
    const nav = screen.getByRole("navigation", { name: "Admin navigation" });
    expect(within(nav).getByRole("link", { name: "Clients" })).toHaveFocus();
    const links = within(nav).getAllByRole("link");
    links[links.length - 1].focus();
    await user.tab();
    expect(document.getElementById("topbar-menu")!.contains(document.activeElement)).toBe(true);
    pathname.current = "/pipeline";
  });
  it("on a phone the account band is fixed at the bottom of the open menu, with Sign out beside who you are", () => {
    const css = readFileSync(resolve(process.cwd(), "src/app/globals.css"), "utf8");
    const phone = css.slice(css.indexOf("@media (max-width: 760px) {"));
    expect(phone).toMatch(/\n  \.topbar-tools\[data-open\] \{ display: grid;[^}]*position: fixed; left: 0; right: 0; bottom: 0;/);
    expect(phone).toMatch(/\n  \.topbar-tools\[data-open\] > form:last-child \{ grid-column: 2; grid-row: 1; \}/);
  });
});
