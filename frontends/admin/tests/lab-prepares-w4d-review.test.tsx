// Sample sync risks, W4d review (Codex astra, ASTR1-5): "Prepare in Nexo before the client opens it" follows what Nexo
// itself does. The task lists each version a client opens only after the lab prepares it (Nexo's rule for a client
// member, admin.nexo_dataset_for_caller 0058: released, unwithdrawn, pseudonymised, order and client active, the order's
// current version) until Nexo Collab has a project for it (as Nexo's Start reads "prepared"). Synthetic data only.
import { render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cookies } from "next/headers";
import { getEnvironment } from "@/lib/environment";
import { createAdminClient } from "@/lib/supabase/server";
import { listLabPrepares, type LabPrepareVersion } from "@/lib/data/lab-prepares";
import { preparedInNexo } from "@/lib/data/nexo-prepared";
import { staffHome, type StaffHomeInput } from "@/lib/staff-home";
import { fakePostgrest } from "./helpers/fake-postgrest";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ cookies: vi.fn() }));
vi.mock("@/lib/environment", () => ({ getEnvironment: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/session", () => ({ requireWorkspace: vi.fn(), getAppSession: vi.fn() }));

const NEXO = "https://nexo.example.test";
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [A, B, C, D] = [1, 2, 3, 4].map(n => uuid(100 + n));
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("NEXT_PUBLIC_NEXO_URL", NEXO);
  vi.stubEnv("NEXT_PUBLIC_NEXO_CLIENT_ACCESS", "1");
  vi.mocked(cookies).mockResolvedValue({ get: () => undefined, set: () => undefined } as never);
  vi.mocked(getEnvironment).mockReturnValue({ mock: false, url: "https://example.supabase.co", anonKey: "public-example" });
});
afterEach(() => { vi.unstubAllEnvs(); });

// Client A: Nexo on, its members do not prepare. B: they prepare. C: archived (its switches were left on). D: no Nexo.
const clients = [
  { id: A, name: "Example Cedar", nexo_access: true, members_prepare: false, archived_at: null },
  { id: B, name: "Example Atlas", nexo_access: true, members_prepare: true, archived_at: null },
  { id: C, name: "Example Birch", nexo_access: true, members_prepare: false, archived_at: "2099-03-01T00:00:00Z" },
  { id: D, name: "Example Dune", nexo_access: false, members_prepare: false, archived_at: null },
];
const order = (n: number, client: string, archived: string | null = null) => ({ id: uuid(200 + n), code: `ORD2${String(n).padStart(2, "0")}`, client_id: client, archived_at: archived });
const orders = [order(1, A), order(2, A, "2099-03-05T00:00:00Z"), order(3, C), order(4, A), order(5, A), order(6, B), order(7, D), order(8, A)];
const dataset = (n: number, orderN: number, version: number, over: Record<string, unknown> = {}) => ({
  id: uuid(300 + n), order_id: uuid(200 + orderN), client_id: orders[orderN - 1].client_id, version, status: "released", archived_at: null,
  released_at: `2099-03-0${Math.min(9, n)}T10:00:00Z`, ...over,
});
const datasets = [
  dataset(1, 1, 1), // A, the order's only version: to prepare
  dataset(2, 2, 1), // A, archived order: Nexo refuses it
  dataset(3, 3, 1), // C, archived client: Nexo refuses it
  dataset(4, 4, 1), dataset(5, 4, 2), // A, v1 and v2 both still released: the portal opens v2
  dataset(6, 5, 1), // A, built before client pseudonyms (0058): Nexo refuses it
  dataset(7, 6, 1), // B, its members prepare
  dataset(8, 7, 1), // D, no Nexo
  dataset(9, 8, 1, { status: "withdrawn", archived_at: "2099-03-09T12:00:00Z" }), // A, withdrawn
];
const privacy = datasets.map(row => ({ dataset_id: row.id, pseudonymised: row.id !== uuid(306) }));
function live(maxRows?: number) {
  const db = fakePostgrest({ client: clients.map(row => ({ ...row })), order: orders.map(row => ({ ...row })), dataset: datasets.map(row => ({ ...row })), dataset_privacy: privacy.map(row => ({ ...row })) }, {}, { maxRows });
  vi.mocked(createAdminClient).mockResolvedValue({ schema: () => db } as never);
}
const ids = (rows: LabPrepareVersion[]) => rows.map(row => row.datasetId).sort();

describe("listLabPrepares: the versions Nexo opens to the client only after the lab prepares them (ASTR2, ASTR3, ASTR5)", () => {
  it("only the current, pseudonymised version of an active order of an active client whose members do not prepare", async () => {
    live();
    const rows = await listLabPrepares();
    expect(ids(rows)).toEqual([uuid(301), uuid(305)]);
    expect(rows.find(row => row.datasetId === uuid(305))).toEqual({ datasetId: uuid(305), orderCode: "ORD204", version: 2, clientId: A, clientName: "Example Cedar", releasedAt: "2099-03-05T10:00:00Z" });
  });
  it("PostgREST's row cap does not cut it: every read goes page by page (ASTR5)", async () => {
    live(1);
    expect(ids(await listLabPrepares())).toEqual([uuid(301), uuid(305)]);
  });
  it("for one version (Release): v1 while v2 is the one the portal opens, an unpseudonymised one and an archived order are not", async () => {
    live();
    expect(ids(await listLabPrepares([uuid(305)]))).toEqual([uuid(305)]);
    expect(await listLabPrepares([uuid(304)])).toEqual([]);
    expect(await listLabPrepares([uuid(306)])).toEqual([]);
    expect(await listLabPrepares([uuid(302)])).toEqual([]);
    expect(await listLabPrepares(["not-a-uuid"])).toEqual([]);
  });
});

describe("preparedInNexo: Nexo Collab's own answer, as its Start reads it (ASTR1; second review ASTR1-D)", () => {
  const answer = (status: number, client = A) => new Response(JSON.stringify(status === 200 ? { projectId: "p", workspace: `nexo-client-${client}`, settings: { samples: ["S1"] } } : { error: "unknown_project" }), { status });
  it("GET <collab>/projects?dataset=<id>&workspace=<client's> with the person's token: 200 prepared, 404 not yet", async () => {
    const fetch = vi.fn(async (url: string) => answer(url.includes(uuid(301)) ? 200 : 404));
    const prepared = await preparedInNexo([{ datasetId: uuid(301), clientId: A }, { datasetId: uuid(305), clientId: A }], { base: "http://127.0.0.1:3975/collab/", token: async () => "synthetic-token", fetch });
    expect(prepared).toEqual(new Map([[uuid(301), "prepared"], [uuid(305), "pending"]]));
    expect(fetch).toHaveBeenCalledWith(`http://127.0.0.1:3975/collab/projects?dataset=${uuid(301)}&workspace=nexo-client-${A}`, expect.objectContaining({ headers: { "X-Nexo-Admin-Token": "synthetic-token" } }));
  });
  it("any other answer, or no token, is unknown, never \"not prepared\"; no address configured says so", async () => {
    expect(await preparedInNexo([{ datasetId: uuid(301), clientId: A }], { base: "http://127.0.0.1:3975/collab", token: async () => "t", fetch: async () => answer(503) })).toEqual(new Map([[uuid(301), "unknown"]]));
    expect(await preparedInNexo([{ datasetId: uuid(301), clientId: A }], { base: "http://127.0.0.1:3975/collab", token: async () => null, fetch: async () => answer(200) })).toEqual(new Map([[uuid(301), "unknown"]]));
    expect(await preparedInNexo([{ datasetId: uuid(301), clientId: A }], { base: "" })).toBe("unconfigured");
    expect(await preparedInNexo([{ datasetId: uuid(301), clientId: A }], { base: "/nexo/collab" })).toBe("unconfigured");
  });
});

describe("lab Home: one line per version still to prepare (ASTR1)", () => {
  const now = new Date("2099-03-30T12:00:00-04:00");
  const version = (n: number, releasedAt: string): LabPrepareVersion => ({ datasetId: `ds-${n}`, orderCode: `ORD3${n}`, version: 1, clientId: A, clientName: "Example Cedar", releasedAt });
  const versions = [version(1, "2099-03-01T10:00:00Z"), version(2, "2099-03-28T10:00:00Z"), version(3, "2099-03-29T10:00:00Z")];
  const input = (prepare: StaffHomeInput["prepare"]): StaffHomeInput => ({ orders: [], clients: [], now, checkins: [], signatures: [], tubes: [], prepare });
  const lines = (data: ReturnType<typeof staffHome>) => data.waiting.filter(item => item.key === "prepare").map(item => [item.label, item.href]);

  it("Nexo answered: every version it has not prepared, however old, each with its own link; a prepared one is gone", () => {
    const data = staffHome(input({ versions, prepared: new Map([["ds-1", "pending"], ["ds-2", "pending"], ["ds-3", "prepared"]]) }));
    expect(lines(data)).toEqual([
      ["Prepare ORD31 v1 in Nexo before the client opens it", "/release/ds-1"],
      ["Prepare ORD32 v1 in Nexo before the client opens it", "/release/ds-2"],
    ]);
    expect(data.unread).toEqual([]);
  });
  it("without Nexo's answer: every version stays (second review, ASTR1-D), and a failed answer is said", () => {
    expect(lines(staffHome(input({ versions, prepared: "unconfigured" }))).map(([, href]) => href)).toEqual(["/release/ds-1", "/release/ds-2", "/release/ds-3"]);
    const failed = staffHome(input({ versions, prepared: null }));
    expect(lines(failed).map(([, href]) => href)).toEqual(["/release/ds-1", "/release/ds-2", "/release/ds-3"]);
    expect(failed.unread).toEqual(["which datasets the lab already prepared in Nexo"]);
    expect(staffHome(input(null)).unread).toEqual(["datasets to prepare in Nexo"]);
  });
  it("needs this environment to open Nexo to clients at all", () => {
    vi.stubEnv("NEXT_PUBLIC_NEXO_CLIENT_ACCESS", "");
    expect(lines(staffHome(input({ versions, prepared: new Map() })))).toEqual([]);
  });
});
