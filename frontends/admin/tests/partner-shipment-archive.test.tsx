// 0089 (leftovers of the campaign "sample sync risks"): a shipment to the partner centre recorded by mistake, not
// confirmed yet, is archived with a reason; its tubes are offered again. Synthetic data only.
import { render, screen, within } from "@testing-library/react";
import { cookies } from "next/headers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { archivePartnerShipmentAction, confirmPartnerReceiptAction, createPartnerShipmentAction } from "@/app/(workspace)/partner-shipments/actions";
import PartnerShipmentsPage from "@/app/(workspace)/partner-shipments/page";
import { receiveTubeAction } from "@/app/(workspace)/receive/actions";
import { getPartnerShipments } from "@/lib/data/partner-shipments";
import { demoSession } from "@/lib/demo";
import { getEnvironment } from "@/lib/environment";
import { archiveProblem, unconfirmed } from "@/lib/partner-shipments";
import { getAppSession, requireWorkspace } from "@/lib/session";
import { createAdminClient } from "@/lib/supabase/server";

vi.mock("next/headers", () => ({ cookies: vi.fn(), headers: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/environment", () => ({ getEnvironment: vi.fn() }));
vi.mock("@/lib/session", () => ({ getAppSession: vi.fn(), requireWorkspace: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/data/atlas-status", () => ({ readAtlasStatus: vi.fn(() => ({ readable: false })) }));
vi.mock("@/lib/action-redirect", () => ({ redirectAfterAction: async (url: string) => { throw new Error(`redirect:${url}`); } }));

const jar = new Map<string, string>();
beforeEach(() => {
  vi.clearAllMocks(); jar.clear();
  vi.mocked(getEnvironment).mockReturnValue({ mock: true, url: "", anonKey: "" });
  vi.mocked(getAppSession).mockResolvedValue(demoSession);
  vi.mocked(requireWorkspace).mockResolvedValue(demoSession);
  vi.mocked(cookies).mockResolvedValue({ get: (name: string) => jar.has(name) ? { value: jar.get(name) } : undefined, set: (name: string, value: string) => jar.set(name, value) } as never);
});

const CEDAR = { id: "example-cedar", name: "Example Cedar" };
const form = (values: Record<string, string>) => {
  const data = new FormData();
  for (const [name, value] of Object.entries(values)) data.append(name, value);
  return data;
};
const refused = (promise: Promise<unknown>) => promise.then(() => "ok", (error: Error) => error.message);
async function recordedShipment() {
  const saved = await receiveTubeAction({ client: CEDAR.id, order: null, patient: "SYN-001", day: 21, conditions: ["Vehicle"], requestedFor: ["partner_centre"], partnerRecipient: "Synthetic Centre South" });
  const visit = saved.ok ? saved.tube!.visitId! : "";
  const packer = (await getPartnerShipments(demoSession.clients)).packers[0].userId;
  expect(await refused(createPartnerShipmentAction({}, form({ partner: "Synthetic Centre South", sentOn: "2026-03-02", carrier: "Synthetic Courier", trackingNumber: "", packedBy: packer, tube: visit }))))
    .toBe("redirect:/partner-shipments?done=recorded");
  const [shipment] = unconfirmed((await getPartnerShipments(demoSession.clients)).shipments);
  return { visit, shipment };
}

describe("0089: archive a shipment recorded by mistake", () => {
  it("the reason is required and follows the shipment's free-text rules", () => {
    expect(archiveProblem("  ")).toBe("Enter why the shipment is archived.");
    expect(archiveProblem("Sent to someone@example.test")).toBe("The reason must not contain an email address.");
    expect(archiveProblem("MRN 0042")).toBe("The reason must not name a medical record or a patient.");
    expect(archiveProblem("x".repeat(201))).toBe("The reason is 200 characters at most.");
    expect(archiveProblem("Recorded twice")).toBeNull();
  });

  it("demo: each shipment not confirmed yet offers it; archiving offers its tube again and says where it waits", async () => {
    const { visit, shipment } = await recordedShipment();
    render(await PartnerShipmentsPage({ searchParams: Promise.resolve({}) }));
    const waiting = screen.getByRole("region", { name: "Not confirmed yet" });
    const archive = within(waiting).getByRole("form", { name: "Archive Synthetic Centre South, sent 2026-03-02" });
    expect(within(archive).getByLabelText("Why it is archived")).toBeRequired();
    expect(within(waiting).getByText("Recorded by mistake?")).toBeInTheDocument();

    expect(await archivePartnerShipmentAction({}, form({ shipment: shipment.id, reason: "" }))).toMatchObject({ error: "Enter why the shipment is archived." });
    expect(await archivePartnerShipmentAction({}, form({ shipment: "not valid!", reason: "Recorded twice" }))).toMatchObject({ error: "That shipment is not valid. Reload the page." });
    expect(await refused(archivePartnerShipmentAction({}, form({ shipment: shipment.id, reason: "Recorded twice" })))).toBe("redirect:/partner-shipments?done=archived");
    const after = await getPartnerShipments(demoSession.clients);
    expect(after.shipments).toEqual([]);
    expect(after.candidates.map(item => item.visitId)).toContain(visit);

    render(await PartnerShipmentsPage({ searchParams: Promise.resolve({ done: "archived" }) }));
    expect(screen.getByRole("status")).toHaveTextContent("Shipment archived. Its tubes can be placed again from their tube page, and its aliquots wait for a box in Storage; each may be recorded in another shipment.");
    expect(within(screen.getByRole("status")).getByRole("link", { name: "Storage" })).toHaveAttribute("href", expect.stringMatching(/\/storage$/));
  });

  it("demo: a confirmed shipment is refused", async () => {
    const { shipment } = await recordedShipment();
    expect(await refused(confirmPartnerReceiptAction({}, form({ shipment: shipment.id, receivedOn: "2026-03-04", confirmedBy: "Reception desk" })))).toBe("redirect:/partner-shipments?done=confirmed");
    expect(await archivePartnerShipmentAction({}, form({ shipment: shipment.id, reason: "Recorded twice" })))
      .toMatchObject({ error: "The partner confirmed the receipt of this shipment: it cannot be archived." });
  });

  it("live: calls admin.archive_partner_shipment and says the database's refusal", async () => {
    vi.mocked(getEnvironment).mockReturnValue({ mock: false, url: "https://example.test", anonKey: "synthetic" });
    const rpc = vi.fn(async (): Promise<{ data: unknown; error: unknown }> => ({ data: null, error: null }));
    vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ rpc }) } as never);
    expect(await refused(archivePartnerShipmentAction({}, form({ shipment: "s-1", reason: " Recorded twice " })))).toBe("redirect:/partner-shipments?done=archived");
    expect(rpc).toHaveBeenCalledWith("archive_partner_shipment", { p_shipment_id: "s-1", p_reason: " Recorded twice " });
    rpc.mockResolvedValueOnce({ data: null, error: { code: "55000", message: "The partner confirmed the receipt of this shipment: it cannot be archived" } });
    expect((await archivePartnerShipmentAction({}, form({ shipment: "s-1", reason: "Recorded twice" }))).error).toBe("The partner confirmed the receipt of this shipment: it cannot be archived");
  });

  it("a client session is sent to its own home", async () => {
    vi.mocked(getAppSession).mockResolvedValue({ ...demoSession, view: "client" } as never);
    expect(await refused(archivePartnerShipmentAction({}, form({ shipment: "s-1", reason: "Recorded twice" })))).toBe("redirect:/client/home");
  });
});
