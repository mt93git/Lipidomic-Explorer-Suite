// The study dataset builder (0048): from two released order workbooks (built here by the release writer from synthetic
// SCIEX text), one workbook in the dataset v1 format Nexo's API reads (frontends/nexo-api/datasets.R api_dataset_read):
// the union of lipids, every source's samples, Metadata's six columns with PatientTerm/TimePointTerm (Nexo's
// PatientNumber/TimePoint) from the samples' visits, Batch and SourceOrder in Provenance. PatientTerm is the patient's
// client pseudonym (PX-01, PX-02 ...; 0058, project owner's decisions 2026-12-05), never the lab's patient code, and a
// workbook that would carry a patient code anywhere is held with a blocker. Synthetic data only.
import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { matchSamples, type RegistryEntry } from "@/lib/release";
import { buildDatasetFiles, digest } from "@/lib/release-build";
import { buildStudyWorkbook, type StudySource, type StudySourceSample } from "@/lib/study-dataset-build";
import { assignClientPseudonyms, pseudonymOf } from "@/lib/pseudonym";
import type { QcPublicReason } from "@/lib/qc-public-reason";

// One order's released workbook: Unknown samples named <batch>_<n>_<code>, a pooled QC named like every order's.
// `byName`: the injections are named by FullName only (a supported export); `legacy`: built before the order build
// recorded each column's sample code (third review of 2026-12-05, finding 4).
async function orderWorkbook(orderCode: string, samples: { code: string; fullName: string; matrix: string; patientTerm?: string | null }[], lipids: [string, (number | null)[]][], qc = "PQC_1",
  { byName = false, legacy = false, excluded = [] as string[], reason = "haemolysed" as QcPublicReason } = {}) {
  const names = samples.map((sample, i) => byName ? sample.fullName : `B2026-9${orderCode.slice(-2)}_00${i + 1}_${sample.code}`);
  const columns = [...names, qc];
  const types = [...names.map(() => "Unknown"), "Quality Control"];
  const cell = (value: number | null) => value === null ? "N/A" : String(value);
  const rows = [...lipids, ["PC(15:0_18:1)_SPLASH.IS", samples.map((_, i) => 5000 + i)] as [string, (number | null)[]]]
    .map(([name, values]) => `${name}\t${[...values, 777].map(cell).join("\t")}`);
  const text = `Sample Name\t${columns.join("\t")}\nSample Type\t${types.join("\t")}\n${rows.join("\n")}\n`;
  const registry: RegistryEntry[] = samples.map(sample => ({ code: sample.code, full_name: sample.fullName, group1_term: sample.matrix, group2_term: null, replicate_term: null, patient_term: sample.patientTerm ?? "as typed", time_point_term: "as typed" }));
  const match = matchSamples(names, registry);
  // W4c: an order build from then on carries the lab's QC decisions (Metadata qc_excluded / qc_exclusion_reason).
  const qcExclusions = legacy ? undefined : match.sampleCodes.filter(item => excluded.includes(item.sampleCode)).map(item => ({ sampleName: item.sampleName, reason }));
  const built = await buildDatasetFiles({ sourceText: text, metadata: match.metadata, headerMode: match.headerMode, datasetVersion: "1", ...(!legacy && { sampleCodes: match.sampleCodes, qcExclusions }) });
  return built.full.bytes;
}

// The client's patients (lab codes SYN-001..004; SYN-004 has no sample in the study) by id, in registration order.
const PATIENTS: Record<string, string> = { "pat-1": "SYN-001", "pat-2": "SYN-002", "pat-3": "SYN-003", "pat-4": "SYN-004" };
const CODES = Object.values(PATIENTS);
// What admin.assign_client_pseudonyms keeps for the study's client (0058), in memory: patients numbered in registration
// order, never reused; a store may start with numbers the client's order datasets already gave (person → number).
function pseudonymStore(start: Record<string, number> = {}) {
  let numbers = start;
  const rank = (id: string) => Object.keys(PATIENTS).indexOf(id);
  return {
    assign: async (ids: string[]) => {
      numbers = assignClientPseudonyms(numbers, { patientIds: ids, termKeys: [] }, rank);
      return new Map(ids.map(id => [id, pseudonymOf(numbers[`patient:${id}`])]));
    },
    numbers: () => numbers,
  };
}
const build = (input: { studyCode: string; version: number; sources: StudySource[] }, store = pseudonymStore(), codes = CODES, clientTerms: string[] = []) =>
  buildStudyWorkbook({ ...input, patientCodes: codes, clientTerms, pseudonyms: store.assign });
const codeBlockers = (blockers: string[]) => blockers.filter(blocker => /patient code/.test(blocker));

// FullNames as the lab registers them when they carry no patient code.
const NAMES = { "ORD901-S001": "ORD901-01_plasma", "ORD901-S002": "ORD901-02_plasma", "ORD902-S001": "ORD902-01_plasma", "ORD902-S002": "Unlinked_plasma", "ORD902-S003": "ORD902-03_pending_plasma" } as Record<string, string>;
async function sources(names: Record<string, string> = NAMES, qc = "PQC_1"): Promise<StudySource[]> {
  const links: Record<string, Omit<StudySourceSample, "code" | "fullName">> = {
    "ORD901-S001": { patientId: "pat-1", day: 0, batch: "B2026-031" },
    "ORD901-S002": { patientId: "pat-2", day: 7, batch: null },
    "ORD902-S001": { patientId: "pat-1", day: 14, batch: "B2026-032" },
    "ORD902-S002": { patientId: null, day: null, batch: null },     // no visit
    "ORD902-S003": { patientId: "pat-3", day: null, batch: null }, // a tube with its day pending
  };
  // The registry's PatientTerm as the lab typed it: the patient code (the order workbook carries it).
  const term = (code: string) => { const id = links[code].patientId; return id ? PATIENTS[id] : null; };
  const a = await orderWorkbook("ORD901", [
    { code: "ORD901-S001", fullName: names["ORD901-S001"], matrix: "plasma", patientTerm: term("ORD901-S001") },
    { code: "ORD901-S002", fullName: names["ORD901-S002"], matrix: "plasma", patientTerm: term("ORD901-S002") },
  ], [["PC 16:0_18:1", [100, 200]], ["SM 18:1;O2/16:0", [0, null]]], qc);
  const b = await orderWorkbook("ORD902", [
    { code: "ORD902-S001", fullName: names["ORD902-S001"], matrix: "plasma", patientTerm: term("ORD902-S001") },
    { code: "ORD902-S002", fullName: names["ORD902-S002"], matrix: "plasma", patientTerm: term("ORD902-S002") },
    { code: "ORD902-S003", fullName: names["ORD902-S003"], matrix: "plasma", patientTerm: term("ORD902-S003") },
  ], [["SM 18:1;O2/16:0", [30, 40, 50]], ["CE 18:2", [1.5, null, 2.5]]]);
  const samples = (codes: string[]) => codes.map(code => ({ code, fullName: names[code], ...links[code] }));
  return [
    { datasetId: "dataset-ord901-v1", orderCode: "ORD901", version: 1, sha256: digest(a), bytes: a,
      samples: samples(["ORD901-S001", "ORD901-S002"]) },
    { datasetId: "dataset-ord902-v2", orderCode: "ORD902", version: 2, sha256: digest(b), bytes: b, replaces: { datasetId: "dataset-ord902-v1", version: 1 },
      samples: samples(["ORD902-S001", "ORD902-S002", "ORD902-S003"]) },
  ];
}
// Every cell of every sheet that carries one of the client's patient codes (any case), as Sheet!A1.
async function cellsWithCodes(bytes: Buffer, codes = CODES) {
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(bytes as unknown as Parameters<typeof book.xlsx.load>[0]);
  const found: string[] = [];
  book.eachSheet(sheet => sheet.eachRow({ includeEmpty: true }, row => row.eachCell({ includeEmpty: true }, cell => {
    const text = JSON.stringify(cell.value ?? "").toLowerCase();
    if (codes.some(code => text.includes(code.toLowerCase()))) found.push(`${sheet.name}!${cell.address}`);
  })));
  return found;
}

async function read(bytes: Buffer) {
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(bytes as unknown as Parameters<typeof book.xlsx.load>[0]);
  const rows = (name: string) => {
    const out: unknown[][] = [];
    const sheet = book.getWorksheet(name)!;
    const width = sheet.getRow(1).cellCount; // ExcelJS drops a row's trailing empty cells: read every column of the header
    sheet.eachRow(row => { out.push(Array.from({ length: width }, (_, i) => row.getCell(i + 1).value ?? null)); });
    return out;
  };
  return { book, rows };
}

describe("study dataset builder", () => {
  it("writes one dataset v1 workbook: lipid union, every source's samples, PatientTerm (pseudonym)/TimePointTerm from visits, Batch and SourceOrder", async () => {
    const built = await build({ studyCode: "STD901", version: 2, sources: await sources() });
    expect(built.sha256).toBe(digest(built.bytes));
    expect({ samples: built.samples, lipids: built.lipids }).toEqual({ samples: 5, lipids: 3 });
    const { book, rows } = await read(built.bytes);

    // The contract Nexo's API checks: the five sheets in order, dataset_format 1, a Lipid column then unique sample
    // headers, exactly the six Metadata columns, and Metadata FullName listing each Abundance column once.
    expect(book.worksheets.map(sheet => sheet.name)).toEqual(["Abundance", "Metadata", "Internal_Standards", "QC_Injections", "Provenance"]);
    const provenance = Object.fromEntries(rows("Provenance").slice(1).map(([key, value]) => [key, value]));
    expect(provenance.dataset_format).toBe(1);
    const abundance = rows("Abundance");
    const headers = abundance[0].slice(1) as string[];
    expect(abundance[0][0]).toBe("Lipid");
    expect(headers).toEqual(["ORD901-01_plasma", "ORD901-02_plasma", "ORD902-01_plasma", "Unlinked_plasma", "ORD902-03_pending_plasma"]);
    const metadata = rows("Metadata");
    // ASTR7: the sources (built since W4c) carry QC decisions, so the study does too (none excluded here).
    expect(metadata[0]).toEqual(["FullName", "Group1Term", "Group2Term", "ReplicateTerm", "PatientTerm", "TimePointTerm", "qc_excluded", "qc_exclusion_reason"]);
    expect(metadata.slice(1).map(row => row[0])).toEqual(headers);
    expect(metadata.slice(1).map(row => row[6])).toEqual(headers.map(() => false));

    // The union of lipids, first seen first; values copied as they are; a lipid an order did not measure is empty.
    const cells = Object.fromEntries(abundance.slice(1).map(([name, ...values]) => [name, values.map(value => value ?? null)]));
    expect(Object.keys(cells)).toEqual(["PC 16:0_18:1", "SM 18:1;O2/16:0", "CE 18:2"]);
    expect(cells["PC 16:0_18:1"]).toEqual([100, 200, null, null, null]);
    expect(cells["SM 18:1;O2/16:0"]).toEqual([0, null, 30, 40, 50]);
    expect(cells["CE 18:2"]).toEqual([null, null, 1.5, null, 2.5]);

    // PatientTerm = the client pseudonym of the visit's patient (SYN-001 → PX-01, the same person on every day),
    // TimePointTerm = D<day>; no visit: both empty; day pending: TimePoint empty.
    // Nexo maps PatientTerm → PatientNumber and TimePointTerm → TimePoint (api_dataset_mappings).
    const follow = metadata.slice(1).map(row => [row[0], row[1], row[4] ?? "", row[5] ?? ""]);
    expect(follow).toEqual([
      ["ORD901-01_plasma", "plasma", "PX-01", "D0"],
      ["ORD901-02_plasma", "plasma", "PX-02", "D7"],
      ["ORD902-01_plasma", "plasma", "PX-01", "D14"],
      ["Unlinked_plasma", "plasma", "", ""],
      ["ORD902-03_pending_plasma", "plasma", "PX-03", ""],
    ]);
    // Batch (Admin's batch, else the order code) and SourceOrder per sample, and the sources with what they replace.
    expect(JSON.parse(String(provenance.study_samples))).toEqual([
      { FullName: "ORD901-01_plasma", SampleCode: "ORD901-S001", SourceOrder: "ORD901", Batch: "B2026-031", PatientNumber: "PX-01", TimePoint: "D0" },
      { FullName: "ORD901-02_plasma", SampleCode: "ORD901-S002", SourceOrder: "ORD901", Batch: "ORD901", PatientNumber: "PX-02", TimePoint: "D7" },
      { FullName: "ORD902-01_plasma", SampleCode: "ORD902-S001", SourceOrder: "ORD902", Batch: "B2026-032", PatientNumber: "PX-01", TimePoint: "D14" },
      { FullName: "Unlinked_plasma", SampleCode: "ORD902-S002", SourceOrder: "ORD902", Batch: "ORD902", PatientNumber: "", TimePoint: "" },
      { FullName: "ORD902-03_pending_plasma", SampleCode: "ORD902-S003", SourceOrder: "ORD902", Batch: "ORD902", PatientNumber: "PX-03", TimePoint: "" },
    ]);
    const studySources = JSON.parse(String(provenance.study_sources));
    expect(studySources.map((item: { orderCode: string; version: number; samples: number; replaces: unknown }) => [item.orderCode, item.version, item.samples, item.replaces]))
      .toEqual([["ORD901", 1, 2, null], ["ORD902", 2, 3, { datasetId: "dataset-ord902-v1", version: 1 }]]);
    expect(provenance).toMatchObject({ study_code: "STD901", study_version: 2, dataset_version: "STD901 v2" });

    // The other sheets follow: internal standards by sample, QC injections named by their order (both orders have PQC_1).
    expect(rows("Internal_Standards")[0]).toEqual(["Lipid", ...headers]);
    expect(rows("QC_Injections")[0]).toEqual(["Lipid", "ORD901/PQC_1", "ORD902/PQC_1"]);

    // Nexo refuses a design column blank for some samples only: the builder says which, so the panel can hold the publish.
    expect(built.blockers).toEqual([
      "Patient is missing for 1 of 5 samples (ORD902-S002). A study dataset is published only when every sample has a patient and a day: link these samples to a visit first.",
      "Day is missing for 2 of 5 samples (ORD902-S002, ORD902-S003). A study dataset is published only when every sample has a patient and a day: give these samples a visit with a known day first.",
    ]);
  });

  it("a study whose samples all have a visit and a day has nothing blocking; a wrong digest or a header in two orders stops the build", async () => {
    const [a, b] = await sources();
    const built = await build({ studyCode: "STD901", version: 1, sources: [a] });
    expect(built.blockers).toEqual([]);
    expect({ samples: built.samples, lipids: built.lipids }).toEqual({ samples: 2, lipids: 2 });
    await expect(build({ studyCode: "STD901", version: 1, sources: [{ ...a, sha256: "0".repeat(64) }] })).rejects.toThrow(/ORD901 v1 does not match/);
    await expect(build({ studyCode: "STD901", version: 2, sources: [a, { ...a, orderCode: "ORD903", datasetId: "dataset-ord903-v1" }] })).rejects.toThrow(/ORD901-01_plasma.*ORD901 and ORD903/);
    expect(b.samples).toHaveLength(3);
  });

  it("carries no patient code in any cell of any sheet: scanned cell by cell (Abundance, Metadata, Internal_Standards, QC_Injections, Provenance)", async () => {
    const built = await build({ studyCode: "STD901", version: 2, sources: await sources() });
    expect(await cellsWithCodes(built.bytes)).toEqual([]);
    // The source order workbooks do carry them (their PatientTerm is the registry's, as typed): the study does not copy it.
    const [a] = await sources();
    expect((await cellsWithCodes(a.bytes)).length).toBeGreaterThan(0);
  });

  it("pseudonyms are stable across versions: v2 keeps v1's and a new patient gets the next number; the day is unchanged", async () => {
    const store = pseudonymStore();
    const [a, b] = await sources();
    const pairs = async (bytes: Buffer) => {
      const { rows } = await read(bytes);
      return rows("Metadata").slice(1).map(row => `${row[0]}:${row[4] ?? ""}:${row[5] ?? ""}`);
    };
    // v1: ORD902 alone (SYN-001 day 14 and SYN-003): PX-01 and PX-02, in registration order.
    const v1 = await build({ studyCode: "STD901", version: 1, sources: [b] }, store);
    expect(await pairs(v1.bytes)).toEqual(["ORD902-01_plasma:PX-01:D14", "Unlinked_plasma::", "ORD902-03_pending_plasma:PX-02:"]);
    // v2 adds ORD901: SYN-001 and SYN-003 keep PX-01 and S02; SYN-002, new, is PX-03 (not PX-02, though registered before SYN-003).
    const v2 = await build({ studyCode: "STD901", version: 2, sources: [a, b] }, store);
    expect(await pairs(v2.bytes)).toEqual([
      "ORD901-01_plasma:PX-01:D0", "ORD901-02_plasma:PX-03:D7", "ORD902-01_plasma:PX-01:D14", "Unlinked_plasma::", "ORD902-03_pending_plasma:PX-02:",
    ]);
    expect(store.numbers()).toEqual({ "patient:pat-1": 1, "patient:pat-3": 2, "patient:pat-2": 3 });
    // Two digits up to PX-99, then three.
    expect([1, 9, 10, 99, 100, 101].map(pseudonymOf)).toEqual(["PX-01", "PX-09", "PX-10", "PX-99", "PX-100", "PX-101"]);
    expect(assignClientPseudonyms({ "term:a": 99 }, { patientIds: ["b"], termKeys: ["a", "c"] })).toEqual({ "term:a": 99, "patient:b": 100, "term:c": 101 });
    // A number a patient code or term of the client already spells (PX-01, px-2, P.X 004; not S03, the old namespace)
    // is never given (0058).
    expect(assignClientPseudonyms({}, { patientIds: [], termKeys: ["a", "b", "c"] }, undefined, ["PX-01", "px-2", "P.X 004", "S03", "Yale-003"])).toEqual({ "term:a": 3, "term:b": 5, "term:c": 6 });
  });

  it("numbers per client, not per study: people the client's order datasets (or another study) already named keep their pseudonym", async () => {
    // The client's order datasets gave SYN-002 PX-01 and two of its own terms PX-02 and PX-03 before this study's first build.
    const store = pseudonymStore({ "patient:pat-2": 1, "term:patient:31": 2, "term:mouse a": 3 });
    const built = await build({ studyCode: "STD902", version: 1, sources: await sources() }, store);
    const { rows } = await read(built.bytes);
    expect(rows("Metadata").slice(1).map(row => [row[0], row[4] ?? ""])).toEqual([
      ["ORD901-01_plasma", "PX-04"], ["ORD901-02_plasma", "PX-01"], ["ORD902-01_plasma", "PX-04"], ["Unlinked_plasma", ""], ["ORD902-03_pending_plasma", "PX-05"],
    ]);
    expect(store.numbers()).toEqual({ "patient:pat-2": 1, "term:patient:31": 2, "term:mouse a": 3, "patient:pat-1": 4, "patient:pat-3": 5 });
  });

  it("a patient code in a sample's FullName (the column headers) holds the publish, naming the samples; nothing is rewritten", async () => {
    const names = { ...NAMES, "ORD901-S001": "SYN-001_D0_plasma", "ORD901-S002": "syn_002 D7 plasma", "ORD902-S001": "SYN-0011_plasma" };
    const built = await build({ studyCode: "STD901", version: 2, sources: await sources(names, "PQC_SYN-004") });
    // The names stay as registered (the lab changes them), so the cells carry the codes and the publish is held.
    const { rows } = await read(built.bytes);
    expect(rows("Abundance")[0].slice(1, 4)).toEqual(["SYN-001_D0_plasma", "syn_002 D7 plasma", "SYN-0011_plasma"]);
    expect(built.blockers).toEqual([
      "Patient is missing for 1 of 5 samples (ORD902-S002). A study dataset is published only when every sample has a patient and a day: link these samples to a visit first.",
      "Day is missing for 2 of 5 samples (ORD902-S002, ORD902-S003). A study dataset is published only when every sample has a patient and a day: give these samples a visit with a known day first.",
      "A patient code is in the FullName (the sample's column header) of 2 of 5 samples (ORD901-S001, ORD901-S002). A study dataset goes to the client with pseudonyms (PX-01, PX-02 ...), never with patient codes: it cannot be published until these FullNames are changed in the order's sample registry and the order dataset is released again.",
      // Anywhere else in the workbook (here a QC injection's name, and the QC types Provenance lists): the shared check
      // (0059, Review 1), named by sheet and column.
      "A patient code or patient term of this client is in QC_Injections the column header B1 and Provenance qc_injection_types. A study dataset goes to the client with pseudonyms (PX-01, PX-02 ...), never with the client's patient codes or patient terms: it cannot be published until those names are changed where they come from (the results file or the order's sample registry) and the order dataset is released again.",
    ]);
    // SYN-0011 is not the code SYN-001 (a code is matched whole, in any case and with -, _, . or a space between its parts).
    expect(built.blockers.join(" ")).not.toMatch(/ORD902-S001/);
  });

  // Review of 2026-12-05, finding 1: the lab treats these spellings as the same person (sample-label.ts personKey and
  // the label reader), so the blocker does too: any prefix spelling (P / Patient, D / Donor), padding, separator or dash,
  // and a day written after the person.
  it.each([
    ["P-31", "Patient-31_plasma"], ["P-31", "P-031_plasma"], ["P-31", "P31D7"], ["P-31", "P\u201331 plasma"], ["P-31", "p 31-day 7"],
    ["P-31", "Pool_P-31_D14"], ["Donor-31", "Donor-031_serum"], ["Donor-31", "D31"], ["Donor-31", "donor31_D0"], ["Yale-012", "yale012_D7"],
  ])("registered %s: a FullName %s holds the publish", async (code, fullName) => {
    const built = await build({ studyCode: "STD901", version: 1, sources: (await sources({ ...NAMES, "ORD901-S001": fullName })).slice(0, 1) }, pseudonymStore(), [...CODES, code]);
    expect(codeBlockers(built.blockers)).toEqual([expect.stringMatching(/^A patient code is in the FullName \(the sample's column header\) of 1 of 2 samples \(ORD901-S001\)/)]);
  });
  it.each([
    ["P-31", "P-3_plasma"], ["P-3", "P-31_plasma"], ["P-3", "P-3100_plasma"], ["Donor-31", "Donor-311"], ["SYN-001", "SYN-0011_plasma"],
  ])("registered %s: a FullName %s names another person and passes", async (code, fullName) => {
    const built = await build({ studyCode: "STD901", version: 1, sources: (await sources({ ...NAMES, "ORD901-S001": fullName })).slice(0, 1) }, pseudonymStore(), [...CODES, code]);
    expect(codeBlockers(built.blockers)).toEqual([]);
  });

  // Finding 2: only text that can carry a person is checked (column headers, FullName, group and replicate terms, batch
  // names, QC injection names, free-text Provenance values), never a number, a lipid name, a generated sample code or a
  // pseudonym; so stored codes like these hold nothing.
  it("a stored code 1, 16, S-001 or S01 holds nothing: abundance values, dataset_format, a lipid, the sample codes and the pseudonyms are not people", async () => {
    const built = await build({ studyCode: "STD901", version: 1, sources: (await sources()).slice(0, 1) }, pseudonymStore(), [...CODES, "1", "16", "S-001", "S01", "ORD901-S001"]);
    const { rows } = await read(built.bytes);
    expect(rows("Abundance").map(row => row[0])).toContain("PC 16:0_18:1");
    expect(rows("Metadata").slice(1).map(row => row[4])).toEqual(["PX-01", "PX-02"]); // S01 is not the PX namespace: PX-01 is given
    expect(built.blockers).toEqual([]);
  });

  // Finding 3: a sample is paired by its immutable sample code first; a FullName only when no code pairs it and it is unique.
  it("pairs each column with its sample by code first: two FullNames swapped in the registry since the release still pair right", async () => {
    const [a] = await sources();
    const swapped = { ...a, samples: [{ ...a.samples[0], fullName: a.samples[1].fullName }, { ...a.samples[1], fullName: a.samples[0].fullName }] };
    const built = await build({ studyCode: "STD901", version: 1, sources: [swapped] });
    expect(built.rows.map(row => [row.FullName, row.SampleCode, row.PatientNumber, row.TimePoint])).toEqual([
      ["ORD901-01_plasma", "ORD901-S001", "PX-01", "D0"], ["ORD901-02_plasma", "ORD901-S002", "PX-02", "D7"],
    ]);
  });
  // Third review of 2026-12-05, finding 4: the order build records each column's immutable sample code; the study pairs
  // by that record, never by the FullName the registry holds now.
  const byNameSource = async (legacy: boolean): Promise<StudySource> => {
    const [a] = await sources();
    const bytes = await orderWorkbook("ORD901", a.samples.map(sample => ({ code: sample.code, fullName: sample.fullName, matrix: "plasma" })),
      [["PC 16:0_18:1", [100, 200]]], "PQC_1", { byName: true, legacy });
    return { ...a, bytes, sha256: digest(bytes) };
  };
  it("the order build records the sample code of every matched column in Provenance (sample_codes)", async () => {
    const { rows } = await read((await byNameSource(false)).bytes);
    const provenance = Object.fromEntries(rows("Provenance").slice(1).map(([key, value]) => [key, value]));
    expect(JSON.parse(String(provenance.sample_codes))).toEqual([
      { sampleName: "ORD901-01_plasma", sampleCode: "ORD901-S001" }, { sampleName: "ORD901-02_plasma", sampleCode: "ORD901-S002" },
    ]);
  });
  it("a column matched by FullName pairs by its recorded code: the FullName reassigned to another sample since changes nothing", async () => {
    const source = await byNameSource(false);
    // Since the release, the lab gave ORD901-S001's FullName to ORD901-S002 and the other way round.
    const swapped = { ...source, samples: [{ ...source.samples[0], fullName: source.samples[1].fullName }, { ...source.samples[1], fullName: source.samples[0].fullName }] };
    const built = await build({ studyCode: "STD901", version: 1, sources: [swapped] });
    expect(built.rows.map(row => [row.FullName, row.SampleCode, row.PatientNumber, row.TimePoint])).toEqual([
      ["ORD901-01_plasma", "ORD901-S001", "PX-01", "D0"], ["ORD901-02_plasma", "ORD901-S002", "PX-02", "D7"],
    ]);
    expect(built.blockers).toEqual([]);
    // A recorded code that is no sample of the order any more pairs nothing (and holds the publish).
    const recoded = { ...source, samples: source.samples.map((sample, i) => ({ ...sample, code: `ORD901-X00${i + 1}` })) };
    expect((await build({ studyCode: "STD901", version: 1, sources: [recoded] })).blockers).toContainEqual(expect.stringMatching(/^2 of 2 sample columns could not be paired/));
  });
  it("an older source that matched columns by FullName only holds the publish with the samples: rebuild the order first; never the current FullName", async () => {
    const built = await build({ studyCode: "STD901", version: 1, sources: [await byNameSource(true)] });
    expect(built.rows.map(row => [row.SampleCode, row.PatientNumber, row.TimePoint])).toEqual([[null, "", ""], [null, "", ""]]);
    expect(built.blockers).toContainEqual("ORD901 v1 does not record which sample each of its 2 sample columns is (ORD901-01_plasma, ORD901-02_plasma); it was built before order builds recorded sample codes, and a FullName or injection name may have been changed or reused since. Rebuild the order dataset of ORD901 first (Release: build a new version and release it), then publish the study again.");
    // An older source whose injection names seem to carry the sample code is held too (quick check of 2026-12-05, finding 3).
    const [coded] = await sources();
    const legacyCoded = await orderWorkbook("ORD901", coded.samples.map(sample => ({ code: sample.code, fullName: sample.fullName, matrix: "plasma" })), [["PC 16:0_18:1", [1, 2]]], "PQC_1", { legacy: true });
    expect((await build({ studyCode: "STD901", version: 1, sources: [{ ...coded, bytes: legacyCoded, sha256: digest(legacyCoded) }] })).blockers).toContainEqual(expect.stringMatching(/^ORD901 v1 does not record which sample each of its 2 sample columns is/));
  });
  // Third review of 2026-12-05, finding 6: intake may record a code or term spelling a pseudonym; the build catches it.
  it("a pseudonym of the workbook that a patient code or a client term spells (in any spelling) holds the publish", async () => {
    const built = await build({ studyCode: "STD901", version: 1, sources: (await sources()).slice(0, 1) }, pseudonymStore(), [...CODES, "px 1"], ["P.X-02", "PX-09"]);
    expect(built.blockers).toEqual([
      "PX-01 and PX-02 are how this client also writes a patient code or patient term of its own (px 1, P.X-02): the client could take one person for another. Change that code or term in Admin (Patients or the order's sample registry) and build again.",
    ]);
  });
  // Second review of 2026-12-05, finding 4: a study never publishes a blank or wrong person or day.
  it("a source column that pairs with no sample (renamed since the release) holds the publish with the list, even when every column is unpaired", async () => {
    const [a] = await sources();
    // Matched by FullName at the order build, renamed and recoded since: nothing pairs any more.
    const gone = { ...a, samples: a.samples.map((sample, i) => ({ ...sample, code: `ORD901-Z00${i + 1}`, fullName: `Renamed_${i + 1}` })) };
    const built = await build({ studyCode: "STD901", version: 1, sources: [gone] });
    expect(built.rows.map(row => [row.SampleCode, row.PatientNumber, row.TimePoint])).toEqual([[null, "", ""], [null, "", ""]]);
    expect(built.blockers).toContainEqual(expect.stringMatching(/^2 of 2 sample columns could not be paired with one registered sample \(ORD901 sample column 1, ORD901 sample column 2\)/));
    // One column of two unpaired: held the same way, naming that one only.
    const half = { ...a, samples: [a.samples[0], { ...a.samples[1], code: "ORD901-Z002", fullName: "Renamed_2" }] };
    expect((await build({ studyCode: "STD901", version: 1, sources: [half] })).blockers).toContainEqual(expect.stringMatching(/^1 of 2 sample columns could not be paired with one registered sample \(ORD901 sample column 2\)/));
  });
  it("an entirely blank Patient or Day column holds the publish with the samples (not only a partly blank one)", async () => {
    const [a] = await sources();
    const noVisits = { ...a, samples: a.samples.map(sample => ({ ...sample, patientId: null, day: null })) };
    const blank = await build({ studyCode: "STD901", version: 1, sources: [noVisits] });
    expect(blank.blockers).toEqual(expect.arrayContaining([
      expect.stringMatching(/^Patient is missing for 2 of 2 samples \(ORD901-S001, ORD901-S002\)/),
      expect.stringMatching(/^Day is missing for 2 of 2 samples \(ORD901-S001, ORD901-S002\)/),
    ]));
    const pending = { ...a, samples: a.samples.map(sample => ({ ...sample, day: null })) };
    const days = await build({ studyCode: "STD901", version: 1, sources: [pending] });
    expect(days.blockers).toEqual([expect.stringMatching(/^Day is missing for 2 of 2 samples \(ORD901-S001, ORD901-S002\)/)]);
    // Group and replicate columns left empty for every sample stay allowed (Nexo reads an absent design column).
    expect((await build({ studyCode: "STD901", version: 1, sources: [a] })).blockers).toEqual([]);
  });
});

// Review 1 (deferred checklist, 0059): the study check reads every client-readable cell for the client's own patient
// terms too, not only the lab's patient codes; the FullName check against patient codes stays as it was.
describe("the shared identifier check in the study build", () => {
  it("a QC name or a group term that carries one of the client's own patient terms holds the publish", async () => {
    const built = await build({ studyCode: "STD901", version: 1, sources: (await sources(NAMES, "PQC_Subj-9")).slice(0, 1) }, pseudonymStore(), CODES, ["subj 9", "NA", ""]);
    expect(built.blockers).toEqual([
      "A patient code or patient term of this client is in QC_Injections the column header B1 and Provenance qc_injection_types. A study dataset goes to the client with pseudonyms (PX-01, PX-02 ...), never with the client's patient codes or patient terms: it cannot be published until those names are changed where they come from (the results file or the order's sample registry) and the order dataset is released again.",
    ]);
    // The same term in a FullName keeps the agreed behaviour: the FullName is checked against patient codes only.
    const named = await build({ studyCode: "STD901", version: 1, sources: (await sources({ ...NAMES, "ORD901-S001": "Subj-9_D0" })).slice(0, 1) }, pseudonymStore(), CODES, ["subj 9"]);
    expect(named.blockers).toEqual([]);
  });
});

// W4c: order workbooks name the classifier's dropped lipid rows "dropped_rows" (before: "exclusions") and carry the
// lab's QC decisions in two more Metadata columns; the study build reads both kinds of source.
describe("study dataset builder, W4c sources", () => {
  const DROPPED = "DAG(20:0_20:4)+NH4 b"; // on the default drop list
  async function provenanceOf(bytes: Buffer) {
    const { rows } = await read(bytes);
    return Object.fromEntries(rows("Provenance").slice(1).map(([key, value]) => [key, value]));
  }
  async function source(legacyKey: boolean): Promise<StudySource> {
    let bytes = await orderWorkbook("ORD903", [
      { code: "ORD903-S001", fullName: "ORD903-01_plasma", matrix: "plasma" },
      { code: "ORD903-S002", fullName: "ORD903-02_plasma", matrix: "plasma" },
    ], [["PC 16:0_18:1", [100, 200]], [DROPPED, [1, 2]]], "PQC_1", { excluded: ["ORD903-S002"] });
    if (legacyKey) { // a version built before W4c: the same rows under the old key
      const book = new ExcelJS.Workbook();
      await book.xlsx.load(bytes as unknown as Parameters<typeof book.xlsx.load>[0]);
      book.getWorksheet("Provenance")!.eachRow(row => { if (row.getCell(1).value === "dropped_rows") row.getCell(1).value = "exclusions"; });
      bytes = Buffer.from(await book.xlsx.writeBuffer());
    }
    const samples = ["ORD903-S001", "ORD903-S002"].map((code, i) => ({ code, fullName: `ORD903-0${i + 1}_plasma`, patientId: null, day: null, batch: null }));
    return { datasetId: "dataset-ord903-v1", orderCode: "ORD903", version: 1, sha256: digest(bytes), bytes, samples };
  }
  it("reads an order workbook with qc_excluded / qc_exclusion_reason and dropped_rows; the study carries each sample's QC decision", async () => {
    const order = await source(false);
    const { rows: orderRows } = await read(order.bytes);
    expect(orderRows("Metadata")[0]).toEqual(["FullName", "Group1Term", "Group2Term", "ReplicateTerm", "PatientTerm", "TimePointTerm", "qc_excluded", "qc_exclusion_reason"]);
    expect(JSON.parse(String((await provenanceOf(order.bytes)).dropped_rows))).toEqual([DROPPED]);
    const built = await build({ studyCode: "STD903", version: 1, sources: [order] });
    const { rows } = await read(built.bytes);
    // Review ASTR7: the excluded sample stays excluded in the study (with its reason from the list), its data kept.
    expect(rows("Metadata")[0]).toEqual(["FullName", "Group1Term", "Group2Term", "ReplicateTerm", "PatientTerm", "TimePointTerm", "qc_excluded", "qc_exclusion_reason"]);
    expect(rows("Metadata").slice(1).map(row => [row[0], row[6], row[7] ?? null])).toEqual([["ORD903-01_plasma", false, null], ["ORD903-02_plasma", true, "Haemolysed sample"]]);
    expect(rows("Abundance").slice(1).find(row => row[0] === "PC 16:0_18:1")).toEqual(["PC 16:0_18:1", 100, 200]);
    const provenance = await provenanceOf(built.bytes);
    expect(JSON.parse(String(provenance.dropped_rows))).toEqual([DROPPED]);
    expect(provenance).not.toHaveProperty("exclusions");
    expect(provenance).not.toHaveProperty("signatures");
  });
  it("ASTR7: combining orders keeps each source's decision by sample, its reason from the list", async () => {
    const ord903 = await source(false);
    const otherBytes = await orderWorkbook("ORD905", [{ code: "ORD905-S001", fullName: "ORD905-01_plasma", matrix: "plasma" }], [["PC 16:0_18:1", [400]]], "PQC_1", { excluded: ["ORD905-S001"], reason: "injection_failed" });
    const other: StudySource = { datasetId: "dataset-ord905-v1", orderCode: "ORD905", version: 1, sha256: digest(otherBytes), bytes: otherBytes,
      samples: [{ code: "ORD905-S001", fullName: "ORD905-01_plasma", patientId: null, day: null, batch: null }] };
    const built = await build({ studyCode: "STD903", version: 1, sources: [ord903, other] });
    const { rows } = await read(built.bytes);
    expect(rows("Metadata").slice(1).map(row => [row[0], row[6], row[7] ?? null])).toEqual([
      ["ORD903-01_plasma", false, null], ["ORD903-02_plasma", true, "Haemolysed sample"], ["ORD905-01_plasma", true, "Injection failed"],
    ]);
  });
  // Round-2 review ASTR7: one Metadata row per Abundance column, as Nexo's reader (datasets.R) demands.
  async function edited(change: (metadata: ExcelJS.Worksheet) => void): Promise<StudySource> {
    const order = await source(false);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(order.bytes as unknown as Parameters<typeof book.xlsx.load>[0]);
    change(book.getWorksheet("Metadata")!);
    const bytes = Buffer.from(await book.xlsx.writeBuffer());
    return { ...order, bytes, sha256: digest(bytes) };
  }
  it("round 2 ASTR7: a FullName twice in Metadata (excluded, then included) is an error, never an inclusion", async () => {
    const twice = await edited(sheet => { sheet.addRow(["ORD903-02_plasma", "plasma", null, null, "as typed", "as typed", false, null]); });
    await expect(build({ studyCode: "STD903", version: 1, sources: [twice] })).rejects.toThrow(/exactly one row for each Abundance sample column \(twice: ORD903-02_plasma\)/);
  });
  it("round 2 ASTR7: a sample column without its Metadata row is an error, never an inclusion", async () => {
    const missing = await edited(sheet => { sheet.spliceRows(3, 1); });
    await expect(build({ studyCode: "STD903", version: 1, sources: [missing] })).rejects.toThrow(/exactly one row for each Abundance sample column \(missing: ORD903-02_plasma\)/);
  });
  it("round 2: a reason that is not a label of the list, or FALSE with a reason, is refused (nothing goes out as Other)", async () => {
    const odd = await edited(sheet => { sheet.getRow(3).getCell(8).value = "free text of the lab"; });
    await expect(build({ studyCode: "STD903", version: 1, sources: [odd] })).rejects.toThrow(/QC decision of "ORD903-02_plasma" is not TRUE with a reason from the list/);
    const falseWithReason = await edited(sheet => { sheet.getRow(2).getCell(8).value = "Other"; });
    await expect(build({ studyCode: "STD903", version: 1, sources: [falseWithReason] })).rejects.toThrow(/QC decision of "ORD903-01_plasma"/);
  });
  it("round 2: a source built before W4c (no QC decisions) blocks the study until it is rebuilt", async () => {
    const legacyBytes = await orderWorkbook("ORD904", [{ code: "ORD904-S001", fullName: "ORD904-01_plasma", matrix: "plasma" }], [["PC 16:0_18:1", [300]]], "PQC_1", { legacy: true });
    const legacy: StudySource = { datasetId: "dataset-ord904-v1", orderCode: "ORD904", version: 1, sha256: digest(legacyBytes), bytes: legacyBytes,
      samples: [{ code: "ORD904-S001", fullName: "ORD904-01_plasma", patientId: null, day: null, batch: null }] };
    const built = await build({ studyCode: "STD903", version: 1, sources: [await source(false), legacy] });
    expect(built.blockers).toContainEqual(expect.stringMatching(/^ORD904 v1 was built before the lab's QC decisions were written into its workbook/));
  });
  it("still reads the dropped rows of a version built before W4c (Provenance exclusions)", async () => {
    const built = await build({ studyCode: "STD903", version: 1, sources: [await source(true)] });
    expect(JSON.parse(String((await provenanceOf(built.bytes)).dropped_rows))).toEqual([DROPPED]);
  });
});
