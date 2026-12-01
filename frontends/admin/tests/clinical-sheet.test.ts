import { describe, expect, it } from "vitest";
import { parseClinicalSheet, planClinicalImport } from "@/lib/clinical-sheet";

// Synthetic sheet shaped like the clinicians' Excel: patient rows and sample rows mixed, private columns included.
const tsv = [
  "Patient ID\tCollection date\tCD4 count\tDisease Category\tAge\tSex\tHistory\tMedications\tNotes",
  "Yale-003\t\t\tType A\t54\tF\t\"Synthetic history line one\nline two, with\ttab\"\tSynthdrug 5 mg\t",
  "Yale-003-D5\t2026-01-05\t812\t\t\t\t\t\tsynthetic note",
  "YALE 004 D0\t2026-01-07\t640\t\t\t\t\t\t",
  "Yale-004\t\t\ttype a \t61\tM\t\t\t",
  "Yale-005\t\t\t\t47\tF\t\t\t",
  "Yale-006\t\t\tType A\t39\tM\t\t\t",
  "Yale-006-D2\t\t\tType B\t\t\t\t\t",
  "\t\t\t\t\t\t\t\t",
  "Lab control\t\t\t\t\t\t\t\t",
].join("\r\n");

describe("clinical sheet paste", () => {
  it("keeps only the approved fields per patient pseudonym and says which columns it ignored on purpose", () => {
    const result = parseClinicalSheet(tsv);
    expect(result.error).toBeUndefined();
    const blank = { diagnosis: null, hospitalized: null, care_level: null, died_in_hospital: null, days_to_discharge: null };
    expect(result.patients).toEqual([
      { patient: "Yale-003", disease_category: "Type A", age: 54, sex: "female", ...blank, draws: [{ day: 5, collection_time: null }] },
      { patient: "Yale-004", disease_category: "type a", age: 61, sex: "male", ...blank, draws: [{ day: 0, collection_time: null }] },
      { patient: "Yale-005", disease_category: null, age: 47, sex: "female", ...blank, draws: [] },
      { patient: "Yale-006", disease_category: null, age: 39, sex: "male", ...blank, draws: [{ day: 2, collection_time: null }] },
    ]);
    expect(result.ignoredColumns).toEqual(["CD4 count", "History", "Medications", "Notes"]);
    expect(result.dateColumns).toEqual(["Collection date"]);
    expect(result.conflicts).toEqual([{ patient: "Yale-006", field: "disease_category", values: ["Type A", "Type B"], message: "2 different values in the workbook" }]);
    // A Patient ID cell that is not a pseudonym is not quoted back (it could be a name or an MRN).
    expect(result.skippedRows).toEqual([{ row: 10, reason: "The Patient ID is not a pseudonym like Yale-003" }]);
    // Nothing from a dropped column, and no date, leaves the parser.
    expect(JSON.stringify(result)).not.toMatch(/Synthetic history|Synthdrug|2026-01|812|synthetic note|Lab control/);
  });

  it("matches headers case-insensitively with aliases and needs a patient column", () => {
    expect(parseClinicalSheet("subject\tDISEASE_CATEGORY\nYale-010-Day 3\tType C").patients).toMatchObject([{ patient: "Yale-010", disease_category: "Type C", draws: [{ day: 3 }] }]);
    expect(parseClinicalSheet("Age\tDisease category\n40\tType A").error).toMatch(/Patient ID/);
    expect(parseClinicalSheet("   ").error).toMatch(/empty/i);
  });

  it("names a stored patient in the conflicts with its stored spelling (SYN-002, never Syn-002)", () => {
    const sheet = parseClinicalSheet("Patient ID\tDisease category\nsyn-002\tType A\nSYN-002\tType B");
    const empty = { disease_category: null, diagnosis: null, age: null, sex: null, hospitalized: null, care_level: null, died_in_hospital: null, days_to_discharge: null };
    const plan = planClinicalImport(sheet, [{ code: "SYN-002", complete: false, visits: [], ...empty }]);
    expect(plan.conflicts.map(item => item.patient)).toEqual(["SYN-002"]);
  });
});
