// "Receive a tube" from the sidebar (/receive): client → study (or a new one) → the tube label panel, in the demo
// (Example Cedar / STD001). The confirm step is the same as /studies/[code]/receive. Synthetic data only.
import { fireEvent, render, screen } from "@testing-library/react";
import { cookies } from "next/headers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createReceiveStudyAction } from "@/app/(workspace)/receive/actions";
import ReceivePage from "@/app/(workspace)/receive/page";
import { getStudyIntake } from "@/lib/data/study-intake";
import { demoClients, demoSession } from "@/lib/demo";
import { getEnvironment } from "@/lib/environment";
import { sidebarNavigation } from "@/lib/navigation";
import { getAppSession, requireWorkspace } from "@/lib/session";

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

describe("Receive a study tube from the sidebar", () => {
  it("is a lab staff entry, after Receive shipment", () => {
    const items = sidebarNavigation("staff", "Operator").groups[0].items.map(item => item.href);
    expect(items.slice(items.indexOf("/receive-shipment"), items.indexOf("/receive-shipment") + 2)).toEqual(["/receive-shipment", "/receive"]);
    expect(sidebarNavigation("client", "Requester").groups.flatMap(group => group.items).some(item => item.href === "/receive")).toBe(false);
  });

  it("client → study → tube label → Confirm records the visit", async () => {
    const step1 = await page({});
    expect(screen.getByRole("heading", { name: "Client" })).toBeVisible();
    expect(screen.getByRole("link", { name: "Example Cedar" })).toHaveAttribute("href", "/receive?client=example-cedar");
    step1.unmount();

    const step2 = await page({ client: "example-cedar" });
    expect(screen.getByRole("heading", { name: "Study" })).toBeVisible();
    expect(screen.getByRole("link", { name: "STD001 · Synthetic follow-up study" })).toHaveAttribute("href", "/receive?client=example-cedar&study=STD001");
    expect(screen.getByLabelText("Or a new study")).toBeVisible();
    step2.unmount();

    await page({ client: "example-cedar", study: "STD001" });
    expect(screen.getByRole("heading", { name: "Tube label" })).toBeVisible();
    expect(screen.getByRole("link", { name: "Change study" })).toHaveAttribute("href", "/receive?client=example-cedar");
    fireEvent.change(screen.getByLabelText("Label text"), { target: { value: "syn-003" } });
    fireEvent.click(screen.getByRole("button", { name: "Use this ID" }));
    expect(screen.getByText("Patient SYN-003")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Use suggested: 21" }));
    expect(screen.getByLabelText("Study day")).toHaveValue(21);
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(await screen.findByText("Last recorded: SYN-003 · day 21")).toBeVisible();
    expect((await getStudyIntake("STD001"))!.patients.find(patient => patient.code === "SYN-003")?.days).toContain(21);
  });

  it("a new study of the client goes straight to its tube label; a study of another client is not offered", async () => {
    await expect(createReceiveStudyAction({}, Object.assign(new FormData(), { _: 0 }))).resolves.toEqual({ error: "Choose the client first.", title: "" });
    const form = new FormData();
    form.set("client", "example-cedar");
    form.set("title", "");
    expect(await createReceiveStudyAction({}, form)).toEqual({ error: "Enter the study title (200 characters at most).", title: "" });
    form.set("title", "Second synthetic study");
    await expect(createReceiveStudyAction({}, form)).rejects.toThrow("redirect:/receive?client=example-cedar&study=STD002");
    expect((await getStudyIntake("STD002"))!.study).toMatchObject({ clientId: "example-cedar", title: "Second synthetic study" });

    await page({ client: "example-atlas", study: "STD001" });
    expect(screen.getByRole("alert")).toHaveTextContent("Study STD001 is not a study of Example Atlas");
    expect(screen.queryByRole("heading", { name: "Tube label" })).not.toBeInTheDocument();
  });

  it("picks the client when the person has only one", async () => {
    vi.mocked(requireWorkspace).mockResolvedValue({ ...demoSession, clients: [demoClients[1]] });
    await page({});
    expect(screen.getByRole("heading", { name: "Study" })).toBeVisible();
    expect(screen.queryByRole("link", { name: "Change client" })).not.toBeInTheDocument();
  });
});
