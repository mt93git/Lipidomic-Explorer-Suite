// 0066: the server actions of "Set day" and "Merge into..." (patient page) and "Link again" (order page). Each checks the
// session and its input first, then calls the store for THIS patient of THIS client, and says the store's refusal.
// Synthetic data only.
import { describe, expect, it, vi } from "vitest";
import { revalidatePath } from "next/cache";

vi.mock("next/headers", () => ({ headers: vi.fn(async () => new Headers()) }));
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new Error(`redirect:${url}`); } }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/session", () => ({ getAppSession: vi.fn(async () => ({ view: "staff", userId: "u-1", clients: [{ id: "example-cedar", name: "Example Cedar" }] })) }));
vi.mock("@/lib/data/studies", () => ({ setVisitDay: vi.fn(async () => undefined), mergeVisits: vi.fn(async () => undefined), assignOrderVisits: vi.fn(), addOrderToStudy: vi.fn() }));

const REASON = "Synthetic correction after checking";
const form = (extra: Record<string, string>) => {
  const data = new FormData();
  data.set("client", "example-cedar"); data.set("patient", "SYN-002"); data.set("visit", "pending-1");
  for (const [name, value] of Object.entries(extra)) data.set(name, value);
  return data;
};

describe("Set day", () => {
  it("passes the day and the reason for this patient's tube, then goes back to the tube", async () => {
    const { setVisitDayAction } = await import("@/app/(workspace)/patients/[pseudonym]/visit-fix-actions");
    const { setVisitDay } = await import("@/lib/data/studies");
    await expect(setVisitDayAction({}, form({ day: " 7 ", reason: REASON }))).rejects.toThrow(/redirect:.*\/patients\/SYN-002\?client=example-cedar#visit-pending-1/);
    expect(setVisitDay).toHaveBeenCalledWith("example-cedar", "SYN-002", "pending-1", " 7 ", REASON);
    expect(revalidatePath).toHaveBeenCalledWith("/patients/SYN-002");
  });

  it("refuses a bad day or reason before the store, and shows the store's refusal", async () => {
    const { setVisitDayAction } = await import("@/app/(workspace)/patients/[pseudonym]/visit-fix-actions");
    const { setVisitDay } = await import("@/lib/data/studies");
    const { DataError } = await import("@/lib/samples");
    vi.mocked(setVisitDay).mockClear();
    expect(await setVisitDayAction({}, form({ day: "D7", reason: REASON }))).toEqual({ error: "Enter the study day as a whole number" });
    expect(await setVisitDayAction({}, form({ day: "7", reason: "short" }))).toEqual({ error: "Write a reason of at least 10 characters" });
    expect(await setVisitDayAction({}, form({ day: "7", reason: REASON, client: "another-client" }))).toEqual({ error: "That visit is not valid." });
    expect(setVisitDay).not.toHaveBeenCalled();
    vi.mocked(setVisitDay).mockRejectedValueOnce(new DataError("This patient already has a tube of day 7: merge the two tubes instead (Merge into...)"));
    expect(await setVisitDayAction({}, form({ day: "7", reason: REASON }))).toEqual({ error: "This patient already has a tube of day 7: merge the two tubes instead (Merge into...)" });
  });
});

describe("Merge into...", () => {
  it("merges this tube into the chosen one only after the confirm step, then goes back to the tube that stays", async () => {
    const { mergeVisitsAction } = await import("@/app/(workspace)/patients/[pseudonym]/visit-fix-actions");
    const { mergeVisits } = await import("@/lib/data/studies");
    vi.mocked(mergeVisits).mockClear();
    expect(await mergeVisitsAction({}, form({ keep: "visit-7", reason: REASON }))).toEqual({ error: "Confirm the merge first." });
    expect(await mergeVisitsAction({}, form({ keep: "pending-1", reason: REASON, confirm: "yes" }))).toEqual({ error: "Choose the tube that stays." });
    expect(await mergeVisitsAction({}, form({ keep: "visit-7", reason: "short", confirm: "yes" }))).toEqual({ error: "Write a reason of at least 10 characters" });
    expect(mergeVisits).not.toHaveBeenCalled();
    await expect(mergeVisitsAction({}, form({ keep: "visit-7", reason: REASON, confirm: "yes" }))).rejects.toThrow(/redirect:.*#visit-visit-7$/);
    expect(mergeVisits).toHaveBeenCalledWith("example-cedar", "SYN-002", "pending-1", "visit-7", REASON);
  });
});

describe("Link again", () => {
  it("reruns the link for the order and says what it did; an order outside a study has nothing to link", async () => {
    const { relinkOrderAction } = await import("@/app/(workspace)/orders/[code]/actions");
    const { assignOrderVisits } = await import("@/lib/data/studies");
    const order = (code: string) => { const data = new FormData(); data.set("code", code); return data; };
    vi.mocked(assignOrderVisits).mockResolvedValueOnce({ linked: 3, visits: 2, patientsCreated: 0, visitsCreated: 1, withoutDay: [], withoutPatient: [],
      refused: [{ sampleCode: "ORD044-S017", reason: "The Atlas visit day must be between 0 and 999" }] });
    expect(await relinkOrderAction({}, order("ORD044"))).toEqual({ done: "3 samples linked to 2 visits · 0 without a day · not linked: ORD044-S017 (The Atlas visit day must be between 0 and 999)" });
    expect(assignOrderVisits).toHaveBeenCalledWith("ORD044");
    expect(revalidatePath).toHaveBeenCalledWith("/orders/ORD044");
    vi.mocked(assignOrderVisits).mockResolvedValueOnce(null);
    expect(await relinkOrderAction({}, order("ORD045"))).toEqual({ error: "Order ORD045 is not in a study: there is nothing to link." });
    expect(await relinkOrderAction({}, order("not-an-order"))).toEqual({ error: "That order code is not valid." });
  });

  it("only lab staff link again", async () => {
    const { relinkOrderAction } = await import("@/app/(workspace)/orders/[code]/actions");
    const { getAppSession } = await import("@/lib/session");
    vi.mocked(getAppSession).mockResolvedValueOnce({ view: "client", userId: "u-2", clients: [] } as never);
    const data = new FormData(); data.set("code", "ORD044");
    await expect(relinkOrderAction({}, data)).rejects.toThrow(/redirect:.*\/client\/home$/);
  });
});
