import { describe, expect, it } from "vitest";
import { parseClinicalSheet } from "@/lib/clinical-sheet";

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
  it("keeps only the disease category per patient pseudonym and says which columns it ignored on purpose", () => {
    const result = parseClinicalSheet(tsv);
    expect(result.error).toBeUndefined();
    expect(result.patients).toEqual([
      { patient: "Yale-003", disease_category: "Type A" },
      { patient: "Yale-004", disease_category: "type a" },
      { patient: "Yale-005", disease_category: null },
      { patient: "Yale-006", disease_category: null },
    ]);
    expect(result.ignoredColumns).toEqual(["Collection date", "CD4 count", "Age", "Sex", "History", "Medications", "Notes"]);
    expect(result.conflicts).toEqual([{ patient: "Yale-006", values: ["Type A", "Type B"] }]);
    expect(result.skippedRows).toEqual([{ row: 10, reason: "Patient ID \"Lab control\" is not a pseudonym like Yale-003" }]);
    // Nothing from a dropped column leaves the parser.
    expect(JSON.stringify(result)).not.toMatch(/Synthetic history|Synthdrug|2026-01|812|\b54\b|synthetic note/);
  });

  it("matches headers case-insensitively with aliases and needs a patient column", () => {
    expect(parseClinicalSheet("subject\tDISEASE_CATEGORY\nYale-010-Day 3\tType C").patients).toEqual([{ patient: "Yale-010", disease_category: "Type C" }]);
    expect(parseClinicalSheet("Age\tDisease category\n40\tType A").error).toMatch(/Patient ID/);
    expect(parseClinicalSheet("   ").error).toMatch(/empty/i);
  });
});
