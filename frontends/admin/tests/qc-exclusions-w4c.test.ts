// @vitest-environment node
// W4c (risk 25, F3 of the staging run): the lab's QC exclusions reach the client's frozen workbook (Metadata qc_excluded /
// qc_exclusion_reason, one row per sample). Since the review's round 1 (0080) the reason written is a label of the closed
// list (qc-public-reason.ts), never the lab's note (ASTR1); the stored workbook is checked again at sign time, and a
// missing workbook or Metadata sheet is refused (ASTR13); the exclusion changes no other cell (ASTR12). Demo seam end to
// end, the live sign, and the pure rules. Synthetic data only.
import { readFileSync } from "node:fs";
import ExcelJS from "exceljs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cookies } from "next/headers";
import { getEnvironment } from "@/lib/environment";
import { createAdminClient } from "@/lib/supabase/server";
import { addExclusion } from "@/lib/data/qc-review";
import { buildDataset, getDataset, listDatasets, readAnalysisWorkbook, readDatasetWorkbook, signDataset } from "@/lib/data/release";
import { storeDemoWorkbook } from "@/lib/data/demo-store";
import { matchSamples, type RegistryEntry } from "@/lib/release";
import { buildDatasetFiles, digest } from "@/lib/release-build";
import { storedWorkbookQcProblem } from "@/lib/qc-exclusion-reason";
import { QC_PUBLIC_REASONS, qcPublicReasonLabels, type QcPublicReason } from "@/lib/qc-public-reason";
import { fakePostgrest } from "./helpers/fake-postgrest";

vi.mock("next/headers", () => ({ cookies: vi.fn() }));
vi.mock("@/lib/environment", () => ({ getEnvironment: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/session", () => ({ requireWorkspace: vi.fn(async () => session) }));
vi.mock("@/lib/data/notifications", () => ({ notify: vi.fn(), requesterOf: vi.fn() }));

let session = { userId: "example-staff", displayName: "Demo Operator", role: "Operator", view: "staff", mock: true };
const jar = new Map<string, string>();
beforeEach(() => {
  vi.clearAllMocks();
  jar.clear();
  session = { userId: "example-staff", displayName: "Demo Operator", role: "Operator", view: "staff", mock: true };
  vi.mocked(cookies).mockResolvedValue({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    set: (name: string, value: string) => { jar.set(name, value); },
  } as never);
});

async function metadataRows(bytes: Buffer) {
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(bytes as unknown as Parameters<typeof book.xlsx.load>[0]);
  const sheet = book.getWorksheet("Metadata")!;
  const width = sheet.getRow(1).cellCount;
  const rows: unknown[][] = [];
  sheet.eachRow(row => { rows.push(Array.from({ length: width }, (_, i) => row.getCell(i + 1).value ?? null)); });
  return rows;
}

describe("the list", () => {
  it("is closed and neutral: five reasons, codes and labels", () => {
    expect(QC_PUBLIC_REASONS.map(code => qcPublicReasonLabels[code])).toEqual(["Failed quality control", "Injection failed", "Haemolysed sample", "Insufficient material", "Other"]);
  });
  // Round-2 review ASTR14: the Admin server's list is the versioned contract the database, the writer and Nexo share.
  it("is the versioned catalogue contract (qc-public-reasons.v1.json), code for code and label for label", () => {
    const contract = JSON.parse(readFileSync(new URL("../../../packages/admin-ingest/qc-public-reasons.v1.json", import.meta.url), "utf8")) as { version: number; reasons: { code: string; label: string }[] };
    expect(contract.version).toBe(1);
    expect([...QC_PUBLIC_REASONS]).toEqual(contract.reasons.map(item => item.code));
    expect(QC_PUBLIC_REASONS.map(code => qcPublicReasonLabels[code])).toEqual(contract.reasons.map(item => item.label));
  });
});

describe("demo seam", () => {
  beforeEach(() => vi.mocked(getEnvironment).mockReturnValue({ mock: true, url: "", anonKey: "" }));
  it("the frozen workbook carries qc_excluded TRUE/FALSE and the label of the list, never the lab's note; the analysis file too", async () => {
    await addExclusion({ orderCode: "ORD048", sampleId: "ORD048-S002", reason: "Synthetic note: P-31 tube thawed 2026-12-09", publicReason: "haemolysed" });
    const built = await buildDataset({ orderId: "ORD048" });
    const { dataset } = (await getDataset(built.datasetId))!;
    for (const bytes of [(await readDatasetWorkbook(dataset)).bytes, (await readAnalysisWorkbook(dataset)).bytes]) {
      const rows = await metadataRows(bytes);
      expect(rows[0]).toEqual(["FullName", "Group1Term", "Group2Term", "ReplicateTerm", "PatientTerm", "TimePointTerm", "qc_excluded", "qc_exclusion_reason"]);
      expect(rows).toHaveLength(41); // 40 samples, every one kept
      expect(rows[1].slice(6)).toEqual([false, null]); // Sample_001: included
      expect(rows[2].slice(6)).toEqual([true, "Haemolysed sample"]); // Sample_002: excluded, with the label of the list
      expect(rows.slice(3).every(row => row[6] === false && row[7] === null)).toBe(true);
      expect(JSON.stringify(rows)).not.toMatch(/Synthetic note|2026-12-09/);
    }
  });
  it("refuses to sign a version whose stored workbook carries a reason outside the list (checked again at sign time)", async () => {
    session = { ...session, userId: "example-reviewer-a", displayName: "Demo Reviewer A", role: "Admin" };
    await addExclusion({ orderCode: "ORD056", sampleId: "ORD056-S002", reason: "Synthetic note", publicReason: "injection_failed" });
    const built = await buildDataset({ orderId: "ORD056" });
    const { dataset } = (await getDataset(built.datasetId))!;
    // The stored bytes now say what free text could say.
    const bytes = (await readDatasetWorkbook(dataset)).bytes;
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(bytes as unknown as Parameters<typeof book.xlsx.load>[0]);
    book.getWorksheet("Metadata")!.getCell("H3").value = "Thawed 12 Dec";
    storeDemoWorkbook(dataset.full.sha256, Buffer.from(await book.xlsx.writeBuffer()));
    await expect(signDataset({ datasetId: built.datasetId, role: "reviewed", note: null, actorId: "example-reviewer-a" }))
      .rejects.toThrow(/^Dataset v1 cannot be signed: the QC decision of ORD056-S002 is not TRUE with a reason from the list/);
    expect((await getDataset(built.datasetId))!.dataset.signatures).toEqual([]);
  });
  it("ASTR13: refuses to sign a version whose stored workbook is gone (the demo server restarted), instead of skipping the check", async () => {
    session = { ...session, userId: "example-reviewer-a", displayName: "Demo Reviewer A", role: "Admin" };
    const built = await buildDataset({ orderId: "ORD056" });
    const { dataset } = (await getDataset(built.datasetId))!;
    storeDemoWorkbook(dataset.full.sha256, Buffer.alloc(0));
    await expect(signDataset({ datasetId: built.datasetId, role: "reviewed", note: null, actorId: "example-reviewer-a" }))
      .rejects.toThrow("Dataset v1 cannot be signed: its stored workbook is missing. Build a new version, then sign that one.");
  });
});

// A dataset v1 workbook built by the release writer from synthetic SCIEX text, with one excluded sample.
async function syntheticWorkbook(reason: QcPublicReason) {
  const names = ["B2026-901_001_ORD901-S001", "B2026-901_002_ORD901-S002"];
  const text = `Sample Name\t${names.join("\t")}\nSample Type\tUnknown\tUnknown\nPC 16:0_18:1\t100\t200\n`;
  const registry: RegistryEntry[] = ["ORD901-S001", "ORD901-S002"].map((code, i) => ({ code, full_name: `Ctrl_${i + 1}`, group1_term: "Control", group2_term: null, replicate_term: null, patient_term: null, time_point_term: null }));
  const match = matchSamples(names, registry);
  const built = await buildDatasetFiles({ sourceText: text, metadata: match.metadata, headerMode: match.headerMode, datasetVersion: "1", sampleCodes: match.sampleCodes,
    qcExclusions: [{ sampleName: names[1], reason }] });
  return built.full.bytes;
}

async function sheet(bytes: Buffer, name: string) {
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(bytes as unknown as Parameters<typeof book.xlsx.load>[0]);
  const rows: unknown[][] = [];
  book.getWorksheet(name)!.eachRow({ includeEmpty: true }, row => rows.push((row.values as unknown[]).slice(1)));
  return rows;
}
async function edited(bytes: Buffer, edit: (book: ExcelJS.Workbook) => void) {
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(bytes as unknown as Parameters<typeof book.xlsx.load>[0]);
  edit(book);
  return Buffer.from(await book.xlsx.writeBuffer());
}

describe("ASTR12: the exclusion changes no value", () => {
  // Round 2: with an internal standard and a QC injection of known values, each sheet read from the file that holds it
  // (Abundance and Metadata in the analysis file, Internal_Standards and QC_Injections in the companion): a sheet that
  // went missing, or lost a value, fails here instead of reading as null on both sides.
  it("Abundance, Internal_Standards, QC_Injections and the six Metadata columns are the same cell by cell with and without it", async () => {
    const names = ["B2026-901_001_ORD901-S001", "B2026-901_002_ORD901-S002"];
    const text = `Sample Name\t${names.join("\t")}\tPQC_1\nSample Type\tUnknown\tUnknown\tQuality Control\nPC 16:0_18:1\t100\t200\t150\nPE 18:0_20:4\t30.5\t0\t12.25\nPC(15:0_18:1)_SPLASH.IS\t5000\t5001\t4999\n`;
    const registry: RegistryEntry[] = ["ORD901-S001", "ORD901-S002"].map((code, i) => ({ code, full_name: `Ctrl_${i + 1}`, group1_term: "Control", group2_term: null, replicate_term: null, patient_term: null, time_point_term: null }));
    const match = matchSamples(names, registry);
    const build = (qcExclusions: { sampleName: string; reason: QcPublicReason }[]) => buildDatasetFiles({ sourceText: text, metadata: match.metadata, headerMode: match.headerMode, datasetVersion: "1", sampleCodes: match.sampleCodes, qcExclusions });
    const without = await build([]), withIt = await build([{ sampleName: names[1], reason: "injection_failed" }]);
    const holder = { Abundance: "analysis", Internal_Standards: "companion", QC_Injections: "companion" } as const;
    const expected = {
      Abundance: [["Lipid", "Ctrl_1", "Ctrl_2"], ["PC 16:0_18:1", 100, 200], ["PE 18:0_20:4", 30.5, 0]],
      Internal_Standards: [["Lipid", "Ctrl_1", "Ctrl_2"], ["PC(15:0_18:1)_SPLASH.IS", 5000, 5001]],
      QC_Injections: [["Lipid", "PQC_1"], ["PC 16:0_18:1", 150], ["PE 18:0_20:4", 12.25], ["PC(15:0_18:1)_SPLASH.IS", 4999]],
    };
    for (const [name, file] of Object.entries(holder) as [keyof typeof holder, "analysis" | "companion"][]) {
      for (const built of [withIt, without]) {
        expect(await sheet(built[file].bytes, name), `${name} in the ${file} file`).toEqual(expected[name]);
        expect(await sheet(built.full.bytes, name), `${name} in the combined workbook`).toEqual(expected[name]);
      }
    }
    const six = (rows: unknown[][]) => rows.map(row => Array.from({ length: 6 }, (_, i) => row[i] ?? null));
    expect(six(await sheet(withIt.analysis.bytes, "Metadata"))).toEqual(six(await sheet(without.analysis.bytes, "Metadata")));
    expect((await sheet(withIt.analysis.bytes, "Metadata")).map(row => [row[6], row[7] ?? null])).toEqual([["qc_excluded", "qc_exclusion_reason"], [false, null], [true, "Injection failed"]]);
  });
});

describe("stored workbook check", () => {
  it("accepts TRUE with a label of the list and FALSE without a reason", async () => {
    expect(await storedWorkbookQcProblem(await syntheticWorkbook("haemolysed"))).toBeNull();
  });
  it("refuses free text, a flag other than TRUE/FALSE, TRUE without a reason and FALSE with one, naming the sample code", async () => {
    const good = await syntheticWorkbook("other");
    const say = (sample: string) => `the QC decision of ${sample} is not TRUE with a reason from the list or FALSE without one: only reasons from the list reach the client.`;
    expect(await storedWorkbookQcProblem(await edited(good, book => { book.getWorksheet("Metadata")!.getCell("H3").value = "Haemolysed on 2026-12-09"; }))).toBe(say("ORD901-S002"));
    expect(await storedWorkbookQcProblem(await edited(good, book => { book.getWorksheet("Metadata")!.getCell("G3").value = "yes"; }))).toBe(say("ORD901-S002"));
    expect(await storedWorkbookQcProblem(await edited(good, book => { book.getWorksheet("Metadata")!.getCell("G3").value = null; }))).toBe(say("ORD901-S002"));
    expect(await storedWorkbookQcProblem(await edited(good, book => { book.getWorksheet("Metadata")!.getCell("H3").value = null; }))).toBe(say("ORD901-S002"));
    expect(await storedWorkbookQcProblem(await edited(good, book => { book.getWorksheet("Metadata")!.getCell("H2").value = "Other"; }))).toBe(say("ORD901-S001"));
  });
  it("ASTR13: a missing workbook, an unreadable one, one without Metadata or with another header is not a historical workbook", async () => {
    expect(await storedWorkbookQcProblem(null)).toBe("its stored workbook is missing.");
    expect(await storedWorkbookQcProblem(Buffer.alloc(0))).toBe("its stored workbook is missing.");
    expect(await storedWorkbookQcProblem(Buffer.from("not a workbook"))).toBe("its stored workbook cannot be read.");
    const empty = new ExcelJS.Workbook();
    empty.addWorksheet("Abundance");
    expect(await storedWorkbookQcProblem(Buffer.from(await empty.xlsx.writeBuffer()))).toBe("its stored workbook has no Metadata sheet.");
    const good = await syntheticWorkbook("other");
    expect(await storedWorkbookQcProblem(await edited(good, book => { const m = book.getWorksheet("Metadata")!; m.getCell("G1").value = null; m.getCell("H1").value = null; m.getCell("F1").value = "Day"; })))
      .toBe("its Metadata sheet does not have the dataset v1 columns.");
  });
  // Round-2 review ASTR13: checked as Nexo reads it, not by the header alone; a version built before W4c is not inferred.
  it("round 2 ASTR13: a six-column workbook (built before W4c) is refused, not taken as 'nothing excluded'", async () => {
    const good = await syntheticWorkbook("other");
    const six = await edited(good, book => { book.getWorksheet("Metadata")!.spliceColumns(7, 2); });
    expect(await storedWorkbookQcProblem(six)).toBe("it was built before the lab's QC decisions were written into its workbook.");
  });
  it("round 2 ASTR13: the eight-column header with no rows, a row missing, a row twice or a row for no column is refused", async () => {
    const good = await syntheticWorkbook("other");
    const rows = "its Metadata sheet does not hold exactly one row for each Abundance sample column";
    expect(await storedWorkbookQcProblem(await edited(good, book => { const m = book.getWorksheet("Metadata")!; for (const r of [2, 3]) for (let c = 1; c <= 8; c++) m.getCell(r, c).value = null; }))).toBe(`${rows} (missing: Ctrl_1 and Ctrl_2).`);
    expect(await storedWorkbookQcProblem(await edited(good, book => { book.getWorksheet("Metadata")!.spliceRows(3, 1); }))).toBe(`${rows} (missing: Ctrl_2).`);
    expect(await storedWorkbookQcProblem(await edited(good, book => { book.getWorksheet("Metadata")!.addRow(["Ctrl_2", "Control", null, null, null, null, false, null]); }))).toBe(`${rows} (twice: Ctrl_2).`);
    expect(await storedWorkbookQcProblem(await edited(good, book => { book.getWorksheet("Metadata")!.getCell("A3").value = "Ctrl_9"; }))).toBe(`${rows} (missing: Ctrl_2; not in Abundance: Ctrl_9).`);
  });
  it("round 2 ASTR13: the sheets, the Abundance columns, the Internal_Standards columns and the format are checked", async () => {
    const good = await syntheticWorkbook("other");
    expect(await storedWorkbookQcProblem(await edited(good, book => { book.removeWorksheet(book.getWorksheet("QC_Injections")!.id); })))
      .toBe("its stored workbook does not have the dataset v1 sheets (Abundance, Metadata, Internal_Standards, QC_Injections, Provenance) in this order.");
    expect(await storedWorkbookQcProblem(await edited(good, book => { book.getWorksheet("Abundance")!.getCell("C1").value = "Ctrl_1"; })))
      .toBe("its Abundance sheet does not start with Lipid followed by unique, nonblank sample columns.");
    expect(await storedWorkbookQcProblem(await edited(good, book => { book.getWorksheet("Internal_Standards")!.getCell("C1").value = "Other_2"; })))
      .toBe("its Internal_Standards sheet does not have the Abundance sample columns.");
    expect(await storedWorkbookQcProblem(await edited(good, book => { book.getWorksheet("Provenance")!.eachRow(row => { if (row.getCell(1).value === "dataset_format") row.getCell(2).value = 2; }); })))
      .toBe("its Provenance does not state dataset_format 1.");
  });
});

describe("live seam", () => {
  const rpc = vi.fn();
  const download = vi.fn();
  let stored: Buffer;
  const tables = () => ({
    dataset: [{ id: "ds-1", order_id: "order-uuid", client_id: "client-uuid", version: 3, status: "built", storage_path: "client-uuid/ORD901/datasets/x/dataset-v3.xlsx", sha256: digest(stored) }],
    dataset_privacy: [{ dataset_id: "ds-1", pseudonymised: true }],
    checked_workbook: [{ id: "cw-1", order_id: "order-uuid", version: 3, sha256: digest(stored), identifier_scan: 1 }],
    patient: [{ id: "p-1", client_id: "client-uuid", code: "SYN-031" }],
    sample: [{ id: "s-1", client_id: "client-uuid", patient_term: "Mouse alpha" }],
  });
  beforeEach(() => {
    rpc.mockReset(); download.mockReset();
    session = { userId: "u-admin", displayName: "Lab Admin", role: "Admin", view: "staff", mock: false };
    vi.mocked(getEnvironment).mockReturnValue({ mock: false, url: "https://example.supabase.co", anonKey: "public-example" });
    download.mockImplementation(async () => ({ data: new Blob([new Uint8Array(stored)]), error: null }));
  });
  const connect = () => {
    const db = fakePostgrest(tables());
    vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ rpc, from: db.from }), storage: { from: () => ({ download }) } } as never);
  };
  it("signs a version whose reasons are from the list (the stored workbook is read and checked first)", async () => {
    stored = await syntheticWorkbook("haemolysed");
    connect();
    rpc.mockResolvedValue({ data: "sig-1", error: null });
    await signDataset({ datasetId: "ds-1", role: "reviewed", note: null });
    expect(download).toHaveBeenCalledWith("client-uuid/ORD901/datasets/x/dataset-v3.xlsx");
    expect(rpc).toHaveBeenCalledWith("sign_dataset", { p_dataset_id: "ds-1", p_role: "reviewed", p_note: null });
  });
  it("refuses to sign, before calling sign_dataset, when a reason is not from the list", async () => {
    stored = await edited(await syntheticWorkbook("other"), book => { book.getWorksheet("Metadata")!.getCell("H3").value = "Same person as syn-031"; });
    connect();
    await expect(signDataset({ datasetId: "ds-1", role: "reviewed", note: null })).rejects.toThrow("Dataset v3 cannot be signed: the QC decision of ORD901-S002 is not TRUE with a reason from the list");
    expect(rpc).not.toHaveBeenCalled();
  });
  it("ASTR13: refuses to sign a version without a stored workbook on record, or whose workbook has no Metadata sheet", async () => {
    const empty = new ExcelJS.Workbook();
    empty.addWorksheet("Abundance");
    stored = Buffer.from(await empty.xlsx.writeBuffer());
    connect();
    await expect(signDataset({ datasetId: "ds-1", role: "reviewed", note: null })).rejects.toThrow("Dataset v3 cannot be signed: its stored workbook has no Metadata sheet.");
    const db = fakePostgrest({ ...tables(), dataset: [{ ...tables().dataset[0], storage_path: null }] });
    vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ rpc, from: db.from }), storage: { from: () => ({ download }) } } as never);
    await expect(signDataset({ datasetId: "ds-1", role: "reviewed", note: null })).rejects.toThrow("Dataset v3 cannot be signed: it has no stored workbook on record.");
    expect(rpc).not.toHaveBeenCalled();
  });
  it("refuses to sign a version whose stored workbook does not match its recorded digest", async () => {
    stored = await syntheticWorkbook("haemolysed");
    connect();
    download.mockImplementation(async () => ({ data: new Blob([new Uint8Array([1, 2, 3])]), error: null }));
    await expect(signDataset({ datasetId: "ds-1", role: "reviewed", note: null })).rejects.toThrow(/does not match the digest recorded/);
    expect(rpc).not.toHaveBeenCalled();
  });
});
