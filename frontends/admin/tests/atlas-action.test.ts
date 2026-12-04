import { describe, expect, it, vi } from "vitest";
import { revalidatePath } from "next/cache";

vi.mock("next/headers", () => ({ headers: vi.fn(async () => new Headers()) }));
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new Error(`redirect:${url}`); } }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/session", () => ({ getAppSession: vi.fn(async () => ({ view: "staff", clients: [{ id: "example-cedar", name: "Example Cedar" }] })) }));
vi.mock("@/lib/data/studies", () => ({ setAtlasMark: vi.fn(async () => undefined), setVisitAtlasRequest: vi.fn(async () => undefined), setVisitReceivedOn: vi.fn(async () => undefined) }));

// After a click on "Send to Atlas" the patient page (0047: the client's patient) must show the new state without a reload.
describe("setAtlasAction", () => {
  it("revalidates the patient page and the study matrices before going back", async () => {
    const { setAtlasAction } = await import("@/app/(workspace)/patients/[pseudonym]/actions");
    const form = new FormData();
    form.set("sample", "ORD044-S008"); form.set("client", "example-cedar"); form.set("patient", "SYN-002"); form.set("on", "true");
    await expect(setAtlasAction({}, form)).rejects.toThrow(/redirect:.*\/patients\/SYN-002\?client=example-cedar#ORD044-S008/);
    expect(revalidatePath).toHaveBeenCalledWith("/patients/SYN-002");
    expect(revalidatePath).toHaveBeenCalledWith("/studies/[code]", "page");
    form.set("client", "another-client");
    expect(await setAtlasAction({}, form)).toEqual({ error: "That sample is not valid." });
  });
});

// 0051: the visit's actions on the patient page: remove (or make) the Atlas request, correct the reception date.
describe("visit actions", () => {
  const visitForm = (extra: Record<string, string>) => {
    const form = new FormData();
    form.set("client", "example-cedar"); form.set("patient", "SYN-002"); form.set("visit", "example-study-record-9");
    for (const [name, value] of Object.entries(extra)) form.set(name, value);
    return form;
  };

  it("removes or makes the Atlas request, then goes back to the visit", async () => {
    const { setVisitRequestAction } = await import("@/app/(workspace)/patients/[pseudonym]/actions");
    const { setVisitAtlasRequest } = await import("@/lib/data/studies");
    await expect(setVisitRequestAction({}, visitForm({ on: "false" }))).rejects.toThrow(/redirect:.*\/patients\/SYN-002\?client=example-cedar#visit-example-study-record-9/);
    expect(setVisitAtlasRequest).toHaveBeenCalledWith("example-cedar", "SYN-002", "example-study-record-9", false);
    await expect(setVisitRequestAction({}, visitForm({ on: "true" }))).rejects.toThrow(/redirect:/);
    expect(setVisitAtlasRequest).toHaveBeenLastCalledWith("example-cedar", "SYN-002", "example-study-record-9", true);
    expect(revalidatePath).toHaveBeenCalledWith("/patients/SYN-002");
    expect(await setVisitRequestAction({}, visitForm({ on: "true", visit: "not a visit!" }))).toEqual({ error: "That visit is not valid." });
  });

  // Review A11: only an explicit on=true or on=false changes the request; a missing or other value removes nothing.
  it("never removes a request when on is missing or malformed", async () => {
    const { setVisitRequestAction } = await import("@/app/(workspace)/patients/[pseudonym]/actions");
    const { setVisitAtlasRequest } = await import("@/lib/data/studies");
    vi.mocked(setVisitAtlasRequest).mockClear();
    for (const on of [undefined, "", "TRUE", "yes", "1", "false "]) {
      const form = visitForm(on === undefined ? {} : { on });
      expect(await setVisitRequestAction({}, form)).toEqual({ error: "Say whether the visit is requested for the Atlas." });
    }
    expect(setVisitAtlasRequest).not.toHaveBeenCalled();
  });

  // Review A1: the store receives the patient of the page with the visit, so it can refuse a visit of another patient.
  it("passes the page's patient to the store, which refuses a visit that is not that patient's", async () => {
    const { setVisitRequestAction, setVisitReceivedOnAction } = await import("@/app/(workspace)/patients/[pseudonym]/actions");
    const { setVisitAtlasRequest, setVisitReceivedOn } = await import("@/lib/data/studies");
    const { DataError } = await import("@/lib/samples");
    vi.mocked(setVisitAtlasRequest).mockRejectedValueOnce(new DataError("That visit is not a visit of this patient."));
    expect(await setVisitRequestAction({}, visitForm({ on: "false", patient: "SYN-001" }))).toEqual({ error: "That visit is not a visit of this patient." });
    expect(setVisitAtlasRequest).toHaveBeenLastCalledWith("example-cedar", "SYN-001", "example-study-record-9", false);
    vi.mocked(setVisitReceivedOn).mockRejectedValueOnce(new DataError("That visit is not a visit of this patient."));
    expect(await setVisitReceivedOnAction({}, visitForm({ receivedOn: "2099-03-02", patient: "SYN-001" }))).toEqual({ error: "That visit is not a visit of this patient." });
    expect(setVisitReceivedOn).toHaveBeenLastCalledWith("example-cedar", "SYN-001", "example-study-record-9", "2099-03-02");
  });

  it("corrects the reception date, and shows the store's refusal", async () => {
    const { setVisitReceivedOnAction } = await import("@/app/(workspace)/patients/[pseudonym]/actions");
    const { setVisitReceivedOn } = await import("@/lib/data/studies");
    const { DataError } = await import("@/lib/samples");
    await expect(setVisitReceivedOnAction({}, visitForm({ receivedOn: "2099-03-02" }))).rejects.toThrow(/redirect:/);
    expect(setVisitReceivedOn).toHaveBeenCalledWith("example-cedar", "SYN-002", "example-study-record-9", "2099-03-02");
    vi.mocked(setVisitReceivedOn).mockRejectedValueOnce(new DataError("This patient already has a visit with the day pending received on that date."));
    expect(await setVisitReceivedOnAction({}, visitForm({ receivedOn: "2099-03-03" }))).toEqual({ error: "This patient already has a visit with the day pending received on that date." });
    expect(setVisitReceivedOn).toHaveBeenLastCalledWith("example-cedar", "SYN-002", "example-study-record-9", "2099-03-03");
  });
});

// Round 2 of the screens review (docs/integration/admin-atlas-bridge-review-screens.md).
describe("screens review round 2: the patient page's actions", () => {
  const form = (fields: Record<string, string>) => {
    const data = new FormData();
    for (const [name, value] of Object.entries({ client: "example-cedar", patient: "SYN-002", ...fields })) data.set(name, value);
    return data;
  };

  // A32: a missing or malformed on never unmarks a sample.
  it("A32: never unmarks a sample when on is missing or malformed", async () => {
    const { setAtlasAction } = await import("@/app/(workspace)/patients/[pseudonym]/actions");
    const { setAtlasMark } = await import("@/lib/data/studies");
    vi.mocked(setAtlasMark).mockClear();
    for (const on of [undefined, "", "FALSE", "no", "0", "true "]) {
      const data = form(on === undefined ? { sample: "ORD044-S007" } : { sample: "ORD044-S007", on });
      expect(await setAtlasAction({}, data)).toEqual({ error: "Say whether the sample goes to the Atlas." });
    }
    expect(setAtlasMark).not.toHaveBeenCalled();
  });

  // A20: the store receives the page's client and patient with the sample, so it can refuse another patient's sample.
  it("A20: passes the page's client and patient to the store with the sample", async () => {
    const { setAtlasAction } = await import("@/app/(workspace)/patients/[pseudonym]/actions");
    const { setAtlasMark } = await import("@/lib/data/studies");
    await expect(setAtlasAction({}, form({ sample: "ORD044-S007", on: "false" }))).rejects.toThrow(/redirect:/);
    expect(setAtlasMark).toHaveBeenLastCalledWith("example-cedar", "SYN-002", "ORD044-S007", false);
  });

  // A33: a correction without a date is refused before the store; it never becomes an erasure.
  it("A33: refuses a date correction without a date, missing or empty, and never calls the store", async () => {
    const { setVisitReceivedOnAction } = await import("@/app/(workspace)/patients/[pseudonym]/actions");
    const { setVisitReceivedOn } = await import("@/lib/data/studies");
    vi.mocked(setVisitReceivedOn).mockClear();
    for (const fields of [{}, { receivedOn: "" }, { receivedOn: "   " }] as Record<string, string>[]) {
      expect(await setVisitReceivedOnAction({}, form({ visit: "example-study-record-9", ...fields }))).toEqual({ error: "A correction requires a valid reception date: the date is never emptied." });
    }
    expect(setVisitReceivedOn).not.toHaveBeenCalled();
  });
});
