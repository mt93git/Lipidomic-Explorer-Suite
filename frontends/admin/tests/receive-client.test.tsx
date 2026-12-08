// "Receive a tube" from the sidebar (/receive, 0047): client → the tube label panel (no study step), in the demo (Example
// Cedar, whose patients feed STD001 and STD002). Synthetic data only.
import { fireEvent, render, screen } from "@testing-library/react";
import { cookies } from "next/headers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import ReceivePage from "@/app/(workspace)/receive/page";
import { getClientIntake } from "@/lib/data/study-intake";
import { demoClients, demoSession } from "@/lib/demo";
import { getEnvironment } from "@/lib/environment";
import { sidebarNavigation } from "@/lib/navigation";
import { getAppSession, requireWorkspace } from "@/lib/session";
import { typeConditions } from "./helpers/conditions";

vi.mock("next/headers", () => ({ cookies: vi.fn(), headers: vi.fn() }));
vi.mock("@/lib/environment", () => ({ getEnvironment: vi.fn() }));
vi.mock("@/lib/session", () => ({ getAppSession: vi.fn(), requireWorkspace: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/action-redirect", () => ({ redirectAfterAction: async (url: string) => { throw new Error(`redirect:${url}`); } }));

const jar = new Map<string, string>();
beforeEach(() => {
  vi.clearAllMocks(); jar.clear();
  vi.mocked(getEnvironment).mockReturnValue({ mock: true, url: "", anonKey: "" });
  vi.mocked(getAppSession).mockResolvedValue(demoSession);
  vi.mocked(requireWorkspace).mockResolvedValue(demoSession);
  vi.mocked(cookies).mockResolvedValue({ get: (name: string) => jar.has(name) ? { value: jar.get(name) } : undefined, set: (name: string, value: string) => jar.set(name, value) } as never);
});
const page = async (search: Record<string, string>) => render(await ReceivePage({ searchParams: Promise.resolve(search) }));

describe("Receive a tube from the sidebar", () => {
  it("is a lab staff entry, after Receive shipment", () => {
    const items = sidebarNavigation("staff", "Operator").groups[0].items.map(item => item.href);
    expect(items.slice(items.indexOf("/receive-shipment"), items.indexOf("/receive-shipment") + 2)).toEqual(["/receive-shipment", "/receive"]);
    expect(sidebarNavigation("client", "Requester").groups.flatMap(group => group.items).some(item => item.href === "/receive")).toBe(false);
  });

  it("client → tube label → day → Confirm records the client's patient and tube; no study is chosen", async () => {
    const step1 = await page({});
    expect(screen.getByRole("heading", { name: "Client" })).toBeVisible();
    expect(screen.getByRole("option", { name: "Example Cedar" })).toHaveAttribute("href", "/receive?client=example-cedar");
    step1.unmount();

    await page({ client: "example-cedar" });
    expect(screen.queryByRole("heading", { name: "Study" })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Tube label" })).toBeVisible();
    expect(screen.getByRole("region", { name: "Example Cedar today" })).toHaveTextContent("4 patients"); // Example Cedar's, whichever study their samples went to
    expect(screen.getByRole("link", { name: "See all patients" })).toHaveAttribute("href", "/patients?client=example-cedar");
    fireEvent.change(screen.getByLabelText("Label text"), { target: { value: "syn-003" } });
    fireEvent.click(screen.getByRole("button", { name: "Use this ID" }));
    typeConditions();
    expect(screen.getByText("Patient SYN-003")).toBeVisible();
    fireEvent.click(screen.getByRole("radio", { name: "D21 suggested" }));
    expect(screen.getByRole("radio", { name: "D21 suggested" })).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: /^Confirm( |$)/ }));
    expect(await screen.findByRole("region", { name: "Recorded tube SYN-003 · D21" })).toHaveTextContent("Tube saved");
    expect((await getClientIntake({ id: "example-cedar", name: "Example Cedar" })).patients.find(patient => patient.code === "SYN-003")?.days).toContain(21);
    // Another client has its own patients: a new SYN-003 there is another person.
    expect((await getClientIntake({ id: "example-atlas", name: "Example Atlas" })).patients).toEqual([]);
  });

  it("an unknown client is refused with the client list", async () => {
    await page({ client: "not-a-client" });
    expect(screen.getByRole("alert")).toHaveTextContent("That client is not one you can receive tubes for");
    expect(screen.queryByRole("heading", { name: "Tube label" })).not.toBeInTheDocument();
  });

  it("picks the client when the person has only one", async () => {
    vi.mocked(requireWorkspace).mockResolvedValue({ ...demoSession, clients: [demoClients[1]] });
    await page({});
    expect(screen.getByRole("heading", { name: "Tube label" })).toBeVisible();
    expect(screen.queryByRole("link", { name: "Change client" })).not.toBeInTheDocument();
  });
});
