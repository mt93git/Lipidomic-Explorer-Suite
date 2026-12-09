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
      // ASTR45 (0071): an ID keeps its first spelling as written (YALE 004); the preview matches it to the stored code.
      { patient: "YALE 004", disease_category: "type a", age: 61, sex: "male", ...blank, draws: [{ day: 0, collection_time: null }] },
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
    const plan = planClinicalImport(sheet, [{ id: "p-syn-002", code: "SYN-002", complete: false, visits: [], ...empty }]);
    expect(plan.conflicts.map(item => item.patient)).toEqual(["SYN-002"]);
  });
});

// Headers as the hospital's real workbook writes them (long names, notes in parentheses, a note cut off by the column
// width), one row per draw, synthetic values only. The approved fields must all be read from them.
describe("clinical sheet with the hospital workbook's own headers", () => {
  const headers = ["Patient ID", "MRN", "Date of Collection", "Time of Blood Collection", "Date of ED presentation",
    "Date of Discharge", "Disease Category (PI to adjudicate)", "Age", "Sex", "Race", "Hospitalized (Y/N)",
    "If admitted (from ED) floor or higher level of care (0= not admitted, 1 = floor, 2= above floor",
    "Did patient die in hospital (1= yes, 0=no)", "Diagnosis (PI to adjudicate)", "If infected source (PI to adjudicate)"];
  // D0 drawn the calendar day after ED arrival (late-evening arrival): the ID's day wins over the counted days.
  const rows = [
    ["Yale-907-D0", "MRN-SYN-1", "2031-03-02", "08:15", "2031-03-01", "2031-03-09", "Type A", 61, "F", "Synthetic", "Y", "2", "0", "Synthetic diagnosis", "Synthetic source"],
    ["Yale-907-D2", "MRN-SYN-1", "2031-03-04", "09:40", "2031-03-01", "2031-03-09", "Type A", 61, "F", "Synthetic", "Y", "2", "0", "Synthetic diagnosis", "Synthetic source"],
  ];
  it("reads every approved field, maps the care level code and lets the ID's day win over the counted days", () => {
    const result = parseClinicalSheet([headers, ...rows]);
    expect(result.error).toBeUndefined();
    expect(result.conflicts).toEqual([]);
    expect(result.patients).toEqual([{
      patient: "Yale-907", disease_category: "Type A", diagnosis: "Synthetic diagnosis", age: 61, sex: "female", hospitalized: true,
      care_level: "Above floor", died_in_hospital: false, days_to_discharge: 8,
      draws: [{ day: 0, collection_time: "08:15" }, { day: 2, collection_time: "09:40" }],
    }]);
    expect(result.ignoredColumns).toEqual(expect.arrayContaining(["MRN", "Race", "If infected source (PI to adjudicate)"]));
    expect(JSON.stringify(result.patients)).not.toMatch(/MRN-SYN|2031-|Synthetic source/);
  });
});

describe("a draw whose day the workbook cannot give yet", () => {
  it("is left out without a conflict (no Draw day, no -D in the ID, no ED arrival date to count from)", () => {
    const result = parseClinicalSheet([["Patient ID", "Date of Collection", "Age"], ["Yale908", "2031-05-02", 50]]);
    expect(result.conflicts).toEqual([]);
    expect(result.patients).toEqual([expect.objectContaining({ patient: "Yale908", age: 50, draws: [] })]);
  });
});

// The hospital workbook writes its first cohort as bare numbers (1, 2, 3...) and a later one without padding or hyphen
// (Yale30); the Admin stores P-19 and Yale-030, and the Behaviour Atlas matches both. Synthetic values only.
describe("patient IDs as the hospital workbook writes them", () => {
  const empty = { disease_category: null, diagnosis: null, age: null, sex: null, hospitalized: null, care_level: null, died_in_hospital: null, days_to_discharge: null };
  const stored = (code: string, visits: { id: string; day: number | null; collection_time: string | null }[] = []) => ({ id: `id-${code}`, code, complete: false, visits, ...empty });

  it("reads a Patient ID that is only a number of one to four digits as the patient P-<number>", () => {
    const sheet = parseClinicalSheet([["Patient ID", "Disease Category", "Age"], [19, "Type A", 54], ["007", "Type B", 61], ["19", null, null]]);
    expect(sheet.skippedRows).toEqual([]);
    expect(sheet.patients).toEqual([
      expect.objectContaining({ patient: "P-19", disease_category: "Type A", age: 54 }),
      expect.objectContaining({ patient: "P-7", disease_category: "Type B", age: 61 }),
    ]);
  });

  it("never reads a longer number as a patient (it could be a record number) and does not quote it", () => {
    const sheet = parseClinicalSheet([["Patient ID", "Age"], [1234567, 40], ["12345", 41], ["19-2", 42]]);
    expect(sheet.patients).toEqual([]);
    expect(sheet.skippedRows).toEqual([2, 3, 4].map(row => ({ row, reason: "The Patient ID is not a pseudonym like Yale-003" })));
    expect(JSON.stringify(sheet)).not.toMatch(/1234567|12345/);
  });

  it("merges the rows of one patient written with and without padding, under its first spelling", () => {
    const sheet = parseClinicalSheet("Patient ID\tDisease category\nYale30\tType A\nYale-030-D2\t");
    expect(sheet.conflicts).toEqual([]);
    expect(sheet.patients).toEqual([expect.objectContaining({ patient: "Yale30", disease_category: "Type A", draws: [{ day: 2, collection_time: null }] })]);
  });

  it("matches a workbook ID to the stored patient ignoring case, separator and leading zeros, with the stored spelling", () => {
    const sheet = parseClinicalSheet("Patient ID\tDisease category\n19\tType A\nYale30\tType B\nyale 004\tType C");
    const plan = planClinicalImport(sheet, [stored("P-19"), stored("Yale-030"), stored("Yale-4")]);
    expect(plan.unknownPatients).toEqual([]);
    expect(plan.rows.map(row => [row.patient, row.disease_category])).toEqual([["P-19", "Type A"], ["Yale-030", "Type B"], ["Yale-4", "Type C"]]);
    expect(plan.patientsUpdated).toBe(3);
  });

  it("prefers the exact code and never guesses between two stored patients that differ only in leading zeros", () => {
    const both = [stored("Yale-30"), stored("Yale-030")];
    const exact = planClinicalImport(parseClinicalSheet("Patient ID\tDisease category\nYale-30\tType A"), both);
    expect(exact.rows.map(row => row.patient)).toEqual(["Yale-30"]);
    const unclear = planClinicalImport(parseClinicalSheet("Patient ID\tDisease category\nYale-0030\tType A"), both);
    expect(unclear.rows).toEqual([]);
    expect(unclear.unknownPatients).toEqual(["Yale-0030"]);
  });

  it("gives a pending visit of the stored patient its day from a draw written with another spelling", () => {
    const sheet = parseClinicalSheet([["Patient ID", "Date of ED presentation", "Date of Collection"], ["Yale30", "2031-03-01", "2031-03-03"]],
      { pending: [{ visitId: "v-1", patient: "Yale-030", receivedOn: "2031-03-04", takenDays: [] }] });
    expect(sheet.visitDays).toEqual([{ visitId: "v-1", patient: "Yale-030", day: 2 }]);
    const plan = planClinicalImport(sheet, [stored("Yale-030", [{ id: "v-1", day: null, collection_time: null }])]);
    expect(plan.rows).toEqual([expect.objectContaining({ patient: "Yale-030", visit_days: [{ visit_id: "v-1", day: 2 }] })]);
    expect(plan.visitsDated).toBe(1);
  });
});
