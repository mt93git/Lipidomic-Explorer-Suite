// @vitest-environment node
// F9 (sample sync risks, W4d): a tube checked in by its client sample ID confirms with the sample code the database
// matched (check_in_tube returns the new shipment_tube row; its sample says which code), not with the typed label.
// Synthetic data only.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cookies } from "next/headers";
import { getEnvironment } from "@/lib/environment";
import { createAdminClient } from "@/lib/supabase/server";
import { checkInTube } from "@/lib/data/shipment-checkin";
import { fakePostgrest } from "./helpers/fake-postgrest";

vi.mock("next/headers", () => ({ cookies: vi.fn() }));
vi.mock("@/lib/environment", () => ({ getEnvironment: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: vi.fn() }));

type Row = Record<string, unknown>;
let tables: Record<string, Row[]>;
let answer: { data: unknown; error: { code?: string; message: string } | null };
const rpc = vi.fn(async () => answer);

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(cookies).mockResolvedValue({ get: () => undefined, set: () => undefined } as never);
  vi.mocked(getEnvironment).mockReturnValue({ mock: false, url: "https://example.supabase.co", anonKey: "public-example" });
  tables = {
    // A second tube of another sample: the read must be of the row check_in_tube returned, not any row.
    sample: [{ id: "smp-34", sample_code: "ORD044-S034" }, { id: "smp-35", sample_code: "ORD044-S035" }],
    shipment_tube: [{ id: "tube-0", sample_id: "smp-34" }, { id: "tube-1", sample_id: "smp-35" }],
  };
  answer = { data: "tube-1", error: null };
  const db = { ...fakePostgrest(tables, {}, { embeds: true }), rpc };
  vi.mocked(createAdminClient).mockResolvedValue({ schema: () => db } as never);
});

const input = { label: " syn-11-d0 ", condition: "intact" as const, box: "B12", position: "C2", note: "" };

describe("check-in by a client sample ID", () => {
  it("returns the sample code check_in_tube matched, not the typed label", async () => {
    await expect(checkInTube("ORD044", "ship-1", input)).resolves.toEqual({ sampleCode: "ORD044-S035" });
    expect(rpc).toHaveBeenCalledWith("check_in_tube", expect.objectContaining({ p_shipment_id: "ship-1", p_label: " syn-11-d0 " }));
  });

  // W4d review ASTR6: the typed label may be a client alias (SYN-11-D0), never a sample code. When the checked-in row
  // cannot be read back, the check-in still succeeded, but its sample code is not confirmed: null, never the alias.
  it("says the sample code is not confirmed when the checked-in row cannot be read, never the typed label", async () => {
    tables.shipment_tube.splice(1, 1);
    await expect(checkInTube("ORD044", "ship-1", input)).resolves.toEqual({ sampleCode: null });
  });

  it("a refusal still comes back as the database's message", async () => {
    answer = { data: null, error: { code: "P0002", message: "unknown tube label SYN-99: it is not on the manifest of ORD044" } };
    await expect(checkInTube("ORD044", "ship-1", { ...input, label: "SYN-99" })).rejects.toThrow(/SYN-99/);
  });
});
