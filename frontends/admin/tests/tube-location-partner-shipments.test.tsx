// 0082 (campaign "sample sync risks", W5). Risk 15: the mother tube's optional freezer, box and position at Receive a
// tube and on the tube's page (set, move, take out of its box). Risk 16: Partner shipments, what left for the partner
// centre (date sent, carrier, tracking number, contents, who packed it) and the partner's confirmation of receipt, with
// the shipments not confirmed yet. Synthetic data only.
import { fireEvent, render, screen, within } from "@testing-library/react";
import { cookies } from "next/headers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { confirmPartnerReceiptAction, createPartnerShipmentAction } from "@/app/(workspace)/partner-shipments/actions";
import PartnerShipmentsPage from "@/app/(workspace)/partner-shipments/page";
import { setTubeLocationAction } from "@/app/(workspace)/patients/[pseudonym]/tube-location-actions";
import { receiveTubeAction } from "@/app/(workspace)/receive/actions";
import { RecordShipmentForm } from "@/components/partner-shipments";
import { ReceiveTube, type ReceiveInput } from "@/components/receive-tube";
import { TubeLocationField } from "@/components/tube-location";
import { getPartnerShipments } from "@/lib/data/partner-shipments";
import { clearVisitLocation, getPatientOverview, setVisitLocation } from "@/lib/data/studies";
import { receiveTube } from "@/lib/data/study-intake";
import { demoSession } from "@/lib/demo";
import { getEnvironment } from "@/lib/environment";
import { hasRecordNumberDigits, shipmentProblem, unconfirmed, type ShipmentInput } from "@/lib/partner-shipments";
import { getAppSession, requireWorkspace } from "@/lib/session";
import { createAdminClient } from "@/lib/supabase/server";
import { LOCATION_PARTIAL, readLocation } from "@/lib/tube-location";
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
const FREEZERS = [{ id: F1, name: "Freezer F1" }];
const TODAY = "2099-03-10";
const form = (values: Record<string, string | string[]>) => {
  const data = new FormData();
  for (const [name, value] of Object.entries(values)) for (const one of [value].flat()) data.append(name, one);
  return data;
};
const refused = (promise: Promise<unknown>) => promise.then(() => "ok", (error: Error) => error.message);
const receiveDemo = (patient: string, day: number, more: Partial<Parameters<typeof receiveTubeAction>[0]> = {}) =>
  receiveTubeAction({ client: CEDAR.id, order: null, patient, day, conditions: ["Vehicle"], ...more });

describe("risk 15: the tube's place at Receive a tube", () => {
  it("is optional: all three or none, checked before the store; a reception without one sends no location", () => {
    expect(readLocation({})).toEqual({ ok: true, location: null });
    expect(readLocation({ freezerId: F1, box: " MOTHER-1 ", position: " B3 " })).toEqual({ ok: true, location: { freezerId: F1, box: "MOTHER-1", position: "B3" } });
    expect(readLocation({ box: "MOTHER-1" })).toEqual({ ok: false, error: LOCATION_PARTIAL });
  });

  it("the form's Where it is stored: a half place stops Confirm; a whole one goes with the tube; the position empties for the next tube", async () => {
    const receive = vi.fn(async (input: ReceiveInput) => ({ ok: true as const, message: "SYN-001 · day 21", tube: { patient: "SYN-001", day: 21, patientCreated: false, visitCreated: true, visitId: "v-1", requestedFor: [], readBack: true, storedCode: "SYN-001", ...(input.location ? { location: { ...input.location, freezerName: "Freezer F1" } } : {}) } }));
    render(<ReceiveTube client={CEDAR} orders={[]} patients={[]} receive={receive} freezers={FREEZERS} today={TODAY} />);
    const read = (text: string) => {
      fireEvent.change(screen.getByLabelText("Label text"), { target: { value: text } });
      fireEvent.click(screen.getByRole("button", { name: "Use this ID" }));
      const conditions = screen.queryByLabelText("Conditions");
      if (conditions) fireEvent.change(conditions, { target: { value: "Vehicle" } });
      const day = screen.queryByLabelText("Day of the visit");
      if (day) fireEvent.change(day, { target: { value: "21" } });
    };
    const confirm = () => fireEvent.click(screen.getByRole("button", { name: /^Confirm( |$)/ }));
    // Without a place: the input carries no location at all (what it sent before 0082).
    read("SYN-001");
    confirm();
    await screen.findByText("Tube saved");
    expect(receive.mock.calls[0][0]).not.toHaveProperty("location");
    expect(screen.queryByText("Stored in")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Receive the next tube" }));

    fireEvent.change(screen.getByLabelText("Box"), { target: { value: "MOTHER-1" } });
    read("SYN-002");
    confirm();
    expect(await screen.findByRole("alert")).toHaveTextContent(LOCATION_PARTIAL);
    expect(receive).toHaveBeenCalledTimes(1);
    fireEvent.change(screen.getByLabelText("Freezer"), { target: { value: F1 } });
    fireEvent.change(screen.getByLabelText("Position"), { target: { value: "B3" } });
    confirm();
    await screen.findByText("Tube saved");
    expect(receive.mock.calls[1][0].location).toEqual({ freezerId: F1, box: "MOTHER-1", position: "B3" });
    expect(screen.getByText("Freezer F1 · box MOTHER-1 · position B3")).toBeVisible();
    // The freezer and the box stay for the next tube; the position empties.
    expect(screen.getByLabelText("Box")).toHaveValue("MOTHER-1");
    expect(screen.getByLabelText("Position")).toHaveValue("");
  });

  it("without freezers in the catalog the page offers no place", () => {
    render(<ReceiveTube client={CEDAR} orders={[]} patients={[]} receive={vi.fn()} today={TODAY} />);
    expect(screen.queryByLabelText("Freezer")).not.toBeInTheDocument();
  });

  it("demo store: the place is saved with the tube; a taken position is refused and records nothing", async () => {
    const first = await receiveDemo("SYN-001", 21, { location: { freezerId: F1, box: "MOTHER-1", position: "A1" } });
    expect(first).toMatchObject({ ok: true, tube: { location: { freezerId: F1, freezerName: "Freezer F1", box: "MOTHER-1", position: "A1" } } });
    const again = await receiveDemo("SYN-002", 7, { location: { freezerId: F1, box: "mother-1", position: "a1" } });
    expect(again).toEqual({ ok: false, error: "Box mother-1 position A1 holds a received tube (Receive a tube); choose another position." /* 0084 (ASTR3): the cell as Storage writes it */ });
    expect(await receiveDemo("SYN-002", 7, { location: { box: "MOTHER-1", position: "A2" } })).toEqual({ ok: false, error: LOCATION_PARTIAL });
    const plain = await receiveDemo("SYN-003", 0);
    expect(plain.ok && plain.tube).not.toHaveProperty("location");
  });

  it("live: the place goes to admin.receive_tube only when chosen, and a taken position says the database's sentence", async () => {
    liveEnv();
    const tables = fakePostgrest({ patient: [], visit: [{ id: "v-1", requested_for: [], received_on: "2099-03-01", patient: { code: "P-1" } }],
      visit_box_position: [{ visit_id: "v-1", box: "MOTHER-1", position: "B3", archived_at: null }],
      storage_box_location: [{ box: "MOTHER-1", freezer_id: "f-1" }], freezer: [{ id: "f-1", name: "Freezer F1" }], visit_comment: [] });
    const rpc = vi.fn(async (): Promise<{ data: unknown; error: unknown }> => ({ data: { patient_id: "p-1", visit_id: "v-1", patient_created: true, visit_created: true, received_on: "2099-03-01" }, error: null }));
    vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ rpc, from: tables.from }) } as never);
    await receiveTube(CEDAR.id, { patient: "P-1", day: 1, orderCode: null });
    const plainArgs = (rpc.mock.calls.at(-1) as unknown as [string, Record<string, unknown>])[1];
    expect(Object.keys(plainArgs).filter(key => /freezer|box|position/.test(key))).toEqual([]);
    const placed = await receiveTube(CEDAR.id, { patient: "P-1", day: 1, orderCode: null, location: { freezerId: "f-1", box: "MOTHER-1", position: "B3" } });
    expect((rpc.mock.calls.at(-1) as unknown as [string, Record<string, unknown>])[1]).toMatchObject({ p_freezer_id: "f-1", p_box: "MOTHER-1", p_position: "B3" });
    expect(placed.location).toEqual({ freezerId: "f-1", freezerName: "Freezer F1", box: "MOTHER-1", position: "B3" });
    rpc.mockResolvedValueOnce({ data: null, error: { code: "PT409", message: "box MOTHER-1 position B3 already holds aliquot ORD001-S001-A1 in Storage; choose another position" } });
    await expect(receiveTube(CEDAR.id, { patient: "P-1", day: 1, orderCode: null, location: { freezerId: "f-1", box: "MOTHER-1", position: "B3" } }))
      .rejects.toThrow("box MOTHER-1 position B3 already holds aliquot ORD001-S001-A1 in Storage; choose another position.");
  });
});

describe("risk 15: the tube's page", () => {
  it("set, move and take out of its box (with a reason), in the demo store; the overview shows the place", async () => {
    const saved = await receiveDemo("SYN-001", 21);
    const visit = saved.ok ? saved.tube!.visitId! : "";
    await setVisitLocation(CEDAR.id, "SYN-001", visit, { freezerId: F1, box: "MOTHER-2", position: "C1" });
    const at = async () => (await getPatientOverview(CEDAR, "SYN-001"))!.visits.find(item => item.id === visit)?.location ?? null;
    expect(await at()).toEqual({ freezerId: F1, freezerName: "Freezer F1", box: "MOTHER-2", position: "C1" });
    await setVisitLocation(CEDAR.id, "SYN-001", visit, { freezerId: F1, box: "MOTHER-2", position: "C2" });
    expect(await at()).toMatchObject({ position: "C2" });
    expect(await refused(clearVisitLocation(CEDAR.id, "SYN-001", visit, "short"))).toMatch(/at least 10 characters/);
    await clearVisitLocation(CEDAR.id, "SYN-001", visit, "Synthetic tube used up for the assay");
    expect(await at()).toBeNull();
    expect(await refused(setVisitLocation(CEDAR.id, "SYN-002", visit, { freezerId: F1, box: "MOTHER-2", position: "C3" }))).toBe("That visit is not a visit of this patient.");
  });

  it("the form: Where it is opens the freezer, box and position; a half place is refused before the store", async () => {
    render(<TubeLocationField client={CEDAR.id} patient="SYN-001" visit="v-1" heading="Day 21" location={null} freezers={FREEZERS} />);
    fireEvent.click(screen.getByText("Where it is"));
    const place = await screen.findByRole("form", { name: "Where Day 21 is stored" });
    expect(within(place).getByLabelText("Freezer")).toBeRequired();
    expect(within(place).getByLabelText("Box")).toBeRequired();
    expect(within(place).getByLabelText("Position")).toBeRequired();
    expect(screen.queryByRole("form", { name: "Take Day 21 out of its box" })).not.toBeInTheDocument();
    expect(await setTubeLocationAction({}, form({ client: CEDAR.id, patient: "SYN-001", visit: "v-1", box: "MOTHER-2" }))).toEqual({ error: LOCATION_PARTIAL });
  });

  it("a tube with a place offers Move and Take out of its box", async () => {
    render(<TubeLocationField client={CEDAR.id} patient="SYN-001" visit="v-1" heading="Day 21" location={{ freezerId: F1, freezerName: "Freezer F1", box: "MOTHER-2", position: "C1" }} freezers={FREEZERS} />);
    fireEvent.click(screen.getByText("Move"));
    expect(await screen.findByLabelText("Box")).toHaveValue("MOTHER-2");
    expect(screen.getByRole("form", { name: "Take Day 21 out of its box" })).toBeInTheDocument();
  });
});

describe("risk 16: Partner shipments", () => {
  const input = (more: Partial<ShipmentInput> = {}): ShipmentInput => ({ partner: "Synthetic Centre South", sentOn: "2099-03-02", carrier: "Synthetic Courier",
    trackingNumber: "1Z 999 AA1 01234 56784", packedBy: "someone", visitIds: ["v-1"], aliquotCodes: [], ...more });

  it("the page's checks: record-number-shaped free text, the tracking number, dates and contents", () => {
    expect(shipmentProblem(input(), TODAY)).toBeNull();
    expect(shipmentProblem(input({ partner: "Synthetic 1234567" }), TODAY)).toBe("The partner centre must not contain a medical record number.");
    expect(shipmentProblem(input({ carrier: "Courier 12-34-567" }), TODAY)).toBe("The carrier must not contain a medical record number.");
    expect(hasRecordNumberDigits("١٢٣٤٥٦٧")).toBe(true);
    expect(shipmentProblem(input({ trackingNumber: "track#1" }), TODAY)).toMatch(/letters, digits, spaces and hyphens/);
    expect(shipmentProblem(input({ sentOn: "2099-03-11" }), TODAY)).toBe("The date sent cannot be in the future.");
    expect(shipmentProblem(input({ visitIds: [] }), TODAY)).toBe("Choose the tubes or aliquots it contained.");
    expect(shipmentProblem(input({ visitIds: [], aliquotCodes: ["NOT-A-CODE"] }), TODAY)).toMatch(/is not an aliquot code/);
    expect(unconfirmed([{ id: "b", partner: "B", sentOn: "2099-03-02", receiptConfirmedOn: null }, { id: "a", partner: "A", sentOn: "2099-03-01", receiptConfirmedOn: null },
      { id: "c", partner: "C", sentOn: "2099-01-01", receiptConfirmedOn: "2099-01-03" }] as never).map(item => item.id)).toEqual(["a", "b"]);
  });

  it("the form asks for the partner centre, date sent, carrier, tracking number, who packed it and the contents", () => {
    render(<RecordShipmentForm candidates={[{ visitId: "v-1", label: "SYN-001 · Day 21 · Example Cedar", clientName: "Example Cedar", partnerRecipient: "Synthetic Centre South" }]}
      packers={[{ userId: "u-1", name: "Synthetic Operator", kind: "lab_staff" }]} today={TODAY} />);
    const record = screen.getByRole("form", { name: "Record a shipment" });
    for (const name of ["Partner centre", "Date sent", "Carrier", "Packed by"]) expect(within(record).getByLabelText(name), name).toBeRequired();
    expect(within(record).getByLabelText("Tracking number")).not.toBeRequired();
    expect(within(record).getByLabelText("Date sent")).toHaveAttribute("max", TODAY);
    expect(within(record).getByRole("checkbox", { name: "SYN-001 · Day 21 · Example Cedar · for Synthetic Centre South" })).not.toBeChecked();
    expect(within(record).getByLabelText("Aliquots")).toBeInTheDocument();
  });

  it("demo: a tube asked for the partner centre is offered, leaves in a shipment, waits for confirmation, then is confirmed", async () => {
    const saved = await receiveDemo("SYN-001", 21, { requestedFor: ["partner_centre"], partnerRecipient: "Synthetic Centre South" });
    const visit = saved.ok ? saved.tube!.visitId! : "";
    const before = await getPartnerShipments(demoSession.clients);
    expect(before.candidates.map(item => item.visitId)).toContain(visit);
    const packer = before.packers[0].userId;
    const fields = { partner: " Synthetic Centre South ", sentOn: "2026-03-02", carrier: "Synthetic Courier", trackingNumber: "SYN-TRACK-1", packedBy: packer };
    // Refused with what was typed kept: a record-number-shaped partner centre.
    expect(await createPartnerShipmentAction({}, form({ ...fields, partner: "Centre 1234567", tube: visit })))
      .toMatchObject({ error: "The partner centre must not contain a medical record number.", values: { partner: "Centre 1234567" } });
    expect(await refused(createPartnerShipmentAction({}, form({ ...fields, tube: visit, aliquots: "ORD044-S001-A1" })))).toBe("redirect:/partner-shipments?done=recorded");
    const after = await getPartnerShipments(demoSession.clients);
    expect(after.candidates.map(item => item.visitId)).not.toContain(visit);
    const [shipment] = unconfirmed(after.shipments);
    expect(shipment).toMatchObject({ partner: "Synthetic Centre South", sentOn: "2026-03-02", carrier: "Synthetic Courier", trackingNumber: "SYN-TRACK-1", packedBy: packer,
      receiptConfirmedOn: null, aliquots: ["ORD044-S001-A1"], visitIds: [visit] });
    expect(shipment.tubes).toEqual([expect.stringMatching(/^SYN-001 · /)]);
    // The same tube again is refused.
    expect((await createPartnerShipmentAction({}, form({ ...fields, tube: visit }))).error).toBe(`Tube ${shipment.tubes[0]} already left in the shipment sent on 2026-03-02.`);

    vi.mocked(requireWorkspace).mockResolvedValue(demoSession);
    render(await PartnerShipmentsPage({ searchParams: Promise.resolve({}) }));
    const waiting = screen.getByRole("region", { name: "Not confirmed yet" });
    expect(within(waiting).getByText("Synthetic Centre South, sent 2026-03-02")).toBeVisible();
    expect(within(waiting).getByText("Not confirmed yet", { selector: "p" })).toBeVisible();

    expect(await confirmPartnerReceiptAction({}, form({ shipment: shipment.id, receivedOn: "2026-03-01", confirmedBy: "Reception desk" })))
      .toMatchObject({ error: "The date received is before the date sent (2026-03-02)." });
    expect(await confirmPartnerReceiptAction({}, form({ shipment: shipment.id, receivedOn: "2026-03-04", confirmedBy: "Desk 1234567" })))
      .toMatchObject({ error: "Who confirmed it must not contain a medical record number." });
    expect(await refused(confirmPartnerReceiptAction({}, form({ shipment: shipment.id, receivedOn: "2026-03-04", confirmedBy: "Reception desk" })))).toBe("redirect:/partner-shipments?done=confirmed");
    const done = await getPartnerShipments(demoSession.clients);
    expect(unconfirmed(done.shipments)).toEqual([]);
    expect(done.shipments[0]).toMatchObject({ receiptConfirmedOn: "2026-03-04", receiptConfirmedBy: "Reception desk" });
  });

  it("a client member's session never reaches the actions", async () => {
    vi.mocked(getAppSession).mockResolvedValue({ ...demoSession, view: "client" } as never);
    expect(await refused(createPartnerShipmentAction({}, form({ partner: "Synthetic Centre South" })))).toBe("redirect:/client/home");
    expect(await refused(confirmPartnerReceiptAction({}, form({ shipment: "s-1" })))).toBe("redirect:/client/home");
  });

  it("live: a tube already in another shipment says the database's sentence", async () => {
    liveEnv();
    const tables = fakePostgrest({ lab_staff: [{ user_id: "u-1", display_name: "Synthetic Operator", role: "operator", archived_at: null }] });
    const rpc = vi.fn(async () => ({ data: null, error: { code: "23505", message: "Tube SYN-001 day 0 already left in the shipment sent on 2026-01-02" } }));
    vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ rpc, from: tables.from }) } as never);
    expect(await createPartnerShipmentAction({}, form({ partner: "Synthetic Centre South", sentOn: "2026-03-02", carrier: "Synthetic Courier", trackingNumber: "", packedBy: "u-1", tube: "00000000-0000-4000-8000-000000000117" })))
      .toMatchObject({ error: "Tube SYN-001 day 0 already left in the shipment sent on 2026-01-02." });
    expect(rpc).toHaveBeenCalledWith("create_partner_shipment", expect.objectContaining({ p_partner: "Synthetic Centre South", p_packed_by: "u-1",
      p_visit_ids: ["00000000-0000-4000-8000-000000000117"], p_aliquot_ids: [], p_tracking_number: null }));
  });
});
