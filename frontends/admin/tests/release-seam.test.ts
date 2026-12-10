// @vitest-environment node
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import ExcelJS from "exceljs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cookies } from "next/headers";
import { getEnvironment } from "@/lib/environment";
import { createAdminClient } from "@/lib/supabase/server";
import { listOrders } from "@/lib/data/orders";
import {
  DataError, buildDataset, getDataset, getReleasePolicy, listDatasets, listReleaseOrders, readDatasetWorkbook, releaseDataset, setReleasePolicy, signDataset, supersedeDataset, withdrawDataset,
} from "@/lib/data/release";
import { demoDefaultPolicy } from "@/lib/release-demo";
import { fakePostgrest } from "./helpers/fake-postgrest";
import { recordCheckedWorkbook } from "@/lib/data/checked-workbook";
import { samplePairsOf } from "@/lib/release";
import { unknownSampleNames } from "@/lib/release-build";

vi.mock("next/headers", () => ({ cookies: vi.fn() }));
vi.mock("@/lib/environment", () => ({ getEnvironment: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/session", () => ({ requireWorkspace: vi.fn(async () => session) }));
vi.mock("@/lib/data/checked-workbook", () => ({ recordCheckedWorkbook: vi.fn(async () => undefined) }));

let session = { userId: "example-staff", displayName: "Demo Operator", role: "Operator", view: "staff", mock: true };
const live = { mock: false, url: "https://example.supabase.co", anonKey: "public-example" };
const sha = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const sourceText = readFileSync(new URL("../e2e/fixtures/sciex-synthetic.txt", import.meta.url), "utf8");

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

describe("demo seam: the whole release flow in memory, per browser", () => {
  beforeEach(() => vi.mocked(getEnvironment).mockReturnValue({ mock: true, url: "", anonKey: "" }));
  it("builds for an order at Processed, takes two demo signers, releases a version the pipeline shows, then withdraws", async () => {
    const orders = await listReleaseOrders();
    expect(orders.find(order => order.code === "ORD048")).toMatchObject({ id: "ORD048", clientName: "Example Atlas", stage: 7, versions: [] });
    expect(orders.map(order => order.code)).not.toContain("ORD041"); // Registered: no results file yet

    const built = await buildDataset({ orderId: "ORD048" });
    expect(built.version).toBe(1);
    expect(built.datasetId).toMatch(UUID);
    const view = (await getDataset(built.datasetId))!;
    expect(view.dataset).toMatchObject({ orderCode: "ORD048", clientName: "Example Atlas", version: 1, status: "built", builtBy: "Demo Operator", signatures: [], projectId: null });
    expect(view.dataset.full.sheets).toEqual(["Abundance", "Metadata", "Internal_Standards", "QC_Injections", "Provenance"]);
    expect(view.dataset.analysis.sheets).toEqual(["Abundance", "Metadata"]);
    expect(view.dataset.companion.sheets).toEqual(["Internal_Standards", "QC_Injections", "Provenance"]);
    for (const file of [view.dataset.full, view.dataset.analysis, view.dataset.companion]) {
      expect(file.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(file.sizeBytes).toBeGreaterThan(1000);
    }
    expect(view.dataset.full.path).toBe(`example-atlas/ORD048/datasets/${view.dataset.full.sha256}/dataset-v1.xlsx`);
    // No samples registered in this browser: the example registry stands in, so every injection is this order's own.
    expect(view.dataset.provenance).toMatchObject({ headers: "FullName from the registry (40 of 40 samples matched)", sourceSha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(view.policy).toEqual(demoDefaultPolicy);
    expect(view.me).toMatchObject({ userId: "example-staff", role: "operator" });
    expect(view.demoActors?.map(person => person.name)).toEqual(["Demo Lab Owner", "Demo Reviewer A", "Demo Reviewer B", "Demo Operator"]);
    expect((await listOrders()).find(order => order.code === "ORD048")).toMatchObject({ stage: 9, released: false });

    await expect(signDataset({ datasetId: built.datasetId, role: "reviewed", note: "x" })).rejects.toThrow(/not an eligible/); // the demo operator
    await signDataset({ datasetId: built.datasetId, role: "reviewed", note: "Reviewed the synthetic export", actorId: "example-reviewer-a" });
    await expect(signDataset({ datasetId: built.datasetId, role: "approved", note: null, actorId: "example-reviewer-a" })).rejects.toThrow(/already signed/);
    await expect(releaseDataset({ datasetId: built.datasetId, actorId: "example-reviewer-a" })).rejects.toThrow(/needs 2 signatures/);
    await signDataset({ datasetId: built.datasetId, role: "approved", note: null, actorId: "example-reviewer-b" });
    await releaseDataset({ datasetId: built.datasetId, actorId: "example-reviewer-b" });

    const released = (await getDataset(built.datasetId))!;
    expect(released.dataset).toMatchObject({ status: "released", releasedAt: expect.any(String) });
    expect(released.dataset.signatures.map(s => [s.name, s.role, s.note])).toEqual([["Demo Reviewer A", "reviewed", "Reviewed the synthetic export"], ["Demo Reviewer B", "approved", null]]);
    expect((await listOrders()).find(order => order.code === "ORD048")).toMatchObject({ released: true, stage: 9 });
    expect((await listDatasets()).map(d => [d.orderCode, d.version, d.status, d.projectId])).toEqual([["ORD048", 1, "released", null]]);
    expect((await listReleaseOrders()).find(order => order.code === "ORD048")?.versions).toEqual([{ id: built.datasetId, version: 1, status: "released", signatures: 2, releasedAt: expect.any(String), projectId: null }]);

    await expect(withdrawDataset({ datasetId: built.datasetId, reason: "wrong metadata" })).rejects.toThrow(/not an eligible/);
    await withdrawDataset({ datasetId: built.datasetId, reason: "wrong metadata", actorId: "example-reviewer-a" });
    expect((await getDataset(built.datasetId))!.dataset).toMatchObject({ status: "withdrawn", archivedReason: "wrong metadata" });

    jar.clear(); // another browser
    expect(await getDataset(built.datasetId)).toBeNull();
    expect(await listDatasets()).toEqual([]);
    expect(createAdminClient).not.toHaveBeenCalled();
  });
  it("keeps the built workbook's bytes so the release page can preview and download exactly the stored file", async () => {
    const built = await buildDataset({ orderId: "ORD048" });
    const { dataset } = (await getDataset(built.datasetId))!;
    const stored = await readDatasetWorkbook(dataset);
    expect(sha(stored.bytes)).toBe(dataset.full.sha256);
    expect(stored.bytes.byteLength).toBe(dataset.full.sizeBytes);
    expect(stored.fileName).toBe("ORD048_dataset_v1.xlsx");
    await expect(readDatasetWorkbook({ ...dataset, full: { ...dataset.full, sha256: "0".repeat(64) } })).rejects.toThrow(/not available/);
  });
  it("supersedes version 1 by a released version 2", async () => {
    const v1 = await buildDataset({ orderId: "ORD053" });
    for (const actorId of ["example-reviewer-a", "example-reviewer-b"]) await signDataset({ datasetId: v1.datasetId, role: "approved", note: null, actorId });
    await releaseDataset({ datasetId: v1.datasetId, actorId: "example-reviewer-a" });
    const v2 = await buildDataset({ orderId: "ORD053" });
    expect(v2.version).toBe(2);
    await expect(supersedeDataset({ datasetId: v1.datasetId, newDatasetId: v2.datasetId, actorId: "example-reviewer-a" })).rejects.toThrow(/is built/);
    for (const actorId of ["example-reviewer-a", "example-reviewer-b"]) await signDataset({ datasetId: v2.datasetId, role: "approved", note: null, actorId });
    await releaseDataset({ datasetId: v2.datasetId, actorId: "example-reviewer-b" });
    await supersedeDataset({ datasetId: v1.datasetId, newDatasetId: v2.datasetId, actorId: "example-reviewer-a" });
    expect((await listDatasets()).map(d => [d.version, d.status])).toEqual([[1, "superseded"], [2, "released"]]);
    expect((await getDataset(v2.datasetId))!.versions.map(v => [v.version, v.status])).toEqual([[1, "superseded"], [2, "released"]]);
  });
  it("lets the demo Owner set the policy; everyone reads it", async () => {
    const view = await getReleasePolicy();
    expect(view).toMatchObject({ policy: demoDefaultPolicy, canEdit: true, me: { userId: "example-staff" } });
    expect(view.staff.map(person => person.role)).toEqual(["owner", "admin", "admin", "operator"]);
    await expect(setReleasePolicy({ eligibleSigners: ["example-reviewer-a", "example-reviewer-b"], requiredSignatures: 2, actorId: "example-reviewer-a" })).rejects.toThrow(/lab owner/i);
    await expect(setReleasePolicy({ eligibleSigners: ["example-reviewer-a"], requiredSignatures: 2, actorId: "example-owner" })).rejects.toThrow(/fewer eligible signers/i);
    await setReleasePolicy({ eligibleSigners: ["example-reviewer-a", "example-staff"], requiredSignatures: 2, actorId: "example-owner" });
    expect((await getReleasePolicy()).policy).toMatchObject({ eligibleSigners: ["example-reviewer-a", "example-staff"], requiredSignatures: 2, setBy: "example-owner" });
    const built = await buildDataset({ orderId: "ORD048" });
    await signDataset({ datasetId: built.datasetId, role: "prepared", note: null }); // the demo operator is now eligible
    await expect(signDataset({ datasetId: built.datasetId, role: "approved", note: null, actorId: "example-reviewer-b" })).rejects.toThrow(/not an eligible/);
  });
});

describe("live seam: the release contract through rpc and storage", () => {
  const rpc = vi.fn();
  type Stored = Map<string, Buffer>;
  const buckets: Record<string, Stored> = {};
  const uploads: { bucket: string; path: string; bytes: Buffer; options: unknown }[] = [];
  // An object the bucket already holds at a path the next upload targets (the review's 46 wrong bytes, say).
  let preexisting: (path: string, bytes: Buffer) => Buffer | undefined = () => undefined;
  let unreadable: (path: string) => boolean = () => false;
  // Bytes Storage ends up holding at a path instead of the uploaded ones (a swap between the upload and the check).
  let tamper: (path: string) => Buffer | undefined = () => undefined;
  // Every remove() call, and how the next ones fail (a thrown error, or an error in the result like supabase-js).
  const removes: { bucket: string; paths: string[] }[] = [];
  let removeFails: "throw" | "error" | null = null;
  // Like Storage: objects are immutable (upsert false); a second write to a path is refused as a duplicate.
  const storage = {
    from: (bucket: string) => ({
      download: async (path: string) => {
        const bytes = unreadable(path) ? undefined : buckets[bucket]?.get(path);
        return bytes ? { data: new Blob([new Uint8Array(bytes)]), error: null } : { data: null, error: { message: "Object not found" } };
      },
      upload: async (path: string, bytes: Buffer | Uint8Array, options: unknown) => {
        const store = (buckets[bucket] ??= new Map());
        const planted = preexisting(path, Buffer.from(bytes));
        if (planted) store.set(path, planted);
        if (store.has(path)) return { data: null, error: { statusCode: "409", message: "The resource already exists" } };
        uploads.push({ bucket, path, bytes: Buffer.from(bytes), options });
        store.set(path, tamper(path) ?? Buffer.from(bytes));
        return { data: { path }, error: null };
      },
      remove: async (paths: string[]) => {
        removes.push({ bucket, paths: [...paths] });
        if (removeFails === "throw") throw new Error("network down");
        if (removeFails === "error") return { data: null, error: { message: "storage unavailable" } };
        const gone = paths.filter(path => buckets[bucket]?.delete(path));
        return { data: gone.map(name => ({ name })), error: null };
      },
    }),
  };
  // build_dataset as the database runs it (0008): under the order lock the caller's expected version must be the next one.
  const databaseBuild = async (name: string, args: Record<string, unknown>) => {
    if (name !== "build_dataset") return { data: null, error: null };
    const next = tables.dataset.filter(row => row.order_id === args.p_order_id).reduce((max, row) => Math.max(max, Number(row.version)), 0) + 1;
    if (args.p_expected_version !== next) return { data: null, error: { code: "PT409", message: `version ${next} is next for order ORD048, but these files were built for version ${args.p_expected_version}; build them again` } };
    const id = `ds-v${next}`;
    tables.dataset.push({
      id, order_id: args.p_order_id, client_id: "client-uuid", result_file_id: args.p_result_file_id, version: next, status: "built", storage_path: args.p_storage_path, sha256: args.p_sha256,
      analysis_sha256: args.p_analysis_sha256, analysis_size_bytes: args.p_analysis_size_bytes, companion_sha256: args.p_companion_sha256, companion_size_bytes: args.p_companion_size_bytes,
      project_id: null, companion_path: null, released_at: null, archived_at: null, archived_reason: null, created_at: "2026-11-08T12:00:00Z",
    });
    return { data: id, error: null };
  };
  async function provenance(bytes: Buffer): Promise<Record<string, unknown>> {
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(bytes as unknown as Parameters<typeof book.xlsx.load>[0]);
    const out: Record<string, unknown> = {};
    book.getWorksheet("Provenance")!.eachRow((row, n) => { if (n > 1) out[String(row.getCell(1).value)] = row.getCell(2).value; });
    return out;
  }
  async function sheetRows(bytes: Buffer, name: string): Promise<unknown[][]> {
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(bytes as unknown as Parameters<typeof book.xlsx.load>[0]);
    const rows: unknown[][] = [];
    book.getWorksheet(name)!.eachRow(row => rows.push((row.values as unknown[]).slice(1)));
    return rows;
  }
  // The accepted TXT on record: its bytes in admin-files and its digest on the results file row.
  // The review pairs each injection with its sample (ASTR5, data/results.ts samplePairsOf) and the file keeps the pairs.
  const reviewed = (text: string) => ({ checks: [], samplePairs: samplePairsOf(unknownSampleNames(text),
    tables.sample.map(row => ({ code: row.sample_code, full_name: row.full_name, group1_term: null, group2_term: null, replicate_term: null, patient_term: null, time_point_term: null }))) });
  function accepted(bytes: Buffer, samples?: { code: string; full_name: string }[]) {
    tables.result_file[0].sha256 = sha(bytes);
    buckets["admin-files"].set("client-uuid/ORD048/review-1/results.txt", bytes);
    if (samples) tables.sample = samples.map((sample, i) => ({ id: `s-${i}`, client_id: "client-uuid", order_id: "order-uuid", sample_code: sample.code, sample_number: i + 1, full_name: sample.full_name, group1_term: "G", group2_term: null, replicate_term: String(i + 1), patient_term: null, time_point_term: null, archived_at: null }));
    (tables.result_file[0] as Record<string, unknown>).summary = reviewed(bytes.toString("utf8").replace(/^\uFEFF/, ""));
  }
  const rows = () => ({
    order: [{ id: "order-uuid", code: "ORD048", title: "Example processing review", stage: "processed", client_id: "client-uuid", archived_at: null, order_number: 48 }],
    client: [{ id: "client-uuid", name: "Example Atlas", archived_at: null }],
    result_file: [{ id: "rf-uuid", order_id: "order-uuid", status: "accepted", sha256: sha(sourceText), storage_path: "client-uuid/ORD048/review-1/results.txt", sciex_os_version: "3.4.5", processing_method: "Global v1", accepted_at: "2026-11-07T15:00:00Z", archived_at: null, created_at: "2026-11-07T15:00:00Z" }],
    sample: ["S1", "S2", "S3"].map((code, i) => ({ id: `s-${i}`, client_id: "client-uuid", order_id: "order-uuid", sample_code: code, sample_number: i + 1, full_name: `Group_${i + 1}`, group1_term: "G", group2_term: null, replicate_term: String(i + 1), patient_term: null, time_point_term: null, archived_at: null })),
    dataset: [] as Record<string, unknown>[],
    signature: [] as Record<string, unknown>[],
    lab_staff: [
      { user_id: "u-owner", display_name: "Lab Owner", role: "owner", archived_at: null },
      { user_id: "u-admin", display_name: "Lab Admin", role: "admin", archived_at: null },
      { user_id: "u-operator", display_name: "Lab Operator", role: "operator", archived_at: null },
    ],
    release_policy: [] as Record<string, unknown>[],
    dataset_privacy: [] as Record<string, unknown>[],
    checked_workbook: [] as Record<string, unknown>[],
  });
  let tables: ReturnType<typeof rows>;
  beforeEach(() => {
    rpc.mockReset();
    uploads.length = 0;
    removes.length = 0;
    removeFails = null;
    preexisting = () => undefined;
    unreadable = () => false;
    tamper = () => undefined;
    for (const key of Object.keys(buckets)) delete buckets[key];
    tables = rows();
    const db = fakePostgrest(tables);
    session = { userId: "u-admin", displayName: "Lab Admin", role: "Admin", view: "staff", mock: false };
    vi.mocked(getEnvironment).mockReturnValue(live);
    vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ rpc, from: db.from }), storage } as never);
    (buckets["admin-files"] ??= new Map()).set("client-uuid/ORD048/review-1/results.txt", Buffer.from(sourceText));
    (tables.result_file[0] as Record<string, unknown>).summary = reviewed(sourceText);
  });
  it("signs, withdraws, supersedes and sets the policy with the contract's function and argument names", async () => {
    rpc.mockResolvedValue({ data: null, error: null });
    await signDataset({ datasetId: "ds-uuid", role: "reviewed", note: "ok", actorId: "ignored-in-live" });
    expect(rpc).toHaveBeenLastCalledWith("sign_dataset", { p_dataset_id: "ds-uuid", p_role: "reviewed", p_note: "ok" });
    await withdrawDataset({ datasetId: "ds-uuid", reason: "wrong metadata" });
    expect(rpc).toHaveBeenLastCalledWith("withdraw_dataset", { p_dataset_id: "ds-uuid", p_reason: "wrong metadata", p_hide_order_files: false });
    // 0085 (risk 24): the lab's choice to hide the order's own files too.
    await withdrawDataset({ datasetId: "ds-uuid", reason: "wrong metadata", hideOrderFiles: true });
    expect(rpc).toHaveBeenLastCalledWith("withdraw_dataset", { p_dataset_id: "ds-uuid", p_reason: "wrong metadata", p_hide_order_files: true });
    await supersedeDataset({ datasetId: "ds-uuid", newDatasetId: "ds-2" });
    expect(rpc).toHaveBeenLastCalledWith("supersede_dataset", { p_dataset_id: "ds-uuid", p_new_dataset_id: "ds-2" });
    await setReleasePolicy({ eligibleSigners: ["u-owner", "u-admin"], requiredSignatures: 2 });
    expect(rpc).toHaveBeenLastCalledWith("set_release_policy", { p_eligible_signers: ["u-owner", "u-admin"], p_required_signatures: 2 });
    rpc.mockResolvedValueOnce({ data: null, error: { code: "42501", message: "you are not an eligible release signer under the current policy" } });
    await expect(signDataset({ datasetId: "ds-uuid", role: "reviewed", note: null })).rejects.toThrow(/not an eligible release signer/);
  });
  // W4c (risk 25): the order's live QC exclusions go into Metadata (qc_excluded / qc_exclusion_reason), read by client and
  // kept for this order's samples; a withdrawn one and another order's are not written. 0080 (ASTR1): the reason written
  // is the label of the list, never the lab's note; an exclusion without a code of the list publishes "Other".
  async function cells(bytes: Buffer): Promise<string[]> {
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(bytes as unknown as Parameters<typeof book.xlsx.load>[0]);
    const out: string[] = [];
    book.eachSheet(sheet => sheet.eachRow(row => row.eachCell(cell => { out.push(String(cell.value)); })));
    return out;
  }
  const qcRows = () => [
    { id: "e-1", client_id: "client-uuid", sample_id: "s-1", reason: "Pink plasma, synthetic P-31 thawed 2026-12-09", public_reason: "haemolysed", archived_at: null },
    { id: "e-2", client_id: "client-uuid", sample_id: "s-0", reason: "first look", public_reason: "failed_qc", archived_at: "2026-11-07T16:00:00Z" },
    { id: "e-3", client_id: "client-uuid", sample_id: "another-order-sample", reason: "elsewhere", public_reason: "other", archived_at: null },
    { id: "e-4", client_id: "client-uuid", sample_id: "s-2", reason: "recorded before the list", public_reason: null, archived_at: null },
  ];
  it("W4c / 0080: writes the label of the list for the order's live exclusions, never the lab's note, and attests them", async () => {
    rpc.mockImplementation(databaseBuild);
    (tables as unknown as Record<string, unknown[]>).exclusion = qcRows();
    await buildDataset({ orderId: "order-uuid" });
    const [full, analysis, companion] = uploads;
    for (const file of [full, analysis]) {
      const metadata = await sheetRows(file.bytes, "Metadata");
      expect(metadata[0].slice(6)).toEqual(["qc_excluded", "qc_exclusion_reason"]);
      expect(metadata.slice(1).map(row => row.slice(6))).toEqual([[false], [true, "Haemolysed sample"], [true, "Other"]]);
    }
    for (const file of [full, analysis, companion]) {
      expect((await cells(file.bytes)).filter(cell => /Pink plasma|2026-12-09|recorded before|first look|elsewhere/.test(cell))).toEqual([]);
    }
    expect(vi.mocked(recordCheckedWorkbook)).toHaveBeenLastCalledWith(expect.objectContaining({
      qcExclusions: [{ sample_id: "s-1", reason: "haemolysed" }, { sample_id: "s-2", reason: "other" }],
    }));
  });
  // 0080 (ASTR4): build_dataset compares the attested exclusions with the live ones under the order lock; a change
  // answers PT409, and the next attempt reads them again: the version written and attested is the one in force.
  it("0080: an exclusion withdrawn while the files were built: PT409, read again, the next attempt writes and attests it", async () => {
    const exclusions = qcRows();
    (tables as unknown as Record<string, unknown[]>).exclusion = exclusions;
    let first = true;
    rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
      if (name === "build_dataset" && first) {
        first = false;
        exclusions[0].archived_at = "2026-12-09T10:00:00Z"; // withdrawn meanwhile (before the lock)
        return { data: null, error: { code: "PT409", message: "the QC exclusions of ORD048 changed while these files were built; build them again" } };
      }
      return databaseBuild(name, args);
    });
    expect(await buildDataset({ orderId: "order-uuid" })).toEqual({ datasetId: "ds-v1", version: 1 });
    expect(uploads).toHaveLength(6);
    const full = uploads[3];
    expect((await sheetRows(full.bytes, "Metadata")).slice(1).map(row => row.slice(6))).toEqual([[false], [false], [true, "Other"]]);
    expect(vi.mocked(recordCheckedWorkbook)).toHaveBeenLastCalledWith(expect.objectContaining({ qcExclusions: [{ sample_id: "s-2", reason: "other" }] }));
    expect(tables.dataset.map(row => row.sha256)).toEqual([sha(full.bytes)]);
  });
  it("builds: downloads the accepted TXT, uploads the three files under the order, records their digests through build_dataset", async () => {
    rpc.mockResolvedValueOnce({ data: "ds-uuid", error: null });
    expect(await buildDataset({ orderId: "order-uuid" })).toEqual({ datasetId: "ds-uuid", version: 1 });
    expect(uploads.map(u => u.bucket)).toEqual(["admin-files", "admin-files", "admin-files"]);
    const [full, analysis, companion] = uploads;
    // Each file under its own digest (finding 6): a path never names bytes it does not hold.
    const folder = "client-uuid/ORD048/datasets";
    expect(uploads.map(u => u.path)).toEqual([`${folder}/${sha(full.bytes)}/dataset-v1.xlsx`, `${folder}/${sha(analysis.bytes)}/analysis.xlsx`, `${folder}/${sha(companion.bytes)}/companion.xlsx`]);
    for (const upload of uploads) expect(upload.options).toMatchObject({ upsert: false, contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(rpc).toHaveBeenNthCalledWith(1, "build_dataset", {
      p_order_id: "order-uuid", p_result_file_id: "rf-uuid", p_expected_version: 1, p_storage_path: `${folder}/${sha(full.bytes)}/dataset-v1.xlsx`, p_sha256: sha(full.bytes),
      p_analysis_sha256: sha(analysis.bytes), p_analysis_size_bytes: analysis.bytes.byteLength,
      p_companion_sha256: sha(companion.bytes), p_companion_size_bytes: companion.bytes.byteLength,
    });
    // 0037: then the version's sample and lipid counts, for the Datasets list (the build stands if this fails).
    expect(rpc).toHaveBeenNthCalledWith(2, "record_dataset_counts", { p_dataset_id: "ds-uuid", p_samples: expect.any(Number), p_lipids: expect.any(Number) });
    const counted = rpc.mock.calls[1][1] as { p_samples: number; p_lipids: number };
    expect(counted.p_samples).toBeGreaterThan(0);
    expect(counted.p_lipids).toBeGreaterThan(0);
    // The TXT on record is checked against its accepted digest before anything is built.
    tables.result_file[0].sha256 = "0".repeat(64);
    await expect(buildDataset({ orderId: "order-uuid" })).rejects.toThrow(/does not match/);
    expect(uploads).toHaveLength(3);
    expect(removes).toEqual([]); // the call succeeded: nothing to clean up
  });
  it("releases: stages the analysis file in case-files at <project_id>/<analysis_sha256> with the user's own token, then calls release_dataset with the recorded manifest", async () => {
    rpc.mockResolvedValueOnce({ data: "ds-uuid", error: null });
    await buildDataset({ orderId: "order-uuid" });
    const [full, analysis] = uploads;
    tables.dataset.push({
      id: "ds-uuid", order_id: "order-uuid", client_id: "client-uuid", result_file_id: "rf-uuid", version: 1, status: "built", storage_path: full.path, sha256: sha(full.bytes),
      analysis_sha256: sha(analysis.bytes), analysis_size_bytes: analysis.bytes.byteLength, companion_sha256: sha(uploads[2].bytes), companion_size_bytes: uploads[2].bytes.byteLength,
      project_id: null, companion_path: null, released_at: null, archived_at: null, archived_reason: null, created_at: "2026-11-07T16:00:00Z",
    });
    tables.dataset_privacy.push({ dataset_id: "ds-uuid", pseudonymised: true }); // built with pseudonyms (0058)
    // checked by the Admin server under the current identifier scan (0059)
    tables.checked_workbook.push({ order_id: "order-uuid", version: 1, sha256: sha(full.bytes), identifier_scan: 1 });
    tables.signature.push({ id: "sig-1", dataset_id: "ds-uuid", user_id: "u-owner", role: "prepared", note: null, signed_at: "2026-11-07T16:10:00Z", archived_at: null },
      { id: "sig-2", dataset_id: "ds-uuid", user_id: "u-admin", role: "approved", note: "ok", signed_at: "2026-11-07T16:20:00Z", archived_at: null });
    rpc.mockResolvedValue({ data: [], error: null }); // admin.signature_notes (0059): no notes
    const view = (await getDataset("ds-uuid"))!;
    expect(view.dataset).toMatchObject({ orderCode: "ORD048", orderTitle: "Example processing review", clientName: "Example Atlas", status: "built", version: 1, projectId: null, projectName: null });
    expect(view.dataset.provenance).toMatchObject({ sourceSha256: sha(sourceText), sciexOsVersion: "3.4.5", processingMethod: "Global v1", acceptedAt: "2026-11-07T15:00:00Z" });
    expect(view.dataset.signatures.map(s => [s.name, s.role])).toEqual([["Lab Owner", "prepared"], ["Lab Admin", "approved"]]);
    expect(view.me).toEqual({ userId: "u-admin", name: "Lab Admin", role: "admin" });
    expect(view.demoActors).toBeNull();

    // 0086 (ASTR1): the release and its email's outbox row in one transaction (release_dataset_notify answers the row).
    rpc.mockImplementationOnce(async () => ({ data: "00000000-0000-4000-8000-0000000000aa", error: null }));
    await releaseDataset({ datasetId: "ds-uuid" });
    // Team is retired (0030): nothing is copied anywhere; the release only records the companion path.
    expect(uploads).toHaveLength(3);
    expect(rpc).toHaveBeenLastCalledWith("release_dataset_notify", {
      p_dataset_id: "ds-uuid", p_companion_path: `client-uuid/ORD048/datasets/${sha(uploads[2].bytes)}/companion.xlsx`,
    });
  });
  // Finding 4: a shared batch of two clients. Only this order's registered samples may reach its files.
  const shared = (columns: [string, string, string][]) => Buffer.from([
    ["Sample Name", ...columns.map(c => c[0])], ["Sample Type", ...columns.map(c => c[1])],
    ["PC(16:0_18:1)+AcO", ...columns.map(c => c[2])], ["PE(18:0_20:4)-H", ...columns.map(() => "250")], ["PC(15:0_18:1)_SPLASH.IS", ...columns.map(() => "77")],
  ].map(line => line.join("\t")).join("\n") + "\n");
  const ownSamples = [{ code: "ORD048-S001", full_name: "Ctrl_1" }, { code: "ORD048-S002", full_name: "Trt_1" }];
  // W4c review ASTR5: a manual TXT names its injections by FullName only. The pairs are fixed when the TXT is reviewed
  // (the accepted file's summary samplePairs); the client then swaps the two FullNames. The build pairs as reviewed, so
  // the exclusion of ORD048-S002 stays on the injection that was ORD048-S002 (its value 112), and no FullName pairs.
  it("ASTR5: pairs by the pairs fixed at review, not by FullNames swapped since; the exclusion stays on its injection", async () => {
    rpc.mockImplementation(databaseBuild);
    accepted(shared([["Ctrl_1", "Unknown", "111"], ["Trt_1", "Unknown", "112"]]), ownSamples);
    (tables.result_file[0] as Record<string, unknown>).summary = { checks: [], samplePairs: [{ sampleName: "Ctrl_1", sampleCode: "ORD048-S001" }, { sampleName: "Trt_1", sampleCode: "ORD048-S002" }] };
    Object.assign(tables.sample[0], { full_name: "Trt_1" });
    Object.assign(tables.sample[1], { full_name: "Ctrl_1" });
    (tables as unknown as Record<string, unknown[]>).exclusion = [{ id: "e-1", client_id: "client-uuid", sample_id: "s-1", reason: "synthetic note", public_reason: "injection_failed", archived_at: null }];
    await buildDataset({ orderId: "order-uuid" });
    const [full] = uploads;
    const codes = (await provenance(full.bytes)).sample_codes;
    expect(JSON.parse(String(codes))).toEqual([{ sampleName: "Ctrl_1", sampleCode: "ORD048-S001" }, { sampleName: "Trt_1", sampleCode: "ORD048-S002" }]);
    const abundance = await sheetRows(full.bytes, "Abundance");
    const metadata = await sheetRows(full.bytes, "Metadata");
    // Headers are the FullNames as registered now; the column holding 112 (the injection Trt_1, sample S002) is excluded.
    const column = abundance[0].indexOf(abundance[0][abundance[1].indexOf(112)]);
    expect(metadata[column]).toEqual(["Ctrl_1", "G", undefined, "2", undefined, undefined, true, "Injection failed"]);
    expect(metadata[3 - column]).toEqual(["Trt_1", "G", undefined, "1", undefined, undefined, false]);
  });
  // Round-2 review ASTR5: a file accepted before the pairs were kept is never paired by today's FullNames: not built.
  it("round 2 ASTR5: a results file accepted without its pairs is not built (accept it again)", async () => {
    rpc.mockImplementation(databaseBuild);
    accepted(shared([["Ctrl_1", "Unknown", "111"], ["Trt_1", "Unknown", "112"]]), ownSamples);
    (tables.result_file[0] as Record<string, unknown>).summary = { checks: [] };
    await expect(buildDataset({ orderId: "order-uuid" })).rejects.toThrow(/accepted before each injection was paired with its sample at review.*accept the results file again/);
    expect(uploads).toEqual([]);
    expect(rpc).not.toHaveBeenCalled();
  });
  // Round-2 review ASTR4: an order with A and B, a TXT holding only A, B excluded: nothing is written for B and nothing
  // is attested for it; the attestation names the samples the workbook holds (A only).
  it("round 2 ASTR4: attests exactly the decisions written, for the samples in the workbook", async () => {
    rpc.mockImplementation(databaseBuild);
    accepted(shared([["B2026-031_001_ORD048-S001", "Unknown", "111"]]), ownSamples);
    (tables as unknown as Record<string, unknown[]>).exclusion = [{ id: "e-1", client_id: "client-uuid", sample_id: "s-1", reason: "synthetic note", public_reason: "haemolysed", archived_at: null }];
    await buildDataset({ orderId: "order-uuid" });
    expect(vi.mocked(recordCheckedWorkbook)).toHaveBeenLastCalledWith(expect.objectContaining({ qcExclusions: [], qcSamples: ["s-0"] }));
    expect((await sheetRows(uploads[0].bytes, "Metadata")).slice(1).map(row => row.slice(6))).toEqual([[false]]);
  });
  // Round-2 review ASTR17: the files are read back again once the attestation protects them; one removed meanwhile (by
  // another attempt's clean-up) stops the build before build_dataset.
  it("round 2 ASTR17: a file removed between the first read-back and the attestation stops the build before build_dataset", async () => {
    rpc.mockImplementation(databaseBuild);
    vi.mocked(recordCheckedWorkbook).mockImplementationOnce(async () => { buckets["admin-files"].delete(uploads[2].path); });
    await expect(buildDataset({ orderId: "order-uuid" })).rejects.toThrow(/could not be read|does not hold the bytes/);
    expect(rpc.mock.calls.map(([name]) => name)).not.toContain("build_dataset");
  });
  it("ASTR5: with pairs fixed at review, an injection not paired then never pairs by a FullName added since", async () => {
    rpc.mockImplementation(databaseBuild);
    accepted(shared([["Ctrl_1", "Unknown", "111"], ["Late_1", "Unknown", "112"]]), [...ownSamples, { code: "ORD048-S003", full_name: "Late_1" }]);
    (tables.result_file[0] as Record<string, unknown>).summary = { checks: [], samplePairs: [{ sampleName: "Ctrl_1", sampleCode: "ORD048-S001" }] };
    await expect(buildDataset({ orderId: "order-uuid" })).rejects.toThrow(/1 Unknown injection is not a registered sample of ORD048: Late_1/);
    expect(uploads).toEqual([]);
  });
  it("refuses to build when an Unknown injection of the accepted TXT is not a registered sample of this order: nothing uploaded, nothing recorded", async () => {
    rpc.mockImplementation(databaseBuild);
    accepted(shared([["B2026-031_001_ORD048-S001", "Unknown", "111"], ["B2026-031_002_ORD049-S001", "Unknown", "999"], ["B2026-031_003_ORD048-S002", "Unknown", "112"],
      ["B2026-031_004_Blank", "Blank", "N/A"], ["B2026-031_005_PQC", "Quality Control", "500"]]), ownSamples);
    await expect(buildDataset({ orderId: "order-uuid" })).rejects.toThrow(/1 Unknown injection is not a registered sample of ORD048: B2026-031_002_ORD049-S001/);
    expect(uploads).toEqual([]);
    expect(rpc).not.toHaveBeenCalled();
    // A sample of this order that is not registered (yet) is refused the same way, not published under its SCIEX name.
    accepted(shared([["B2026-031_001_ORD048-S001", "Unknown", "111"], ["B2026-031_003_ORD048-S003", "Unknown", "113"]]));
    await expect(buildDataset({ orderId: "order-uuid" })).rejects.toThrow(/not a registered sample of ORD048: B2026-031_003_ORD048-S003/);
    expect(uploads).toEqual([]);
  });
  it("builds a shared-batch export once it holds only this order's samples: no foreign column, blanks and QC only in QC_Injections", async () => {
    rpc.mockImplementation(databaseBuild);
    accepted(shared([["B2026-031_001_ORD048-S001", "Unknown", "111"], ["B2026-031_003_ORD048-S002", "Unknown", "112"],
      ["B2026-031_004_Blank", "Blank", "N/A"], ["B2026-031_005_PQC", "Quality Control", "500"]]), ownSamples);
    expect(await buildDataset({ orderId: "order-uuid" })).toEqual({ datasetId: "ds-v1", version: 1 });
    const [, analysis, companion] = uploads;
    expect(await sheetRows(analysis.bytes, "Abundance")).toEqual([["Lipid", "Ctrl_1", "Trt_1"], ["PC(16:0_18:1)+AcO", 111, 112], ["PE(18:0_20:4)-H", 250, 250]]);
    expect((await sheetRows(analysis.bytes, "Metadata")).map(row => row[0])).toEqual(["FullName", "Ctrl_1", "Trt_1"]);
    expect((await sheetRows(companion.bytes, "QC_Injections"))[0]).toEqual(["Lipid", "B2026-031_004_Blank", "B2026-031_005_PQC"]);
    expect((await sheetRows(companion.bytes, "Internal_Standards"))[0]).toEqual(["Lipid", "Ctrl_1", "Trt_1"]);
  });
  // 0058 (project owner's decision 2026-12-05, "Sí, también pedidos"): PatientTerm is the person's client pseudonym.
  it("writes each person's client pseudonym as PatientTerm (a visit's patient, else the client's term normalised); FullName and TimePointTerm as registered", async () => {
    const given: unknown[] = [];
    rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
      if (name !== "assign_client_pseudonyms") return databaseBuild(name, args);
      given.push(args);
      // One JSON value, the whole map (0058): never cut at PostgREST's max-rows.
      return { data: { "patient:pat-1": "PX-04", "term:patient:31": "PX-07" }, error: null };
    });
    accepted(shared([["B2026-031_001_ORD048-S001", "Unknown", "111"], ["B2026-031_002_ORD048-S002", "Unknown", "112"], ["B2026-031_003_ORD048-S003", "Unknown", "113"], ["B2026-031_004_ORD048-S004", "Unknown", "114"]]),
      [{ code: "ORD048-S001", full_name: "P-31_D0" }, { code: "ORD048-S002", full_name: "P-31_D7" }, { code: "ORD048-S003", full_name: "SYN_baseline" }, { code: "ORD048-S004", full_name: "Pool" }]);
    Object.assign(tables.sample[0], { patient_term: "P-31", time_point_term: "D0" });
    Object.assign(tables.sample[1], { patient_term: "p031", time_point_term: "D7" });
    Object.assign(tables.sample[2], { patient_term: "Subject one", time_point_term: "Baseline", visit_id: "visit-1" }); // a visit: its patient's pseudonym
    (tables as Record<string, unknown[]>).visit = [{ id: "visit-1", patient_id: "pat-1", client_id: "client-uuid", day: 0, archived_at: null }];
    (tables as Record<string, unknown[]>).patient = [{ id: "pat-1", client_id: "client-uuid", code: "SYN-777" }]; // its person key goes with it (0058)
    expect(await buildDataset({ orderId: "order-uuid" })).toEqual({ datasetId: "ds-v1", version: 1 });
    // 0059 (Review 7): the visit-linked sample's own term ("Subject one") goes with its patient, after the code's key.
    expect(given).toEqual([{ p_client_id: "client-uuid", p_patient_ids: ["pat-1", "pat-1"], p_patient_keys: ["syn-777", "subject one"], p_term_keys: ["patient:31"] }]);
    expect(rpc.mock.calls.map(([name]) => name)).toEqual(["assign_client_pseudonyms", "build_dataset", "record_dataset_counts"]);
    const [full, analysis, companion] = uploads;
    // The server's record of the three files it built, stored and read back, made before build_dataset (which requires it).
    expect(recordCheckedWorkbook).toHaveBeenCalledWith({ userId: "u-admin", orderId: "order-uuid", version: 1, sha256: sha(full.bytes), analysisSha256: sha(analysis.bytes), companionSha256: sha(companion.bytes), pseudonyms: ["PX-07", "PX-04"], resultFileId: "rf-uuid", qcExclusions: [], qcSamples: tables.sample.map(row => String(row.id)).sort() });
    expect(vi.mocked(recordCheckedWorkbook).mock.invocationCallOrder[0]).toBeLessThan(rpc.mock.invocationCallOrder[1]);
    for (const file of [full, analysis]) {
      expect(await sheetRows(file.bytes, "Metadata")).toEqual([
        // W4c: the lab's QC decisions after the six (none excluded here: every sample FALSE, no reason).
        ["FullName", "Group1Term", "Group2Term", "ReplicateTerm", "PatientTerm", "TimePointTerm", "qc_excluded", "qc_exclusion_reason"],
        ["P-31_D0", "G", undefined, "1", "PX-07", "D0", false], ["P-31_D7", "G", undefined, "2", "PX-07", "D7", false], ["SYN_baseline", "G", undefined, "3", "PX-04", "Baseline", false], ["Pool", "G", undefined, "4", undefined, undefined, false],
      ]);
    }
    // Third review of 2026-12-05, finding 4: each matched column's immutable sample code is recorded (the study builder pairs by it).
    const provenance = Object.fromEntries((await sheetRows(companion.bytes, "Provenance")).slice(1).map(([key, value]) => [key, value]));
    expect(JSON.parse(String(provenance.sample_codes))).toEqual([1, 2, 3, 4].map(n => ({ sampleName: `B2026-031_00${n}_ORD048-S00${n}`, sampleCode: `ORD048-S00${n}` })));
    // Finding 6: a code or term of the client that spells a pseudonym this build gives (intake accepts it) stops the build
    // before anything is uploaded or recorded, with what to change.
    uploads.length = 0;
    (tables as Record<string, unknown[]>).patient.push({ id: "pat-9", client_id: "client-uuid", code: "px-4" });
    await expect(buildDataset({ orderId: "order-uuid" })).rejects.toThrow("Not built: PX-04 is how this client also writes a patient code or patient term of its own (px-4): the client could take one person for another. Change that code or term in Admin (Patients or the order's sample registry) and build again.");
    expect(uploads).toEqual([]);
    (tables as Record<string, unknown[]>).patient.pop();
    (tables.sample as Record<string, unknown>[]).push({ ...tables.sample[3], id: "s-other", order_id: "order-other", sample_code: "ORD049-S001", patient_term: "P.X 07" });
    await expect(buildDataset({ orderId: "order-uuid" })).rejects.toThrow(/^Not built: PX-07 is how this client also writes .* \(P\.X 07\)/);
    tables.sample.pop();
    // A person the database did not name stops the build before anything is uploaded.
    rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => name === "assign_client_pseudonyms" ? { data: { "patient:pat-1": "PX-04" }, error: null } : databaseBuild(name, args));
    uploads.length = 0;
    await expect(buildDataset({ orderId: "order-uuid" })).rejects.toThrow(/have no pseudonym \(ORD048-S001, ORD048-S002\)/);
    expect(uploads).toEqual([]);
    // A refusal of the function (not lab staff) is worded like the others.
    rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => name === "assign_client_pseudonyms" ? { data: null, error: { code: "42501", message: "permission denied for function assign_client_pseudonyms" } } : databaseBuild(name, args));
    await expect(buildDataset({ orderId: "order-uuid" })).rejects.toThrow("You do not have permission to do this.");
  });
  // Round 1 of the review of 0072 (0073), ASTR6: the server's check names the results file the files were built from.
  it("records its check for the accepted results file it built from", async () => {
    rpc.mockImplementation(databaseBuild);
    expect(await buildDataset({ orderId: "order-uuid" })).toEqual({ datasetId: "ds-v1", version: 1 });
    expect(recordCheckedWorkbook).toHaveBeenCalledWith(expect.objectContaining({ orderId: "order-uuid", resultFileId: "rf-uuid" }));
  });
  // ASTR14: the results files are read page by page, so many superseded files of one order (re-runs) never push another
  // order's only accepted file past PostgREST's max-rows.
  it("lists every order with an accepted file even when re-runs pass the row cap", async () => {
    tables.order.push({ id: "order-2", code: "ORD049", title: "Second synthetic order", stage: "processed", client_id: "client-uuid", archived_at: null, order_number: 49 });
    for (const n of [1, 2, 3]) tables.result_file.unshift({ ...tables.result_file[0], id: `rf-old-${n}`, status: "superseded", accepted_at: `2026-11-0${n}T15:00:00Z`, created_at: `2026-11-0${n}T15:00:00Z` });
    tables.result_file.push({ ...tables.result_file[0], id: "rf-2", order_id: "order-2", status: "accepted", accepted_at: "2026-10-01T15:00:00Z", created_at: "2026-10-01T15:00:00Z" });
    const capped = fakePostgrest(tables, {}, { maxRows: 2 });
    vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ rpc, from: capped.from }), storage } as never);
    const listed = await listReleaseOrders();
    expect(listed.map(order => [order.code, order.resultFileId, order.acceptedFiles])).toEqual([["ORD048", "rf-uuid", 4], ["ORD049", "rf-2", 1]]);
  });
  // Round 2 (0074), ASTR14: the orders and their versions are read page by page too: with more orders and versions
  // than the row cap (here 2), the last order and every version are still listed.
  it("lists every order and every version when both pass the row cap", async () => {
    rpc.mockImplementation(databaseBuild);
    for (const n of [49, 50, 51]) {
      tables.order.push({ id: `order-${n}`, code: `ORD0${n}`, title: "Synthetic order", stage: "processed", client_id: "client-uuid", archived_at: null, order_number: n });
      tables.result_file.push({ ...tables.result_file[0], id: `rf-${n}`, order_id: `order-${n}`, status: "accepted", accepted_at: "2026-10-01T15:00:00Z", created_at: "2026-10-01T15:00:00Z" });
    }
    for (const version of [1, 2, 3]) tables.dataset.push({ id: `ds-${version}`, order_id: "order-uuid", client_id: "client-uuid", result_file_id: "rf-uuid", version, status: "built",
      storage_path: `x${version}`, sha256: "a".repeat(64), analysis_sha256: "b".repeat(64), companion_sha256: "c".repeat(64), created_at: `2026-11-0${version}T12:00:00Z` });
    const capped = fakePostgrest(tables, {}, { maxRows: 2 });
    vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ rpc, from: capped.from }), storage } as never);
    const listed = await listReleaseOrders();
    expect(listed.map(order => [order.code, order.resultFileId])).toEqual([["ORD048", "rf-uuid"], ["ORD049", "rf-49"], ["ORD050", "rf-50"], ["ORD051", "rf-51"]]);
    expect(listed[0].versions.map(version => version.version)).toEqual([1, 2, 3]);
  });
  // Review of 2026-12-05, finding 5: the order's samples and their visits are read page by page by a stable key, so an
  // order larger than PostgREST's max-rows (here 2) loses no sample.
  it("pages the order's samples and visits past the row cap: every sample carries its pseudonym", async () => {
    rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => name === "assign_client_pseudonyms"
      ? { data: Object.fromEntries((args.p_patient_ids as string[]).map(id => [`patient:${id}`, `PX-0${id.slice(-1)}`])), error: null }
      : databaseBuild(name, args));
    accepted(shared([1, 2, 3, 4].map(n => [`B2026-031_00${n}_ORD048-S00${n}`, "Unknown", String(110 + n)])), [1, 2, 3, 4].map(n => ({ code: `ORD048-S00${n}`, full_name: `Syn_${n}` })));
    tables.sample.forEach((sample, i) => Object.assign(sample, { patient_term: "as typed", time_point_term: `D${i}`, visit_id: `visit-${i + 1}` }));
    (tables as Record<string, unknown[]>).visit = [1, 2, 3, 4].map(n => ({ id: `visit-${n}`, patient_id: `pat-${n}`, client_id: "client-uuid", day: n, archived_at: null }));
    const capped = fakePostgrest(tables, {}, { maxRows: 2 });
    vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ rpc, from: capped.from }), storage } as never);
    expect(await buildDataset({ orderId: "order-uuid" })).toEqual({ datasetId: "ds-v1", version: 1 });
    expect((await sheetRows(uploads[0].bytes, "Metadata")).slice(1).map(row => [row[0], row[4]])).toEqual([["Syn_1", "PX-01"], ["Syn_2", "PX-02"], ["Syn_3", "PX-03"], ["Syn_4", "PX-04"]]);
  });
  // Second review of 2026-12-05, finding 6: the check is recorded only for the bytes Storage holds at the canonical
  // paths, read back after the upload; other bytes there stop the build before anything is recorded.
  it("reads each stored file back before recording its check: other bytes at a path stop the build, nothing recorded or built", async () => {
    rpc.mockImplementation(databaseBuild);
    const seen: number[] = [];
    vi.mocked(recordCheckedWorkbook).mockImplementation(async () => { seen.push(uploads.length); });
    expect(await buildDataset({ orderId: "order-uuid" })).toEqual({ datasetId: "ds-v1", version: 1 });
    expect(seen).toEqual([3]); // after the three uploads
    tables.dataset.length = 0;
    for (const path of [...buckets["admin-files"].keys()]) if (path.includes("/datasets/")) buckets["admin-files"].delete(path);
    uploads.length = 0; seen.length = 0; rpc.mockClear(); vi.mocked(recordCheckedWorkbook).mockClear();
    tamper = path => path.endsWith("/analysis.xlsx") ? Buffer.from("other synthetic bytes") : undefined;
    await expect(buildDataset({ orderId: "order-uuid" })).rejects.toThrow(/analysis\.xlsx does not hold the bytes the server built.*nothing was recorded/);
    expect(recordCheckedWorkbook).not.toHaveBeenCalled();
    expect(rpc.mock.calls.map(([name]) => name)).not.toContain("build_dataset");
    expect(removes.at(-1)?.paths).toEqual(uploads.map(upload => upload.path)); // this attempt's uploads removed again
  });
  // Finding 6: an object already at a path is accepted only when it holds exactly the intended bytes.
  it("fails closed when a path already holds other bytes, and accepts an identical existing object", async () => {
    rpc.mockImplementation(databaseBuild);
    preexisting = path => (path.endsWith("/companion.xlsx") ? Buffer.from("x".repeat(46)) : undefined);
    await expect(buildDataset({ orderId: "order-uuid" })).rejects.toThrow(/admin-files already holds .*companion\.xlsx.* other bytes/);
    expect(rpc).not.toHaveBeenCalled();
    // (The planted object stays at its path for good; a rebuild of the same bytes keeps failing there. Start clean.)
    for (const path of [...buckets["admin-files"].keys()]) if (path.includes("/datasets/")) buckets["admin-files"].delete(path);
    preexisting = (path, bytes) => (path.endsWith("/analysis.xlsx") ? bytes : undefined);
    expect(await buildDataset({ orderId: "order-uuid" })).toMatchObject({ version: 1 });
    // An existing object that cannot be read back is not trusted either.
    tables.dataset.length = 0;
    preexisting = (path, bytes) => (path.endsWith("/dataset-v1.xlsx") ? bytes : undefined);
    unreadable = path => path.endsWith("/dataset-v1.xlsx");
    await expect(buildDataset({ orderId: "order-uuid" })).rejects.toThrow(/could not be read back/);
  });
  // Review 1 (deferred checklist): every client-readable cell is read for the client's patient codes AND patient terms,
  // before anything is uploaded or recorded; the FullName keeps its agreed behaviour (it goes as registered).
  it("refuses a build whose Group1Term or ReplicateTerm carries a patient term or code of the client, naming sheet, column and sample", async () => {
    rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => name === "assign_client_pseudonyms"
      ? { data: Object.fromEntries((args.p_term_keys as string[]).map((key, i) => [`term:${key}`, `PX-0${i + 1}`])), error: null } : databaseBuild(name, args));
    accepted(shared([["B2026-031_001_ORD048-S001", "Unknown", "111"], ["B2026-031_002_ORD048-S002", "Unknown", "112"]]),
      [{ code: "ORD048-S001", full_name: "P-31_D0" }, { code: "ORD048-S002", full_name: "Ctrl_2" }]);
    Object.assign(tables.sample[0], { patient_term: "P-31" });
    Object.assign(tables.sample[1], { patient_term: "Subject 9", group1_term: "pool with subject 9" });
    await expect(buildDataset({ orderId: "order-uuid" })).rejects.toThrow("Not built: A patient code or patient term of this client is in Metadata Group1Term (ORD048-S002). An order dataset goes to the client with pseudonyms (PX-01, PX-02 ...), never with the client's patient codes or patient terms: change it where it comes from (the order's sample registry or the results file) and build again.");
    expect(uploads).toEqual([]);
    expect(recordCheckedWorkbook).not.toHaveBeenCalled();
    // A lab patient code (admin.patient) in ReplicateTerm, too; the FullName P-31_D0 alone holds nothing (agreed).
    Object.assign(tables.sample[1], { group1_term: "G", replicate_term: "syn 777" });
    (tables as Record<string, unknown[]>).patient = [{ id: "pat-1", client_id: "client-uuid", code: "SYN-777" }];
    await expect(buildDataset({ orderId: "order-uuid" })).rejects.toThrow(/^Not built: A patient code or patient term of this client is in Metadata ReplicateTerm \(ORD048-S002\)/);
    Object.assign(tables.sample[1], { replicate_term: "2" });
    expect(await buildDataset({ orderId: "order-uuid" })).toEqual({ datasetId: "ds-v1", version: 1 });
  });
  // Quick check 5: every attempt reads the client's codes and terms again; the record gets the pseudonyms the files carry.
  it("rescans codes and terms on every attempt: a colliding code recorded during a retry stops the build; the check is recorded with the pseudonyms", async () => {
    rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
      if (name === "assign_client_pseudonyms") return { data: { "term:patient:31": "PX-04" }, error: null };
      if (name === "build_dataset" && !tables.dataset.length) {
        // Another build took v1 meanwhile, and intake recorded a code that spells PX-04.
        tables.dataset.push({ id: "ds-other", order_id: "order-uuid", client_id: "client-uuid", version: 1, status: "built", created_at: "2026-11-08T12:00:00Z" });
        (tables as Record<string, unknown[]>).patient = [{ id: "pat-9", client_id: "client-uuid", code: "PX 4" }];
        return { data: null, error: { code: "PT409", message: "version 2 is next" } };
      }
      return databaseBuild(name, args);
    });
    Object.assign(tables.sample[0], { patient_term: "P-31" });
    await expect(buildDataset({ orderId: "order-uuid" })).rejects.toThrow(/^Not built: PX-04 is how this client also writes a patient code or patient term of its own \(PX 4\)/);
    expect(vi.mocked(recordCheckedWorkbook).mock.calls[0][0]).toMatchObject({ version: 1, pseudonyms: ["PX-04"] });
    expect(recordCheckedWorkbook).toHaveBeenCalledTimes(1);
  });
  // Review 5: a version built before 0058 (no pseudonyms) is refused before signing, before release and before any notice.
  it("refuses to sign or release a version built before client pseudonyms, before calling the database", async () => {
    rpc.mockResolvedValue({ data: null, error: null });
    // W4c: signing reads the stored workbook (its QC decisions): a version built before carries the six Metadata columns
    // only (0080, ASTR13: recognised by that header, never by a missing sheet).
    // Round 2 (ASTR13): checked as Nexo reads it; here a complete W4c workbook (the six-column one of a version built
    // before W4c is refused at the end).
    const book = new ExcelJS.Workbook();
    book.addWorksheet("Abundance").addRows([["Lipid", "A_1"], ["PC 16:0_18:1", 1]]);
    book.addWorksheet("Metadata").addRows([["FullName", "Group1Term", "Group2Term", "ReplicateTerm", "PatientTerm", "TimePointTerm", "qc_excluded", "qc_exclusion_reason"], ["A_1", "G", null, null, null, null, false, null]]);
    book.addWorksheet("Internal_Standards").addRow(["Lipid", "A_1"]);
    book.addWorksheet("QC_Injections").addRow(["Lipid"]);
    book.addWorksheet("Provenance").addRows([["Key", "Value"], ["dataset_format", 1]]);
    const oldBook = Buffer.from(await book.xlsx.writeBuffer());
    (buckets["admin-files"] ??= new Map()).set("x", oldBook);
    const oldSha = sha(oldBook);
    tables.dataset.push({ id: "ds-old", order_id: "order-uuid", client_id: "client-uuid", version: 3, status: "built", storage_path: "x", sha256: oldSha, analysis_sha256: "b".repeat(64), companion_sha256: "c".repeat(64), created_at: "2026-11-08T12:00:00Z" });
    tables.dataset_privacy.push({ dataset_id: "ds-old", pseudonymised: false });
    await expect(signDataset({ datasetId: "ds-old", role: "prepared", note: null })).rejects.toThrow(/Dataset v3 was built before client pseudonyms.*Build a new version first/);
    await expect(releaseDataset({ datasetId: "ds-old" })).rejects.toThrow(/Dataset v3 was built before client pseudonyms.*Build a new version first/);
    expect(rpc).not.toHaveBeenCalled();
    tables.dataset_privacy[0].pseudonymised = true;
    // 0059 Review 1 follow-up: with pseudonyms, but its attestation predates the current identifier scan (0058's record).
    tables.checked_workbook.push({ order_id: "order-uuid", version: 3, sha256: oldSha, identifier_scan: null });
    await expect(signDataset({ datasetId: "ds-old", role: "prepared", note: null })).rejects.toThrow(/Dataset v3 was checked before the current identifier check.*Build a new version first/);
    await expect(releaseDataset({ datasetId: "ds-old" })).rejects.toThrow(/Dataset v3 was checked before the current identifier check.*Build a new version first/);
    expect(rpc).not.toHaveBeenCalled();
    tables.checked_workbook.push({ order_id: "order-uuid", version: 3, sha256: oldSha, identifier_scan: 1 });
    await signDataset({ datasetId: "ds-old", role: "prepared", note: null });
    expect(rpc).toHaveBeenLastCalledWith("sign_dataset", { p_dataset_id: "ds-old", p_role: "prepared", p_note: null });
    // Round 2 (ASTR13): a version built before W4c (six Metadata columns) is refused, not taken as "nothing excluded".
    rpc.mockClear();
    book.getWorksheet("Metadata")!.spliceColumns(7, 2);
    const sixColumns = Buffer.from(await book.xlsx.writeBuffer());
    buckets["admin-files"].set("x", sixColumns);
    tables.dataset[0].sha256 = sha(sixColumns);
    for (const row of tables.checked_workbook) row.sha256 = sha(sixColumns);
    await expect(signDataset({ datasetId: "ds-old", role: "prepared", note: null })).rejects.toThrow(/Dataset v3 cannot be signed: it was built before the lab's QC decisions were written into its workbook\. Build a new version/);
    expect(rpc).not.toHaveBeenCalled();
  });
  // Review 9 (0059): the API role reads no signature note from admin.signature; lab staff read them through
  // admin.signature_notes, and the release page shows them as before.
  it("reads signature notes through admin.signature_notes, never the note column", async () => {
    tables.dataset.push({ id: "ds-n", order_id: "order-uuid", client_id: "client-uuid", result_file_id: "rf-uuid", version: 1, status: "built", storage_path: "x", sha256: "a".repeat(64), analysis_sha256: "b".repeat(64), companion_sha256: "c".repeat(64), created_at: "2026-11-08T12:00:00Z" });
    tables.signature.push({ id: "sig-n", dataset_id: "ds-n", user_id: "u-owner", role: "prepared", note: "column not readable", signed_at: "2026-11-08T13:00:00Z", archived_at: null });
    rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => name === "signature_notes"
      ? { data: (args.p_dataset_ids as string[]).includes("ds-n") ? [{ id: "sig-n", note: "Synthetic note from the function" }] : [], error: null } : { data: null, error: null });
    const view = (await getDataset("ds-n"))!;
    expect(view.dataset.signatures.map(item => [item.id, item.note])).toEqual([["sig-n", "Synthetic note from the function"]]);
  });
  // Finding 7: two builds that read the same next version; the database refuses the stale one, which is built again.
  it("two concurrent builds record versions 1 and 2, and each file's Provenance carries its own database version", async () => {
    rpc.mockImplementation(databaseBuild);
    const results = await Promise.all([buildDataset({ orderId: "order-uuid" }), buildDataset({ orderId: "order-uuid" })]);
    expect(results.map(r => r.version).sort()).toEqual([1, 2]);
    expect(rpc.mock.calls.filter(([name]) => name === "build_dataset").map(([, args]) => args.p_expected_version)).toEqual([1, 1, 2]);
    for (const { datasetId, version } of results) {
      const row = tables.dataset.find(item => item.id === datasetId)!;
      expect(row.version).toBe(version);
      for (const digest of [row.sha256, row.companion_sha256]) {
        const file = uploads.find(upload => sha(upload.bytes) === digest)!;
        expect((await provenance(file.bytes)).dataset_version, `v${version}`).toBe(String(version));
      }
    }
  });
  // Finding 8: Provenance names the accepted bytes, BOM included.
  it("records the digest of the accepted bytes as source_txt_sha256, also when the TXT starts with a UTF-8 BOM", async () => {
    rpc.mockImplementation(databaseBuild);
    const bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(sourceText)]);
    accepted(bom);
    await buildDataset({ orderId: "order-uuid" });
    const [full, , companion] = uploads;
    expect((await provenance(full.bytes)).source_txt_sha256).toBe(sha(bom));
    expect((await provenance(companion.bytes)).source_txt_sha256).toBe(sha(bom));
    expect(sha(bom)).not.toBe(sha(sourceText));
  });
  // 0012: a failed call removes, with the same token, exactly what this call uploaded, and still throws its own error.
  it("removes this build's uploads when build_dataset fails, then throws the function's error", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { code: "P0001", message: "results file rf-uuid is superseded; only an accepted file is built into a dataset" } });
    await expect(buildDataset({ orderId: "order-uuid" })).rejects.toThrow(/results file rf-uuid is superseded/);
    expect(removes).toEqual([{ bucket: "admin-files", paths: uploads.map(u => u.path) }]);
    expect(uploads).toHaveLength(3);
    expect([...buckets["admin-files"].keys()]).toEqual(["client-uuid/ORD048/review-1/results.txt"]);
  });
  it("never removes an identical object that was already there, only what this call wrote", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { code: "42501", message: "permission denied for function build_dataset" } });
    preexisting = (path, bytes) => (path.endsWith("/analysis.xlsx") ? bytes : undefined);
    await expect(buildDataset({ orderId: "order-uuid" })).rejects.toThrow("You do not have permission to do this.");
    expect(uploads.map(u => u.path.split("/").at(-1))).toEqual(["dataset-v1.xlsx", "companion.xlsx"]);
    expect(removes).toEqual([{ bucket: "admin-files", paths: uploads.map(u => u.path) }]);
    expect([...buckets["admin-files"].keys()].filter(path => path.includes("/datasets/"))).toEqual([expect.stringMatching(/\/analysis\.xlsx$/)]);
  });
  it("removes what it wrote when a later upload fails closed", async () => {
    preexisting = path => (path.endsWith("/companion.xlsx") ? Buffer.from("x".repeat(46)) : undefined);
    await expect(buildDataset({ orderId: "order-uuid" })).rejects.toThrow(/companion\.xlsx.* other bytes/);
    expect(rpc).not.toHaveBeenCalled();
    expect(removes).toEqual([{ bucket: "admin-files", paths: uploads.map(u => u.path) }]);
    expect(uploads.map(u => u.path.split("/").at(-1))).toEqual(["dataset-v1.xlsx", "analysis.xlsx"]);
  });
  it("a failed or erroring remove never replaces the function's error; it logs a short warning without paths", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const failure of ["throw", "error"] as const) {
      for (const path of [...buckets["admin-files"].keys()]) if (path.includes("/datasets/")) buckets["admin-files"].delete(path); // what the failed remove left
      removeFails = failure;
      rpc.mockResolvedValueOnce({ data: null, error: { code: "P0001", message: `order ORD048 is archived (${failure})` } });
      await expect(buildDataset({ orderId: "order-uuid" })).rejects.toThrow(`order ORD048 is archived (${failure})`);
    }
    expect(removes).toHaveLength(2);
    expect(warn).toHaveBeenCalledTimes(2);
    for (const [message] of warn.mock.calls) {
      expect(message).toMatch(/^release: could not remove 3 uploaded objects from admin-files/);
      expect(message).not.toMatch(/client-uuid|ORD048|[0-9a-f]{64}/);
    }
    warn.mockRestore();
  });
  it("removes the stale attempt's files when another build took the version, and keeps the recorded ones", async () => {
    rpc.mockImplementation(databaseBuild);
    await Promise.all([buildDataset({ orderId: "order-uuid" }), buildDataset({ orderId: "order-uuid" })]);
    // (Both first attempts may build identical bytes; the loser then wrote nothing of its own and removes nothing.)
    expect(removes.length).toBeLessThanOrEqual(1);
    const recorded = tables.dataset.flatMap(row => [row.storage_path, `client-uuid/ORD048/datasets/${row.analysis_sha256}/analysis.xlsx`, `client-uuid/ORD048/datasets/${row.companion_sha256}/companion.xlsx`]);
    for (const path of removes.flatMap(r => r.paths)) expect(recorded).not.toContain(path);
    for (const path of recorded) expect(buckets["admin-files"].has(path as string), String(path)).toBe(true);
  });
  it("reads the stored workbook from admin-files and refuses bytes that do not match the recorded digest", async () => {
    rpc.mockImplementation(databaseBuild);
    await buildDataset({ orderId: "order-uuid" });
    const { dataset } = (await getDataset("ds-v1"))!;
    const stored = await readDatasetWorkbook(dataset);
    expect(stored.bytes.equals(uploads[0].bytes)).toBe(true);
    expect(stored.fileName).toBe("ORD048_dataset_v1.xlsx");
    buckets["admin-files"].set(dataset.full.path!, Buffer.from("other bytes"));
    await expect(readDatasetWorkbook(dataset)).rejects.toThrow(/does not match the digest recorded/);
    await expect(readDatasetWorkbook({ ...dataset, full: { ...dataset.full, path: null } })).rejects.toThrow(/no stored workbook/);
  });
  it("fails closed without an authenticated client", async () => {
    vi.mocked(createAdminClient).mockResolvedValue(null);
    await expect(signDataset({ datasetId: "ds-uuid", role: "reviewed", note: null })).rejects.toThrow(DataError);
    expect(rpc).not.toHaveBeenCalled();
    expect(randomUUID()).toMatch(UUID);
  });
});
