// @vitest-environment node
// A3-17, revisión u21, en modo live con un cliente de Supabase falso que filtra sus filas: el libro que se copia es el
// archivo de análisis guardado (su ruta y su digest), sustituir una versión retira solo el libro de análisis de esa
// versión, y la copia automática nombra su propia versión aunque ya haya otra más nueva. Solo datos sintéticos.
import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createAdminClient } from "@/lib/supabase/server";
import { addDeliverable } from "@/lib/data/deliverables";
import { readAnalysisWorkbook, supersedeDataset } from "@/lib/data/release";
import { toOrder } from "@/lib/data/orders";
import { clientOrderFromRow, type ClientOrderRow } from "@/lib/data/client-orders";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/environment", () => ({ getEnvironment: () => ({ mock: false, url: "https://example.supabase.co", anonKey: "public-example" }) }));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/session", () => ({ getAppSession: vi.fn(async () => staff), requireWorkspace: vi.fn(async () => staff) }));
const staff = { userId: "11111111-1111-4111-8111-111111111111", displayName: "Example Operator", role: "Operator", view: "staff", mock: false, clients: [], selectedClient: null };

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const ORDER = "22222222-2222-4222-8222-222222222222";
const CLIENT = "33333333-3333-4333-8333-333333333333";
const V1 = "44444444-4444-4444-8444-444444444441";
const V2 = "44444444-4444-4444-8444-444444444442";
const analysisV1 = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 9, 9, 1]);

type Rows = Record<string, Record<string, unknown>[]>;
let tables: Rows;
const rpc = vi.fn();
const downloads = vi.fn();
// Una consulta encadenable que filtra de verdad por eq / in / is, y devuelve lista o una fila.
function query(rows: Record<string, unknown>[]) {
  let current = rows;
  const chain: Record<string, unknown> = {};
  const self = () => chain;
  Object.assign(chain, {
    select: self, order: self, limit: self, not: self, or: self,
    eq: (column: string, value: unknown) => { current = current.filter(row => !(column in row) || row[column] === value); return chain; },
    in: (column: string, values: unknown[]) => { current = current.filter(row => !(column in row) || values.includes(row[column])); return chain; },
    is: (column: string, value: unknown) => { current = current.filter(row => !(column in row) || row[column] === value); return chain; },
    maybeSingle: async () => ({ data: current[0] ?? null, error: null }),
    then: (resolve: (value: unknown) => unknown) => resolve({ data: current, error: null }),
  });
  return chain;
}
beforeEach(() => {
  vi.clearAllMocks();
  const datasets = [
    { id: V1, order_id: ORDER, client_id: CLIENT, version: 1, status: "released", archived_at: null, analysis_sha256: sha(analysisV1), order: { code: "SYN301" } },
    { id: V2, order_id: ORDER, client_id: CLIENT, version: 2, status: "released", archived_at: null, analysis_sha256: "f".repeat(64), order: { code: "SYN301" } },
  ];
  const row = (id: string, dataset: string | null, digest: string, title: string) => ({
    id, order_id: ORDER, client_id: CLIENT, dataset_id: dataset, title, kind: "table", file_name: "x.xlsx", content_type: XLSX, size_bytes: 7, sha256: digest,
    storage_path: `${CLIENT}/SYN301/deliverables/${digest}/x.xlsx`, visible_to_client: true, added_at: "2026-12-06T10:00:00Z", added_by: null, archived_at: null, archived_reason: null, confirmed_at: "2026-12-06T10:01:00Z",
  });
  tables = {
    order: [{ id: ORDER, client_id: CLIENT, code: "SYN301", review: "accepted", archived_at: null, dataset: datasets.map(({ id, version, status, archived_at }) => ({ id, version, status, archived_at })) }],
    dataset: datasets,
    dataset_privacy: datasets.map(item => ({ dataset_id: item.id, pseudonymised: true })),
    deliverable: [
      row("55555555-5555-4555-8555-555555555551", V1, sha(analysisV1), "Analysis workbook, dataset v1"),
      row("55555555-5555-4555-8555-555555555552", V1, "e".repeat(64), "Synthetic figure of v1"),
      row("55555555-5555-4555-8555-555555555553", null, sha(analysisV1), "Synthetic order file"),
    ],
  };
  rpc.mockImplementation(async (name: string) => ({ data: name === "add_deliverable" ? "55555555-5555-4555-8555-555555555559" : null, error: null }));
  downloads.mockImplementation(async () => ({ data: new Blob([analysisV1]), error: null }));
  vi.mocked(createAdminClient).mockResolvedValue({
    schema: () => ({ from: (table: string) => query(tables[table] ?? []), rpc }),
    storage: { from: () => ({ download: downloads, upload: async () => ({ error: null }), remove: async () => ({ data: [], error: null }) }) },
  } as never);
});

describe("A3-17 review u21 live", () => {
  it("finding 2: reads the stored analysis file at its path and refuses bytes that are not its recorded digest", async () => {
    const analysis = { label: "Analysis file", sheets: ["Abundance", "Metadata"], sha256: sha(analysisV1), sizeBytes: analysisV1.byteLength, path: `${CLIENT}/SYN301/datasets/${sha(analysisV1)}/analysis.xlsx` };
    const read = await readAnalysisWorkbook({ orderCode: "SYN301", version: 1, analysis });
    expect(downloads).toHaveBeenCalledWith(analysis.path);
    expect(read.fileName).toBe("SYN301_analysis_v1.xlsx");
    expect(sha(read.bytes)).toBe(sha(analysisV1));
    await expect(readAnalysisWorkbook({ orderCode: "SYN301", version: 1, analysis: { ...analysis, sha256: "0".repeat(64) } })).rejects.toThrow(/does not match/);
  });

  it("finding 3: superseding v1 retires v1's analysis workbook only, never its other files or the order's", async () => {
    await supersedeDataset({ datasetId: V1, newDatasetId: V2 });
    expect(rpc).toHaveBeenCalledWith("supersede_dataset", { p_dataset_id: V1, p_new_dataset_id: V2 });
    const retired = rpc.mock.calls.filter(([name]) => name === "retire_deliverable");
    expect(retired).toEqual([["retire_deliverable", { p_deliverable_id: "55555555-5555-4555-8555-555555555551", p_reason: "Dataset v1 was superseded by v2." }]]);
  });

  it("finding 5: the automatic copy adds to its own released version while a newer one is current", async () => {
    const file = { title: "Analysis workbook, dataset v1", kind: "table" as const, fileName: "SYN301_analysis_v1.xlsx", contentType: XLSX, bytes: analysisV1, visible: false, attach: "dataset" as const, datasetId: V1, checked: false };
    tables.deliverable = [];
    expect(await addDeliverable("SYN301", file)).toBe("stale-version");
    expect(await addDeliverable("SYN301", file, { ownVersion: true })).toBe("added");
    expect(rpc).toHaveBeenCalledWith("add_deliverable", expect.objectContaining({ p_order_id: ORDER, p_dataset_id: V1, p_visible: false }));
    rpc.mockClear();
    expect(await addDeliverable("SYN301", { ...file, datasetId: "44444444-4444-4444-8444-444444444449" }, { ownVersion: true })).toBe("stale-version");
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("A3-17 review u21, finding 5: one current version for Files, the lab's order and the client's order", () => {
  // Dos versiones publicadas a la vez (antes de marcar la v1 como superseded), en el orden en que PostgREST las dé.
  const released = (id: string, version: number) => ({ id, version, status: "released", created_at: "2026-12-01T10:00:00Z", released_at: `2026-12-0${version}T12:00:00Z`, archived_at: null, archived_reason: null, signature: [] });
  for (const order of [[released(V1, 1), released(V2, 2)], [released(V2, 2), released(V1, 1)]]) {
    it(`the latest released version is current (rows ${order.map(item => `v${item.version}`).join(", ")})`, () => {
      const row = { id: ORDER, code: "SYN301", title: "Synthetic", stage: "released", client_id: CLIENT, matrix: null, expected_samples: 1, review: "accepted", created_at: "2026-11-01T10:00:00Z",
        requested_by: null, panel: null, sample: [], shipment: [], result_file: [], dataset: order };
      expect(toOrder(row as never, new Map())).toMatchObject({ currentDatasetId: V2, releasedAt: "2026-12-02T12:00:00Z" });
      const clientRow: ClientOrderRow = { code: "SYN301", title: "Synthetic", stage: "released", matrix: null, expected_samples: 1, billing_ref: null, client_id: CLIENT,
        created_at: "2026-11-01T10:00:00Z", panel: null, sample: [], shipment: [], dataset: order };
      expect(clientOrderFromRow(clientRow).release).toMatchObject({ version: 2, datasetId: V2 });
    });
  }
});
