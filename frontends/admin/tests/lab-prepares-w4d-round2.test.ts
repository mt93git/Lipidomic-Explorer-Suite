// @vitest-environment node
// Sample sync risks, W4d, second review (ASTR1-D, ASTR10, ASTR13): which released versions the lab still has to prepare
// in Nexo. "Prepared" is what the client's own open needs: a project of that dataset in the client's workspace with its
// preparation settings. A version Nexo could not answer for stays on the list (unknown, never hidden); the staff token
// never leaves for another origin; the whole read has one deadline and a bounded number of requests. Synthetic data only.
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getEnvironment } from "@/lib/environment";
import type { LabPrepareVersion } from "@/lib/data/lab-prepares";
import { labPrepareRead, preparedInNexo } from "@/lib/data/nexo-prepared";
import { staffHome, type StaffHomeInput } from "@/lib/staff-home";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/environment", () => ({ getEnvironment: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/data/lab-prepares", () => ({ listLabPrepares: vi.fn() }));

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const asked = (n: number, clientId = A) => ({ datasetId: `ds-${n}`, clientId });
const version = (n: number, releasedAt: string, clientId = A): LabPrepareVersion => ({ datasetId: `ds-${n}`, orderCode: `ORD5${n}`, version: 1, clientId, clientName: "Example Cedar", releasedAt });
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const settings = { samples: ["S1", "S2"] };
const base = "http://127.0.0.1:3975/collab";
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("NEXT_PUBLIC_NEXO_URL", "https://nexo.example.test");
  vi.stubEnv("NEXT_PUBLIC_NEXO_CLIENT_ACCESS", "1");
  vi.mocked(getEnvironment).mockReturnValue({ mock: false, url: "https://example.supabase.co", anonKey: "public-example" });
});
afterEach(() => { vi.unstubAllEnvs(); });

describe("ASTR1-D: prepared means the client's own open would join a prepared board", () => {
  it("asks for the client's workspace; only a project there with its settings is prepared", async () => {
    const fetch = vi.fn(async (url: string) => {
      const id = new URL(url).searchParams.get("dataset");
      if (id === "ds-1") return json(200, { projectId: "p1", workspace: `nexo-client-${A}`, settings });
      if (id === "ds-2") return json(200, { projectId: "p2", workspace: `nexo-client-${A}` }); // a board without settings
      if (id === "ds-3") return json(200, { projectId: "p3", workspace: "lab-only", settings }); // seen only by the lab
      return json(404, { error: "unknown_project" });
    });
    const states = await preparedInNexo([asked(1), asked(2), asked(3), asked(4)], { base, token: async () => "synthetic-token", fetch });
    expect(states).toEqual(new Map([["ds-1", "prepared"], ["ds-2", "pending"], ["ds-3", "unknown"], ["ds-4", "pending"]]));
    expect(fetch).toHaveBeenCalledWith(`${base}/projects?dataset=ds-1&workspace=nexo-client-${A}`, expect.objectContaining({ headers: { "X-Nexo-Admin-Token": "synthetic-token" } }));
  });
  it("one failed answer loses only that version, which stays listed as not confirmed", async () => {
    const fetch = vi.fn(async (url: string) => new URL(url).searchParams.get("dataset") === "ds-2" ? json(503, {}) : json(200, { workspace: `nexo-client-${A}`, settings }));
    const states = await preparedInNexo([asked(1), asked(2)], { base, token: async () => "t", fetch });
    expect(states).toEqual(new Map([["ds-1", "prepared"], ["ds-2", "unknown"]]));
    const now = new Date("2099-03-30T12:00:00-04:00");
    const input = (prepared: StaffHomeInput["prepare"]): StaffHomeInput => ({ orders: [], clients: [], now, checkins: [], signatures: [], tubes: [], prepare: prepared });
    const data = staffHome(input({ versions: [version(1, "2099-03-29T10:00:00Z"), version(2, "2099-01-01T10:00:00Z")], prepared: states }));
    expect(data.waiting.filter(line => line.key === "prepare").map(line => [line.href, line.detail])).toEqual([["/release/ds-2", "Example Cedar · not confirmed in Nexo"]]);
    expect(data.unread).toEqual(["which datasets the lab already prepared in Nexo"]);
  });
  it("without an address for Nexo, every version waits, however old it is", () => {
    const now = new Date("2099-03-30T12:00:00-04:00");
    const data = staffHome({ orders: [], clients: [], now, checkins: [], signatures: [], tubes: [], prepare: { versions: [version(1, "2099-01-01T10:00:00Z"), version(2, "2099-03-29T10:00:00Z")], prepared: "unconfigured" } });
    expect(data.waiting.filter(line => line.key === "prepare").map(line => line.href)).toEqual(["/release/ds-1", "/release/ds-2"]);
  });
});

describe("ASTR10: the staff token never follows a redirect, and never leaves over plain HTTP", () => {
  const servers: Server[] = [];
  const listen = (handler: Parameters<typeof createServer>[1]) => new Promise<number>(resolve => {
    const server = createServer(handler); servers.push(server);
    server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port));
  });
  afterEach(async () => { await Promise.all(servers.splice(0).map(server => new Promise(resolve => server.close(resolve)))); });

  it("a redirect from Collab's address is not followed with the token; the version is not confirmed", async () => {
    const seen: IncomingHttpHeaders[] = [];
    const elsewhere = await listen((request, response) => { seen.push(request.headers); response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ workspace: `nexo-client-${A}`, settings })); });
    const collab = await listen((request, response) => { response.writeHead(307, { Location: `http://127.0.0.1:${elsewhere}${request.url}` }).end(); });
    const states = await preparedInNexo([asked(1)], { base: `http://127.0.0.1:${collab}/collab`, token: async () => "synthetic-staff-token" });
    expect(states).toEqual(new Map([["ds-1", "unknown"]]));
    expect(seen).toEqual([]);
  });
  it("plain HTTP is accepted only on this machine (loopback); a remote one is not asked at all", async () => {
    const fetch = vi.fn(async () => json(404, {}));
    expect(await preparedInNexo([asked(1)], { base: "http://collab.example.test/collab", token: async () => "t", fetch })).toBe("unconfigured");
    expect(await preparedInNexo([asked(1)], { base: "https://user:secret@collab.example.test/collab", token: async () => "t", fetch })).toBe("unconfigured");
    expect(fetch).not.toHaveBeenCalled();
    expect(await preparedInNexo([asked(1)], { base: "https://collab.example.test/collab/", token: async () => "t", fetch })).toEqual(new Map([["ds-1", "pending"]]));
    expect(await preparedInNexo([asked(1)], { base: "http://localhost:3975/collab", token: async () => "t", fetch })).toEqual(new Map([["ds-1", "pending"]]));
    for (const [, init] of fetch.mock.calls as unknown as [string, RequestInit][]) expect(init.redirect).toBe("error");
  });
});

describe("ASTR13: one deadline for the whole read, and a bounded number of requests at once", () => {
  it("never more than four requests in flight, each version keeps its own answer", async () => {
    let inFlight = 0, most = 0;
    const fetch = vi.fn(async () => { inFlight++; most = Math.max(most, inFlight); await new Promise(resolve => setTimeout(resolve, 5)); inFlight--; return json(404, {}); });
    const states = await preparedInNexo(Array.from({ length: 12 }, (_, n) => asked(n)), { base, token: async () => "t", fetch });
    expect(most).toBeLessThanOrEqual(4);
    expect([...(states as Map<string, string>).values()]).toEqual(Array(12).fill("pending"));
  });
  it("a request that never answers, or a token that never comes, ends at the deadline as not confirmed", async () => {
    const fetch = vi.fn(async (url: string) => new URL(url).searchParams.get("dataset") === "ds-2" ? new Promise<Response>(() => {}) : json(404, {}));
    const started = Date.now();
    expect(await preparedInNexo([asked(1), asked(2)], { base, token: async () => "t", fetch, deadlineMs: 100 })).toEqual(new Map([["ds-1", "pending"], ["ds-2", "unknown"]]));
    expect(await preparedInNexo([asked(1)], { base, token: () => new Promise(() => {}), fetch, deadlineMs: 100 })).toEqual(new Map([["ds-1", "unknown"]]));
    expect(Date.now() - started).toBeLessThan(1000);
  });
  it("Home's block: a list that never comes ends at the deadline; the time left bounds Nexo's answer", async () => {
    const started = Date.now();
    expect(await labPrepareRead({ list: () => new Promise(() => {}), deadlineMs: 100 })).toBeNull();
    expect(Date.now() - started).toBeLessThan(1000);
    const ask = vi.fn(async (versions: readonly { datasetId: string }[], _deps: { deadlineMs?: number }) => new Map(versions.map(item => [item.datasetId, "pending" as const])));
    const read = await labPrepareRead({ list: async () => [version(1, "2099-03-29T10:00:00Z", B)], ask, deadlineMs: 1000 });
    expect(read?.prepared).toEqual(new Map([["ds-1", "pending"]]));
    expect(ask).toHaveBeenCalledWith([{ datasetId: "ds-1", clientId: B }], expect.objectContaining({ deadlineMs: expect.any(Number) }));
    expect(ask.mock.calls[0]?.[1].deadlineMs).toBeLessThanOrEqual(1000);
  });
});
