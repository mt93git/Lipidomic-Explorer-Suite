// The study dataset builder (0048): from two released order workbooks (built here by the release writer from synthetic
// SCIEX text), one workbook in the dataset v1 format Nexo's API reads (frontends/nexo-api/datasets.R api_dataset_read):
// the union of lipids, every source's samples, Metadata's six columns with PatientTerm/TimePointTerm (Nexo's
// PatientNumber/TimePoint) from the samples' visits, Batch and SourceOrder in Provenance. Synthetic data only.
import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { matchSamples, type RegistryEntry } from "@/lib/release";
import { buildDatasetFiles, digest } from "@/lib/release-build";
import { buildStudyWorkbook, type StudySource, type StudySourceSample } from "@/lib/study-dataset-build";

// One order's released workbook: Unknown samples named <batch>_<n>_<code>, a pooled QC named like every order's.
async function orderWorkbook(orderCode: string, samples: { code: string; fullName: string; matrix: string }[], lipids: [string, (number | null)[]][]) {
  const names = samples.map((sample, i) => `B2026-9${orderCode.slice(-2)}_00${i + 1}_${sample.code}`);
  const columns = [...names, "PQC_1"];
  const types = [...names.map(() => "Unknown"), "Quality Control"];
  const cell = (value: number | null) => value === null ? "N/A" : String(value);
  const rows = [...lipids, ["PC(15:0_18:1)_SPLASH.IS", samples.map((_, i) => 5000 + i)] as [string, (number | null)[]]]
    .map(([name, values]) => `${name}\t${[...values, 777].map(cell).join("\t")}`);
  const text = `Sample Name\t${columns.join("\t")}\nSample Type\t${types.join("\t")}\n${rows.join("\n")}\n`;
  const registry: RegistryEntry[] = samples.map(sample => ({ code: sample.code, full_name: sample.fullName, group1_term: sample.matrix, group2_term: null, replicate_term: null, patient_term: "as typed", time_point_term: "as typed" }));
  const match = matchSamples(names, registry);
  const built = await buildDatasetFiles({ sourceText: text, metadata: match.metadata, headerMode: match.headerMode, datasetVersion: "1" });
  return built.full.bytes;
}

async function sources(): Promise<StudySource[]> {
  const a = await orderWorkbook("ORD901", [
    { code: "ORD901-S001", fullName: "SYN-001_D0_plasma", matrix: "plasma" },
    { code: "ORD901-S002", fullName: "SYN-002_D7_plasma", matrix: "plasma" },
  ], [["PC 16:0_18:1", [100, 200]], ["SM 18:1;O2/16:0", [0, null]]]);
  const b = await orderWorkbook("ORD902", [
    { code: "ORD902-S001", fullName: "SYN-001_D14_plasma", matrix: "plasma" },
    { code: "ORD902-S002", fullName: "Unlinked_plasma", matrix: "plasma" },
    { code: "ORD902-S003", fullName: "SYN-003_pending_plasma", matrix: "plasma" },
  ], [["SM 18:1;O2/16:0", [30, 40, 50]], ["CE 18:2", [1.5, null, 2.5]]]);
  const links: Record<string, Omit<StudySourceSample, "code" | "fullName">> = {
    "ORD901-S001": { patient: "SYN-001", day: 0, batch: "B2026-031" },
    "ORD901-S002": { patient: "SYN-002", day: 7, batch: null },
    "ORD902-S001": { patient: "SYN-001", day: 14, batch: "B2026-032" },
    "ORD902-S002": { patient: null, day: null, batch: null },     // no visit
    "ORD902-S003": { patient: "SYN-003", day: null, batch: null }, // a tube with its day pending
  };
  const samples = (codes: [string, string][]) => codes.map(([code, fullName]) => ({ code, fullName, ...links[code] }));
  return [
    { datasetId: "dataset-ord901-v1", orderCode: "ORD901", version: 1, sha256: digest(a), bytes: a,
      samples: samples([["ORD901-S001", "SYN-001_D0_plasma"], ["ORD901-S002", "SYN-002_D7_plasma"]]) },
    { datasetId: "dataset-ord902-v2", orderCode: "ORD902", version: 2, sha256: digest(b), bytes: b, replaces: { datasetId: "dataset-ord902-v1", version: 1 },
      samples: samples([["ORD902-S001", "SYN-001_D14_plasma"], ["ORD902-S002", "Unlinked_plasma"], ["ORD902-S003", "SYN-003_pending_plasma"]]) },
  ];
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
  it("writes one dataset v1 workbook: lipid union, every source's samples, PatientTerm/TimePointTerm from visits, Batch and SourceOrder", async () => {
    const built = await buildStudyWorkbook({ studyCode: "STD901", version: 2, sources: await sources() });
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
    expect(headers).toEqual(["SYN-001_D0_plasma", "SYN-002_D7_plasma", "SYN-001_D14_plasma", "Unlinked_plasma", "SYN-003_pending_plasma"]);
    const metadata = rows("Metadata");
    expect(metadata[0]).toEqual(["FullName", "Group1Term", "Group2Term", "ReplicateTerm", "PatientTerm", "TimePointTerm"]);
    expect(metadata.slice(1).map(row => row[0])).toEqual(headers);

    // The union of lipids, first seen first; values copied as they are; a lipid an order did not measure is empty.
    const cells = Object.fromEntries(abundance.slice(1).map(([name, ...values]) => [name, values.map(value => value ?? null)]));
    expect(Object.keys(cells)).toEqual(["PC 16:0_18:1", "SM 18:1;O2/16:0", "CE 18:2"]);
    expect(cells["PC 16:0_18:1"]).toEqual([100, 200, null, null, null]);
    expect(cells["SM 18:1;O2/16:0"]).toEqual([0, null, 30, 40, 50]);
    expect(cells["CE 18:2"]).toEqual([null, null, 1.5, null, 2.5]);

    // PatientTerm = the visit's patient, TimePointTerm = D<day>; no visit: both empty; day pending: TimePoint empty.
    // Nexo maps PatientTerm → PatientNumber and TimePointTerm → TimePoint (api_dataset_mappings).
    const follow = metadata.slice(1).map(row => [row[0], row[1], row[4] ?? "", row[5] ?? ""]);
    expect(follow).toEqual([
      ["SYN-001_D0_plasma", "plasma", "SYN-001", "D0"],
      ["SYN-002_D7_plasma", "plasma", "SYN-002", "D7"],
      ["SYN-001_D14_plasma", "plasma", "SYN-001", "D14"],
      ["Unlinked_plasma", "plasma", "", ""],
      ["SYN-003_pending_plasma", "plasma", "SYN-003", ""],
    ]);
    // Batch (Admin's batch, else the order code) and SourceOrder per sample, and the sources with what they replace.
    expect(JSON.parse(String(provenance.study_samples))).toEqual([
      { FullName: "SYN-001_D0_plasma", SampleCode: "ORD901-S001", SourceOrder: "ORD901", Batch: "B2026-031", PatientNumber: "SYN-001", TimePoint: "D0" },
      { FullName: "SYN-002_D7_plasma", SampleCode: "ORD901-S002", SourceOrder: "ORD901", Batch: "ORD901", PatientNumber: "SYN-002", TimePoint: "D7" },
      { FullName: "SYN-001_D14_plasma", SampleCode: "ORD902-S001", SourceOrder: "ORD902", Batch: "B2026-032", PatientNumber: "SYN-001", TimePoint: "D14" },
      { FullName: "Unlinked_plasma", SampleCode: "ORD902-S002", SourceOrder: "ORD902", Batch: "ORD902", PatientNumber: "", TimePoint: "" },
      { FullName: "SYN-003_pending_plasma", SampleCode: "ORD902-S003", SourceOrder: "ORD902", Batch: "ORD902", PatientNumber: "SYN-003", TimePoint: "" },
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
      "Patient is missing for 1 of 5 samples (ORD902-S002). Nexo cannot open a study dataset where only some samples have a patient: link these samples to a visit first.",
      "Day is missing for 2 of 5 samples (ORD902-S002, ORD902-S003). Nexo cannot open a study dataset where only some samples have a day: give these samples a visit with a known day first.",
    ]);
  });

  it("a study whose samples all have a visit and a day has nothing blocking; a wrong digest or a header in two orders stops the build", async () => {
    const [a, b] = await sources();
    const built = await buildStudyWorkbook({ studyCode: "STD901", version: 1, sources: [a] });
    expect(built.blockers).toEqual([]);
    expect({ samples: built.samples, lipids: built.lipids }).toEqual({ samples: 2, lipids: 2 });
    await expect(buildStudyWorkbook({ studyCode: "STD901", version: 1, sources: [{ ...a, sha256: "0".repeat(64) }] })).rejects.toThrow(/ORD901 v1 does not match/);
    await expect(buildStudyWorkbook({ studyCode: "STD901", version: 2, sources: [a, { ...a, orderCode: "ORD903", datasetId: "dataset-ord903-v1" }] })).rejects.toThrow(/SYN-001_D0_plasma.*ORD901 and ORD903/);
    expect(b.samples).toHaveLength(3);
  });
});
