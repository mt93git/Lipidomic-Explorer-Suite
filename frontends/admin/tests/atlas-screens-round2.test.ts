// @vitest-environment node
// Round 2 of the review of the Atlas bridge screens (docs/integration/admin-atlas-bridge-review-screens.md, the rows whose
// decision is FIX): the pure functions. Synthetic codes, tokens and dates only.
import { describe, expect, it } from "vitest";
import { snapshotFromSync, snapshotOf } from "@/lib/data/clinical-import";
import { atlasFileName, looksLikeRecordNumber } from "@/lib/atlas-file-name";
import { receptionProblem, refusalMessage, requestedForLabel, SAVE_NOT_CONFIRMED } from "@/lib/atlas-request";
import { atlasRegistryNotice, atlasTubeStatus, type AtlasStatusFile } from "@/lib/atlas-status";
import { orderAtlasLines, type StudyOverview } from "@/lib/study-view";

describe("the record-number check (A9, A10)", () => {
  // Seven digits with any separator that is not a letter between them, as the Atlas counts them.
  const hidden = ["12·34·56·7", "1•234•567", "12/34/567", "1_2_3_4_5_6_7", "12 34​567", "123・4567", "１２３·４５６７", "١٢٣٤٥٦٧"];
  it("counts the digits ignoring any separator that is not a letter, Unicode decimal digits included", () => {
    for (const text of hidden) expect(looksLikeRecordNumber(text), JSON.stringify(text)).toBe(true);
    for (const text of ["123456", "12·34·56", "123456A7", "TL0259", "Vehicle_TL0259"]) expect(looksLikeRecordNumber(text), text).toBe(false);
  });

  it("a recipient with a middle dot between its digits is refused and never shown", () => {
    const recipient = "Synthetic centre 12·34·56·7";
    expect(receptionProblem({ requestedBy: null, requestedFor: ["partner_centre"], partnerRecipient: recipient, receivedOn: null })).toBe("The partner recipient must not contain a medical record number");
    expect(requestedForLabel(["partner_centre"], recipient)).not.toContain("12·34");
  });

  it("a condition with a middle dot between seven digits is refused without repeating it", () => {
    const named = atlasFileName({ receivedOn: "2099-03-01", patientCode: "P-91", assay: "Behaviour", conditions: "Vehicle 12·34·56·7", token: "T-7K3QF" });
    expect(named.ok).toBe(false);
    if (named.ok) return;
    expect(named.reason).toBe("The assay and conditions look like a record number (seven digits or more).");
    expect(named.reason).not.toContain("·");
    // One condition alone, with another separator the old character class did not know.
    const alone = atlasFileName({ receivedOn: "2099-03-01", patientCode: "P-91", assay: "Behaviour", conditions: "1•2•3•4•5•6•7", token: "T-7K3QF" });
    expect(alone).toMatchObject({ ok: false, reason: "The assay and conditions look like a record number (seven digits or more)." });
  });
});

describe("the Atlas status times at full precision (A5)", () => {
  const file = (writtenAt: string, registryReadAt: string): AtlasStatusFile => ({ readable: true, writtenAt, registryReadAt, rows: {} });
  const now = new Date("2099-03-01T12:00:00.000Z");
  it("a mark less than a millisecond in the future is in the future", () => {
    expect(atlasRegistryNotice(file("2099-03-01T11:59:00Z", "2099-03-01T12:00:00.000900Z"), now)).toBe("The Atlas has not read the registry since an unknown time");
    expect(atlasTubeStatus(file("2099-03-01T12:00:00.000900Z", "2099-03-01T11:59:00Z"), "T-7K3QF", now)).toBe("Atlas status unavailable");
    expect(atlasRegistryNotice(file("2099-03-01T11:59:00Z", "2099-03-01T12:00:00.000000Z"), now)).toBeNull();
  });
  it("a mark less than a millisecond past the 2 hours is older than 2 hours", () => {
    expect(atlasTubeStatus(file("2099-03-01T09:59:59.999999Z", "2099-03-01T11:59:00Z"), "T-7K3QF", now)).toBe("Atlas status unavailable");
    expect(atlasTubeStatus(file("2099-03-01T10:00:00.000000Z", "2099-03-01T11:59:00Z"), "T-7K3QF", now)).toBe("Not seen by the Atlas yet");
  });
});

describe("a lost answer (A28)", () => {
  it("never says that nothing was saved when the database's answer did not arrive", () => {
    for (const error of [{ message: "TypeError: fetch failed" }, { code: "", message: "TypeError: fetch failed" }, { message: "<html>Bad gateway</html>" }]) {
      expect(refusalMessage(error)).toBe(SAVE_NOT_CONFIRMED);
    }
    expect(SAVE_NOT_CONFIRMED).toBe("The save could not be confirmed. Look at the patient's page before trying again.");
    // A refusal of the database itself still says nothing was saved.
    expect(refusalMessage({ code: "22P02", message: "invalid input syntax for type uuid" })).toBe("The database refused the change. Nothing was saved.");
    expect(refusalMessage({ code: "PGRST202", message: "Could not find the function admin.receive_tube in the schema cache" })).toBe("The database refused the change. Nothing was saved.");
  });
});

describe("Copy Atlas codes (A35)", () => {
  const overview = (code: string, day: number): StudyOverview => ({
    study: { id: "s-1", clientId: "c-1", code: "STD009", title: "Synthetic" },
    patients: [{ id: "p-1", clientId: "c-1", code, status: "complete", diseaseCategory: null }],
    visits: [{ id: "v-1", patientId: "p-1", day, label: null, orderCode: "ORD090" }],
    samples: [{ code: "ORD090-S001", orderCode: "ORD090", matrix: "live PMN", visitId: "v-1", patientTerm: code, timePointTerm: `D${day}`, atlas: true }],
  });
  it("never copies a code that is not a bridge code as an Atlas code", () => {
    expect(orderAtlasLines(overview("P1_A", 0), "ORD090")).toEqual([]);
    expect(orderAtlasLines(overview("SYN-002", -1), "ORD090")).toEqual([]);
    expect(orderAtlasLines(overview("SYN-002", 7), "ORD090")).toEqual([{ code: "SYN-002-D7", sample: "ORD090-S001", matrix: "live PMN" }]);
  });
});

describe("the clinical importer places a workbook row by the visit's reception date (R25)", () => {
  const patient = { id: "p-1", code: "SYN-002", status: "pending_clinical", disease_category: null, diagnosis: null, age: null, sex: null, hospitalized: null,
    care_level: null, died_in_hospital: null, days_to_discharge: null };
  const visit = { id: "v-1", patient_id: "p-1", day: null, collection_time: null, order_id: "o-1" };
  it("uses the visit's received_on when it exists, the order's received date otherwise", () => {
    expect(snapshotOf([patient], [{ ...visit, receivedOn: "2099-03-20", received_on: "2099-03-02" }]).pending).toEqual([
      { visitId: "v-1", patient: "SYN-002", receivedOn: "2099-03-02", takenDays: [] }]);
    expect(snapshotOf([patient], [{ ...visit, receivedOn: "2099-03-20", received_on: null }]).pending[0].receivedOn).toBe("2099-03-20");
    const sync = (received_on?: string | null) => snapshotFromSync({ client: { id: "c-1", name: "Synthetic" }, patients: [patient],
      visits: [{ ...visit, received_at: "2099-03-20T15:00:00Z", ...(received_on === undefined ? {} : { received_on }) }] }).pending[0].receivedOn;
    expect(sync("2099-03-02")).toBe("2099-03-02");
    expect(sync(null)).toBe("2099-03-20");
    expect(sync()).toBe("2099-03-20");
  });
});

describe("the tube label of Receive a tube never repeats a record number (one check for every text field)", () => {
  it("refuses a record-number-like label without showing it, and never quotes one after a label", async () => {
    const { readSampleLabel } = await import("@/lib/sample-label");
    for (const text of ["SYN-1234567", "SYN-123·4567", "1234567"]) {
      const reading = readSampleLabel(text);
      expect(reading.label).toBeNull();
      expect(reading.nearMisses).toEqual([{ message: "The label looks like a medical record number, so it is not shown. Use the patient's pseudonym." }]);
    }
    const after = readSampleLabel("SYN-002 12·34·56·7");
    expect(JSON.stringify(after.nearMisses.map(miss => miss.message))).not.toMatch(/12.34/);
    expect(readSampleLabel("SYN-002 extra").nearMisses[0].message).toBe("Unrecognised text after the label: \"extra\".");
  });
});
