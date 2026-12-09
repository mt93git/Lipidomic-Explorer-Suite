// Sample sync risks, W4d, second review (ASTR3-D, ASTR4-D): the Release page announces publication only for the order's
// current released version, announces Nexo access only for a version Nexo itself opens to the client (pseudonymised,
// order and client active), and a failed read of the client's switches is "not verified", never "no Nexo". Synthetic data.
import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ReleaseDatasetPage from "@/app/(workspace)/release/[id]/page";
import { workbookWaiting } from "@/components/release-workbook-notice";
import { clientNexoSwitches } from "@/lib/data/clients";
import { listLabPrepares } from "@/lib/data/lab-prepares";
import { DataError, clientOpensNexo, getDataset, readDatasetWorkbook, releasedWorkbookShare, type DatasetRecord } from "@/lib/data/release";
import { demoSession } from "@/lib/demo";
import { defaultPolicy, type LabPerson } from "@/lib/release";

vi.mock("@/lib/session", () => ({ requireWorkspace: vi.fn(async () => demoSession) }));
vi.mock("@/lib/data/release", () => {
  class DataError extends Error {}
  // The real clientOpensNexo answers false when the client's row cannot be read; the share follows it.
  return { DataError, getDataset: vi.fn(), readDatasetWorkbook: vi.fn(), clientOpensNexo: vi.fn(async () => false),
    releasedWorkbookShare: vi.fn(async (_dataset: unknown, _current: boolean, opensNexo: boolean) => opensNexo ? null : "waiting"), listSignaturesWaiting: vi.fn(async () => []) };
});
vi.mock("@/lib/data/clients", () => ({ clientNexoSwitches: vi.fn() }));
vi.mock("@/lib/data/lab-prepares", () => ({ listLabPrepares: vi.fn() }));
vi.mock("next/navigation", () => ({ notFound: vi.fn(), usePathname: () => "/release" }));
vi.mock("@/app/(workspace)/release/actions", () => ({ signDatasetAction: vi.fn(), releaseDatasetAction: vi.fn(), withdrawDatasetAction: vi.fn(), supersedeDatasetAction: vi.fn() }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("NEXT_PUBLIC_NEXO_URL", "https://nexo.example.test");
  vi.stubEnv("NEXT_PUBLIC_NEXO_CLIENT_ACCESS", "1");
});
afterEach(() => { vi.unstubAllEnvs(); });

const ben: LabPerson = { userId: "u-ben", name: "Example Ben", role: "owner" };
const file = (label: string, sha: string) => ({ label, sheets: ["Sheet"], sha256: sha.repeat(64), sizeBytes: 2048, path: null });
const dataset = (over: Partial<DatasetRecord> = {}): DatasetRecord => ({
  id: "d-1", orderId: "o-1", orderCode: "ORD900", orderTitle: "Synthetic pilot", clientId: "c-1", clientName: "Example Client",
  version: 1, status: "released", builtAt: "2026-11-09T16:57:00Z", builtBy: "Example Operator", releasedAt: "2026-11-10T16:57:00Z", projectId: null, projectName: null,
  full: file("Dataset v1 workbook", "a"), analysis: file("Analysis file", "b"), companion: file("Companion file", "c"),
  provenance: { sourceSha256: "d".repeat(64), sciexOsVersion: null, processingMethod: null, acceptedAt: null, headers: null },
  signatures: [], exclusions: [], archivedAt: null, archivedReason: null, ...over,
});
const open = { datasetId: "d-1", orderCode: "ORD900", version: 1, clientId: "c-1", clientName: "Example Client", releasedAt: "2026-11-10T16:57:00Z" };
// switches: the client's two Nexo switches (null: the read failed); opens: whether Nexo's own rule opens this version.
async function show(switches: { nexoAccess: boolean; membersPrepare: boolean } | null, over: Partial<DatasetRecord> = {}, query: Record<string, string> = {}, opens = true) {
  vi.mocked(getDataset).mockResolvedValue({ dataset: dataset(over), policy: { ...defaultPolicy, requiredSignatures: 0 }, people: [ben], me: ben, versions: [], demoActors: null });
  vi.mocked(readDatasetWorkbook).mockRejectedValue(new DataError("synthetic: no workbook here"));
  vi.mocked(clientNexoSwitches).mockImplementation(async () => switches ? new Map([["c-1", switches]]) : Promise.reject(new Error("refused")));
  vi.mocked(clientOpensNexo).mockResolvedValue(!!switches?.nexoAccess);
  vi.mocked(listLabPrepares).mockResolvedValue(opens ? [open] : []);
  document.body.innerHTML = "";
  render(await ReleaseDatasetPage({ params: Promise.resolve({ id: "d-1" }), searchParams: Promise.resolve(query) }));
}
const statuses = () => screen.queryAllByRole("status").map(node => node.textContent ?? "").join("\n");

describe("ASTR3-D: what ?released=1 announces", () => {
  it("after the version was withdrawn, it no longer says the order is released", async () => {
    await show({ nexoAccess: true, membersPrepare: true }, { status: "withdrawn", archivedAt: "2026-11-11T10:00:00Z", archivedReason: "Synthetic reason" }, { released: "1" });
    expect(statuses()).not.toMatch(/is now Released/);
    expect(statuses()).toMatch(/no longer the order's released version/);
  });
  it("a current version Nexo does not open to the client (for example without pseudonyms) announces no access", async () => {
    await show({ nexoAccess: true, membersPrepare: true }, {}, { released: "1" }, false);
    expect(statuses()).toMatch(/ORD900 is now Released/);
    expect(statuses()).not.toMatch(/can open it in Nexo/);
    expect(listLabPrepares).toHaveBeenCalledWith(["d-1"], { anyPreparer: true });
  });
  it("a version Nexo opens, members preparing: the client can open it", async () => {
    await show({ nexoAccess: true, membersPrepare: true }, {}, { released: "1" });
    expect(statuses()).toMatch(/the client can open it in Nexo\./);
  });
  it("a failed read of Nexo's conditions is not verified, not access", async () => {
    vi.mocked(listLabPrepares).mockRejectedValue(new Error("refused"));
    vi.mocked(getDataset).mockResolvedValue({ dataset: dataset(), policy: { ...defaultPolicy, requiredSignatures: 0 }, people: [ben], me: ben, versions: [], demoActors: null });
    vi.mocked(readDatasetWorkbook).mockRejectedValue(new DataError("synthetic"));
    vi.mocked(clientNexoSwitches).mockResolvedValue(new Map([["c-1", { nexoAccess: true, membersPrepare: true }]]));
    vi.mocked(clientOpensNexo).mockResolvedValue(true);
    document.body.innerHTML = "";
    render(await ReleaseDatasetPage({ params: Promise.resolve({ id: "d-1" }), searchParams: Promise.resolve({ released: "1" }) }));
    expect(statuses()).toMatch(/whether the client can open it in Nexo could not be verified\./);
  });
});

describe("ASTR4-D: a failed read of the client's switches is not 'no Nexo'", () => {
  it("released: says it could not be verified and sends nobody to Files", async () => {
    await show(null, {}, { released: "1" });
    expect(statuses()).toMatch(/whether the client can open it in Nexo could not be verified\./);
    expect(statuses()).not.toContain(workbookWaiting);
    expect(releasedWorkbookShare).toHaveBeenCalledWith(expect.anything(), true, true);
  });
  it("before release: the turn note says it could not be verified, not that the workbook goes to Files", async () => {
    await show(null, { status: "built", releasedAt: null });
    expect(document.body.textContent).toMatch(/Whether the client's people can open it in Nexo could not be verified\./);
    expect(document.body.textContent).not.toMatch(/The client cannot open Nexo/);
  });
  it("switches read once, a client really without Nexo still waits in Files", async () => {
    await show({ nexoAccess: false, membersPrepare: false }, { status: "built", releasedAt: null });
    expect(clientNexoSwitches).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).toMatch(/The client cannot open Nexo/);
  });
});
