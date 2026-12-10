// @vitest-environment node
// Round 2 of the review of 0072 (0074): who is told a batch was acquired comes from the database's transaction (ASTR15),
// and a batch with a historical accepted results file (no accepted_at) is not offered Archive (ASTR16). Synthetic data.
import { beforeEach, expect, test, vi } from "vitest";
import { fakePostgrest } from "./helpers/fake-postgrest";
vi.mock("next/headers", () => ({ cookies: vi.fn() }));
vi.mock("@/lib/environment", () => ({ getEnvironment: () => ({ mock: false, url: "https://example.test", anonKey: "example" }) }));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/data/notifications", () => ({ notifyBatch: vi.fn(), sendQueued: vi.fn() }));
import { createAdminClient } from "@/lib/supabase/server";
import { notifyBatch, sendQueued } from "@/lib/data/notifications";
import { getBatch, markBatchAcquired } from "@/lib/data/batches";
import { canArchiveBatch } from "@/lib/batch-run";

type Row = Record<string, unknown>;
const sample = (order: string, n: number) => ({ seq: n + 1, sample_type: "Unknown", sample_name: `${order}-S001`, client_id: "c1", aliquot_id: `a${n}`, plate: "Plate 1", vial: `B${n}`,
  status: "planned", archived_at: null, aliquot: { sample: { sample_code: `${order}-S001`, full_name: `Synthetic_${n}`, ord: { code: order } } } });
const batchRow = {
  id: "batch-id", name: "B2026-044", status: "sequence_exported", created_at: "2026-11-10T15:00:00Z", panel: { name: "Panel A" },
  batch_version: [{ id: "v1", version: 1, archived_at: null, exported_at: "2026-11-10T16:00:00Z", exported_by: null, sequence_sha256: "0".repeat(64), rules: null,
    injection: [sample("ORD041", 1), sample("ORD042", 2)] }],
};
function setup(resultFiles: Row[], acquired: string[] = []) {
  const rpc = vi.fn(async (name: string) => name === "acquire_batch_notify" ? { data: { codes: acquired, outbox: acquired.map(code => `ob-${code}`) }, error: null } : { data: null, error: { message: `unexpected rpc ${name}` } });
  const files = fakePostgrest({ result_file: resultFiles });
  const chain: Record<string, unknown> = { eq: () => chain, is: () => chain, maybeSingle: async () => ({ data: batchRow, error: null }) };
  const from = vi.fn((table: string) => table === "batch" ? { select: () => chain } : files.from(table));
  vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ rpc, from }) } as never);
  return { rpc };
}
beforeEach(() => vi.mocked(notifyBatch).mockReset());

test("ASTR15, ASTR1 (0087): the acquisition and its emails are one transaction; the orders told are the ones it moved", async () => {
  // ORD042's only sample was re-queued between the page's read and the acquisition: the database leaves it out, and
  // queues the emails itself (admin.acquire_batch_notify); the page only sends the rows it answered, after the response.
  const { rpc } = setup([], ["ORD041"]);
  await markBatchAcquired("B2026-044");
  expect(rpc).toHaveBeenCalledWith("acquire_batch_notify", { p_batch_id: "batch-id" });
  expect(rpc).not.toHaveBeenCalledWith("acquire_batch", expect.anything());
  expect(sendQueued).toHaveBeenCalledExactlyOnceWith(["ob-ORD041"]);
  expect(notifyBatch).not.toHaveBeenCalled();
});

test.each([
  ["accepted, no accepted_at (historical)", { status: "accepted", accepted_at: null }, true],
  ["superseded, no accepted_at (historical)", { status: "superseded", accepted_at: null }, true],
  ["accepted with accepted_at", { status: "accepted", accepted_at: "2026-11-11T00:00:00Z" }, true],
  ["another batch's file", { status: "accepted", accepted_at: null, batch_id: "other" }, false],
])("ASTR16: %s → results accepted for the batch: %s", async (_label, file, has) => {
  setup([{ id: "f1", batch_id: "batch-id", archived_at: null, ...file }]);
  const detail = (await getBatch("B2026-044"))!;
  expect(detail.acceptedResults).toBe(has);
  expect(canArchiveBatch({ ...detail, status: "acquired" })).toBe(!has);
});
