import { describe, expect, it } from "vitest";
import { applyFixes, checkSamples, columnMatches, fullNameStem, matchColumns, readPaste, rowsFromPaste, summarizeChecks } from "@/lib/sample-checks";
import { emptyDraft, type SampleDraft } from "@/lib/samples";

const row = (values: Partial<SampleDraft>): SampleDraft => ({ ...emptyDraft(), patient_term: "NA", replicate_term: "1", group2_term: "WT", time_point_term: "NA", ...values });
// The prototype's example: three controls at 0h, apoptotic cells at 2h and 6h. Invented data.
const example = (): SampleDraft[] => [
  row({ client_sample_id: "MF-ctl-1", full_name: "Ctrl_0h_R1", group1_term: "Control", time_point_term: "0h" }),
  row({ client_sample_id: "MF-ctl-2", full_name: "Ctrl_0h_R2", group1_term: "Control", time_point_term: "0h", replicate_term: "2" }),
  row({ client_sample_id: "MF-ctl-3", full_name: "Ctrl_0h_R2", group1_term: "Control", time_point_term: "0h", replicate_term: "3" }),
  row({ client_sample_id: "MF-AC-1", full_name: "AC_2h_R1", group1_term: "Apoptotic cells", time_point_term: "2h" }),
  row({ client_sample_id: "MF-AC-2", full_name: "AC_2h_R2", group1_term: "Apoptotic cells", time_point_term: "", replicate_term: "2" }),
  row({ client_sample_id: "MF-AC-3", full_name: "AC_2h_R3", group1_term: "Apoptotic cel", group2_term: "KO", time_point_term: "2h", replicate_term: "3" }),
  row({ client_sample_id: "MF-AC-4", full_name: "AC_6h_R1", group1_term: "Apoptotic cells", time_point_term: "6h" }),
];

describe("automatic column matching", () => {
  it("matches the client's headers to the Metadata columns and says which ones were renamed", () => {
    const headers = ["Client ID", "FullName", "Group 1", "Group2Term", "Replicate", "Patient", "Time", "Matrix", "Notes"];
    const mapping = matchColumns(headers);
    expect(mapping).toEqual(["client_sample_id", "full_name", "group1_term", "group2_term", "replicate_term", "patient_term", "time_point_term", "matrix", null]);
    expect(columnMatches(headers, mapping)).toEqual([
      { from: "Client ID", to: "client_sample_id" }, { from: "Group 1", to: "group1_term" }, { from: "Replicate", to: "replicate_term" },
      { from: "Patient", to: "patient_term" }, { from: "Time", to: "time_point_term" },
    ]);
  });
  it("gives a column to the first header that claims it and leaves a repeat unused", () => {
    expect(matchColumns(["Time", "TimePointTerm"])).toEqual(["time_point_term", null]);
  });
  it("recognises a header row even when its first cell is not a known column", () => {
    const paste = readPaste("Box\tFullName\tGroup 1\nA1\tCtrl_1\tControl");
    expect(paste.headers).toEqual(["Box", "FullName", "Group 1"]);
    expect(paste.cells).toEqual([["A1", "Ctrl_1", "Control"]]);
  });
  it("reads a paste without a header in the grid's order and re-reads it with an overridden mapping", () => {
    const paste = readPaste("Ctrl_1\tControl\tWT");
    expect(paste.headers).toBeNull();
    expect(rowsFromPaste(paste.cells, paste.mapping)[0]).toMatchObject({ full_name: "Ctrl_1", group1_term: "Control", group2_term: "WT" });
    const swapped = rowsFromPaste(paste.cells, ["full_name", "group2_term", "group1_term"]);
    expect(swapped[0]).toMatchObject({ group1_term: "WT", group2_term: "Control" });
  });
});

describe("errors", () => {
  it("flags a FullName used twice on the later row, and one already registered in the order", () => {
    const issues = checkSamples(example(), { existingNames: ["AC_6h_R1"] }).filter(issue => issue.field === "full_name");
    expect(issues).toEqual([
      { severity: "error", row: 2, field: "full_name", message: "FullName Ctrl_0h_R2 is already used. Nexo matches samples by FullName." },
      { severity: "error", row: 6, field: "full_name", message: "FullName AC_6h_R1 is already registered in this order. Nexo matches samples by FullName." },
    ]);
  });
  it("flags an empty TimePointTerm in a time-course design and accepts NA", () => {
    const drafts = example();
    expect(checkSamples(drafts).filter(issue => issue.field === "time_point_term")).toEqual([
      { severity: "error", row: 4, field: "time_point_term", message: "TimePointTerm is empty in a time-course design. Write NA only if there is none." },
    ]);
    drafts[4].time_point_term = "NA";
    expect(checkSamples(drafts).filter(issue => issue.field === "time_point_term")).toEqual([]);
  });
  it("does not call a design time-course when every TimePointTerm is NA", () => {
    const drafts = [row({ full_name: "A_1", group1_term: "A", time_point_term: "NA" }), row({ full_name: "A_2", group1_term: "A", time_point_term: "NA" }), row({ full_name: "B_1", group1_term: "B", time_point_term: "na" }), row({ full_name: "B_2", group1_term: "B", time_point_term: "NA" })];
    expect(checkSamples(drafts)).toEqual([]);
  });
  it("flags a required Metadata column that no row fills, once for the whole list", () => {
    const drafts = example().map(draft => ({ ...draft, patient_term: "" }));
    expect(checkSamples(drafts).filter(issue => issue.field === "patient_term")).toEqual([
      { severity: "error", row: null, field: "patient_term", message: "PatientTerm column is missing. Nexo needs the six Metadata columns: map a pasted column to it, or write NA where it does not apply." },
    ]);
  });
  it("checks client IDs against the manifest only when there is one", () => {
    const drafts = example();
    expect(checkSamples(drafts).some(issue => issue.field === "client_sample_id")).toBe(false);
    const issues = checkSamples(drafts, { manifest: ["mf-ctl-1", "MF-ctl-2", "MF-ctl-3", "MF-AC-1", "MF-AC-2", "MF-AC-3", "MF-AC-04"] }).filter(issue => issue.field === "client_sample_id");
    expect(issues).toEqual([{ severity: "error", row: 6, field: "client_sample_id", message: "Client ID MF-AC-4 is not in the client's manifest." }]);
  });
  it("keeps the volume check", () => {
    const drafts = example();
    drafts[0].volume_ul = "50 µL";
    expect(checkSamples(drafts).filter(issue => issue.field === "volume_ul")).toHaveLength(1);
  });
});

describe("warnings and their fixes", () => {
  it("finds a near-duplicate label and a group term used once, and suggests both fixes from the rest of the list", () => {
    const warnings = checkSamples(example()).filter(issue => issue.severity === "warning");
    expect(warnings).toEqual([
      { severity: "warning", row: 5, field: "group1_term", message: "\"Apoptotic cel\" looks like \"Apoptotic cells\"", fix: "Apoptotic cells" },
      { severity: "warning", row: 5, field: "group2_term", message: "Group2Term \"KO\" appears once", fix: "WT" },
    ]);
  });
  it("offers no fix when the suggestion is ambiguous", () => {
    const drafts = [row({ full_name: "Ctrl_1", group1_term: "Control" }), row({ full_name: "Ctrl_2", group1_term: "control" }), row({ full_name: "Trt_1", group1_term: "Treated" }), row({ full_name: "Trt_2", group1_term: "Treated", group2_term: "KO" })];
    const warnings = checkSamples(drafts).filter(issue => issue.severity === "warning");
    expect(warnings.map(issue => [issue.row, issue.field, issue.fix])).toEqual([[0, "group1_term", undefined], [1, "group1_term", undefined], [3, "group2_term", undefined]]);
  });
  it("does not mistake numbered levels for typos", () => {
    const drafts = [row({ full_name: "D1_1", group1_term: "Dose1" }), row({ full_name: "D1_2", group1_term: "Dose1" }), row({ full_name: "D2_1", group1_term: "Dose2" }), row({ full_name: "D2_2", group1_term: "Dose2" })];
    expect(checkSamples(drafts)).toEqual([]);
  });
  it("warns once for the list when Group1Term has fewer than 2 levels", () => {
    const drafts = [row({ full_name: "Ctrl_1", group1_term: "Control" }), row({ full_name: "Ctrl_2", group1_term: "Control" })];
    expect(checkSamples(drafts)).toEqual([{ severity: "warning", row: null, field: "group1_term", message: "Group1Term has only one level (Control). A comparison needs at least 2." }]);
  });
  it("applies only the unambiguous fixes of one row", () => {
    const drafts = example();
    const fixed = applyFixes(drafts, checkSamples(drafts), 5);
    expect(fixed[5]).toMatchObject({ group1_term: "Apoptotic cells", group2_term: "WT" });
    expect(checkSamples(fixed).filter(issue => issue.severity === "warning")).toEqual([]);
    expect(drafts[5].group1_term).toBe("Apoptotic cel");
  });
  it("finds the replicate set from the FullName", () => {
    expect(["AC_2h_R3", "Ctrl_1", "Sample-12", "Plain"].map(fullNameStem)).toEqual(["AC_2h", "Ctrl", "Sample", "Plain"]);
  });
});

describe("summary", () => {
  it("counts valid rows, errors and warnings as the fix list shows them, one line per row", () => {
    const drafts = example();
    const summary = summarizeChecks(drafts, checkSamples(drafts));
    expect(summary.validRows).toEqual([0, 1, 3, 5, 6]);
    expect(summary.items.map(item => [item.severity, item.row, item.text])).toEqual([
      ["error", 2, "Row 3: FullName Ctrl_0h_R2 is already used. Nexo matches samples by FullName."],
      ["error", 4, "Row 5: TimePointTerm is empty in a time-course design. Write NA only if there is none."],
      ["warning", 5, "Row 6: \"Apoptotic cel\" looks like \"Apoptotic cells\"; Group2Term \"KO\" appears once."],
    ]);
    expect(summary.errors).toBe(2);
    expect(summary.warnings).toBe(1);
    expect(summary.items[2].fixes).toEqual([{ field: "group1_term", value: "Apoptotic cells" }, { field: "group2_term", value: "WT" }]);
  });
});

// A follow-up design: the same patients sampled at several time points. Invented patients and labels.
const visit = (patient: string, time: string, values: Partial<SampleDraft> = {}): SampleDraft => row({ full_name: `${patient}_${time.replace(/\s+/g, "")}`, group1_term: patient < "P03" ? "Drug" : "Placebo", patient_term: patient, time_point_term: time, ...values });
const followUp = (): SampleDraft[] => [visit("P01", "D0"), visit("P01", "D2"), visit("P02", "D0"), visit("P02", "D2"), visit("P03", "D0"), visit("P03", "D2"), visit("P04", "D0"), visit("P04", "D2")];
const onFollowUp = (issues: ReturnType<typeof checkSamples>) => issues.filter(issue => issue.field === "patient_term" || issue.field === "time_point_term");

describe("patient follow-up", () => {
  it("accepts a complete follow-up design", () => {
    expect(onFollowUp(checkSamples(followUp()))).toEqual([]);
  });
  it("flags a patient and time point pair used twice on the later row", () => {
    const drafts = [...followUp(), visit("P03", "D2", { full_name: "P03_D2_bis" })];
    expect(onFollowUp(checkSamples(drafts))).toEqual([
      { severity: "error", row: 8, field: "patient_term", message: "Patient P03 already has a sample (replicate 1) at time point D2. Samples from one draw need a different Matrix or ReplicateTerm." },
    ]);
  });
  it("flags a patient and time point pair already registered in the order", () => {
    const drafts = followUp().slice(0, 4);
    const issues = checkSamples(drafts, { existingNames: ["P05_D0", "P05_D2"], existingPairs: [{ patient: "P02", timePoint: "D2", replicate: "1" }, { patient: "P05", timePoint: "D0", replicate: "1" }, { patient: null, timePoint: "D0" }] });
    expect(onFollowUp(issues)).toEqual([
      { severity: "error", row: 3, field: "patient_term", message: "Patient P02 already has a registered sample (replicate 1) at time point D2 in this order." },
    ]);
  });
  it("accepts several samples from one blood draw when their matrix or replicate differs", () => {
    const drafts = [...followUp(),
      visit("P01", "D0", { full_name: "P01_D0_neut", matrix: "Neutrophils" }), visit("P01", "D0", { full_name: "P01_D0_mono", matrix: "Monocytes" }),
      visit("P02", "D0", { full_name: "P02_D0_neut_1", matrix: "Neutrophils", replicate_term: "1" }), visit("P02", "D0", { full_name: "P02_D0_neut_2", matrix: "Neutrophils", replicate_term: "2" })];
    expect(onFollowUp(checkSamples(drafts))).toEqual([]);
  });
  it("flags the same sample type and replicate twice for one patient and day", () => {
    const drafts = [...followUp(), visit("P01", "D0", { full_name: "P01_D0_neut", matrix: "Neutrophils", replicate_term: "1" }), visit("P01", "D0", { full_name: "P01_D0_neut_b", matrix: "neutrophils", replicate_term: "1" })];
    expect(onFollowUp(checkSamples(drafts))).toEqual([
      { severity: "error", row: 9, field: "patient_term", message: "Patient P01 already has a neutrophils sample (replicate 1) at time point D0. Samples from one draw need a different Matrix or ReplicateTerm." },
    ]);
  });
  it("matches a registered sample by matrix and replicate too", () => {
    const drafts = [visit("P01", "D0", { matrix: "Plasma" }), visit("P01", "D2", { matrix: "Plasma" })];
    const issues = checkSamples(drafts, { existingPairs: [{ patient: "P01", timePoint: "D0", matrix: "Neutrophils", replicate: "1" }, { patient: "P01", timePoint: "D2", matrix: "plasma", replicate: "1" }] });
    expect(onFollowUp(issues).map(issue => [issue.row, issue.message])).toEqual([[1, "Patient P01 already has a registered Plasma sample (replicate 1) at time point D2 in this order."]]);
  });
  it("does not pair rows whose patient or time point is empty or NA", () => {
    const drafts = [
      row({ full_name: "A_1", group1_term: "A", patient_term: "NA", time_point_term: "NA" }), row({ full_name: "A_2", group1_term: "A", patient_term: "NA", time_point_term: "NA" }),
      row({ full_name: "B_1", group1_term: "B", patient_term: "P01", time_point_term: "NA" }), row({ full_name: "B_2", group1_term: "B", patient_term: "P01", time_point_term: "n/a" }),
    ];
    expect(checkSamples(drafts, { existingPairs: [{ patient: "P01", timePoint: "NA" }, { patient: "NA", timePoint: "NA" }] })).toEqual([]);
  });
  it("flags a real time point without a patient when the list has several time points", () => {
    const drafts = followUp();
    drafts[3].patient_term = "";
    drafts[5].patient_term = "NA";
    expect(onFollowUp(checkSamples(drafts))).toEqual([
      { severity: "error", row: 3, field: "patient_term", message: "PatientTerm is empty and the list has several time points. Write whose sample it is, or NA if the samples do not follow patients." },
      { severity: "error", row: 5, field: "patient_term", message: "PatientTerm is NA in a follow-up design. Write whose sample it is: other rows follow patients over time." },
    ]);
  });
  it("does not ask for a patient with one time point, or when no row follows a patient", () => {
    const oneTime = followUp().filter(draft => draft.time_point_term === "D0");
    oneTime[1].patient_term = "NA";
    oneTime[2].patient_term = "";
    expect(onFollowUp(checkSamples(oneTime))).toEqual([]);
    // Cells or animals sampled once each, at several time points: PatientTerm NA throughout is right.
    expect(onFollowUp(checkSamples(example()).filter(issue => issue.row !== 4))).toEqual([]);
  });
  it("flags day labels spelled differently and suggests the commonest spelling", () => {
    const drafts = ["P01", "P02", "P03", "P04", "P05", "P06"].flatMap((patient, index) => [visit(patient, "D0"), visit(patient, ["D7", "D7", "D7", "Day 7", "d07", "7"][index])]);
    const warnings = onFollowUp(checkSamples(drafts));
    expect(warnings).toEqual([
      { severity: "warning", row: 7, field: "time_point_term", message: "\"Day 7\" looks like \"D7\"", fix: "D7" },
      { severity: "warning", row: 9, field: "time_point_term", message: "\"d07\" looks like \"D7\"", fix: "D7" },
      { severity: "warning", row: 11, field: "time_point_term", message: "\"7\" looks like \"D7\"", fix: "D7" },
    ]);
    expect(onFollowUp(checkSamples(applyFixes(drafts, checkSamples(drafts))))).toEqual([]);
  });
  it("offers no day spelling fix on a tie, and leaves hours, other days and plain numbers alone", () => {
    const tie = [visit("P01", "D0"), visit("P01", "D7"), visit("P02", "D0"), visit("P02", "Day 7")];
    expect(onFollowUp(checkSamples(tie)).map(issue => [issue.row, issue.message, issue.fix])).toEqual([[1, "\"D7\" looks like \"Day 7\"", undefined], [3, "\"Day 7\" looks like \"D7\"", undefined]]);
    const fine = [visit("P01", "0h"), visit("P01", "24h"), visit("P02", "0h"), visit("P02", "24h"), visit("P03", "D0", { patient_term: "P01" }), visit("P04", "D14"), visit("P04", "D0")];
    expect(onFollowUp(checkSamples(fine)).filter(issue => issue.severity === "warning" && issue.message.includes("looks like"))).toEqual([]);
    const plain = [visit("P01", "7"), visit("P01", "07"), visit("P02", "7"), visit("P02", "07", { full_name: "P02_07b" })];
    expect(onFollowUp(checkSamples(plain)).filter(issue => issue.message.includes("looks like"))).toEqual([]);
  });
  it("warns once, on its first row, about a patient with no sample at the earliest time point", () => {
    const drafts = followUp().filter(draft => draft.full_name !== "P03_D0");
    drafts.push(visit("P03", "D5"));
    expect(onFollowUp(checkSamples(drafts))).toEqual([
      { severity: "warning", row: 4, field: "time_point_term", message: "Patient P03 has no sample at the earliest time point, D0 (missing baseline?)" },
    ]);
    // Its baseline already registered in the order is not missing.
    expect(onFollowUp(checkSamples(drafts, { existingPairs: [{ patient: "P03", timePoint: "D0" }] }))).toEqual([]);
    expect(onFollowUp(checkSamples(drafts, { existingPairs: [{ patient: "P03", timePoint: "Day 0" }] }))).toEqual([]);
    expect(onFollowUp(checkSamples(drafts, { existingPairs: [{ patient: "P03", timePoint: "D1" }, { patient: "P09", timePoint: "D0" }] }))).toHaveLength(1);
  });
  it("orders time points by their unit, and reads a baseline label as the earliest", () => {
    const months = [visit("P01", "M3"), visit("P01", "W2"), visit("P02", "M3"), visit("P03", "W2"), visit("P03", "M3")];
    expect(onFollowUp(checkSamples(months)).map(issue => [issue.row, issue.message])).toEqual([[2, "Patient P02 has no sample at the earliest time point, W2 (missing baseline?)"]]);
    const baseline = [visit("P01", "Baseline"), visit("P01", "Day 7"), visit("P02", "Day 7"), visit("P03", "Baseline"), visit("P03", "24h")];
    expect(onFollowUp(checkSamples(baseline)).map(issue => [issue.row, issue.message])).toEqual([[2, "Patient P02 has no sample at the earliest time point, Baseline (missing baseline?)"]]);
  });
  it("does not look for a baseline when no patient is seen at two time points", () => {
    const drafts = [visit("P01", "0h"), visit("P02", "0h"), visit("P03", "24h"), visit("P04", "24h")];
    expect(onFollowUp(checkSamples(drafts))).toEqual([]);
  });
  it("does not guess a baseline when the time points cannot be ordered", () => {
    const drafts = [visit("P01", "Early"), visit("P01", "Late"), visit("P02", "Late"), visit("P03", "T1"), visit("P03", "D3")];
    expect(onFollowUp(checkSamples(drafts))).toEqual([]);
  });
  it("does not flag rows whose patient or time point is NA or empty in a follow-up design", () => {
    const drafts = [
      ...followUp(),
      visit("NA", "NA", { full_name: "Pool_QC_1" }), visit("", "NA", { full_name: "Pool_QC_2" }), visit("NA", "n/a", { full_name: "Blank_1" }), visit("P05", "NA", { full_name: "P05_extra" }),
    ];
    expect(onFollowUp(checkSamples(drafts))).toEqual([]);
  });
});
