// @vitest-environment node
// A3-14 (auditoría del 2026-12-04): las versiones que esperan la firma de quien entra, leídas sin escribir nada, en el
// demo y en vivo (la misma regla que la tarjeta "Your turn" de la versión: personTurn). Solo datos sintéticos.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cookies } from "next/headers";
import { getEnvironment } from "@/lib/environment";
import { createAdminClient } from "@/lib/supabase/server";
import { buildDataset, listSignaturesWaiting, signDataset } from "@/lib/data/release";
import { fakePostgrest } from "./helpers/fake-postgrest";

vi.mock("next/headers", () => ({ cookies: vi.fn() }));
vi.mock("@/lib/environment", () => ({ getEnvironment: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/session", () => ({ requireWorkspace: vi.fn(async () => session) }));
vi.mock("@/lib/data/checked-workbook", () => ({ recordCheckedWorkbook: vi.fn(async () => undefined) }));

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

describe("demo: versions waiting for the signed-in person's signature", () => {
  beforeEach(() => vi.mocked(getEnvironment).mockReturnValue({ mock: true, url: "", anonKey: "" }));
  // Revisión u20: en el demo, la página de la versión ofrece Sign a cada persona de ejemplo pendiente, quien sea que entre;
  // la cuenta dice lo mismo (una vez por versión) hasta que ninguna persona de ejemplo puede firmar.
  it("a built version waits while a demo signer may still sign, once per version, whoever is signed in", async () => {
    expect(await listSignaturesWaiting()).toEqual([]);
    const built = await buildDataset({ orderId: "ORD048" });
    const waiting = [{ id: built.datasetId, orderCode: "ORD048", version: 1, clientName: "Example Atlas" }];
    expect(await listSignaturesWaiting()).toEqual(waiting);
    session = { userId: "example-reviewer-a", displayName: "Demo Reviewer A", role: "Admin", view: "staff", mock: true };
    expect(await listSignaturesWaiting()).toEqual(waiting);
    await signDataset({ datasetId: built.datasetId, role: "reviewed", note: null });
    expect(await listSignaturesWaiting()).toEqual(waiting); // Demo Reviewer B may still countersign
    await signDataset({ datasetId: built.datasetId, role: "approved", note: null, actorId: "example-reviewer-b" });
    expect(await listSignaturesWaiting()).toEqual([]);
  });
});

describe("live: one read of built versions, their live signatures, the staff and the policy", () => {
  it("returns the versions the person may still sign, oldest first, and nothing for a person who may not sign", async () => {
    const tables = {
      dataset: [
        { id: "ds-1", order_id: "o-1", client_id: "c-1", version: 1, status: "built", archived_at: null, created_at: "2099-03-01T10:00:00Z" },
        { id: "ds-2", order_id: "o-2", client_id: "c-1", version: 2, status: "built", archived_at: null, created_at: "2099-03-02T10:00:00Z" },
        { id: "ds-3", order_id: "o-1", client_id: "c-1", version: 2, status: "released", archived_at: null, created_at: "2099-03-03T10:00:00Z" },
        { id: "ds-4", order_id: "o-3", client_id: "c-1", version: 1, status: "built", archived_at: null, created_at: "2099-03-04T10:00:00Z" },
        { id: "ds-5", order_id: "o-1", client_id: "c-1", version: 3, status: "built", archived_at: "2099-03-05T10:00:00Z", created_at: "2099-03-05T10:00:00Z" },
      ],
      order: [{ id: "o-1", code: "ORD201", archived_at: null }, { id: "o-2", code: "ORD202", archived_at: null }, { id: "o-3", code: "ORD203", archived_at: "2099-03-06T00:00:00Z" }],
      client: [{ id: "c-1", name: "Example Cedar" }],
      signature: [{ dataset_id: "ds-2", user_id: "u-admin", archived_at: null }, { dataset_id: "ds-1", user_id: "u-admin", archived_at: "2099-03-02T00:00:00Z" }],
      lab_staff: [{ user_id: "u-admin", display_name: "Lab Admin", role: "admin", archived_at: null }, { user_id: "u-op", display_name: "Lab Operator", role: "operator", archived_at: null }],
      release_policy: [],
    };
    const db = fakePostgrest(tables, {}, { embeds: true });
    vi.mocked(getEnvironment).mockReturnValue({ mock: false, url: "https://example.supabase.co", anonKey: "public-example" });
    vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ from: db.from }) } as never);
    session = { userId: "u-admin", displayName: "Lab Admin", role: "Admin", view: "staff", mock: false };
    // ds-1: its only signature was retracted; ds-2: already signed; ds-3 released; ds-4 archived order; ds-5 discarded.
    expect(await listSignaturesWaiting()).toEqual([{ id: "ds-1", orderCode: "ORD201", version: 1, clientName: "Example Cedar" }]);
    session = { userId: "u-op", displayName: "Lab Operator", role: "Operator", view: "staff", mock: false };
    expect(await listSignaturesWaiting()).toEqual([]);
  });
});
