import { describe, expect, it } from "vitest";
import { ATLAS_MAX_ID, atlasFileId, atlasFileName, isAtlasBridgeCode, looksLikeRecordNumber, positionNames, splitConditions } from "@/lib/atlas-file-name";

// Point 6 of the Admin and Behaviour Atlas bridge (docs/integration/admin-atlas-bridge.md): the movie's file name
// YYYYMMDD_<ID>_<assay>_<conditions>_<token>.nd2, offered only when the Atlas's reader would store the same patient.
// Synthetic codes, dates and tokens only.
const base = { receivedOn: "2099-03-01", patientCode: "P-91", assay: "Behaviour", conditions: "Vehicle TL0259", token: "T-7K3QF" };
const refused = (input: Partial<typeof base>, reason: RegExp) => {
  const result = atlasFileName({ ...base, ...input });
  expect(result).toEqual({ ok: false, reason: expect.stringMatching(reason), token: input.token ?? base.token });
  return result;
};

describe("Atlas bridge code", () => {
  it("is letters (1 to 12), a hyphen and 1 to 6 digits, not a D prefix and not record-number-like", () => {
    for (const code of ["P-91", "SYN-001", "Yale-012", "ABCDEFGHIJKL-999999", "q-1"]) expect(isAtlasBridgeCode(code)).toBe(true);
    for (const code of ["D-92", "d-93", "ABCDEFGHIJKLM-9", "SYN-1234567", "SYN001", "SYN-", "-12", "P1_A", "", null, undefined]) expect(isAtlasBridgeCode(code)).toBe(false);
  });

  it("a record number is seven digits, separators between them allowed", () => {
    for (const text of ["1234567", "123-4567", "12 34 56 7", "Vehicle_123_4567", "1+2+3+4+5+6+7"]) expect(looksLikeRecordNumber(text)).toBe(true);
    for (const text of ["123456", "TL0259", "Vehicle_TL0259", "123456A7", null]) expect(looksLikeRecordNumber(text)).toBe(false);
  });
});

describe("the file name's ID", () => {
  it("drops the hyphen for P plus a number and keeps a prefix of two or more letters as stored", () => {
    expect(atlasFileId("P-91")).toEqual({ ok: true, id: "P91" });
    expect(atlasFileId("P-0")).toEqual({ ok: true, id: "P0" });
    expect(atlasFileId("SYN-001")).toEqual({ ok: true, id: "SYN-001" });
    expect(atlasFileId("Yale-012")).toEqual({ ok: true, id: "Yale-012" });
  });

  it("refuses P with leading zeros, any other single letter and what is not a bridge code", () => {
    expect(atlasFileId("P-091")).toEqual({ ok: false, reason: expect.stringMatching(/leading zero/) });
    expect(atlasFileId("P-00")).toEqual({ ok: false, reason: expect.stringMatching(/leading zero/) });
    for (const code of ["Q-12", "p-91", "x-7"]) expect(atlasFileId(code)).toEqual({ ok: false, reason: expect.stringMatching(/single letter other than P/) });
    // 0064: un donante guardado como D-92 tiene etiqueta (Donor-92): legacy-donor-atlas-label.test.tsx.
    for (const code of ["Donor:case-92", "SYN-1234567", "P1_A", "SYN001"]) expect(atlasFileId(code)).toEqual({ ok: false, reason: expect.stringMatching(/not an Atlas bridge code/) });
  });
});

describe("Atlas file name", () => {
  it("is the reception date, the ID, the assay, the conditions and the token, with the position names", () => {
    expect(atlasFileName(base)).toEqual({
      ok: true, name: "20990301_P91_Behaviour_Vehicle_TL0259_T-7K3QF.nd2", positions: ["Vehicle_<n>", "TL0259_<n>"],
    });
    expect(atlasFileName({ ...base, patientCode: "SYN-001", assay: "Phago", conditions: "LPS+fMLP", receivedOn: "2099-12-31" }))
      .toEqual({ ok: true, name: "20991231_SYN-001_Phago_LPS+fMLP_T-7K3QF.nd2", positions: ["LPS+fMLP_<n>"] });
  });

  it("reads conditions separated by spaces, commas or underscores", () => {
    expect(splitConditions(" Vehicle, TL0259_ LPS ")).toEqual(["Vehicle", "TL0259", "LPS"]);
    expect(splitConditions("   ")).toEqual([]);
    expect(atlasFileName({ ...base, conditions: "Vehicle,TL0259" })).toMatchObject({ name: "20990301_P91_Behaviour_Vehicle_TL0259_T-7K3QF.nd2" });
  });

  it("never carries a day: a pending day and a set day give the same name", () => {
    const name = (atlasFileName(base) as { name: string }).name;
    expect(name).not.toMatch(/-D\d|_D\d/);
  });

  it("refuses each case that the Atlas's reader would store differently, and still gives the token", () => {
    refused({ patientCode: "P-091" }, /leading zero/);
    refused({ patientCode: "Q-12" }, /single letter other than P/);
    refused({ patientCode: "Donor:case-92" }, /not an Atlas bridge code/); // 0064: D-92 se envía como Donor-92
    refused({ patientCode: "SYN-1234567" }, /not an Atlas bridge code/);
    refused({ patientCode: "P1_A" }, /not an Atlas bridge code/);
    refused({ assay: "Migration" }, /assay is Behaviour or Phago/);
    refused({ assay: "behaviour" }, /assay is Behaviour or Phago/);
    refused({ conditions: "" }, /at least one condition/);
    refused({ conditions: "Vehicle TL-0259" }, /letters, digits and \+/);
    refused({ conditions: "Vehicle Ä1" }, /letters, digits and \+/);
    refused({ conditions: "123 4567" }, /record number/);
    refused({ conditions: "Vehicle 1234567" }, /record number/);
    refused({ receivedOn: null as unknown as string }, /reception date/);
    refused({ receivedOn: "2099-02-30" }, /reception date/);
    refused({ receivedOn: "2099-3-1" }, /reception date/);
    refused({ receivedOn: "0000-01-01" }, /reception date/);
    refused({ token: "T-AEIOU" }, /token/);
  });

  // Review A19: the limit is checked as production uses it. The longest bridge code (12 letters, a hyphen, 6 digits) is
  // an ID of 19 characters, so the limit of 40 must accept it; the limit itself is 40, and a smaller one refuses.
  it("refuses an ID over 40 characters, and accepts the longest bridge code with the production limit", () => {
    expect(ATLAS_MAX_ID).toBe(40);
    expect(atlasFileId("ABCDEFGHIJKL-999999")).toEqual({ ok: true, id: "ABCDEFGHIJKL-999999" });
    expect(atlasFileName({ ...base, patientCode: "ABCDEFGHIJKL-999999" })).toMatchObject({ ok: true, name: "20990301_ABCDEFGHIJKL-999999_Behaviour_Vehicle_TL0259_T-7K3QF.nd2" });
    expect(atlasFileId("ABCDEFGHIJKL-999999", 18)).toEqual({ ok: false, reason: "The ID ABCDEFGHIJKL-999999 is longer than 18 characters." });
    expect(atlasFileId("ABCDEFGHIJKL-999999", 19)).toMatchObject({ ok: true });
  });

  // Review A9: typographic dashes and full-width digits do not hide a record number.
  it("a record number written with typographic dashes or full-width digits is still a record number", () => {
    for (const text of ["123\u20134567", "123\u20144567", "123\u22124567", "123\u20104567", "123\uFE634567", "123\uFF0D4567", "\uFF11\uFF12\uFF13\uFF14\uFF15\uFF16\uFF17", "12\uFF13-4567", "Centre 123\u00A04567"]) {
      expect(looksLikeRecordNumber(text)).toBe(true);
    }
    expect(looksLikeRecordNumber("Centre 12\u20133456")).toBe(false);
  });

  // Review A10: a message never repeats a value that failed the record-number check.
  it("never repeats a record-number-like value in its reason", () => {
    for (const conditions of ["Vehicle 123-4567", "123\u20134567", "Vehicle 12/34/567 TL0259"]) {
      const result = refused({ conditions }, /record number/);
      expect(result.ok ? "" : result.reason).not.toMatch(/[0-9\uFF10-\uFF19]{3}/);
    }
    const code = atlasFileId("AB-123\u20134567");
    expect(code).toEqual({ ok: false, reason: expect.stringMatching(/not an Atlas bridge code/) });
    expect(code.ok ? "" : code.reason).not.toMatch(/123/);
  });

  it("names each position after its condition", () => {
    expect(positionNames(["Vehicle", "TL0259"])).toEqual(["Vehicle_<n>", "TL0259_<n>"]);
  });
});
