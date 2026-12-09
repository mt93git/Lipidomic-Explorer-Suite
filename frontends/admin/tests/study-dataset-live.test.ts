// @vitest-environment node
// Publishing a study dataset in live mode (0048, 0058; review of 2026-12-05): the server builds the workbook with the
// client's pseudonyms, checks it, records the checked digest with the service role (admin.record_checked_workbook,
// data/checked-workbook.ts) and only then uploads it and calls admin.publish_study_dataset, which refuses any other
// bytes. Every read a study can push past PostgREST's max-rows pages by a stable key (here a cap of 2 rows), and
// admin.assign_client_pseudonyms answers the whole map in one JSON value. Synthetic data only.
import { createHash } from "node:crypto";
import ExcelJS from "exceljs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cookies } from "next/headers";
import { getEnvironment } from "@/lib/environment";
import { createAdminClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { recordCheckedWorkbook } from "@/lib/data/checked-workbook";
import { publishStudyDataset } from "@/lib/data/study-datasets";
import { matchSamples, type RegistryEntry } from "@/lib/release";
import { buildDatasetFiles } from "@/lib/release-build";
import { fakePostgrest } from "./helpers/fake-postgrest";

vi.mock("next/headers", () => ({ cookies: vi.fn() }));
vi.mock("@/lib/environment", () => ({ getEnvironment: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: vi.fn() }));
vi.mock("@/lib/session", () => ({ requireWorkspace: vi.fn(async () => session) }));

const session = { userId: "u-operator", displayName: "Lab Operator", role: "Operator", view: "staff", mock: false };
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const CODES = ["ORD901-S001", "ORD901-S002", "ORD901-S003"];

// ORD901's released workbook: three samples injected as <batch>_<n>_<code>, registered with FullNames that name nobody.
async function orderWorkbook() {
  const names = CODES.map((code, i) => `B2026-901_00${i + 1}_${code}`);
  const text = `Sample Name\t${[...names, "PQC_1"].join("\t")}\nSample Type\t${[...names.map(() => "Unknown"), "Quality Control"].join("\t")}\n`
    + `PC 16:0_18:1\t100\t200\t300\t777\nPC(15:0_18:1)_SPLASH.IS\t5000\t5001\t5002\t777\n`;
  const registry: RegistryEntry[] = CODES.map((code, i) => ({ code, full_name: `ORD901-0${i + 1}_plasma`, group1_term: "plasma", group2_term: null, replicate_term: null, patient_term: null, time_point_term: null }));
  const match = matchSamples(names, registry);
  return (await buildDatasetFiles({ sourceText: text, metadata: match.metadata, headerMode: match.headerMode, datasetVersion: "1", sampleCodes: match.sampleCodes, qcExclusions: [] })).full.bytes;
}
async function metadata(bytes: Buffer) {
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(bytes as unknown as Parameters<typeof book.xlsx.load>[0]);
  const rows: unknown[][] = [];
  book.getWorksheet("Metadata")!.eachRow((row, n) => { if (n > 1) rows.push([row.getCell(1).value, row.getCell(5).value, row.getCell(6).value]); });
  return rows;
}

let stored: Map<string, Buffer>;
let uploads: { path: string; bytes: Buffer }[];
let calls: string[];
let tamper: (path: string) => Buffer | undefined;
const rpc = vi.fn();
const storage = {
  from: () => ({
    download: async (path: string) => stored.has(path) ? { data: new Blob([new Uint8Array(stored.get(path)!)]), error: null } : { data: null, error: { message: "Object not found" } },
    upload: async (path: string, bytes: Buffer) => { uploads.push({ path, bytes: Buffer.from(bytes) }); stored.set(path, tamper(path) ?? Buffer.from(bytes)); calls.push("upload"); return { data: { path }, error: null }; },
    remove: async (paths: string[]) => { for (const path of paths) stored.delete(path); return { data: [], error: null }; },
  }),
};

beforeEach(async () => {
  vi.clearAllMocks();
  calls = [];
  uploads = [];
  tamper = () => undefined;
  const source = await orderWorkbook();
  const sourcePath = `client-uuid/ORD901/datasets/${sha(source)}/dataset-v1.xlsx`;
  stored = new Map([[sourcePath, source]]);
  vi.mocked(cookies).mockResolvedValue({ get: () => undefined, set: () => undefined } as never);
  vi.mocked(getEnvironment).mockReturnValue({ mock: false, url: "https://example.supabase.co", anonKey: "public-example" });
  // A cap of 2 rows per answer, as PostgREST's max-rows (1000) would cut a large study.
  const tables = {
    study: [{ id: "study-uuid", client_id: "client-uuid", code: "STD901", title: "Synthetic study" }],
    order: [{ id: "order-uuid", code: "ORD901", archived_at: null, study_id: "study-uuid" }],
    dataset: [{ id: "ds-1", order_id: "order-uuid", version: 1, status: "released", archived_at: null, released_at: "2026-12-01T10:00:00Z", storage_path: sourcePath, sha256: sha(source) }],
    study_dataset: [], dataset_privacy: [], lab_staff: [], aliquot: [], injection: [], batch_version: [], batch: [],
    sample: CODES.map((code, i) => ({ id: `s${i + 1}`, order_id: "order-uuid", sample_code: code, sample_number: i + 1, full_name: `ORD901-0${i + 1}_plasma`, visit_id: `v${i + 1}`, archived_at: null })),
    visit: CODES.map((_, i) => ({ id: `v${i + 1}`, patient_id: `p${i + 1}`, day: i * 7, client_id: "client-uuid" })),
    patient: CODES.map((_, i) => ({ id: `p${i + 1}`, client_id: "client-uuid", code: `SYN-00${i + 1}` })),
  };
  const db = fakePostgrest(tables as never, {}, { maxRows: 2 });
  rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
    calls.push(name);
    // One JSON value, the whole map, however many people (0058).
    if (name === "assign_client_pseudonyms") return { data: Object.fromEntries((args.p_patient_ids as string[]).map(id => [`patient:${id}`, `PX-0${id.slice(1)}`])), error: null };
    if (name === "publish_study_dataset") return { data: "sd-1", error: null };
    return { data: null, error: null };
  });
  vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ rpc, from: db.from }), storage } as never);
  vi.mocked(recordCheckedWorkbook).mockImplementation(async () => { calls.push("record_checked_workbook"); });
});
vi.mock("@/lib/data/checked-workbook", () => ({ recordCheckedWorkbook: vi.fn() }));

describe("live: publishing a study dataset", () => {
  it("pages every sample past the row cap, names each by its pseudonym, records the checked digest, then uploads and publishes it", async () => {
    expect(await publishStudyDataset("STD901")).toEqual({ id: "sd-1", version: 1 });
    // The check is recorded for the bytes read back from Storage after the upload (second review, finding 6).
    expect(calls).toEqual(["assign_client_pseudonyms", "upload", "record_checked_workbook", "publish_study_dataset"]);
    const [upload] = uploads;
    expect(await metadata(upload.bytes)).toEqual([["ORD901-01_plasma", "PX-01", "D0"], ["ORD901-02_plasma", "PX-02", "D7"], ["ORD901-03_plasma", "PX-03", "D14"]]);
    // 0059 (Quick check 5): with the pseudonyms the workbook carries, rechecked by the database at that moment.
    expect(recordCheckedWorkbook).toHaveBeenCalledWith({ userId: "u-operator", studyId: "study-uuid", version: 1, sha256: sha(upload.bytes), pseudonyms: ["PX-01", "PX-02", "PX-03"] });
    expect(rpc).toHaveBeenCalledWith("assign_client_pseudonyms", { p_client_id: "client-uuid", p_patient_ids: ["p1", "p2", "p3"], p_patient_keys: ["syn-001", "syn-002", "syn-003"], p_term_keys: [] });
    expect(rpc).toHaveBeenCalledWith("publish_study_dataset", expect.objectContaining({ p_study_id: "study-uuid", p_expected_version: 1, p_sha256: sha(upload.bytes), p_sample_count: 3 }));
  });

  it("publishes nothing when the server cannot record its check (its upload is removed again)", async () => {
    vi.mocked(recordCheckedWorkbook).mockRejectedValue(new Error("The Admin server cannot record its privacy check; nothing was published."));
    await expect(publishStudyDataset("STD901")).rejects.toThrow(/nothing was published/);
    expect(uploads.every(upload => !stored.has(upload.path))).toBe(true);
    expect(calls).not.toContain("publish_study_dataset");
  });

  it("records nothing and publishes nothing when Storage holds other bytes at the workbook's path than the server built", async () => {
    tamper = path => path.includes("/study-datasets/") ? Buffer.from("other synthetic bytes") : undefined;
    await expect(publishStudyDataset("STD901")).rejects.toThrow(/does not hold the bytes the server built.*nothing was recorded/);
    expect(calls).toEqual(["assign_client_pseudonyms", "upload"]);
    expect(uploads.every(upload => !stored.has(upload.path))).toBe(true);
  });

  // Second review, finding 4: a column that pairs with no registered sample holds the publish; nothing is stored.
  it("publishes nothing, and uploads nothing, when a source column pairs with no registered sample", async () => {
    const db = fakePostgrest({
      study: [{ id: "study-uuid", client_id: "client-uuid", code: "STD901", title: "Synthetic study" }],
      order: [{ id: "order-uuid", code: "ORD901", archived_at: null, study_id: "study-uuid" }],
      dataset: [{ id: "ds-1", order_id: "order-uuid", version: 1, status: "released", archived_at: null, released_at: "2026-12-01T10:00:00Z", storage_path: [...stored.keys()][0], sha256: sha([...stored.values()][0]) }],
      study_dataset: [], dataset_privacy: [], lab_staff: [], aliquot: [], injection: [], batch_version: [], batch: [],
      sample: CODES.map((_, i) => ({ id: `s${i + 1}`, order_id: "order-uuid", sample_code: `ORD901-Z00${i + 1}`, sample_number: i + 1, full_name: `Renamed_${i + 1}`, visit_id: `v${i + 1}`, archived_at: null })),
      visit: CODES.map((_, i) => ({ id: `v${i + 1}`, patient_id: `p${i + 1}`, day: i * 7, client_id: "client-uuid" })),
      patient: CODES.map((_, i) => ({ id: `p${i + 1}`, client_id: "client-uuid", code: `SYN-00${i + 1}` })),
    } as never, {}, { maxRows: 2 });
    vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ rpc, from: db.from }), storage } as never);
    await expect(publishStudyDataset("STD901")).rejects.toThrow(/Not published: 3 of 3 sample columns could not be paired/);
    expect(uploads).toEqual([]);
    expect(calls).not.toContain("publish_study_dataset");
    expect(calls).not.toContain("record_checked_workbook");
  });
});

describe("0059: one person, one pseudonym (Review 7)", () => {
  it("each visit-linked sample's own patient term goes into allocation with its patient", async () => {
    const tables = {
      study: [{ id: "study-uuid", client_id: "client-uuid", code: "STD901", title: "Synthetic study" }],
      order: [{ id: "order-uuid", code: "ORD901", archived_at: null, study_id: "study-uuid" }],
      dataset: [{ id: "ds-1", order_id: "order-uuid", version: 1, status: "released", archived_at: null, released_at: "2026-12-01T10:00:00Z", storage_path: [...stored.keys()][0], sha256: sha([...stored.values()][0]) }],
      study_dataset: [], dataset_privacy: [], lab_staff: [], aliquot: [], injection: [], batch_version: [], batch: [],
      sample: CODES.map((code, i) => ({ id: `s${i + 1}`, order_id: "order-uuid", sample_code: code, sample_number: i + 1, full_name: `ORD901-0${i + 1}_plasma`, visit_id: `v${i + 1}`, patient_term: i === 0 ? "P-31" : null, archived_at: null })),
      visit: CODES.map((_, i) => ({ id: `v${i + 1}`, patient_id: `p${i + 1}`, day: i * 7, client_id: "client-uuid" })),
      patient: CODES.map((_, i) => ({ id: `p${i + 1}`, client_id: "client-uuid", code: `SYN-00${i + 1}` })),
    };
    const db = fakePostgrest(tables as never, {}, { maxRows: 2 });
    vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ rpc, from: db.from }), storage } as never);
    expect(await publishStudyDataset("STD901")).toEqual({ id: "sd-1", version: 1 });
    expect(rpc).toHaveBeenCalledWith("assign_client_pseudonyms", { p_client_id: "client-uuid", p_patient_ids: ["p1", "p2", "p3", "p1"], p_patient_keys: ["syn-001", "syn-002", "syn-003", "patient:31"], p_term_keys: [] });
  });
});

describe("the server's record of a checked workbook (data/checked-workbook.ts)", () => {
  it("0059: sends the pseudonyms the workbook carries; a collision the database finds now is the build's refusal, in the lab's words", async () => {
    const actual = await vi.importActual<typeof import("@/lib/data/checked-workbook")>("@/lib/data/checked-workbook");
    const message = "PX-02 is how this client also writes a patient code or patient term of its own (P.X 002): the client could take one person for another. Change that code or term in Admin (Patients or the order's sample registry) and build again.";
    const serviceRpc = vi.fn(async () => ({ data: null, error: { code: "PX409", message } }));
    vi.mocked(createServiceClient).mockReturnValue({ rpc: serviceRpc } as never);
    await expect(actual.recordCheckedWorkbook({ userId: "u-operator", studyId: "study-uuid", version: 1, sha256: "a".repeat(64), pseudonyms: ["PX-01", "PX-02"] })).rejects.toThrow(`Not published: ${message}`);
    expect(serviceRpc).toHaveBeenCalledWith("record_checked_workbook", expect.objectContaining({ p_pseudonyms: ["PX-01", "PX-02"] }));
    await expect(actual.recordCheckedWorkbook({ userId: "u-operator", orderId: "order-uuid", version: 1, sha256: "a".repeat(64), analysisSha256: "b".repeat(64), companionSha256: "c".repeat(64), pseudonyms: ["PX-02"] })).rejects.toThrow(`Not built: ${message}`);
  });

  it("calls admin.record_checked_workbook with the service role; refuses when the service key is not configured", async () => {
    const actual = await vi.importActual<typeof import("@/lib/data/checked-workbook")>("@/lib/data/checked-workbook");
    const serviceRpc = vi.fn(async () => ({ data: "chk", error: null }));
    vi.mocked(createServiceClient).mockReturnValue({ rpc: serviceRpc } as never);
    await actual.recordCheckedWorkbook({ userId: "u-operator", orderId: "order-uuid", version: 2, sha256: "a".repeat(64), analysisSha256: "b".repeat(64), companionSha256: "c".repeat(64), pseudonyms: [], resultFileId: "rf-uuid" });
    // 0073 (review of 0072, ASTR6): an order's check names the results file it was built from.
    expect(serviceRpc).toHaveBeenCalledWith("record_checked_workbook", {
      p_user: "u-operator", p_order_id: "order-uuid", p_study_id: null, p_version: 2, p_sha256: "a".repeat(64), p_analysis_sha256: "b".repeat(64), p_companion_sha256: "c".repeat(64), p_pseudonyms: [],
      p_result_file_id: "rf-uuid", p_qc_exclusions: null, // 0080: an order build passes the list it wrote
      p_qc_samples: null, p_qc_contract: 1, // 0081 (ASTR4): and the samples the workbook holds; every check names the catalogue contract
    });
    serviceRpc.mockResolvedValueOnce({ data: null, error: { message: "a checked workbook is recorded for a lab writer only" } } as never);
    await expect(actual.recordCheckedWorkbook({ userId: "u-x", studyId: "study-uuid", version: 1, sha256: "a".repeat(64), pseudonyms: [] })).rejects.toThrow(/lab writer only.*Nothing was published/);
    vi.mocked(createServiceClient).mockReturnValue(null);
    await expect(actual.recordCheckedWorkbook({ userId: "u-operator", studyId: "study-uuid", version: 1, sha256: "a".repeat(64), pseudonyms: [] })).rejects.toThrow(/service key is not configured/);
  });
});
