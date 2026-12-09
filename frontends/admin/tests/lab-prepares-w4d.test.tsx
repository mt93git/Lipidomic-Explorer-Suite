// Sample sync risks, W4d (F1): a client whose members do not prepare datasets in Nexo (members_prepare off) cannot
// open a released version until the lab has prepared it there. Release and the lab Home say so, with a link.
// Synthetic data only.
import { render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ReleaseDatasetPage from "@/app/(workspace)/release/[id]/page";
import { StaffHome } from "@/app/(workspace)/home/./staff-home";
import { clientNexoSwitches } from "@/lib/data/clients";
import { listLabPrepares } from "@/lib/data/lab-prepares";
import { labPrepareRead } from "@/lib/data/nexo-prepared";
import { DataError, clientOpensNexo, getDataset, readDatasetWorkbook, type DatasetRecord, type VersionSummary } from "@/lib/data/release";
import { demoSession } from "@/lib/demo";
import { defaultPolicy, labPrepareLink, labPrepareTask, type LabPerson } from "@/lib/release";

vi.mock("@/lib/session", () => ({ requireWorkspace: vi.fn(async () => demoSession) }));
vi.mock("@/lib/data/release", () => {
  class DataError extends Error {}
  return { DataError, getDataset: vi.fn(), readDatasetWorkbook: vi.fn(), releasedWorkbookShare: vi.fn(async () => null), clientOpensNexo: vi.fn(async () => true), listSignaturesWaiting: vi.fn(async () => []) };
});
vi.mock("@/lib/data/clients", () => ({ clientNexoSwitches: vi.fn() }));
// W4d review (ASTR1-5): the task's own read (Nexo's conditions) and Nexo Collab's "prepared" answer.
vi.mock("@/lib/data/lab-prepares", () => ({ listLabPrepares: vi.fn() }));
vi.mock("@/lib/data/nexo-prepared", () => ({ preparedInNexo: vi.fn(), labPrepareRead: vi.fn() }));
// The lab Home's other sources, quiet.
vi.mock("@/lib/data/orders", () => ({ listOrders: vi.fn(async () => []), listClients: vi.fn(async () => []) }));
vi.mock("@/lib/data/shipment-checkin", () => ({ listAwaitingCheckin: vi.fn(async () => []) }));
vi.mock("@/lib/data/study-intake", () => ({ getRecentTubes: vi.fn(async () => []) }));
vi.mock("next/navigation", () => ({ notFound: vi.fn(), usePathname: () => "/home" }));
vi.mock("@/app/(workspace)/release/actions", () => ({ signDatasetAction: vi.fn(), releaseDatasetAction: vi.fn(), withdrawDatasetAction: vi.fn(), supersedeDatasetAction: vi.fn() }));

const NEXO = "https://nexo.example.test";
beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_NEXO_URL", NEXO);
  vi.stubEnv("NEXT_PUBLIC_NEXO_CLIENT_ACCESS", "1");
});
afterEach(() => { vi.unstubAllEnvs(); });

const off = { nexoAccess: true, membersPrepare: false };
const on = { nexoAccess: true, membersPrepare: true };

describe("labPrepareLink: the lab prepares first only when the client opens Nexo and its members do not prepare", () => {
  it("members_prepare off: the Open in Nexo address; on, no Nexo for the client, or no switches: none", () => {
    expect(labPrepareLink("d-1", off)).toBe(`${NEXO}/?dataset=d-1`);
    expect(labPrepareLink("d-1", on)).toBeNull();
    expect(labPrepareLink("d-1", { nexoAccess: false, membersPrepare: false })).toBeNull();
    expect(labPrepareLink("d-1", undefined)).toBeNull();
    expect(labPrepareLink(null, off)).toBeNull();
    vi.stubEnv("NEXT_PUBLIC_NEXO_CLIENT_ACCESS", "");
    expect(labPrepareLink("d-1", off)).toBeNull(); // this environment does not open Nexo to clients at all
  });
});

describe("Release page", () => {
  const ben: LabPerson = { userId: "u-ben", name: "Example Ben", role: "owner" };
  const file = (label: string, sha: string) => ({ label, sheets: ["Sheet"], sha256: sha.repeat(64), sizeBytes: 2048, path: null });
  const dataset = (over: Partial<DatasetRecord> = {}): DatasetRecord => ({
    id: "d-1", orderId: "o-1", orderCode: "ORD900", orderTitle: "Synthetic pilot", clientId: "c-1", clientName: "Example Client",
    version: 1, status: "released", builtAt: "2026-11-09T16:57:00Z", builtBy: "Example Operator", releasedAt: "2026-11-10T16:57:00Z", projectId: null, projectName: null,
    full: file("Dataset v1 workbook", "a"), analysis: file("Analysis file", "b"), companion: file("Companion file", "c"),
    provenance: { sourceSha256: "d".repeat(64), sciexOsVersion: null, processingMethod: null, acceptedAt: null, headers: null },
    signatures: [], exclusions: [], archivedAt: null, archivedReason: null, ...over,
  });
  // pending: what listLabPrepares answers for this version (Nexo's conditions; ASTR2); versions: the order's others.
  const show = async (switches: typeof off | null, over: Partial<DatasetRecord> = {}, query: Record<string, string> = {}, pending = true, versions: VersionSummary[] = []) => {
    vi.mocked(getDataset).mockResolvedValue({ dataset: dataset(over), policy: { ...defaultPolicy, requiredSignatures: 2 }, people: [ben], me: ben, versions, demoActors: null });
    vi.mocked(readDatasetWorkbook).mockRejectedValue(new DataError("synthetic: no workbook here"));
    vi.mocked(clientNexoSwitches).mockImplementation(async () => switches ? new Map([["c-1", switches]]) : Promise.reject(new Error("refused")));
    vi.mocked(listLabPrepares).mockResolvedValue(pending ? [{ datasetId: "d-1", orderCode: "ORD900", version: 1, clientId: "c-1", clientName: "Example Client", releasedAt: "2026-11-10T16:57:00Z" }] : []);
    document.body.innerHTML = "";
    render(await ReleaseDatasetPage({ params: Promise.resolve({ id: "d-1" }), searchParams: Promise.resolve(query) }));
  };
  const task = () => screen.queryByText(`${labPrepareTask}.`)?.closest("p") ?? null;

  it("a released version of a client whose members do not prepare: the task, with Prepare in Nexo", async () => {
    await show(off);
    expect(task()).toHaveTextContent("Example Client's people do not prepare data in Nexo, so they can open this version only after the lab prepares it there.");
    expect(within(task()!).getByRole("link", { name: "Prepare in Nexo" })).toHaveAttribute("href", `${NEXO}/?dataset=d-1`);
    expect(clientNexoSwitches).toHaveBeenCalledWith(["c-1"]);
  });
  it("the released banner no longer says the client can simply open it", async () => {
    await show(off, {}, { released: "1" });
    expect(screen.getByText(/ORD900 is now Released/)).toHaveTextContent("the client can open it in Nexo once the lab has prepared it there.");
  });
  it("members prepare themselves, a failed read, a client without Nexo, or a version that is not released: no task", async () => {
    await show(on);
    expect(task()).toBeNull();
    await show(null);
    expect(task()).toBeNull();
    vi.mocked(clientNexoSwitches).mockResolvedValueOnce(new Map([["c-1", { nexoAccess: false, membersPrepare: false }]]));
    await show(off);
    expect(task()).toBeNull();
    await show(off, { status: "withdrawn", archivedAt: "2026-11-11T10:00:00Z", archivedReason: "Synthetic reason" });
    expect(task()).toBeNull();
  });
  it("ASTR2: a version Nexo would still refuse the client (no pseudonyms, archived order or client) is not offered", async () => {
    await show(off, {}, {}, false);
    expect(task()).toBeNull();
    expect(listLabPrepares).toHaveBeenCalledWith(["d-1"], { anyPreparer: true });
  });
  it("ASTR3: back on ?released=1 after a withdrawal, nothing says the client can open it", async () => {
    await show(off, { status: "withdrawn", archivedAt: "2026-11-11T10:00:00Z", archivedReason: "Synthetic reason" }, { released: "1" });
    // Second review (ASTR3-D): nor that it is released at all.
    expect(screen.queryByText(/ORD900 is now Released/)).toBeNull();
    expect(screen.getByText(/no longer the order's released version/)).not.toHaveTextContent(/can open it|could not be verified/);
    expect(task()).toBeNull();
  });
  it("ASTR3: while a newer version is also released, the older one is neither announced nor offered", async () => {
    await show(off, {}, { released: "1" }, true, [{ id: "d-2", version: 2, status: "released" }] as VersionSummary[]);
    expect(screen.queryByText(/ORD900 is now Released/)).toBeNull();
    expect(screen.getByText(/no longer the order's released version/)).not.toHaveTextContent(/can open it/);
    expect(task()).toBeNull();
  });
  it("ASTR4: switches that could not be read are said, never taken as access", async () => {
    await show(null, {}, { released: "1" });
    expect(screen.getByText(/ORD900 is now Released/)).toHaveTextContent("whether the client can open it in Nexo could not be verified.");
    expect(screen.getByText(/ORD900 is now Released/)).not.toHaveTextContent("the client can open it in Nexo.");
    expect(task()).toBeNull();
  });
  it("before release, the turn note says the lab prepares it in Nexo first", async () => {
    const signed = (userId: string, name: string) => ({ id: `s-${userId}`, userId, name, role: "reviewed" as const, note: null, signedAt: "2026-11-09T17:00:00Z" });
    vi.mocked(getDataset).mockResolvedValue({
      dataset: dataset({ status: "built", releasedAt: null, signatures: [signed("u-ana", "Example Ana"), signed("u-ben", "Example Ben")] }),
      policy: { ...defaultPolicy, requiredSignatures: 2 }, people: [ben, { userId: "u-ana", name: "Example Ana", role: "admin" }], me: ben, versions: [], demoActors: null,
    });
    vi.mocked(readDatasetWorkbook).mockRejectedValue(new DataError("synthetic: no workbook here"));
    vi.mocked(clientNexoSwitches).mockResolvedValue(new Map([["c-1", off]]));
    render(await ReleaseDatasetPage({ params: Promise.resolve({ id: "d-1" }), searchParams: Promise.resolve({}) }));
    expect(screen.getByRole("region", { name: "Signatures" })).toHaveTextContent("The client's people can open it in Nexo once the lab has prepared it there.");
    expect(task()).toBeNull(); // not released yet: nothing to prepare
  });
});

describe("lab Home: Waiting for you", () => {
  // The page itself (not only staffHome): its read of the task and of Nexo's answer reach the lines (review note).
  const version = (n: number) => ({ datasetId: `ds-${n}`, orderCode: `ORD20${n}`, version: 1, clientId: "example-cedar", clientName: "Example Cedar", releasedAt: "2026-11-01T10:00:00Z" });
  const home = async () => {
    const { default: HomePage } = await import("@/app/(workspace)/home/./page");
    document.body.innerHTML = "";
    render(await HomePage({ searchParams: Promise.resolve({}) }));
  };
  it("each version Nexo has not prepared: its own line to its Release page; a prepared one is gone", async () => {
    vi.mocked(labPrepareRead).mockResolvedValue({ versions: [version(1), version(2)], prepared: new Map([["ds-1", "pending"], ["ds-2", "prepared"]]) });
    await home();
    expect(labPrepareRead).toHaveBeenCalledWith();
    expect(screen.getByRole("link", { name: /Prepare ORD201 v1 in Nexo before the client opens it/ })).toHaveAttribute("href", "/release/ds-1");
    expect(screen.queryByRole("link", { name: /ORD202/ })).toBeNull();
  });
  it("a failed read of the task says so; Nexo's failed answer says which part could not be read", async () => {
    vi.mocked(labPrepareRead).mockResolvedValue(null);
    await home();
    expect(screen.getByText(/Some counts could not be read: datasets to prepare in Nexo\./)).toBeInTheDocument();
    vi.mocked(labPrepareRead).mockResolvedValue({ versions: [version(1)], prepared: new Map([["ds-1", "unknown"]]) });
    await home();
    expect(screen.getByText(/which datasets the lab already prepared in Nexo/)).toBeInTheDocument();
  });
});
