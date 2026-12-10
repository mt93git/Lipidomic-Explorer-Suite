// @vitest-environment node
// W2 fixes, round 1 (0070, the adversarial review of 0069): the data layer, the demo and the pure rules. ASTR28 (the code
// key), ASTR33 (no address in the decline log), ASTR34 (a record-number-like stored code is never named), ASTR35 (no good
// read ever), ASTR37 (a paste past the row limit), ASTR38 (an existing account's name), ASTR39 (a fixed greeting), ASTR40
// (the requester from the decline itself), ASTR42 (the demo link), ASTR43 (the real decline action) and ASTR44 (paged
// visits and shipments). Synthetic data only; no email is sent (fetch is a fake).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { answerAccessAction } from "@/app/(workspace)/people/actions";
import { receiveTubeAction } from "@/app/(workspace)/receive/actions";
import { declineEmailMessage, sendDeclineEmail } from "@/lib/activation";
import { applyRowsFrom, correctionReasonProblem, CORRECTION_RECORD_NUMBER, readCorrection } from "@/lib/clinical-sheet";
import { NEVER_GOOD_READ, STALE_READ, syncWarnings, type SyncState } from "@/lib/clinical-source";
import { MAX_ROWS } from "@/lib/clinical-workbook";
import { declineAccessRequest } from "@/lib/data/access-requests";
import { liveSnapshot, previewFor, readSource, snapshotOf } from "@/lib/data/clinical-import";
import { acceptMyInvitation } from "@/lib/data/people";
import { receiveTube } from "@/lib/data/study-intake";
import { demoSession } from "@/lib/demo";
import { getEnvironment } from "@/lib/environment";
import { notifyConfig, type LogEntry } from "@/lib/notifications";
import { patientCodeKey } from "@/lib/sample-label";
import { getAppSession, requireWorkspace } from "@/lib/session";
import { assignVisits, seedDemoStudies } from "@/lib/study";
import { receiveTubeInDemo, ZeroVariantError } from "@/lib/study-intake";
import { createAdminClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { fakePostgrest } from "./helpers/fake-postgrest";

vi.mock("next/headers", () => ({ cookies: vi.fn(), headers: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/environment", () => ({ getEnvironment: vi.fn() }));
vi.mock("@/lib/session", () => ({ getAppSession: vi.fn(), requireWorkspace: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: vi.fn() }));
vi.mock("@/lib/action-redirect", () => ({ redirectAfterAction: async (url: string) => { throw new Error(`redirect:${url}`); } }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getEnvironment).mockReturnValue({ mock: false, url: "https://example.test", anonKey: "synthetic" });
  vi.mocked(getAppSession).mockResolvedValue(demoSession);
  vi.mocked(requireWorkspace).mockResolvedValue(demoSession);
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("ASTR28: patientCodeKey reads a study code as the receiver writes it (admin.patient_code_key, 0070)", () => {
  it("separators, case, JavaScript whitespace, Unicode dashes and leading zeros fold; a kind prefix keeps its letters", () => {
    for (const text of ["Yale99", "Yale-099", "yale 099", "YALE_99", "Yale.0099", "\tYale-99\n", "Yale–099"]) expect(patientCodeKey(text), text).toBe("yale-99");
    expect(patientCodeKey("Yale-100")).toBe("yale-100");
    expect(patientCodeKey("P31D05")).toBe("p31d5");
    expect(patientCodeKey("Patient-031")).toBe("patient-31");
    expect(patientCodeKey("P-31")).toBe("p-31");
    expect(patientCodeKey("P31")).toBe("p31"); // 0061's legacy pairs (P31 beside P-31) stay possible
    expect(patientCodeKey("Donor_009")).toBe("donor_9");
  });
  it("the demo refuses Yale099 beside a stored legacy Yale99, naming it", () => {
    const state = seedDemoStudies();
    const withLegacy = { ...state, patients: [...state.patients, { id: "legacy-1", clientId: "example-cedar", code: "Yale99", status: "pending_clinical" as const, diseaseCategory: null }] };
    let refused: unknown;
    try { receiveTubeInDemo(withLegacy, "example-cedar", { patient: "Yale099", day: 3, orderCode: null }, () => "synthetic-1"); } catch (error) { refused = error; }
    expect(refused).toBeInstanceOf(ZeroVariantError);
    expect((refused as ZeroVariantError).existing).toBe("Yale99");
  });
});

describe("ASTR34: a record-number-like stored code is never named", () => {
  const GENERIC = "A patient of this client already has this ID up to leading zeros. Nothing was recorded: ask a lab Owner or Admin which patient this is.";
  it("live: the refusal without a detail is said in the database's words, with no Use <code>", async () => {
    const tables = fakePostgrest({ patient: [] });
    const rpc = vi.fn(async () => ({ data: null, error: { code: "23505", hint: "person_zero_variant", details: "", message: GENERIC } }));
    vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ rpc, from: tables.from }) } as never);
    const refused = await receiveTube("example-cedar", { patient: "Yale-12345", day: 3, orderCode: null }).catch(error => error);
    expect(refused).not.toBeInstanceOf(ZeroVariantError);
    expect(refused.message).toBe(GENERIC);
    const answer = await receiveTubeAction({ client: "example-cedar", order: null, patient: "Yale-12345", day: 3 });
    expect(answer).toEqual({ ok: false, error: GENERIC });
  });
  it("demo: the same generic refusal, never the stored code", () => {
    const state = seedDemoStudies();
    const legacy = { ...state, patients: [...state.patients, { id: "legacy-2", clientId: "example-cedar", code: "Yale-0012345", status: "pending_clinical" as const, diseaseCategory: null }] };
    let refused: unknown;
    try { receiveTubeInDemo(legacy, "example-cedar", { patient: "Yale-12345", day: 3, orderCode: null }, () => "synthetic-1"); } catch (error) { refused = error; }
    expect(refused).toBeInstanceOf(Error);
    expect(refused).not.toBeInstanceOf(ZeroVariantError);
    expect((refused as Error).message).toBe(GENERIC);
  });
});

describe("ASTR32: the correction form refuses record-number-like text before the database", () => {
  it("a reason or a value that looks like a record number is refused without quoting it", () => {
    expect(correctionReasonProblem("Copied from MRN 12-34-567")).toBe("A reason must not contain a medical record number.");
    expect(correctionReasonProblem("Typo in the workbook")).toBeNull();
    expect(readCorrection("diagnosis", "Seen as 1234567")).toEqual({ ok: false, error: CORRECTION_RECORD_NUMBER });
    expect(readCorrection("diagnosis", "Synthetic dx")).toEqual({ ok: true, value: "Synthetic dx" });
  });
});

describe("ASTR35: a source that never had a good read is warned about", () => {
  const source = { clientId: "example-cedar", kind: "hospital_workbook" as const, site: "https://example.sharepoint.com/sites/synthetic", fileId: "0a1b2c3d-0000-4000-8000-000000000001", enabled: true };
  const now = Date.parse("2099-03-22T12:00:00Z");
  const state = (setAt: string | null, extra: Partial<SyncState> = {}): SyncState => ({ source: { ...source, setAt }, checkedAt: null, refusedSince: null, syncAppliedAt: null, ...extra });
  it("measures from the source's setAt until the first good read", () => {
    expect(syncWarnings(state("2099-03-22T09:00:00Z"), now)).toEqual([NEVER_GOOD_READ]);
    expect(NEVER_GOOD_READ).toBe("No good read in the 2 hours since the sync was set up");
    expect(syncWarnings(state("2099-03-22T11:00:00Z"), now)).toEqual([]);
    expect(syncWarnings(state(null), now)).toEqual([]);
    expect(syncWarnings(state("2099-03-01T00:00:00Z", { checkedAt: "2099-03-22T09:00:00Z" }), now)).toEqual([STALE_READ]);
    expect(syncWarnings(state("2099-03-01T00:00:00Z", { checkedAt: "2099-03-22T11:00:00Z" }), now)).toEqual([]);
  });
});

describe("ASTR37: a paste past the row limit is cut and said at the preview", () => {
  it("only the first MAX_ROWS rows are read, the preview carries the limit, and its rows can be applied", async () => {
    const lines = ["Patient ID\tAge", ...Array.from({ length: MAX_ROWS + 1 }, (_, i) => `SYN-${i + 1}\t40`)];
    const read = await readSource({ kind: "paste", text: `${lines.join("\n")}\n` });
    expect(read.truncated).toBe(true);
    const patients = Array.from({ length: MAX_ROWS + 1 }, (_, i) => ({ id: `p-${i}`, code: `SYN-${i + 1}`, status: "pending_clinical", disease_category: null, diagnosis: null,
      age: null, sex: null, hospitalized: null, care_level: null, died_in_hospital: null, days_to_discharge: null }));
    const snapshot = { client: { id: "example-cedar", name: "Example Cedar" }, ...snapshotOf(patients, []) };
    const preview = previewFor(read.table, snapshot, read.truncated);
    expect(preview).toMatchObject({ rowLimit: MAX_ROWS });
    expect(applyRowsFrom((preview as { rows: unknown[] }).rows)).not.toBeNull();
    // A paste within the limit is read whole.
    expect((await readSource({ kind: "paste", text: lines.slice(0, 10).join("\n") })).truncated).toBe(false);
  });
});

describe("ASTR38: an existing account gives its name when it accepts", () => {
  function signedIn() {
    const rpc = vi.fn(async () => ({ data: null, error: null }));
    vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ rpc }), auth: { getUser: async () => ({ data: { user: { email: "Sam.Existing@example.test" } } }) } } as never);
    return rpc;
  }
  it("the name goes to accept_my_invitation; a missing name is refused before the database", async () => {
    const rpc = signedIn();
    const token = "c".repeat(64);
    await expect(acceptMyInvitation(token, "  ")).rejects.toThrow("Write your name.");
    expect(rpc).not.toHaveBeenCalled();
    expect(await acceptMyInvitation(token, "  Sam   Example ")).toEqual({ email: "sam.existing@example.test" });
    expect(rpc).toHaveBeenCalledWith("accept_my_invitation", { p_token: token, p_name: "Sam Example" });
  });
});

describe("ASTR39, ASTR33: the decline email greets nobody by name and its log keeps no address", () => {
  const config = { ...notifyConfig({}), send: true, apiKey: "fake", from: "Lab <lab@example.test>", origin: "https://admin.example.test", allow: null };
  it("a fixed greeting: the public form's name is never sent to the unverified address", () => {
    const message = declineEmailMessage({ reference: "AR-0011", note: null });
    expect(message.text).toMatch(/^Hello,\n/);
    const withName = declineEmailMessage({ fullName: "Visit https://spam.example.test now", reference: "AR-0011", note: null } as never);
    expect(withName.text + withName.html).not.toContain("spam.example.test");
  });
  it("the log row names the request and an anonymous recipient; a failure's text loses the address", async () => {
    const log = vi.fn(async (_entries: LogEntry[]) => undefined);
    const transport = vi.fn(async () => { throw new Error("refused for robin@larch.example.test"); });
    const outcome = await sendDeclineEmail({ email: "robin@larch.example.test", reference: "AR-0011", note: null }, { config, transport, log });
    expect(outcome.status).toBe("failed");
    const [row] = log.mock.calls[0][0];
    expect(row).toMatchObject({ kind: "access_declined", userId: null, email: "the requester of AR-0011", reference: "AR-0011", status: "failed" });
    expect(JSON.stringify(row)).not.toContain("@larch");
  });
});

describe("ASTR40: the requester comes from the decline itself", () => {
  it("live: the decline answers who to email, even when the request is not on the listed page", async () => {
    const rpc = vi.fn(async (name: string) => name === "decline_access_request_notify"
      ? { data: { email: "robin@larch.example.test", full_name: "Robin Example", reference: "AR-0011", outbox: "ob-1" }, error: null }
      : { data: [], error: null });
    vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ rpc }) } as never);
    expect(await declineAccessRequest({ requestId: "r1", reason: "Synthetic: not a service we offer" }))
      .toEqual({ email: "robin@larch.example.test", fullName: "Robin Example", reference: "AR-0011", outbox: "ob-1" });
    expect(rpc).toHaveBeenCalledWith("decline_access_request_notify", { p_request_id: "r1", p_reason: "Synthetic: not a service we offer", p_note: null });
    expect(rpc).not.toHaveBeenCalledWith("list_access_requests");
  });
});

describe("ASTR43: the real decline action sends the note, never the internal reason", () => {
  it("the text and the HTML Resend receives carry the note to the requester only", async () => {
    vi.stubEnv("ADMIN_NOTIFY_ENABLED", "true");
    vi.stubEnv("RESEND_API_KEY", "fake");
    vi.stubEnv("ADMIN_MAIL_FROM", "Lab <lab@example.test>");
    vi.stubEnv("ADMIN_PUBLIC_ORIGIN", "https://admin.example.test");
    vi.stubEnv("ADMIN_NOTIFY_ALLOW", "");
    const request = { id: "r1", reference: "AR-0011", created_at: "2099-03-01T00:00:00Z", status: "pending", full_name: "Robin Example", email: "robin@larch.example.test",
      organisation: "Example Larch", kind: "company", message: null, decided_at: null, decided_by: null, decline_reason: null, client_id: null, invitation_id: null, erased_at: null, matching_client_id: null };
    const rpc = vi.fn(async (name: string) => name === "decline_access_request_notify"
      ? { data: { email: request.email, full_name: request.full_name, reference: request.reference, outbox: "ob-1" }, error: null }
      : { data: [request], error: null });
    vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ rpc }) } as never);
    const insert = vi.fn(async () => ({ error: null }));
    vi.mocked(createServiceClient).mockReturnValue({ from: () => ({ insert }) } as never);
    const sent: { text: string; html: string; to: string[] }[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: { body: string }) => { sent.push(JSON.parse(init.body)); return new Response("{}", { status: 200 }); }));
    const form = new FormData();
    form.set("intent", "decline");
    form.set("requestId", "r1");
    form.set("reason", "INTERNAL-ONLY synthetic reason");
    form.set("note", "Synthetic note for the requester");
    // 0087: live, the decline keeps the note with the request and queues the email in its transaction (by reference); it
    // is sent after the answer (or by the outbox timer), from the request's note: never the internal reason.
    expect(await answerAccessAction({} as never, form)).toMatchObject({ requestId: "r1", declined: true, emailed: false, emailNote: expect.stringContaining("queued") });
    expect(rpc).toHaveBeenCalledWith("decline_access_request_notify", { p_request_id: "r1", p_reason: "INTERNAL-ONLY synthetic reason", p_note: "Synthetic note for the requester" });
    expect(sent).toHaveLength(0);
    const message = declineEmailMessage({ reference: request.reference, note: "Synthetic note for the requester" });
    for (const body of [message.text, message.html]) {
      expect(body).toContain("Synthetic note for the requester");
      expect(body).not.toContain("INTERNAL-ONLY");
    }
    expect(JSON.stringify(insert.mock.calls)).not.toContain("robin@larch");
  });
});

describe("ASTR42: the demo link never makes a second person of a zero variant", () => {
  it("a sample named Yale-099 beside a stored Yale-99 is refused, naming it; nobody is created", () => {
    const state = seedDemoStudies();
    const withYale = { ...state, patients: [...state.patients, { id: "yale-1", clientId: "example-cedar", code: "Yale-99", status: "pending_clinical" as const, diseaseCategory: null }] };
    let n = 0;
    const { state: after, report } = assignVisits(withYale, "example-cedar", [
      { code: "ORD900-S001", sampleNumber: 1, patient_term: "Yale-099", time_point_term: "D0" },
      { code: "ORD900-S002", sampleNumber: 2, patient_term: "Yale-5", time_point_term: "D0" },
    ], () => `synthetic-${++n}`);
    expect(after.patients.filter(p => p.clientId === "example-cedar" && /yale/i.test(p.code)).map(p => p.code).sort()).toEqual(["Yale-5", "Yale-99"]);
    expect(report.patientsCreated).toBe(1);
    expect(report.refused).toEqual([{ sampleCode: "ORD900-S001", reason: "Patient Yale-99 is already recorded for this client: write Yale-99 in the PatientTerm" }]);
    expect(report.withoutPatient).toEqual([]);
    expect(after.sampleVisit["ORD900-S001"]).toBeUndefined();
  });
});

describe("ASTR44: the manual upload's paged reads keep every visit and the shipment date it needs", () => {
  it("visits past the first page of a chunk and the newest shipment past the first page are both in the snapshot", async () => {
    const patients = Array.from({ length: 150 }, (_, i) => ({ id: `p-${String(i).padStart(5, "0")}`, client_id: "example-cedar", archived_at: null, code: `SYN-${i + 1}`, status: "pending_clinical",
      disease_category: null, diagnosis: null, age: null, sex: null, hospitalized: null, care_level: null, died_in_hospital: null, days_to_discharge: null }));
    // The first 100 patients (one in() chunk) hold 11 dated tubes each: 1100 rows, past PostgREST's 1000. The pending
    // tube sorts last in its chunk, so it is on the second page; its order's newest shipment is the last of 1100.
    const visits = patients.slice(0, 100).flatMap((patient, i) => Array.from({ length: 11 }, (_, d) => ({ id: `v-${String(i * 11 + d).padStart(5, "0")}`, patient_id: patient.id,
      day: d, collection_time: null, order_id: null, received_on: null, archived_at: null })));
    visits.push({ id: "v-99999", patient_id: patients[5].id, day: null as never, collection_time: null, order_id: "o-1" as never, received_on: null, archived_at: null });
    const shipments = Array.from({ length: 1100 }, (_, i) => ({ id: `s-${String(i).padStart(5, "0")}`, order_id: "o-1", archived_at: null,
      received_at: i === 1099 ? "2099-03-20T15:00:00Z" : "2099-01-01T15:00:00Z" }));
    const db = fakePostgrest({ patient: patients, visit: visits, shipment: shipments }, {}, { maxRows: 1000 });
    const snapshot = await liveSnapshot(db as never, { id: "example-cedar", name: "Example Cedar" });
    expect(snapshot.stored).toHaveLength(150);
    expect(snapshot.stored.reduce((sum, patient) => sum + patient.visits.length, 0)).toBe(1101);
    expect(snapshot.pending).toEqual([expect.objectContaining({ visitId: "v-99999", patient: "SYN-6", receivedOn: "2099-03-20" })]);
  });
});
