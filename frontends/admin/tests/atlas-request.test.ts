import { describe, expect, it } from "vitest";
import { clearDemoAtlasRequest, newAtlasToken, receptionProblem, requestDemoAtlas, requestedForLabel, type RequestInput } from "@/lib/atlas-request";
import { labToday } from "@/lib/lab-time";
import { DataError } from "@/lib/samples";
import { seedDemoStudies, type Visit } from "@/lib/study";
import { receiveTubeInDemo, tubeMessage } from "@/lib/study-intake";

// The visit's requests of 0051 (who asked, for what, the reception date, the Atlas token) as the demo plays them, with
// the database's refusals. Synthetic codes, people and dates only.
const CEDAR = "example-cedar";
const ids = () => { let n = 0; return () => `synthetic-id-${++n}`; };
const tokens = (...list: string[]) => () => list.shift() ?? "T-ZZZZZ";
const visit = (extra: Partial<Visit> = {}): Visit => ({ id: "v-1", patientId: "p-1", day: 7, label: null, receivedOn: "2099-03-01", requestedFor: [], ...extra });

describe("requests checked before reaching the store", () => {
  it("needs a recipient for a partner centre, refuses a record number in it, and only known destinations", () => {
    const input = (extra: Partial<RequestInput>): RequestInput => ({ requestedBy: null, requestedFor: [], partnerRecipient: null, receivedOn: "2099-03-01", ...extra });
    expect(receptionProblem(input({}))).toBeNull();
    expect(receptionProblem(input({ requestedFor: ["behaviour_atlas", "partner_centre"], partnerRecipient: "Synthetic centre" }))).toBeNull();
    expect(receptionProblem(input({ requestedFor: ["partner_centre"], partnerRecipient: "  " }))).toBe("A partner recipient is required for a partner centre request");
    expect(receptionProblem(input({ requestedFor: ["partner_centre"], partnerRecipient: "Centre 123-4567" }))).toBe("The partner recipient must not contain a medical record number");
    expect(receptionProblem(input({ requestedFor: ["elsewhere"] }))).toBe("Choose what the tube is for from the list.");
    expect(receptionProblem(input({ receivedOn: "2099-02-30" }))).toBe("Enter the reception date as a calendar date.");
    expect(receptionProblem(input({ requestedBy: "not an id!" }))).toBe("Choose who asked for the tube from the list.");
  });

  // Review A9: a recipient that looks like a record number once its typographic dashes or full-width digits are read
  // is refused, and a stored one is never shown.
  it("refuses a recipient whose record number hides behind typographic dashes or full-width digits, and never shows one", () => {
    const input = (partnerRecipient: string): RequestInput => ({ requestedBy: null, requestedFor: ["partner_centre"], partnerRecipient, receivedOn: "2099-03-01" });
    for (const recipient of ["Centre 123\u20134567", "Centre \uFF11\uFF12\uFF13\uFF14\uFF15\uFF16\uFF17"]) {
      expect(receptionProblem(input(recipient))).toBe("The partner recipient must not contain a medical record number");
      expect(() => receiveTubeInDemo(seedDemoStudies(), CEDAR, { patient: "SYN-001", day: 30, orderCode: null, requestedFor: ["partner_centre"], partnerRecipient: recipient }, ids()))
        .toThrow("The partner recipient must not contain a medical record number");
    }
    expect(requestedForLabel(["partner_centre"], "Centre 123\u20134567")).toBe("Partner centre (recipient hidden: it looks like a record number)");
  });

  it("names what a visit is requested for", () => {
    expect(requestedForLabel(["behaviour_atlas"], null)).toBe("Behaviour Atlas");
    expect(requestedForLabel(["behaviour_atlas", "partner_centre"], "Synthetic centre")).toBe("Behaviour Atlas · Partner centre (Synthetic centre)");
    expect(requestedForLabel([], null)).toBe("Nothing requested");
  });
});

describe("the demo's Atlas request", () => {
  it("issues a token once, for a bridge code with a reception date, even with the day pending", () => {
    const issued = requestDemoAtlas(visit({ day: null }), "P-91", { token: tokens("T-7K3QF"), id: ids(), now: "2099-03-01T10:00:00Z" });
    expect(issued).toMatchObject({ day: null, tubeToken: "T-7K3QF", tubeIssue: "synthetic-id-1", requestedFor: ["behaviour_atlas"], atlasRequestedAt: "2099-03-01T10:00:00Z" });
    expect(requestDemoAtlas(issued, "P-91", { token: tokens("T-BBBBB"), id: ids() })).toEqual(issued);
  });

  it("refuses with the database's words and issues nothing", () => {
    const refuse = (extra: Partial<Visit>, code: string, message: RegExp) =>
      expect(() => requestDemoAtlas(visit(extra), code, { token: tokens("T-7K3QF"), id: ids() })).toThrow(message);
    refuse({}, "Donor:case-92", /not an Atlas bridge code/); // 0064: D-92 se envía como Donor-92
    refuse({}, "SYN-1234567", /not an Atlas bridge code/);
    refuse({ receivedOn: null }, "SYN-001", /Enter a valid reception date before requesting the Atlas/);
    refuse({ day: -1 }, "SYN-001", /between 0 and 999/);
    expect(() => requestDemoAtlas(visit({ receivedOn: null }), "SYN-001", { token: tokens(), id: ids() })).toThrow(DataError);
  });

  it("removing the request keeps the token and records when; asking again needs no new token", () => {
    const issued = requestDemoAtlas(visit(), "SYN-001", { token: tokens("T-7K3QF"), id: ids() });
    const cleared = clearDemoAtlasRequest(issued, "2099-03-02T09:00:00Z");
    expect(cleared).toMatchObject({ tubeToken: "T-7K3QF", requestedFor: [], requestClearedAt: "2099-03-02T09:00:00Z" });
    expect(requestDemoAtlas(cleared, "SYN-001", { token: tokens("T-BBBBB"), id: ids() })).toMatchObject({ tubeToken: "T-7K3QF", requestedFor: ["behaviour_atlas"] });
  });

  // Review A17: the demo never issues a token another visit already has, as the database's UNIQUE retries.
  it("draws again when the token is already another visit's", () => {
    const issued = requestDemoAtlas(visit(), "SYN-001", { token: tokens("T-7K3QF", "T-7K3QF", "T-CCCCC"), id: ids(), taken: new Set(["T-7K3QF"]) });
    expect(issued.tubeToken).toBe("T-CCCCC");
    // Through a reception: the seed already holds T-7K3QF (SYN-001, day 0).
    const { result } = receiveTubeInDemo(seedDemoStudies(), CEDAR, { patient: "SYN-003", day: 30, orderCode: null, requestedFor: ["behaviour_atlas"], receivedOn: "2099-04-01" }, ids(),
      { token: tokens("T-7K3QF", "T-B2C4D", "T-DDDDD") });
    expect(result.token).toBe("T-DDDDD");
  });

  it("draws tokens from the 28 characters without vowels, 0, 1, O or I", () => {
    for (let i = 0; i < 50; i++) expect(newAtlasToken()).toMatch(/^T-[BCDFGHJKLMNPQRSTVWXZ23456789]{5}$/);
  });
});

describe("Receive a tube in the demo (0051)", () => {
  it("defaults the reception date to today in New York for a new visit and never changes it on a second reception", () => {
    // T-9XQ4M: the seed already gives T-7K3QF to SYN-001's day 0, and the demo never issues a token twice (review A17).
    const first = receiveTubeInDemo(seedDemoStudies(), CEDAR, { patient: "SYN-005", day: 3, orderCode: null }, ids(), { today: "2099-03-01", token: tokens("T-9XQ4M") });
    expect(first.result).toMatchObject({ patient: "SYN-005", visitCreated: true, receivedOn: "2099-03-01", token: null });
    const again = receiveTubeInDemo(first.state, CEDAR, { patient: "syn-005", day: 3, orderCode: null, receivedOn: "2099-03-04", requestedFor: ["behaviour_atlas"] },
      ids(), { today: "2099-03-05", token: tokens("T-9XQ4M") });
    expect(again.result).toMatchObject({ patient: "SYN-005", visitCreated: false, receivedOn: "2099-03-01", token: "T-9XQ4M", requestedFor: ["behaviour_atlas"] });
    expect(tubeMessage(again.result)).toBe("SYN-005 · day 3 (visit already there)");
    expect(labToday(new Date("2099-03-02T03:00:00Z"))).toBe("2099-03-01");
  });

  it("merges a second reception: the union of what it is for, the first requester, the new recipient", () => {
    const first = receiveTubeInDemo(seedDemoStudies(), CEDAR,
      { patient: "SYN-005", day: 3, orderCode: null, requestedBy: "example-staff", requestedFor: ["partner_centre"], partnerRecipient: "Synthetic centre A" }, ids(), { today: "2099-03-01" });
    const again = receiveTubeInDemo(first.state, CEDAR,
      { patient: "SYN-005", day: 3, orderCode: null, requestedBy: "example-owner", requestedFor: ["behaviour_atlas"], partnerRecipient: "Synthetic centre B" }, ids(), { today: "2099-03-01", token: tokens("T-9XQ4M") });
    expect(again.state.visits.find(item => item.tubeToken === "T-9XQ4M")).toMatchObject({
      requestedBy: "example-staff", requestedFor: ["behaviour_atlas", "partner_centre"], partnerRecipient: "Synthetic centre B",
    });
  });

  it("a pending day on the same reception date is the same draw and token; on another date, a new visit", () => {
    let state = seedDemoStudies();
    const receive = (on: string) => {
      const next = receiveTubeInDemo(state, CEDAR, { patient: "SYN-005", day: null, orderCode: null, receivedOn: on, requestedFor: ["behaviour_atlas"] }, ids(), { token: tokens(`T-${on.slice(-1)}BBBB`) });
      state = next.state;
      return next.result;
    };
    const first = receive("2099-03-02");
    expect(first).toMatchObject({ day: null, visitCreated: true, token: "T-2BBBB", receivedOn: "2099-03-02" });
    expect(receive("2099-03-02")).toMatchObject({ visitCreated: false, token: "T-2BBBB", visitId: first.visitId });
    expect(receive("2099-03-03")).toMatchObject({ visitCreated: true, token: "T-3BBBB" });
    expect(tubeMessage(first)).toBe("SYN-005 · day pending");
  });

  it("refuses an Atlas request for a code that is not a bridge code, recording nothing", () => {
    // A code stored the old way without its hyphen, SYN092: not a bridge code. (0064: a donor stored D-92 is sent as
    // Donor-92 and gets its token; a donor stored D-92 beside a Donor-92 is refused for the collision.)
    const base = seedDemoStudies();
    const seed = { ...base, patients: [...base.patients, { id: "old-syn092", clientId: CEDAR, code: "SYN092", status: "pending_clinical" as const, diseaseCategory: null }] };
    expect(() => receiveTubeInDemo(seed, CEDAR, { patient: "SYN092", day: 1, orderCode: null, requestedFor: ["behaviour_atlas"] }, ids(), { today: "2099-03-01" }))
      .toThrow(/not an Atlas bridge code/);
    expect(receiveTubeInDemo(seed, CEDAR, { patient: "SYN092", day: 1, orderCode: null }, ids(), { today: "2099-03-01" }).result).toMatchObject({ patient: "SYN092", token: null, visitCreated: true });
    const legacy = { ...base, patients: [...base.patients, { id: "old-d92", clientId: CEDAR, code: "D-92", status: "pending_clinical" as const, diseaseCategory: null }] };
    expect(receiveTubeInDemo(legacy, CEDAR, { patient: "D-92", day: null, orderCode: null, requestedFor: ["behaviour_atlas"] }, ids(), { today: "2099-03-01", token: () => "T-QQQQQ" }).result)
      .toMatchObject({ patient: "D-92", storedCode: "D-92", token: "T-QQQQQ" });
  });
});
