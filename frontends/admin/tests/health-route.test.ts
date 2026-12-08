// @vitest-environment node
// GET /api/health, the probe the auto-deploy asks after it restarts Admin: 200 only when this build reads the database
// with its service key (one call of admin.clinical_sync_sources, a service-role function present in both databases),
// with the build's commit so the deploy knows the new build is the one answering. The demo (or a server with no
// Supabase settings), a missing service key or a database that does not answer is 503. Nothing it read is returned.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/health/route";
import { createServiceClient } from "@/lib/supabase/service";
import { getEnvironment } from "@/lib/environment";

vi.mock("@/lib/environment", () => ({ getEnvironment: vi.fn() }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: vi.fn() }));

const live = { url: "http://127.0.0.1:1", anonKey: "synthetic-anon", mock: false };
const client = (result: { data: unknown; error: { code?: string; message: string } | null }) => {
  const rpc = vi.fn().mockResolvedValue(result);
  vi.mocked(createServiceClient).mockReturnValue({ rpc } as never);
  return rpc;
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("NEXT_PUBLIC_BUILD_COMMIT", "0123456789abcdef0123456789abcdef01234567");
  vi.mocked(getEnvironment).mockReturnValue(live);
});
afterEach(() => vi.unstubAllEnvs());

describe("GET /api/health", () => {
  it("answers 200 with the build's commit when the database answers, returning nothing it read", async () => {
    const rpc = client({ data: [{ client_id: "x", client_name: "Synthetic Lab", site: "s", file_id: "f" }], error: null });
    const response = await GET();
    expect(rpc).toHaveBeenCalledWith("clinical_sync_sources", {});
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual({ status: "ok", commit: "0123456789abcdef0123456789abcdef01234567" });
  });

  it("answers 503 in the demo, without a service key, and when the database refuses or does not answer", async () => {
    vi.mocked(getEnvironment).mockReturnValue({ ...live, mock: true });
    let response = await GET();
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ status: "demo" });
    expect(createServiceClient).not.toHaveBeenCalled();

    vi.mocked(getEnvironment).mockReturnValue(live);
    vi.mocked(createServiceClient).mockReturnValue(null);
    response = await GET();
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ status: "no-service-key" });

    client({ data: null, error: { code: "PGRST301", message: "JWT invalid" } });
    response = await GET();
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ status: "database", commit: "0123456789abcdef0123456789abcdef01234567" });

    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(createServiceClient).mockReturnValue({ rpc: vi.fn().mockRejectedValue(new TypeError("fetch failed")) } as never);
    response = await GET();
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ status: "database" });
  });

  it("says unknown when the build has no commit", async () => {
    vi.stubEnv("NEXT_PUBLIC_BUILD_COMMIT", "");
    client({ data: [], error: null });
    expect(await (await GET()).json()).toEqual({ status: "ok", commit: "unknown" });
  });
});
