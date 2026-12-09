// @vitest-environment node
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakePostgrest } from "./helpers/fake-postgrest";
const request = vi.hoisted(() => ({ cookies: new Map<string, string>() }));
vi.mock("next/headers", () => ({ cookies: async () => ({
  get: (name: string) => request.cookies.has(name) ? { value: request.cookies.get(name) } : undefined,
  set: (name: string, value: string) => request.cookies.set(name, value),
}) }));
vi.mock("@/lib/session", () => ({ requireWorkspace: async () => ({ userId: "test-operator", role: "Operator", view: "staff" }) }));
vi.mock("@/lib/environment", () => ({ getEnvironment: () => ({ mock: false, url: "https://example.supabase.co", anonKey: "public-example" }) }));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: vi.fn() }));
import { createAdminClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { acceptResultFile, compareWithPreviousFile, currentResultReview, listResultOrders, parseResultFile, getNameDictionary, saveNameEntry, REVIEW_GONE } from "@/lib/data/results";

type Row = Record<string, unknown>;
// admin.name_map_lab_wide_export_name (0006): one live lab-wide entry per export name.
const labWideUnique = (row: Row, others: Row[]) => row.client_id === null && row.archived_at === null
  && others.some(other => other.export_name === row.export_name && other.client_id === null && other.archived_at === null) ? "name_map_lab_wide_export_name" : null;
// 0074 (round 2 of the review of 0072, ASTR1): a person's session may not record a review (its checks would be its own
// word); only the Admin server's service role may, naming the person.
const personRpc = (rpc: (name: string, args: Row) => Promise<unknown>) => async (name: string, ...args: [Row]) =>
  name === "record_result_review" ? { data: null, error: { message: "permission denied for function record_result_review" } } : rpc(name, ...args);
const form = (fields: Record<string, string>) => { const data = new FormData(); for (const [k, v] of Object.entries(fields)) data.set(k, v); return data; };

describe("live lab-wide name dictionary", () => {
  let nameMap: Row[];
  beforeEach(() => {
    request.cookies.clear();
    nameMap = [
      { id: "entry-ce", export_name: "CE 24:4 +NH4", clean_name: "CE 24:4", client_id: null, archived_at: null },
      { id: "entry-client", export_name: "PC 32:0", clean_name: "PC 32:0 (client)", client_id: "client-uuid", archived_at: null },
    ];
    const db = fakePostgrest({ name_map: nameMap }, { name_map: labWideUnique });
    vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ from: db.from }) } as never);
  });
  it("refuses a second mapping for an export name instead of storing a conflicting one, and says what to do", async () => {
    await expect(saveNameEntry(form({ export_name: "CE 24:4 +NH4", clean_name: "CE 24:4 (other)" }))).rejects.toThrow("CE 24:4 +NH4 is already in the dictionary. Edit its entry instead of adding it again.");
    expect((await getNameDictionary()).entries.map(entry => [entry.export_name, entry.clean_name])).toEqual([["CE 24:4 +NH4", "CE 24:4"]]);
  });
  it("adds a new lab-wide name (a client-scoped mapping does not conflict) and edits an entry, but not into a duplicate", async () => {
    await saveNameEntry(form({ export_name: "PC 32:0", clean_name: "PC 32:0" }));
    await saveNameEntry(form({ id: "entry-ce", export_name: "CE 24:4 +NH4", clean_name: "CE 24:4 [M+NH4]" }));
    await expect(saveNameEntry(form({ id: "entry-ce", export_name: "PC 32:0", clean_name: "x" }))).rejects.toThrow("PC 32:0 is already in the dictionary. Edit its entry instead of adding it again.");
    expect((await getNameDictionary()).entries.map(entry => [entry.export_name, entry.clean_name])).toEqual([["CE 24:4 +NH4", "CE 24:4 [M+NH4]"], ["PC 32:0", "PC 32:0"]]);
  });
});

describe("live results review: stored in the database (risk 18)", () => {
  beforeEach(() => request.cookies.clear());
  // record_result_review writes a review row (pre-shaped order embed); accept_result_review is the test's to answer.
  // The order's registry: S1 by its FullName, S2 by its code; S3 is not registered; an archived sample never pairs.
  const samples = [
    { id: "s-1", order_id: "order-uuid", sample_code: "ORD101-S001", full_name: "S1", sample_number: 1, archived_at: null },
    { id: "s-2", order_id: "order-uuid", sample_code: "S2", full_name: "Second", sample_number: 2, archived_at: null },
    { id: "s-3", order_id: "order-uuid", sample_code: "ORD101-S003", full_name: "S3", sample_number: 3, archived_at: "2026-12-01T00:00:00Z" },
  ];
  async function setup({ recordError = null as { message: string } | null, removeThrows = false, created = () => new Date().toISOString() } = {}) {
    const upload = vi.fn<(...args: unknown[]) => Promise<{ error: { message: string } | null }>>().mockResolvedValue({ error: null });
    const remove = vi.fn(async () => { if (removeThrows) throw new Error("cleanup failed"); return { data: [{}], error: null }; });
    const reviews: Row[] = [];
    const order = { id: "order-uuid", code: "ORD101", client_id: "client-uuid", stage: "acquired" };
    const accept = vi.fn<(args: Row) => Promise<{ data: unknown; error: { message: string } | null }>>();
    const rpc = vi.fn(async (name: string, args: Row) => {
      if (name === "record_result_review") {
        if (recordError) return { data: null, error: recordError };
        for (const row of reviews) if (row.created_by === "test-operator" && row.status === "pending") row.status = "discarded";
        const id = `00000000-0000-4000-8000-${String(reviews.length + 1).padStart(12, "0")}`;
        reviews.push({ id, created_at: created(), created_by: "test-operator", order_id: args.p_order_id, storage_path: args.p_storage_path, sha256: args.p_sha256,
          summary: args.p_summary, status: "pending", result_file_id: null, ord: order });
        return { data: id, error: null };
      }
      if (name === "expire_result_reviews") return { data: [], error: null };
      if (name === "result_order_batches") return { data: [], error: null };
      if (name === "accept_result_review") return accept(args);
      throw new Error(`unexpected rpc ${name}`);
    });
    const db = fakePostgrest({ order: [{ ...order, archived_at: null }], result_review: reviews, result_file: [], name_map: [], sample: samples });
    vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ from: db.from, rpc: personRpc(rpc) }), storage: { from: () => ({ upload, remove }) } } as never);
    vi.mocked(createServiceClient).mockReturnValue({ rpc } as never);
    const data = form({ orderId: "order-uuid" });
    data.set("file", new File([readFileSync(new URL("../e2e/fixtures/sciex-synthetic.txt", import.meta.url))], "results.txt"));
    return { upload, remove, rpc, accept, reviews, parse: () => parseResultFile(data) };
  }
  it("uploads the bytes under the order and records the review; the review outlives the server process", async () => {
    const { upload, rpc, accept, reviews, parse } = await setup();
    const review = await parse();
    const path = String(upload.mock.calls[0][0]);
    expect(path).toMatch(/^client-uuid\/ORD101\/[0-9a-f-]{36}\/[0-9a-f-]{36}-[0-9a-f]{64}\.txt$/);
    expect(rpc).toHaveBeenCalledWith("record_result_review", expect.objectContaining({ p_user: "test-operator", p_order_id: "order-uuid", p_storage_path: path, p_file_name: "results.txt" }));
    // W4c review ASTR5: the pairs of this TXT's Unknown injections, fixed with the review (the accepted file keeps them).
    expect((rpc.mock.calls.find(call => call[0] === "record_result_review")![1] as Row).p_summary).toMatchObject({
      samplePairs: [{ sampleName: "S1", sampleCode: "ORD101-S001" }, { sampleName: "S2", sampleCode: "S2" }],
    });
    expect(reviews).toHaveLength(1);
    // A restart: the process-global state is gone, the cookie too; the review is still found by its id.
    (globalThis as { adminResults?: Map<string, unknown> }).adminResults?.clear();
    request.cookies.clear();
    vi.resetModules();
    const fresh = await import("@/lib/data/results");
    expect((await fresh.compareWithPreviousFile(review.id)).orderCode).toBe("ORD101");
    accept.mockResolvedValueOnce({ data: "result-uuid", error: null });
    expect(await fresh.acceptResultFile(review.id, "Synthetic override")).toMatchObject({ id: "result-uuid", code: "ORD101" });
    expect(accept).toHaveBeenCalledWith({ p_review_id: review.id, p_override_reason: "Synthetic override" });
    expect(upload).toHaveBeenCalledTimes(1);
  });
  it.each([false, true])("removes exactly its upload when the review row is refused, preserving the error (remove throws: %s)", async removeThrows => {
    const { upload, remove, parse } = await setup({ recordError: { message: "order ORD101 is at qc checked; choose a registered, acquired or processed order" }, removeThrows });
    await expect(parse()).rejects.toThrow("choose a registered, acquired or processed order");
    expect(remove).toHaveBeenCalledExactlyOnceWith([upload.mock.calls[0][0]]);
  });
  it("an expired, replaced or unknown review asks for the file again; a refused accept keeps the upload", async () => {
    const { remove, accept, reviews, parse } = await setup();
    const first = await parse();
    await parse();
    await expect(acceptResultFile(first.id, "x")).rejects.toThrow(REVIEW_GONE);
    await expect(acceptResultFile("review-unknown", "x")).rejects.toThrow(REVIEW_GONE);
    await expect(acceptResultFile("00000000-0000-4000-8000-000000000099", "x")).rejects.toThrow(REVIEW_GONE);
    const second = reviews[1];
    accept.mockResolvedValueOnce({ data: null, error: { message: "order ORD101 is at qc checked; its results file can no longer be replaced" } });
    await expect(acceptResultFile(String(second.id), "x")).rejects.toThrow("can no longer be replaced");
    expect(remove).not.toHaveBeenCalled();
    second.created_at = new Date(Date.now() - 61 * 60_000).toISOString();
    await expect(acceptResultFile(String(second.id), "x")).rejects.toThrow(REVIEW_GONE);
    await expect(compareWithPreviousFile(String(second.id))).rejects.toThrow(REVIEW_GONE);
  });
  it("says the file is already accepted when another tab accepted it first", async () => {
    const { accept, reviews, parse } = await setup();
    const review = await parse();
    accept.mockImplementationOnce(async () => {
      Object.assign(reviews[0], { status: "accepted", result_file_id: "result-uuid" });
      return { data: null, error: { message: "upload the file again; this review expired or was replaced" } };
    });
    await expect(acceptResultFile(review.id, "x")).rejects.toThrow("This file is already accepted.");
    await expect(acceptResultFile(review.id, "x")).rejects.toThrow("This file is already accepted.");
  });
  it("hands expired reviews' bytes to storage removal after an upload", async () => {
    const { rpc, remove, parse } = await setup();
    rpc.mockImplementation(async (name: string) => name === "expire_result_reviews" ? { data: ["client-uuid/ORD101/old/file.txt"], error: null } : { data: "00000000-0000-4000-8000-000000000009", error: null });
    await parse();
    expect(remove).toHaveBeenCalledWith(["client-uuid/ORD101/old/file.txt"]);
  });
  it("ASTR1 (0074): the server records the review with its own digest and checks; without its service key nothing is kept", async () => {
    const { upload, remove, rpc, parse } = await setup();
    const review = await parse();
    const args = rpc.mock.calls.find(call => call[0] === "record_result_review")![1];
    expect(args.p_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(String(upload.mock.calls[0][0])).toContain(`-${args.p_sha256}.txt`);
    expect((args.p_summary as { checks: unknown[] }).checks).toEqual(review.summary.checks);
    vi.mocked(createServiceClient).mockReturnValue(null);
    await expect(parse()).rejects.toThrow("The results review needs this server's service key; ask the maintainer.");
    expect(upload).toHaveBeenCalledTimes(1);
    expect(remove).not.toHaveBeenCalled();
  });
});

// Round 1 of the review of 0072 (0073): a Processed order takes a second TXT before QC (ASTR4), an order in two batches
// names the batch its TXT came from (ASTR5), the cleanup runs whenever the page opens (ASTR10), and the page reopens the
// person's pending review (ASTR11).
describe("live results review, round 1 (0073)", () => {
  beforeEach(() => request.cookies.clear());
  const orders = [
    { id: "order-acq", code: "ORD101", client_id: "client-uuid", stage: "acquired", archived_at: null },
    { id: "order-proc", code: "ORD102", client_id: "client-uuid", stage: "processed", archived_at: null },
    { id: "order-qc", code: "ORD103", client_id: "client-uuid", stage: "qc_checked", archived_at: null },
  ];
  function setup({ batches = [] as Row[], expired = [] as string[] } = {}) {
    const reviews: Row[] = [];
    const upload = vi.fn(async () => ({ error: null }));
    const remove = vi.fn(async () => ({ data: [{}], error: null }));
    const rpc = vi.fn(async (name: string, args: Row) => {
      if (name === "result_order_batches") return { data: batches, error: null };
      if (name === "expire_result_reviews") return { data: expired, error: null };
      if (name === "record_result_review") {
        const order = orders.find(item => item.id === args.p_order_id)!;
        const id = `00000000-0000-4000-8000-${String(reviews.length + 1).padStart(12, "0")}`;
        reviews.push({ id, created_at: new Date().toISOString(), created_by: "test-operator", order_id: order.id, storage_path: args.p_storage_path, sha256: args.p_sha256,
          file_name: args.p_file_name, summary: args.p_summary, status: "pending", result_file_id: null, ord: order });
        return { data: id, error: null };
      }
      throw new Error(`unexpected rpc ${name}`);
    });
    const db = fakePostgrest({ order: orders, result_review: reviews, result_file: [], name_map: [] });
    vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ from: db.from, rpc: personRpc(rpc) }), storage: { from: () => ({ upload, remove }) } } as never);
    vi.mocked(createServiceClient).mockReturnValue({ rpc } as never);
    const parse = (orderId: string) => {
      const data = form({ orderId });
      data.set("file", new File([readFileSync(new URL("../e2e/fixtures/sciex-synthetic.txt", import.meta.url))], "second-run.txt"));
      return parseResultFile(data);
    };
    return { rpc, remove, reviews, parse };
  }
  it("ASTR4: lists Processed orders (a second TXT before QC) next to Acquired ones, never QC checked", async () => {
    const { rpc, parse } = setup();
    expect((await listResultOrders()).map(order => [order.code, order.stage])).toEqual([["ORD101", "acquired"], ["ORD102", "processed"]]);
    await parse("order-proc");
    expect(rpc).toHaveBeenCalledWith("record_result_review", expect.objectContaining({ p_order_id: "order-proc", p_batch_id: null }));
  });
  it("ASTR5: an order in two batches is offered once per batch, and the review names the batch chosen", async () => {
    const { rpc, parse } = setup({ batches: [
      { order_id: "order-acq", batch_id: "batch-a", batch_name: "B2026-031", batch_status: "acquired" },
      { order_id: "order-acq", batch_id: "batch-b", batch_name: "B2026-032", batch_status: "acquired" },
      { order_id: "order-proc", batch_id: "batch-c", batch_name: "B2026-033", batch_status: "processed" },
    ] });
    const listed = await listResultOrders();
    // Round 2 (ASTR5): the one batch shown is sent too, so a batch that changes before the upload cannot take the TXT.
    expect(listed.map(order => [order.value, order.batchName])).toEqual([["order-acq:batch-a", "B2026-031"], ["order-acq:batch-b", "B2026-032"], ["order-proc:batch-c", "B2026-033"]]);
    await parse("order-acq:batch-b");
    expect(rpc).toHaveBeenLastCalledWith("record_result_review", expect.objectContaining({ p_order_id: "order-acq", p_batch_id: "batch-b" }));
    await parse("order-proc:batch-c");
    expect(rpc).toHaveBeenLastCalledWith("record_result_review", expect.objectContaining({ p_order_id: "order-proc", p_batch_id: "batch-c" }));
    await expect(parse("order-acq")).rejects.toThrow(/Choose a registered, acquired or processed order/);
    await expect(parse("order-proc")).rejects.toThrow(/Choose a registered, acquired or processed order/);
  });
  it("ASTR10: opening the page runs the cleanup and removes the paths it hands back", async () => {
    const { rpc, remove } = setup({ expired: ["client-uuid/ORD101/old/old-file.txt"] });
    await listResultOrders();
    expect(rpc).toHaveBeenCalledWith("expire_result_reviews");
    expect(remove).toHaveBeenCalledWith(["client-uuid/ORD101/old/old-file.txt"]);
  });
  it("ASTR11: the page reopens this person's pending review after a reload (its id, order, file name and summary)", async () => {
    const { parse } = setup();
    expect(await currentResultReview()).toBeNull();
    const parsed = await parse("order-acq");
    request.cookies.clear();
    (globalThis as { adminResults?: Map<string, unknown> }).adminResults?.clear();
    expect(await currentResultReview()).toMatchObject({ id: parsed.id, orderCode: "ORD101", fileName: "second-run.txt", summary: { analytes: parsed.summary.analytes } });
  });
});
