// @vitest-environment node
// W4d review ASTR6: a tube checked in by its client alias whose checked-in row could not be read back. The check-in
// succeeded; the confirmation names the label that was typed and says its sample code is not confirmed, never the
// alias as if it were the sample code. Synthetic data only.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { checkInTube } from "@/lib/data/shipment-checkin";
import { checkedInMessage } from "@/lib/shipment-checkin";
import { checkInTubeAction } from "@/app/(workspace)/receive-shipment/actions";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/data/shipment-checkin", () => ({ checkInTube: vi.fn(), confirmReceipt: vi.fn() }));
vi.mock("@/lib/data/samples", () => ({ DataError: class extends Error {}, receiveShipment: vi.fn() }));
vi.mock("@/lib/session", () => ({ getAppSession: vi.fn(async () => ({ view: "staff" })) }));

const form = (label: string) => {
  const data = new FormData();
  for (const [key, value] of Object.entries({ orderCode: "ORD044", shipmentId: "ship-1", label, condition: "intact", box: "B12", position: "C2", note: "" })) data.set(key, value);
  return data;
};
beforeEach(() => { vi.clearAllMocks(); });

describe("the check-in's confirmation", () => {
  it("with the matched code: that code, as before", async () => {
    vi.mocked(checkInTube).mockResolvedValue({ sampleCode: "ORD044-S035" });
    const state = await checkInTubeAction({}, form(" syn-11-d0 "));
    expect(state).toMatchObject({ done: "ORD044-S035", seq: 1 });
    expect(state.unconfirmed).toBeUndefined();
    expect(checkedInMessage(state)).toBe("ORD044-S035 checked in.");
  });
  it("without it: the typed label, and its sample code is not confirmed", async () => {
    vi.mocked(checkInTube).mockResolvedValue({ sampleCode: null });
    const state = await checkInTubeAction({}, form(" syn-11-d0 "));
    expect(state).toMatchObject({ done: "syn-11-d0", unconfirmed: true, seq: 1 });
    expect(checkedInMessage(state)).toBe("Tube syn-11-d0 checked in. Its sample code is not confirmed yet: reload the page to see it on the manifest.");
  });
});
