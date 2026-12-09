// 0083 (campaign "sample sync risks", W5 round 1, review ASTR1-ASTR14): the Admin side of the fixes. ASTR4 (a reception
// never moves a placed tube, demo), ASTR5 (what left holds no place, demo), ASTR7 (the whole aliquot list against the
// 500 limit, the ticked tubes kept after a refusal), ASTR10 (a refused patient code never shown in the shipments list),
// ASTR11 (email addresses and clinical tracking prefixes, the browser's copy), ASTR12 (an archived shipment's tubes are
// offered again). Synthetic data only.
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { cookies } from "next/headers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPartnerShipmentAction } from "@/app/(workspace)/partner-shipments/actions";
import { receiveTubeAction } from "@/app/(workspace)/receive/actions";
import { RecordShipmentForm } from "@/components/partner-shipments";
import { RECORD_NUMBER_HIDDEN } from "@/lib/atlas-file-name";
import { getPartnerShipments } from "@/lib/data/partner-shipments";
import { getPatientOverview } from "@/lib/data/studies";
import { demoSession } from "@/lib/demo";
import { getEnvironment } from "@/lib/environment";
import { receiptProblem, shipmentProblem, trackingNamesARecord, unconfirmed, type ShipmentInput } from "@/lib/partner-shipments";
import { getAppSession, requireWorkspace } from "@/lib/session";
import { createAdminClient } from "@/lib/supabase/server";
import { fakePostgrest } from "./helpers/fake-postgrest";

vi.mock("next/headers", () => ({ cookies: vi.fn(), headers: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/environment", () => ({ getEnvironment: vi.fn() }));
vi.mock("@/lib/session", () => ({ getAppSession: vi.fn(), requireWorkspace: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/data/atlas-status", () => ({ readAtlasStatus: vi.fn(() => ({ readable: false })) }));
vi.mock("@/lib/action-redirect", () => ({ redirectAfterAction: async (url: string) => { throw new Error(`redirect:${url}`); } }));

const jar = new Map<string, string>();
const demo = () => vi.mocked(getEnvironment).mockReturnValue({ mock: true, url: "", anonKey: "" });
const liveEnv = () => vi.mocked(getEnvironment).mockReturnValue({ mock: false, url: "https://example.test", anonKey: "synthetic" });
beforeEach(() => {
  vi.clearAllMocks(); jar.clear();
  demo();
  vi.mocked(getAppSession).mockResolvedValue(demoSession);
  vi.mocked(requireWorkspace).mockResolvedValue(demoSession);
  vi.mocked(cookies).mockResolvedValue({ get: (name: string) => jar.has(name) ? { value: jar.get(name) } : undefined, set: (name: string, value: string) => jar.set(name, value) } as never);
});

const CEDAR = { id: "example-cedar", name: "Example Cedar" };
const F1 = "example-freezer-f1"; // the demo's Freezer F1 (lib/freezers.ts)
const TODAY = "2099-03-10";
const form = (values: Record<string, string | string[]>) => {
  const data = new FormData();
  for (const [name, value] of Object.entries(values)) for (const one of [value].flat()) data.append(name, one);
  return data;
};
const refused = (promise: Promise<unknown>) => promise.then(() => "ok", (error: Error) => error.message);
const receiveDemo = (patient: string, day: number, more: Partial<Parameters<typeof receiveTubeAction>[0]> = {}) =>
  receiveTubeAction({ client: CEDAR.id, order: null, patient, day, conditions: ["Vehicle"], ...more });
const placeOf = async (patient: string, visit: string) => (await getPatientOverview(CEDAR, patient))!.visits.find(item => item.id === visit)?.location ?? null;
// n distinct aliquot codes of 15 characters (ORD041-S001-A10 ... ORD041-S00k-A99).
const codes = (n: number) => Array.from({ length: n }, (_, i) => `ORD041-S${String(1 + Math.floor(i / 90)).padStart(3, "0")}-A${10 + (i % 90)}`);

describe("ASTR4: a reception never moves a tube already placed (demo, as admin.receive_tube)", () => {
  it("a second reception of the same tube with another place keeps the first place", async () => {
    const first = await receiveDemo("SYN-001", 21, { location: { freezerId: F1, box: "MOTHER-1", position: "A1" } });
    const visit = first.ok ? first.tube!.visitId! : "";
    const again = await receiveDemo("SYN-001", 21, { location: { freezerId: F1, box: "MOTHER-1", position: "B2" } });
    expect(again).toMatchObject({ ok: true, tube: { visitCreated: false, location: { box: "MOTHER-1", position: "A1" } } });
    expect(await placeOf("SYN-001", visit)).toMatchObject({ box: "MOTHER-1", position: "A1" });
  });
});

describe("ASTR7: the whole list, and the ticked tubes kept", () => {
  const fields = async () => ({ partner: "Synthetic Centre South", sentOn: "2026-03-02", carrier: "Synthetic Courier", trackingNumber: "",
    packedBy: (await getPartnerShipments(demoSession.clients)).packers[0].userId });

  it("126 codes of 15 characters (over 2,000 characters) are all recorded", async () => {
    const list = codes(126);
    expect(list.join("\n").length).toBeGreaterThan(2000);
    expect(await refused(createPartnerShipmentAction({}, form({ ...await fields(), aliquots: list.join("\n") })))).toBe("redirect:/partner-shipments?done=recorded");
    const [shipment] = unconfirmed((await getPartnerShipments(demoSession.clients)).shipments);
    expect(shipment.aliquots).toEqual(list);
  });

  it("over 500 items is refused, with the whole list and the ticked tubes given back", async () => {
    const list = codes(500).join("\n");
    const state = await createPartnerShipmentAction({}, form({ ...await fields(), aliquots: list, tube: ["v-1", "v-2"] }));
    expect(state).toMatchObject({ error: "A shipment holds 500 tubes and aliquots at most.", visitIds: ["v-1", "v-2"] });
    expect(state.values?.aliquots).toBe(list);
  });

  it("the form: after a refusal the tubes ticked are still ticked", async () => {
    const packer = (await fields()).packedBy;
    render(<RecordShipmentForm candidates={[
      { visitId: "v-1", label: "SYN-001 · Day 21 · Example Cedar", clientName: "Example Cedar", partnerRecipient: null },
      { visitId: "v-2", label: "SYN-002 · Day 7 · Example Cedar", clientName: "Example Cedar", partnerRecipient: null }]}
      packers={[{ userId: packer, name: "Synthetic Operator", kind: "lab_staff" }]} today={TODAY} />);
    const record = screen.getByRole("form", { name: "Record a shipment" });
    fireEvent.change(within(record).getByLabelText("Partner centre"), { target: { value: "Centre 1234567" } });
    fireEvent.change(within(record).getByLabelText("Carrier"), { target: { value: "Synthetic Courier" } });
    fireEvent.change(within(record).getByLabelText("Packed by"), { target: { value: packer } });
    fireEvent.click(within(record).getByRole("checkbox", { name: "SYN-002 · Day 7 · Example Cedar" }));
    fireEvent.submit(record);
    expect(await screen.findByRole("alert")).toHaveTextContent("The partner centre must not contain a medical record number.");
    await waitFor(() => expect(within(screen.getByRole("form", { name: "Record a shipment" })).getByRole("checkbox", { name: "SYN-002 · Day 7 · Example Cedar" })).toBeChecked());
    expect(within(screen.getByRole("form", { name: "Record a shipment" })).getByRole("checkbox", { name: "SYN-001 · Day 21 · Example Cedar" })).not.toBeChecked();
  });
});

describe("ASTR5: what left holds no place (demo, as admin.create_partner_shipment)", () => {
  it("a placed tube recorded in a shipment leaves its box", async () => {
    const saved = await receiveDemo("SYN-001", 21, { requestedFor: ["partner_centre"], partnerRecipient: "Synthetic Centre South",
      location: { freezerId: F1, box: "MOTHER-3", position: "A1" } });
    const visit = saved.ok ? saved.tube!.visitId! : "";
    const packer = (await getPartnerShipments(demoSession.clients)).packers[0].userId;
    expect(await refused(createPartnerShipmentAction({}, form({ partner: "Synthetic Centre South", sentOn: "2026-03-02", carrier: "Synthetic Courier",
      trackingNumber: "", packedBy: packer, tube: visit })))).toBe("redirect:/partner-shipments?done=recorded");
    expect(await placeOf("SYN-001", visit)).toBeNull();
  });
});

describe("ASTR11: the page's checks, as the database's", () => {
  const input = (more: Partial<ShipmentInput> = {}): ShipmentInput => ({ partner: "Synthetic Centre South", sentOn: "2099-03-02", carrier: "Synthetic Courier",
    trackingNumber: "1Z 999 AA1 01234 56784", packedBy: "someone", visitIds: ["v-1"], aliquotCodes: [], ...more });

  it("an email address in the partner centre, the carrier or who confirmed is refused", () => {
    expect(shipmentProblem(input({ partner: "desk.synthetic@example.test" }), TODAY)).toBe("The partner centre must not contain an email address.");
    expect(shipmentProblem(input({ carrier: "courier＠example.test" }), TODAY)).toBe("The carrier must not contain an email address.");
    expect(receiptProblem("2099-03-04", "Desk (desk@example.test)", "2099-03-02", TODAY)).toBe("Who confirmed it must not contain an email address.");
  });

  it("a tracking number with an explicit clinical prefix is refused; carriers' numbers pass (admin.tracking_names_a_record)", () => {
    for (const tracking of ["MRN 4521", "mrn-12345678", "MRN12345678", "NHC 77881", "Patient 1234", "EMR-0042", "MR 12345"]) {
      expect(trackingNamesARecord(tracking), tracking).toBe(true);
      expect(shipmentProblem(input({ trackingNumber: tracking }), TODAY), tracking).toBe("A tracking number must not name a medical record or a patient.");
    }
    for (const tracking of ["9400 1000 0000 0000 0000 00", "EA123456789US", "1Z999AA10123456784", "MRL-889", "7712-3345-901"]) {
      expect(trackingNamesARecord(tracking), tracking).toBe(false);
      expect(shipmentProblem(input({ trackingNumber: tracking }), TODAY), tracking).toBeNull();
    }
  });
});

describe("live: the shipments list", () => {
  const shipment = (id: string, archived: string | null) => ({ id, partner: "Synthetic Centre North", sent_on: "2026-01-02", carrier: "Synthetic Courier",
    tracking_number: null, packed_by: "u-1", receipt_confirmed_on: null, receipt_confirmed_by: null, archived_at: archived });
  const visit = (id: string, code: string) => ({ id, client_id: CEDAR.id, day: 3, partner_recipient: "Synthetic Centre North", requested_for: ["partner_centre"],
    archived_at: null, patient: { code } });
  const connect = (tables: Record<string, Record<string, unknown>[]>) => {
    const fake = fakePostgrest({ lab_staff: [{ user_id: "u-1", display_name: "Synthetic Operator", role: "operator", archived_at: null }], aliquot: [], ...tables });
    vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ from: fake.from }) } as never);
  };

  it("ASTR10: a stored patient code the patient rule refuses is never shown (shipped tube or tube offered)", async () => {
    liveEnv();
    connect({
      partner_shipment: [shipment("s-1", null)],
      partner_shipment_item: [{ id: "i-1", shipment_id: "s-1", visit_id: "v-1", aliquot_id: null, archived_at: null }],
      visit: [visit("v-1", "40417"), visit("v-2", "3141592")],
    });
    const view = await getPartnerShipments([CEDAR]);
    expect(view.shipments[0].tubes).toEqual([`${RECORD_NUMBER_HIDDEN} · D3 · Example Cedar`]);
    expect(view.candidates.map(item => item.label)).toEqual([`${RECORD_NUMBER_HIDDEN} · D3 · Example Cedar`]);
    expect(JSON.stringify(view)).not.toMatch(/40417|3141592/);
  });

  it("ASTR12: the tubes of an archived shipment are offered again (as the database lets them leave again)", async () => {
    liveEnv();
    connect({
      partner_shipment: [shipment("s-1", "2026-01-03T00:00:00Z")],
      partner_shipment_item: [{ id: "i-1", shipment_id: "s-1", visit_id: "v-1", aliquot_id: null, archived_at: null }],
      visit: [visit("v-1", "SYN-001")],
    });
    const view = await getPartnerShipments([CEDAR]);
    expect(view.shipments).toEqual([]);
    expect(view.candidates.map(item => item.visitId)).toEqual(["v-1"]);
  });
});
