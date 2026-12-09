// 0084 (campaign "sample sync risks", W5 round 2, review ASTR1-ASTR21): the Admin side. ASTR2 (Storage sends the place it
// showed), ASTR3 (one cell key), ASTR5, ASTR6, ASTR8, ASTR9 (the demo as the database), ASTR7 (the live aliquot codes
// past a 100-row cap), ASTR11 (the same clinical and postal cases as the SQL test), ASTR16 (the box map counts every
// holder), ASTR19 (one recipient rule, a refused stored recipient hidden), ASTR20 (no clinical box or position label),
// ASTR21 (an unread place offers no change). Synthetic data only.
import { render, screen } from "@testing-library/react";
import { cookies } from "next/headers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPartnerShipmentAction } from "@/app/(workspace)/partner-shipments/actions";
import { receiveTubeAction } from "@/app/(workspace)/receive/actions";
import { BoxPlaceForm } from "@/app/(workspace)/storage/freezer-forms";
import { RecordShipmentForm } from "@/components/partner-shipments";
import { TubeLocationField } from "@/components/tube-location";
import { receptionProblem, requestedForLabel, RECIPIENT_REFUSED } from "@/lib/atlas-request";
import { setBoxLocation } from "@/lib/data/freezers";
import { createPartnerShipment, getPartnerShipments } from "@/lib/data/partner-shipments";
import { listBoxOccupants } from "@/lib/data/storage";
import { getPatientOverview, mergeVisits, setVisitLocation, setVisitReceivedOn } from "@/lib/data/studies";
import { demoSession } from "@/lib/demo";
import { getEnvironment } from "@/lib/environment";
import { namesAClinicalRecord, partnerRecipientRefused, receiptProblem, trackingNamesARecord } from "@/lib/partner-shipments";
import { getAppSession, requireWorkspace } from "@/lib/session";
import { boxHolders, holderPosition, type StoredAliquot } from "@/lib/storage";
import { createAdminClient } from "@/lib/supabase/server";
import { readLocation } from "@/lib/tube-location";
import { boxGrid, cellKey } from "@/lib/visual-map";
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
const REASON = "Synthetic duplicate of the same draw";
const form = (values: Record<string, string | string[]>) => {
  const data = new FormData();
  for (const [name, value] of Object.entries(values)) for (const one of [value].flat()) data.append(name, one);
  return data;
};
const refused = (promise: Promise<unknown>) => promise.then(() => "ok", (error: Error) => error.message);
const receiveDemo = (patient: string, day: number | null, more: Partial<Parameters<typeof receiveTubeAction>[0]> = {}) =>
  receiveTubeAction({ client: CEDAR.id, order: null, patient, day, conditions: ["Vehicle"], ...more });
const visitOf = (saved: Awaited<ReturnType<typeof receiveDemo>>) => saved.ok ? saved.tube!.visitId! : "";
// The action answers a refusal as its state, and a success as a redirect.
const ship = async (more: Record<string, string | string[]>) => createPartnerShipmentAction({}, form({ partner: "Synthetic Centre South",
  sentOn: "2026-03-02", carrier: "Synthetic Courier", trackingNumber: "", packedBy: (await getPartnerShipments(demoSession.clients)).packers[0].userId, ...more }))
  .then(state => state.error ?? "ok", (error: Error) => error.message);

// The same cases as db/admin/test/tube_location_partner_shipments_round2.test.js.
const CLINICAL = ["M-R-N 0042", "MRN 0042", "m r n 0042", "M.R.N. 0042", "mrn-12345678", "NHC 77881", "N-H-C 77881", "Patient 12",
  "PT-0042", "MRN No 42", "EHR-0042", "MR 12345"];
const POSTAL = ["EA 123456785 PT", "EA123456785PT", "RR 123 456 785 GB", "CP 123 456 785 HC", "1Z 999 AA1 01234 56784", "MRL-889",
  "9400 1000 0000 0000 0000 00", "7712-3345-901"];

describe("ASTR11: explicit clinical prefixes with separators; postal suffixes pass (as admin.names_a_clinical_record)", () => {
  it("the same cases as the database", () => {
    for (const text of CLINICAL) expect(namesAClinicalRecord(text), text).toBe(true);
    for (const text of POSTAL) expect(namesAClinicalRecord(text), text).toBe(false);
    expect(trackingNamesARecord("M-R-N 0042")).toBe(true);
    expect(trackingNamesARecord("EA 123456785 PT")).toBe(false);
    expect(receiptProblem("2099-03-04", "MRN 0042", "2099-03-02", "2099-03-10")).toBe("Who confirmed it must not name a medical record or a patient.");
  });
});

describe("ASTR3: one cell key for every holder (as admin.cell_key)", () => {
  it("reads a position as the Storage map does", () => {
    expect(["C-04", " c 4 ", "C4", "c-4", "A10", "B 07", "C-004", "Shelf 3", "a0"].map(cellKey))
      .toEqual(["C4", "C4", "C4", "C4", "A10", "B7", "C-004", "SHELF 3", "A0"]);
  });

  it("Receive a tube and the tube's page write the cell as Storage does, and a tube in C-04 holds C4", async () => {
    expect(readLocation({ freezerId: F1, box: "MAP-1", position: "c-04" })).toEqual({ ok: true, location: { freezerId: F1, box: "MAP-1", position: "C4" } });
    const first = await receiveDemo("SYN-001", 31);
    const second = await receiveDemo("SYN-001", 32);
    await setVisitLocation(CEDAR.id, "SYN-001", visitOf(first), { freezerId: F1, box: "MAP-1", position: "C-04" });
    expect(await refused(setVisitLocation(CEDAR.id, "SYN-001", visitOf(second), { freezerId: F1, box: "map-1", position: "c 4" })))
      .toMatch(/holds a received tube/);
  });
});

describe("ASTR20: no clinical identifier or email address in a box or a position", () => {
  it("is refused before the store, without repeating it", () => {
    expect(readLocation({ freezerId: F1, box: "MRN 0042", position: "A1" })).toEqual({ ok: false,
      error: "A box label must not name a patient record or an email address: choose another label." });
    expect(readLocation({ freezerId: F1, box: "MOTHER-1", position: "Patient-12" })).toEqual({ ok: false,
      error: "A position must not name a patient record or an email address: choose another position." });
  });
});

describe("ASTR5, ASTR6, ASTR9: what left in a shipment (demo, as the database)", () => {
  it("is never placed again, never merged away, and its reception date never moves after the date sent", async () => {
    const left = await receiveDemo("SYN-001", 41, { requestedFor: ["partner_centre"], partnerRecipient: "Synthetic Centre South" });
    expect(await ship({ tube: visitOf(left) })).toBe("redirect:/partner-shipments?done=recorded");
    expect(await refused(setVisitLocation(CEDAR.id, "SYN-001", visitOf(left), { freezerId: F1, box: "MOTHER-9", position: "A1" })))
      .toBe("This tube left in the shipment to the partner centre sent on 2026-03-02: it has no place in the lab.");
    const again = await receiveDemo("SYN-001", 41, { location: { freezerId: F1, box: "MOTHER-9", position: "A1" } });
    expect(again).toMatchObject({ ok: false });
    expect(await refused(setVisitReceivedOn(CEDAR.id, "SYN-001", visitOf(left), "2026-03-03")))
      .toBe("This tube (or an aliquot of it) left in the shipment to the partner centre sent on 2026-03-02: its reception date cannot be after that.");
    const pending = await receiveDemo("SYN-001", null);
    expect(await refused(mergeVisits(CEDAR.id, "SYN-001", visitOf(left), visitOf(pending), REASON)))
      .toBe("The tube merged away left in the shipment to the partner centre sent on 2026-03-02: it cannot be merged away (merge the other way).");
  });

  it("ASTR6: a tube with a place is not merged away either", async () => {
    const placed = await receiveDemo("SYN-001", 42, { location: { freezerId: F1, box: "MOTHER-8", position: "A1" } });
    const pending = await receiveDemo("SYN-001", null);
    expect(await refused(mergeVisits(CEDAR.id, "SYN-001", visitOf(placed), visitOf(pending), REASON)))
      .toBe("The tube merged away is in box MOTHER-8 position A1: clear its place (or merge the other way) before merging.");
    expect((await getPatientOverview(CEDAR, "SYN-001"))!.visits.find(item => item.id === visitOf(placed))?.location).toMatchObject({ box: "MOTHER-8" });
  });
});

describe("ASTR8: the demo checks the partner centre a tube was asked for", () => {
  it("a tube asked for another centre is refused", async () => {
    const asked = await receiveDemo("SYN-001", 43, { requestedFor: ["partner_centre"], partnerRecipient: "Synthetic Centre East" });
    expect(await ship({ tube: visitOf(asked) })).toMatch(/was asked for the partner centre "Synthetic Centre East": record it in a shipment to that centre\.$/);
    expect(await ship({ partner: "synthetic centre east", tube: visitOf(asked) })).toBe("redirect:/partner-shipments?done=recorded");
  });
});

describe("ASTR19: one rule for the partner recipient; a refused stored one is never shown", () => {
  it("reception refuses an email address and a clinical prefix", () => {
    for (const recipient of ["desk.synthetic@example.test", "Centre MRN 0042"]) {
      expect(partnerRecipientRefused(recipient), recipient).toBe(true);
      expect(receptionProblem({ requestedBy: null, requestedFor: ["partner_centre"], partnerRecipient: recipient, receivedOn: null }), recipient).toBe(RECIPIENT_REFUSED);
    }
  });

  it("the tube's page and the shipment form hide an older refused recipient", () => {
    expect(requestedForLabel(["partner_centre"], "desk.synthetic@example.test")).not.toMatch(/example\.test/);
    render(<RecordShipmentForm candidates={[{ visitId: "v-1", label: "SYN-001 · Day 21 · Example Cedar", clientName: "Example Cedar", partnerRecipient: "desk.synthetic@example.test" }]}
      packers={[{ userId: "u-1", name: "Synthetic Operator", kind: "lab_staff" }]} today="2099-03-10" />);
    expect(document.body.textContent).not.toMatch(/example\.test/);
    expect(document.body.textContent).toMatch(/recorded in a way the current rules refuse/);
  });
});

describe("ASTR2: Storage saves a box's place only over the place it showed", () => {
  it("the form sends the place shown; a box placed elsewhere since is refused (demo)", async () => {
    render(<BoxPlaceForm box="BOX-D" freezers={[]} value="" />);
    expect((document.querySelector('input[name="shown"]') as HTMLInputElement).value).toBe("");
    await setBoxLocation("BOX-D", F1, null, { freezerId: null, rackId: null });
    expect(await refused(setBoxLocation("box-d", null, null, { freezerId: null, rackId: null })))
      .toMatch(/^Box box-d was placed elsewhere since this page was read \(it is now in freezer .+\): reload Storage and choose again\. Nothing was changed\.$/);
    await setBoxLocation("BOX-D", null, null, { freezerId: F1, rackId: null });
  });

  it("live: the place shown goes to admin.set_box_location", async () => {
    liveEnv();
    const rpc = vi.fn(async () => ({ data: null, error: null }));
    vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ rpc }) } as never);
    await setBoxLocation("BOX-D", "00000000-0000-4000-8000-000000000951", null, { freezerId: "00000000-0000-4000-8000-000000000950", rackId: null });
    expect(rpc).toHaveBeenCalledWith("set_box_location", { p_box: "BOX-D", p_freezer_id: "00000000-0000-4000-8000-000000000951", p_rack_id: null,
      p_previous_freezer_id: "00000000-0000-4000-8000-000000000950", p_previous_rack_id: null });
  });
});

describe("ASTR16: the box map counts every holder of a box", () => {
  const aliquot = (position: string): StoredAliquot => ({ id: `a-${position}`, code: "ORD041-S001-A1", sampleCode: "ORD041-S001", clientName: "Example Cedar",
    orderCode: "ORD041", archivedReason: null, location: { box: "MIX-1", position, placedAt: "2026-03-01T10:00:00Z" } });

  it("a cell with a received tube or a checked-in tube is not free", () => {
    const grid = boxGrid(boxHolders([aliquot("A1")], [{ kind: "received_tube", label: null, clientName: "Example Cedar", position: "B2", placedAt: null },
      { kind: "checked_in_tube", label: "ORD041-S002", clientName: "Example Cedar", position: "C-03", placedAt: null }]), holderPosition);
    expect(grid.free).toBe(81 - 3);
    expect(grid.cells[1][1].item?.other?.kind).toBe("received_tube");
    expect(grid.cells[2][2].item?.other?.label).toBe("ORD041-S002");
  });

  it("live: the other holders come from admin.storage_box_occupants", async () => {
    liveEnv();
    const rpc = vi.fn(async () => ({ data: [{ kind: "received_tube", label: null, client_name: "Example Cedar", position: "B2", placed_at: null }], error: null }));
    vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ rpc }) } as never);
    expect(await listBoxOccupants("mix-1")).toEqual([{ kind: "received_tube", label: null, clientName: "Example Cedar", position: "B2", placedAt: null }]);
    expect(rpc).toHaveBeenCalledWith("storage_box_occupants", { p_box: "mix-1" });
  });
});

describe("ASTR7: live, every aliquot code is found past PostgREST's row cap", () => {
  it("150 codes with a 100-row cap: all resolved and sent", async () => {
    liveEnv();
    const codes = Array.from({ length: 150 }, (_, i) => `ORD041-S${String(1 + Math.floor(i / 90)).padStart(3, "0")}-A${10 + (i % 90)}`);
    const aliquots = codes.map((code, i) => ({ id: `00000000-0000-4000-8000-${String(1000 + i).padStart(12, "0")}`, aliquot_code: code }));
    const fake = fakePostgrest({ lab_staff: [{ user_id: "u-1", display_name: "Synthetic Operator", role: "operator", archived_at: null }], aliquot: aliquots }, {}, { maxRows: 100 });
    const rpc = vi.fn(async () => ({ data: "s-1", error: null }));
    vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ from: fake.from, rpc }) } as never);
    await createPartnerShipment([CEDAR], { partner: "Synthetic Centre South", sentOn: "2026-03-02", carrier: "Synthetic Courier", trackingNumber: "",
      packedBy: "u-1", visitIds: [], aliquotCodes: codes });
    const sent = (rpc.mock.calls[0] as unknown as [string, { p_aliquot_ids: string[] }])[1].p_aliquot_ids;
    expect([...sent].sort()).toEqual(aliquots.map(row => row.id).sort());
  });
});

describe("ASTR21: a place that could not be read is not \"no place\"", () => {
  it("the tube's page offers no change until a read succeeds", () => {
    const { container } = render(<TubeLocationField client={CEDAR.id} patient="SYN-001" visit="v-1" heading="Day 21" location={null} unread
      freezers={[{ id: F1, name: "Freezer F1" }]} />);
    expect(container.querySelector("form")).toBeNull();
    expect(screen.queryByText("Where it is")).toBeNull();
  });
});
