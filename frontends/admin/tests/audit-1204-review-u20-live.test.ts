// @vitest-environment node
// Revisión u20 (lotes C y D de las auditorías del 2026-12-04), lecturas en vivo sobre el PostgREST falso: la cuenta de
// Release paginada y por tandas (A3-14), los tubos de la portada en una consulta por cliente (A3-16), el enlace de la
// muestra que no rompe la página (A3-11) y el paciente más allá de la primera página (A3-11). Solo datos sintéticos.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cookies } from "next/headers";
import { getEnvironment } from "@/lib/environment";
import { createAdminClient } from "@/lib/supabase/server";
import { listSignaturesWaiting } from "@/lib/data/release";
import { getRecentTubes } from "@/lib/data/study-intake";
import { getSampleDetail } from "@/lib/data/samples";
import { getPatientOverview } from "@/lib/data/studies";
import { toOrder } from "@/lib/data/orders";
import { fakePostgrest } from "./helpers/fake-postgrest";

vi.mock("next/headers", () => ({ cookies: vi.fn(), headers: vi.fn() }));
vi.mock("@/lib/environment", () => ({ getEnvironment: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/session", () => ({ requireWorkspace: vi.fn(async () => session), getAppSession: vi.fn(async () => session) }));
vi.mock("@/lib/data/checked-workbook", () => ({ recordCheckedWorkbook: vi.fn(async () => undefined) }));

const staff = { userId: "u-admin", displayName: "Lab Admin", role: "Admin", view: "staff", mock: false, clients: [{ id: "c-1", name: "Synthetic Lab Alpha", color: "cedar" }], selectedClient: null };
let session = staff;
type Db = ReturnType<typeof fakePostgrest>;
function useDb(db: Db) {
  vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ from: db.from, rpc: vi.fn(async () => ({ data: [], error: null })) }) } as never);
}
beforeEach(() => {
  vi.clearAllMocks();
  session = staff;
  vi.mocked(getEnvironment).mockReturnValue({ mock: false, url: "https://example.supabase.co", anonKey: "public-example" });
  vi.mocked(cookies).mockResolvedValue({ get: () => undefined, set: () => undefined } as never);
});

const staffRows = [{ user_id: "u-admin", display_name: "Lab Admin", role: "admin", archived_at: null }, { user_id: "u-owner", display_name: "Lab Owner", role: "owner", archived_at: null }];
const builtVersion = (n: number) => ({ id: `ds-${String(n).padStart(3, "0")}`, order_id: "o-1", client_id: "c-1", version: n, status: "built", archived_at: null, created_at: `2099-03-01T10:${String(n % 60).padStart(2, "0")}:00Z` });

describe("A3-14: the Release count reads page by page and in bounded batches", () => {
  it("a row cap hides no version and no signature: a version this person already signed never shows as waiting", async () => {
    const tables = {
      dataset: [builtVersion(1), builtVersion(2), builtVersion(3)],
      order: [{ id: "o-1", code: "ORD301", archived_at: null }],
      client: [{ id: "c-1", name: "Synthetic Lab Alpha" }],
      // ds-001 lleva tres firmas de otra persona antes de la de u-admin: un tope de 2 filas escondería la suya.
      signature: [
        { id: "sg-1", dataset_id: "ds-001", user_id: "u-owner", archived_at: null }, { id: "sg-2", dataset_id: "ds-002", user_id: "u-owner", archived_at: null },
        { id: "sg-3", dataset_id: "ds-003", user_id: "u-owner", archived_at: null }, { id: "sg-4", dataset_id: "ds-001", user_id: "u-admin", archived_at: null },
      ],
      lab_staff: staffRows, release_policy: [{ eligible_signers: ["u-admin", "u-owner"], required_signatures: 2, set_by: null, created_at: "2099-01-01T00:00:00Z", archived_at: null }],
    };
    useDb(fakePostgrest(tables, {}, { embeds: true, maxRows: 2 }));
    expect((await listSignaturesWaiting()).map(item => item.id)).toEqual(["ds-002", "ds-003"]);
  });

  it("never sends more than 100 ids in one in() filter", async () => {
    const tables = {
      dataset: Array.from({ length: 150 }, (_, i) => builtVersion(i + 1)),
      order: [{ id: "o-1", code: "ORD301", archived_at: null }], client: [{ id: "c-1", name: "Synthetic Lab Alpha" }], signature: [],
      lab_staff: staffRows, release_policy: [],
    };
    const db = fakePostgrest(tables, {}, { embeds: true });
    const sizes: number[] = [];
    const from = db.from;
    useDb({ rpc: db.rpc, from: (table: string) => {
      const query = from(table);
      const inFilter = query.in.bind(query);
      query.in = (column: string, values: unknown[]) => { sizes.push(values.length); return inFilter(column, values); };
      return query;
    } });
    expect(await listSignaturesWaiting()).toHaveLength(150);
    expect(sizes.length).toBeGreaterThan(0);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(100);
  });
});

describe("A3-16: the home's tubes, one targeted read per client", () => {
  it("reads the client's live tubes with day pending or received since the given day, with the tube's id and the patient's code", async () => {
    const tables = {
      patient: [{ id: "p-1", client_id: "c-1", code: "P-001", archived_at: null }, { id: "p-2", client_id: "c-1", code: "P-002", archived_at: "2099-01-01T00:00:00Z" }, { id: "p-3", client_id: "c-2", code: "P-003", archived_at: null }],
      visit: [
        { id: "v-1", client_id: "c-1", patient_id: "p-1", day: null, received_on: "2099-01-05", archived_at: null },
        { id: "v-2", client_id: "c-1", patient_id: "p-1", day: 7, received_on: "2099-03-04", archived_at: null },
        { id: "v-3", client_id: "c-1", patient_id: "p-1", day: 14, received_on: "2099-02-01", archived_at: null },
        { id: "v-4", client_id: "c-1", patient_id: "p-1", day: null, received_on: "2099-03-04", archived_at: "2099-03-05T00:00:00Z" },
        { id: "v-5", client_id: "c-1", patient_id: "p-2", day: null, received_on: "2099-03-04", archived_at: null },
        { id: "v-6", client_id: "c-2", patient_id: "p-3", day: null, received_on: "2099-03-04", archived_at: null },
        { id: "v-7", client_id: "c-1", patient_id: "p-1", day: 0, received_on: "2099-03-03", archived_at: null },
      ],
    };
    useDb(fakePostgrest(tables, {}, { embeds: true, maxRows: 1 }));
    expect(await getRecentTubes({ id: "c-1" }, "2099-03-03")).toEqual([
      { visitId: "v-1", code: "P-001", day: null, receivedOn: "2099-01-05" },
      { visitId: "v-2", code: "P-001", day: 7, receivedOn: "2099-03-04" },
      { visitId: "v-7", code: "P-001", day: 0, receivedOn: "2099-03-03" },
    ]);
  });
});

describe("A3-11: the sample page and its patient link", () => {
  const sampleTables = () => ({
    sample: [{ id: "s-1", sample_code: "ORD301-S001", full_name: "Sample_001", client_id: "c-1", order_id: "o-1", shipment_id: null, archived_reason: null, archived_at: null, visit_id: "v-1",
      client_sample_id: null, group1_term: null, group2_term: null, replicate_term: null, patient_term: null, time_point_term: null, matrix: "plasma", volume_ul: null, created_at: "2099-03-01T10:00:00Z" }],
    order: [{ id: "o-1", code: "ORD301", title: "Synthetic", stage: "registered", client_id: "c-1", client: { name: "Synthetic Lab Alpha" }, archived_at: null }],
    patient: [{ id: "p-1", client_id: "c-1", code: "P-001", archived_at: null }],
    visit: [{ id: "v-1", client_id: "c-1", patient_id: "p-1", day: 7, archived_at: null }],
  });
  it("a failing visit lookup drops only the patient link; the page's sample still opens", async () => {
    const db = fakePostgrest(sampleTables(), {}, { embeds: true });
    const failing = { from: (table: string) => table !== "visit" ? db.from(table) : new Proxy({}, {
      get: (_, key) => key === "then" ? (resolve: (value: unknown) => void) => resolve({ data: null, error: { code: "57014", message: "canceling statement due to statement timeout" } }) : () => failing.from("visit"),
    }) };
    useDb(failing as Db);
    const detail = await getSampleDetail("ORD301-S001");
    expect(detail?.sample.code).toBe("ORD301-S001");
    expect(detail?.visit).toBeNull();
  });

  it("the patient page opens a patient beyond the first page of the client's roster", async () => {
    const patients = Array.from({ length: 5 }, (_, i) => ({ id: `p-${i + 1}`, client_id: "c-1", code: `P-${String(i + 1).padStart(3, "0")}`, status: "complete", archived_at: null }));
    useDb(fakePostgrest({ patient: patients, visit: [] }, {}, { maxRows: 2 }));
    expect((await getPatientOverview({ id: "c-1", name: "Synthetic Lab Alpha" }, "P-005"))?.patient.code).toBe("P-005");
    expect((await getPatientOverview({ id: "c-1", name: "Synthetic Lab Alpha" }, "p-004"))?.patient.code).toBe("P-004");
    expect(await getPatientOverview({ id: "c-1", name: "Synthetic Lab Alpha" }, "P-009")).toBeNull();
  });
});

describe("A3-09: an order carries its arrival's receipt instant", () => {
  it("receivedAt is the newest live shipment's received_at, beside its lab day", () => {
    const shipment = (received_at: string | null, archived_at: string | null = null) => ({ received_at, received_by: null, carrier: null, tracking_number: null, box_count: 1, condition: "ok", archived_at,
      receipt_confirmed_at: null, receipt_confirmed_by: null, receipt_note: null, receipt_missing: null, receipt_damaged: null });
    const row = { id: "o-1", code: "ORD301", title: "Synthetic", stage: "received", client_id: "c-1", matrix: null, expected_samples: 1, review: "accepted",
      shipment: [shipment("2099-03-03T15:00:00Z"), shipment("2099-03-04T15:00:00Z", "2099-03-04T16:00:00Z"), shipment(null)], sample: [], result_file: [], dataset: [], panel: null };
    expect(toOrder(row as never, new Map() as never)).toMatchObject({ received: "2099-03-03", receivedAt: "2099-03-03T15:00:00Z" });
  });
});
