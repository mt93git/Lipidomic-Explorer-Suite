// @vitest-environment node
// The study page's behaviour seam in live mode (data/behaviour-datasets.ts) on a fake database, Storage and bridge
// (P3 fix, G5.4, G5.5, G5.8): who may sign is the release policy's eligibility, Operators it lists included; the server
// reads the stored bytes back and has the service role record that read-back before the signature; every eligible patient
// goes to the pseudonym allocator with its own samples' terms; staff never see a Storage path or a raw database or
// Storage message. Synthetic data only.
import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildBehaviourDataset, getBehaviourDatasets, signBehaviourDataset } from "@/lib/data/behaviour-datasets";
import { buildBehaviourWorkbook } from "@/lib/behaviour-dataset-build";
import { readBehaviourPair } from "@/lib/data/atlas-behaviour";
import { assignLivePseudonyms } from "@/lib/data/pseudonyms";
import { download, uploadThenRecord, verifyStored } from "@/lib/data/release";
import { demoSession } from "@/lib/demo";
import { requireWorkspace } from "@/lib/session";
import { createAdminClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/environment", () => ({ getEnvironment: () => ({ mock: false, url: "", anonKey: "" }) }));
vi.mock("@/lib/session", () => ({ requireWorkspace: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: vi.fn() }));
vi.mock("@/lib/data/atlas-behaviour", () => ({ readBehaviourPair: vi.fn(), readBehaviourGroups: vi.fn(() => ({ readable: false })) }));
vi.mock("@/lib/data/pseudonyms", () => ({ assignLivePseudonyms: vi.fn(async () => new Map()) }));
vi.mock("@/lib/data/release", () => ({ download: vi.fn(), uploadThenRecord: vi.fn(), verifyStored: vi.fn() }));
vi.mock("@/lib/behaviour-dataset-build", async importOriginal => ({ ...await importOriginal<typeof import("@/lib/behaviour-dataset-build")>(), buildBehaviourWorkbook: vi.fn() }));

const OPERATOR = "00000000-0000-4000-8000-000000000003", ADMIN = "00000000-0000-4000-8000-000000000002";
const STUDY = { id: "00000000-0000-4000-8000-000000007004", client_id: "00000000-0000-4000-8000-000000000100", code: "STD001", title: "Synthetic study" };
const BYTES = Buffer.from("synthetic workbook bytes");
const SHA = createHash("sha256").update(BYTES).digest("hex");
const P = { one: "00000000-0000-4000-8000-000000007011", two: "00000000-0000-4000-8000-000000007012" };
const SNAPSHOT = {
  study_id: STUDY.id, client_id: STUDY.client_id, study_code: STUDY.code, behaviour_version: 2, registry_revision: 10,
  visits: [
    { visit_id: "v1", patient_id: P.one, day: 0, received_on: "2099-02-01", tube_token: "T-BCDF2", tube_issue: "i1", relation: "order", state: "expected", excluded: false, conditions: [] },
    { visit_id: "v2", patient_id: P.two, day: null, received_on: "2099-02-02", tube_token: "T-BCDF3", tube_issue: "i2", relation: "sample", state: "expected", excluded: false, conditions: [] },
  ],
  patients: [{ patient_id: P.one, code: "P-41", pseudonym: "PX-03" }, { patient_id: P.two, code: "Donor-43", pseudonym: null }],
  patient_terms: [[P.one, "Pt 41"], [P.two, "D 43"]], client_terms: ["Pt 41", "D 43"], known_tokens: ["T-BCDF2", "T-BCDF3"],
};

let tables: Record<string, unknown[]>;
const calls: string[] = [];
const rpc = vi.fn(async (name: string) => { calls.push(`db:${name}`); return name === "behaviour_build_snapshot" ? { data: SNAPSHOT, error: null } : { data: "new-id", error: null }; });
const serviceRpc = vi.fn(async (name: string) => { calls.push(`service:${name}`); return { data: "checked", error: null }; });
function builder(rows: unknown[]) {
  const b: Record<string, unknown> = {};
  for (const method of ["select", "eq", "in", "is", "order"]) b[method] = () => b;
  b.range = async (from: number, to: number) => ({ data: rows.slice(from, to + 1), error: null });
  b.maybeSingle = async () => ({ data: rows[0] ?? null, error: null });
  return b;
}
const as = (role: string, userId: string) => vi.mocked(requireWorkspace).mockResolvedValue({ ...demoSession, role, userId, displayName: `Synthetic ${role}` } as never);

beforeEach(() => {
  vi.clearAllMocks(); calls.length = 0;
  tables = { study: [STUDY], release_policy: [{ eligible_signers: [OPERATOR], required_signatures: 2, set_by: null, created_at: "2099-01-01T00:00:00Z" }],
    behaviour_dataset: [], behaviour_change: [], lab_staff: [], behaviour_draw: [] };
  vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ from: (t: string) => builder(tables[t] ?? []), rpc }) } as never);
  vi.mocked(createServiceClient).mockReturnValue({ rpc: serviceRpc } as never);
});

describe("who signs: the release policy (P3SOL-9, P3ASTRA-14)", () => {
  it("an Operator the policy lists may sign; an Admin it leaves out may not", async () => {
    as("Operator", OPERATOR);
    expect((await getBehaviourDatasets("STD001"))!.canSign).toBe(true);
    as("Admin", ADMIN);
    expect((await getBehaviourDatasets("STD001"))!.canSign).toBe(false);
    await expect(signBehaviourDataset("STD001", 1)).rejects.toThrow(/eligible release signer under the current release policy/);
  });

  it("no policy: lab Owners and Admins sign, Operators do not", async () => {
    tables.release_policy = [];
    as("Admin", ADMIN);
    expect((await getBehaviourDatasets("STD001"))!.canSign).toBe(true);
    as("Operator", OPERATOR);
    expect((await getBehaviourDatasets("STD001"))!.canSign).toBe(false);
  });
});

describe("signing reads the stored bytes back first (G5.4, P3ASTRA-3)", () => {
  beforeEach(() => {
    tables.behaviour_dataset = [{ id: "b1", version: 1, status: "built", built_at: "2099-02-05T10:00:00Z", built_by: null, released_at: null, released_by: null,
      draw_count: 2, sample_count: 1, sha256: SHA, storage_path: `${STUDY.client_id}/STD001/behaviour-datasets/${SHA}/behaviour-dataset-v1.xlsx` }];
    tables.behaviour_draw = [{ id: "d1", pseudonym: "PX-03", conditions: ["Control"] }];
    as("Operator", OPERATOR);
  });

  it("the service role records the read-back for this signer, then the signature is asked for", async () => {
    vi.mocked(download).mockResolvedValue(BYTES);
    await signBehaviourDataset("STD001", 1);
    expect(serviceRpc).toHaveBeenCalledWith("record_checked_behaviour_bytes", { p_user: OPERATOR, p_behaviour_dataset_id: "b1", p_sha256: SHA });
    expect(calls.filter(c => /bytes|sign_behaviour/.test(c))).toEqual(["service:record_checked_behaviour_bytes", "db:sign_behaviour_dataset"]);
  });

  it("other bytes, an unreadable object or a code that now matches a condition sign nothing, and the message has no path", async () => {
    vi.mocked(download).mockResolvedValue(Buffer.from("other bytes"));
    await expect(signBehaviourDataset("STD001", 1)).rejects.toThrow(/check: sha256/);
    vi.mocked(download).mockRejectedValue(new Error(`${STUDY.client_id}/STD001/behaviour-datasets/x could not be read from admin-files: backend`));
    const error = await signBehaviourDataset("STD001", 1).then(() => new Error("no refusal"), (e: unknown) => e as Error);
    expect(error.message).toMatch(/check: storage/);
    expect(error.message).not.toContain("behaviour-datasets/");
    vi.mocked(download).mockResolvedValue(BYTES);
    tables.behaviour_draw = [{ id: "d1", pseudonym: "PX-03", conditions: ["Control", "P31D7"] }];
    rpc.mockImplementationOnce(async () => ({ data: { ...SNAPSHOT, patients: [...SNAPSHOT.patients, { patient_id: "p9", code: "P-31", pseudonym: null }] }, error: null }));
    await expect(signBehaviourDataset("STD001", 1)).rejects.toThrow(/check: condition_text/);
    expect(calls).not.toContain("db:sign_behaviour_dataset");
  });

  it("a code assigned after the build and embedded inside a longer condition signs nothing (G8.5, CANDASTRA-4)", async () => {
    vi.mocked(download).mockResolvedValue(BYTES);
    tables.behaviour_draw = [{ id: "d1", pseudonym: "PX-03", conditions: ["Control", "LPSXP31"] }];
    rpc.mockImplementationOnce(async () => ({ data: { ...SNAPSHOT, patients: [...SNAPSHOT.patients, { patient_id: "p9", code: "P-31", pseudonym: null }] }, error: null }));
    const error = await signBehaviourDataset("STD001", 1).then(() => new Error("no refusal"), (e: unknown) => e as Error);
    expect(error.message).toMatch(/^Not signed: a condition of this version now carries one of the client's patient codes or terms \(check: condition_text\)/);
    expect(error.message).not.toContain("P-31");
    expect(error.message).not.toContain("LPSXP31");
    expect(calls).not.toContain("db:sign_behaviour_dataset");
  });
});

describe("the build (G5.5, G5.8)", () => {
  beforeEach(() => as("Operator", OPERATOR));

  it("every eligible patient goes to the allocator with its own samples' terms, numbered or not (P3SOL-8, P3ASTRA-7)", async () => {
    vi.mocked(readBehaviourPair).mockReturnValue({ readable: false });
    await expect(buildBehaviourDataset("STD001")).rejects.toThrow(/Atlas status unavailable/);
    expect(assignLivePseudonyms).toHaveBeenCalledTimes(1);
    const request = vi.mocked(assignLivePseudonyms).mock.calls[0][2];
    expect(request.patientIds).toEqual([P.one, P.two].sort());
    expect(request.patientTerms).toEqual(expect.arrayContaining([[P.one, expect.any(String)], [P.two, expect.any(String)]]));
    // The pair is read for the study's tokens only, with the build's "now".
    expect(vi.mocked(readBehaviourPair).mock.calls[0][0]).toMatchObject({ tokens: ["T-BCDF2", "T-BCDF3"], now: expect.any(Date) });
  });

  it("a Storage or database failure is a fixed message with a code, never a path or a raw message (P3ASTRA-17, P3SOL-21)", async () => {
    vi.mocked(readBehaviourPair).mockReturnValue({ readable: true, bridge: {} as never });
    vi.mocked(buildBehaviourWorkbook).mockResolvedValue({ blockers: [], notes: [], bytes: BYTES, sha256: SHA, sizeBytes: BYTES.length, manifest: [{ pseudonym: "PX-03", conditions: ["Control"] }] as never,
      manifestSha256: "a".repeat(64), draws: 1, samples: 1, cells: 1, bridge: { publication_id: "ab".repeat(16), written_at: "2099-02-05T10:00:00.000Z", atlas_version: 3, bridge_registry_revision: 10, admin_registry_revision: 10 } });
    const path = `${STUDY.client_id}/STD001/behaviour-datasets/${SHA}/behaviour-dataset-v2.xlsx`;
    vi.mocked(uploadThenRecord).mockRejectedValueOnce(new Error(`admin-files refused ${path}: synthetic backend text`));
    let error = await buildBehaviourDataset("STD001").then(() => new Error("no refusal"), (e: unknown) => e as Error);
    expect(error.message).toBe("Not built: the workbook could not be stored and read back; build it again (check: storage).");
    vi.mocked(uploadThenRecord).mockImplementation(async (_bucket, _files, record) => record());
    vi.mocked(verifyStored).mockResolvedValue();
    serviceRpc.mockResolvedValueOnce({ data: null, error: { code: "XX000", message: `synthetic database text about ${path}` } } as never);
    error = await buildBehaviourDataset("STD001").then(() => new Error("no refusal"), (e: unknown) => e as Error);
    expect(error.message).toBe("Not built: the Admin server could not record its check of the workbook; build it again (check: attestation).");
    // The fresh scan before the attestation: a code registered meanwhile that a condition carries refuses it.
    vi.mocked(buildBehaviourWorkbook).mockResolvedValueOnce({ ...(await vi.mocked(buildBehaviourWorkbook).mock.results[0].value), manifest: [{ pseudonym: "PX-03", conditions: ["Control", "P31D7"] }] as never });
    rpc.mockImplementation(async (name: string) => (name === "behaviour_build_snapshot"
      ? { data: { ...SNAPSHOT, patients: [...SNAPSHOT.patients, { patient_id: "p9", code: "P-31", pseudonym: "PX-09" }] }, error: null } : { data: "new-id", error: null }));
    error = await buildBehaviourDataset("STD001").then(() => new Error("no refusal"), (e: unknown) => e as Error);
    expect(error.message).toMatch(/check: condition_text/);
  });
});
