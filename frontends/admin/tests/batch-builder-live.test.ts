// @vitest-environment node
// The batch builder's live sample list (listBuilderSamples): which registered samples a new batch may take.
// Found on staging after the showcase seed: an Acquired order (all 12 samples in an acquired batch) and two orders
// whose batch was sequence-exported were still offered, because only a *planned* batch counted as taking a sample.
// The order's stage does not decide it: exporting a batch moves its whole order on, and the order's other samples stay batchable.
import { beforeEach, expect, test, vi } from "vitest";
import { getEnvironment } from "@/lib/environment";
import { createAdminClient } from "@/lib/supabase/server";
import { listBuilderChoices, listBuilderSamples } from "@/lib/data/batches";
import { fakePostgrest } from "./helpers/fake-postgrest";
import { listClients } from "@/lib/data/orders";

vi.mock("next/headers", () => ({ cookies: vi.fn() }));
vi.mock("@/lib/environment", () => ({ getEnvironment: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/data/orders", async (original) => ({
  ...(await original<typeof import("@/lib/data/orders")>()),
  listClients: vi.fn(),
}));

type Batch = { status: string; archived_at: string | null };
const ARCHIVED = "2026-11-12T10:00:00Z";
const sample = (code: string, stage: string, aliquot?: string) => ({
  id: `s-${code}`, sample_code: code, full_name: `Synthetic_${code}`, client_id: "c1",
  ord: { code: code.slice(0, 6), stage, archived_at: null }, aliquot: aliquot ? [{ id: aliquot, archived_at: null }] : [],
});
const injection = (aliquot: string, batch: Batch, versionArchived: string | null = null) =>
  ({ aliquot_id: aliquot, batch_version: { archived_at: versionArchived, batch } });

const samples = [
  sample("ORD694-S001", "registered"),                         // registered, never batched: offered
  sample("ORD696-S001", "in_batch", "a696-1"),                 // in a planned batch: not offered
  sample("ORD696-S002", "in_batch"),                           // same order, not batched yet: offered
  sample("ORD697-S001", "acquired", "a697-1"),                 // in an acquired batch: not offered
  sample("ORD698-S001", "acquired"),                           // order moved on by another batch, sample never batched: offered
  sample("ORD701-S002", "sequence_exported"),                  // same order as an exported batch, not in it: offered
  sample("ORD701-S001", "sequence_exported", "a701-1"),        // in an exported batch: not offered
  sample("ORD703-S001", "in_batch", "a703-1"),                 // its batch was archived (cancelled): offered again
  sample("ORD704-S001", "registered", "a704-1"),               // only in an archived version: offered again
];
const injections = [
  injection("a696-1", { status: "planned", archived_at: null }),
  injection("a697-1", { status: "acquired", archived_at: null }),
  injection("a701-1", { status: "sequence_exported", archived_at: null }),
  injection("a703-1", { status: "planned", archived_at: ARCHIVED }),
  injection("a704-1", { status: "sequence_exported", archived_at: null }, ARCHIVED),
];

type Row = Record<string, unknown>;
let marks: Row[] = [];
let extraSamples: Row[] = [];
let extraInjections: Row[] = [];
let marksFail = false;
let markIds: unknown[] = [];

// The tables behind the user's client, read through the fake PostgREST (it applies every filter, order and range it
// receives, and caps each answer at 1000 rows as PostgREST's max-rows does), so a removed filter or a single-page read
// shows (ASTR12). Embeds (ord, aliquot, batch_version) are pre-shaped. markIds records the sample ids the Atlas read asks for.
const db = () => {
  const fake = fakePostgrest({
    sample: [...samples, ...extraSamples], injection: [...injections, ...extraInjections].map((row, index) => ({ id: `i-${String(index).padStart(5, "0")}`, ...row })),
    sample_destination: marks,
  }, {}, { maxRows: 1000 });
  return {
    from: (table: string) => {
      if (table === "sample_destination" && marksFail) {
        const failing: Record<string, unknown> = {};
        for (const step of ["select", "in", "eq", "is", "order", "range"]) failing[step] = () => failing;
        failing.then = (resolve: (value: unknown) => unknown) => Promise.resolve({ data: null, error: { code: "42501", message: "permission denied for table sample_destination" } }).then(resolve);
        return failing;
      }
      const query = fake.from(table);
      if (table !== "sample_destination") return query;
      const filter = query.in.bind(query);
      return Object.assign(query, { in: (column: string, values: unknown[]) => { markIds.push(...values); return filter(column, values); } });
    },
  };
};

beforeEach(() => {
  marks = [];
  extraSamples = [];
  extraInjections = [];
  marksFail = false;
  markIds = [];
  vi.clearAllMocks();
  vi.mocked(listClients).mockResolvedValue([{ id: "c1", name: "Synthetic Client" }] as never);
  vi.mocked(getEnvironment).mockReturnValue({ mock: false, url: "https://example.test", anonKey: "example" });
  vi.mocked(createAdminClient).mockImplementation(async () => ({ schema: vi.fn(() => db()) }) as never);
});

const OFFERED = ["ORD694-S001", "ORD696-S002", "ORD698-S001", "ORD701-S002", "ORD703-S001", "ORD704-S001"];

test("live: samples in a planned, exported or acquired batch are not offered; the rest of their orders are", async () => {
  expect((await listBuilderSamples()).map(item => item.code)).toEqual(OFFERED);
});

test("live: a sample marked for the Behaviour Atlas is still offered, flagged; an unmarked one is not flagged (risk 30)", async () => {
  marks = [
    { id: "m-1", sample_id: "s-ORD694-S001", destination: "behaviour_atlas", unmarked_at: null },
    { id: "m-2", sample_id: "s-ORD698-S001", destination: "behaviour_atlas", unmarked_at: ARCHIVED },
  ];
  const { samples: list, atlasChecked } = await listBuilderChoices();
  expect(atlasChecked).toBe(true);
  expect(list.map(item => item.code)).toEqual(OFFERED);
  expect(list.filter(item => item.atlas).map(item => item.code)).toEqual(["ORD694-S001"]);
});

test("live: the Atlas marks are read only for the samples the builder offers (ASTR6)", async () => {
  marks = [
    { id: "m-1", sample_id: "s-ORD696-S001", destination: "behaviour_atlas", unmarked_at: null }, // in a planned batch: not offered
    { id: "m-2", sample_id: "s-ORD703-S001", destination: "behaviour_atlas", unmarked_at: null },
  ];
  const { samples: list } = await listBuilderChoices();
  expect([...new Set(markIds)].sort()).toEqual(OFFERED.map(code => `s-${code}`).sort());
  expect(list.filter(item => item.atlas).map(item => item.code)).toEqual(["ORD703-S001"]);
});

test("live: past 1000 rows, samples and injections are read page by page (ASTR6)", async () => {
  // 1200 older samples (ORD100-…, listed first by code), each in a planned batch; their injections come before the
  // ones of the fixture, so a one-page read would miss both the free samples and some of these injections.
  const many = Array.from({ length: 1200 }, (_, i) => `ORD100-S${String(i + 1).padStart(4, "0")}`);
  extraSamples = many.map(code => sample(code, "in_batch", `a-${code}`));
  extraInjections = many.map(code => injection(`a-${code}`, { status: "planned", archived_at: null })).reverse();
  marks = [{ id: "m-1", sample_id: "s-ORD704-S001", destination: "behaviour_atlas", unmarked_at: null }];
  expect((await listBuilderSamples()).map(item => item.code)).toEqual(OFFERED);
  const { samples: list } = await listBuilderChoices();
  expect(list.filter(item => item.atlas).map(item => item.code)).toEqual(["ORD704-S001"]);
});

test("live: the Atlas marks could not be read: the list is still offered, unflagged, and says so; saving never reads them (ASTR7)", async () => {
  marksFail = true;
  marks = [{ id: "m-1", sample_id: "s-ORD694-S001", destination: "behaviour_atlas", unmarked_at: null }];
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const { samples: list, atlasChecked } = await listBuilderChoices();
  expect(atlasChecked).toBe(false);
  expect(list.map(item => item.code)).toEqual(OFFERED);
  expect(list.some(item => item.atlas)).toBe(false);
  expect(error.mock.calls.map(([text]) => String(text))).toEqual([expect.stringMatching(/^\[batch-builder\] Atlas marks: not read \(/)]);
  error.mockRestore();
  // The save action checks the plan against listBuilderSamples, which does not depend on the marks.
  expect((await listBuilderSamples()).map(item => item.code)).toEqual(OFFERED);
});

// Risk 19 (0072): a held sample is listed with the name of the batch holding it; a re-queued injection holds nothing.
test("live: held samples come back with their batch's name; a re-queued failed injection frees its sample", async () => {
  extraSamples = [sample("ORD705-S001", "acquired", "a705-1"), sample("ORD705-S002", "acquired", "a705-2")];
  extraInjections = [
    { aliquot_id: "a705-1", requeued_at: "2026-12-08T10:00:00Z", batch_version: { archived_at: null, batch: { name: "B2026-705", status: "acquired", archived_at: null } } },
    { aliquot_id: "a705-2", requeued_at: null, batch_version: { archived_at: null, batch: { name: "B2026-705", status: "acquired", archived_at: null } } },
  ];
  const { samples: free, held } = await listBuilderChoices();
  expect(free.map(item => item.code)).toContain("ORD705-S001");
  expect(held.filter(item => item.orderCode === "ORD705").map(item => [item.code, item.heldBy])).toEqual([["ORD705-S002", "B2026-705"]]);
  expect(held.map(item => item.code)).toEqual(expect.arrayContaining(["ORD696-S001", "ORD697-S001", "ORD701-S001"]));
});
