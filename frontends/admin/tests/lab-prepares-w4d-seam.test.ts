// @vitest-environment node
// Sample sync risks, W4d (F1): the read of both Nexo switches of each client, live (the user's own client, RLS) and demo.
// Synthetic data only.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cookies } from "next/headers";
import { getEnvironment } from "@/lib/environment";
import { createAdminClient } from "@/lib/supabase/server";
import { clientNexoSwitches } from "@/lib/data/clients";
import { fakePostgrest } from "./helpers/fake-postgrest";

vi.mock("next/headers", () => ({ cookies: vi.fn() }));
vi.mock("@/lib/environment", () => ({ getEnvironment: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/session", () => ({ requireWorkspace: vi.fn(), getAppSession: vi.fn() }));

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const jar = new Map<string, string>();
beforeEach(() => {
  vi.clearAllMocks(); jar.clear();
  vi.mocked(cookies).mockResolvedValue({ get: (name: string) => jar.has(name) ? { value: jar.get(name) } : undefined, set: (name: string, value: string) => jar.set(name, value) } as never);
  vi.mocked(getEnvironment).mockReturnValue({ mock: false, url: "https://example.supabase.co", anonKey: "public-example" });
  const db = fakePostgrest({ client: [{ id: A, nexo_access: true, members_prepare: false }, { id: B, nexo_access: true, members_prepare: true }] });
  vi.mocked(createAdminClient).mockResolvedValue({ schema: () => db } as never);
});

describe("clientNexoSwitches", () => {
  it("live: only the clients asked for; an id that is not a client id reads nothing", async () => {
    expect(await clientNexoSwitches([A, B])).toEqual(new Map([[A, { nexoAccess: true, membersPrepare: false }], [B, { nexoAccess: true, membersPrepare: true }]]));
    expect(await clientNexoSwitches([B])).toEqual(new Map([[B, { nexoAccess: true, membersPrepare: true }]]));
    expect(await clientNexoSwitches(["not-a-uuid"])).toEqual(new Map());
  });
  it("demo: no client changed yet means no switch on", async () => {
    vi.mocked(getEnvironment).mockReturnValue({ mock: true, url: "", anonKey: "" });
    expect(await clientNexoSwitches([A])).toEqual(new Map());
  });
});
