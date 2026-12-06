// @vitest-environment node
// A3-17 en modo live: con dos versiones publicadas a la vez (antes de marcar la primera como superseded), la versión
// vigente de un pedido es la última; el libro de la v2 se añade a esa versión y no se rechaza como formulario viejo.
// Solo datos sintéticos.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createAdminClient } from "@/lib/supabase/server";
import { addDeliverable } from "@/lib/data/deliverables";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/environment", () => ({ getEnvironment: () => ({ mock: false, url: "https://example.supabase.co", anonKey: "public-example" }) }));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/session", () => ({
  getAppSession: vi.fn(async () => staff),
  requireWorkspace: vi.fn(async () => staff),
}));
const staff = { userId: "11111111-1111-4111-8111-111111111111", displayName: "Example Operator", role: "Operator", view: "staff", mock: false, clients: [], selectedClient: null };

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const rpc = vi.fn();
const order = {
  id: "22222222-2222-4222-8222-222222222222", client_id: "33333333-3333-4333-8333-333333333333", code: "SYN301", review: "accepted", archived_at: null,
  dataset: [
    { id: "44444444-4444-4444-8444-444444444441", version: 1, status: "released", archived_at: null },
    { id: "44444444-4444-4444-8444-444444444442", version: 2, status: "released", archived_at: null },
  ],
};
beforeEach(() => {
  vi.clearAllMocks();
  rpc.mockImplementation(async (name: string) => ({ data: name === "add_deliverable" ? "55555555-5555-4555-8555-555555555555" : null, error: null }));
  vi.mocked(createAdminClient).mockResolvedValue({
    schema: () => ({
      from: (table: string) => table === "order"
        ? { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: order, error: null }) }) }) }
        : { select: () => ({ in: async () => ({ data: order.dataset.map(item => ({ dataset_id: item.id, pseudonymised: true })), error: null }) }) },
      rpc,
    }),
    storage: { from: () => ({ upload: async () => ({ error: null }), remove: async () => ({ error: null }) }) },
  } as never);
});

describe("A3-17 live: the current released version is the latest one", () => {
  it("adds v2's workbook to v2 while v1 is still released (not superseded yet)", async () => {
    const bytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4]);
    const result = await addDeliverable("SYN301", {
      title: "Analysis workbook, dataset v2", kind: "table", fileName: "SYN301_dataset_v2.xlsx", contentType: XLSX, bytes, visible: false,
      attach: "dataset", datasetId: order.dataset[1].id, checked: false,
    });
    expect(result).toBe("added");
    expect(rpc).toHaveBeenCalledWith("add_deliverable", expect.objectContaining({ p_dataset_id: order.dataset[1].id, p_visible: false }));
    expect(rpc).not.toHaveBeenCalledWith("confirm_deliverable", expect.anything());
  });
});
