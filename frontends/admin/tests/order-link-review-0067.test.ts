// @vitest-environment node
// 0067, adversarial review of 2026-12-08 (Codex astra, round 2), the Admin side: protected patient terms on the order page
// and the study matrix (ASTR7), the demo's link by reception day and person rule (ASTR15), the Atlas marking after a
// refused link (ASTR18), the merge's retry hint (ASTR19) and a retried reception whose tube is gone (ASTR2). Synthetic
// data only.
import { cookies } from "next/headers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mergeVisitsAction } from "@/app/(workspace)/patients/[pseudonym]/visit-fix-actions";
import { receiveTubeAction } from "@/app/(workspace)/receive/actions";
import { isLongBareNumber, refusesPatientCode, shownPatientTerm } from "@/lib/atlas-file-name";
import { readDemoStudies, writeDemoState, writeDemoStudies } from "@/lib/data/demo-store";
import { assignOrderVisits, getOrderStudy, getStudyOverview } from "@/lib/data/studies";
import { receiveTube } from "@/lib/data/study-intake";
import { getEnvironment } from "@/lib/environment";
import { emptyDemoState, type DemoSample } from "@/lib/samples-demo";
import { getAppSession } from "@/lib/session";
import { assignVisits, emptyStudyState, seedDemoStudies, type DemoStudyState, type Visit } from "@/lib/study";
import { RECEPTION_ARCHIVED, tubeMessage } from "@/lib/study-intake";
import { coverage, demoOverview } from "@/lib/study-view";
import { createAdminClient } from "@/lib/supabase/server";
import { fakePostgrest } from "./helpers/fake-postgrest";

vi.mock("next/headers", () => ({ cookies: vi.fn(), headers: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/environment", () => ({ getEnvironment: vi.fn() }));
vi.mock("@/lib/session", () => ({ getAppSession: vi.fn(), requireWorkspace: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/action-redirect", () => ({ redirectAfterAction: async (url: string) => { throw new Error(`redirect:${url}`); } }));

const HIDDEN = "hidden: it looks like a record number";
const jar = new Map<string, string>();
const rpc = vi.fn();
beforeEach(() => {
  vi.clearAllMocks(); rpc.mockReset(); jar.clear();
  vi.mocked(getEnvironment).mockReturnValue({ mock: true, url: "", anonKey: "" });
  vi.mocked(cookies).mockResolvedValue({ get: (name: string) => jar.has(name) ? { value: jar.get(name) } : undefined, set: (name: string, value: string) => jar.set(name, value) } as never);
});
const live = (tables: Parameters<typeof fakePostgrest>[0]) => {
  vi.mocked(getEnvironment).mockReturnValue({ mock: false, url: "https://example.supabase.co", anonKey: "public-example" });
  const db = fakePostgrest(tables);
  vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ rpc, from: db.from }) } as never);
};
const demoSample = (code: string, patient: string | null, time: string | null, extra: Partial<DemoSample> = {}): DemoSample => ({
  full_name: code, client_sample_id: null, group1_term: null, group2_term: null, replicate_term: null, patient_term: patient, time_point_term: time,
  matrix: "plasma", volume_ul: null, id: `id-${code}`, orderCode: code.replace(/-S\d+$/, ""), shipmentId: null, sampleNumber: Number(code.slice(-3)),
  code, createdAt: "2099-03-01T10:00:00Z", registeredBy: "synthetic", ...extra,
} as DemoSample);

describe("ASTR7: a term the database refuses as a patient code never reaches a page", () => {
  it("the TS twin of admin.is_long_bare_number and admin.refuses_patient_code", () => {
    expect(["00031", "12 345", "123456", "１２３４５", "12-345"].map(isLongBareNumber)).toEqual([true, true, true, true, true]);
    expect(["1234", "P-12345", "SYN-001", "", null].map(isLongBareNumber)).toEqual([false, false, false, false, false]);
    expect(["00031", "123456", "MRN 123-4567", "1234", "P-31"].map(refusesPatientCode)).toEqual([true, true, true, false, false]);
    expect(["00031", "12 345", "P-31", null].map(shownPatientTerm)).toEqual([HIDDEN, HIDDEN, "P-31", null]);
  });

  const base = {
    order: [{ id: "o-1", code: "ORD061", client_id: "c-1", study_id: "s-1", archived_at: null }],
    study: [{ id: "s-1", client_id: "c-1", code: "STD004", title: "Synthetic follow-up", study_number: 4, archived_at: null }],
  };
  it("live order page: five- and six-digit bare patient terms are hidden", async () => {
    live({ ...base, sample: [
      { id: "x-1", sample_code: "ORD061-S001", order_id: "o-1", visit_id: null, archived_at: null, sample_number: 1, patient_term: "00031", time_point_term: "D1" },
      { id: "x-2", sample_code: "ORD061-S002", order_id: "o-1", visit_id: null, archived_at: null, sample_number: 2, patient_term: "123 456", time_point_term: "D2" },
    ] });
    const study = await getOrderStudy("ORD061");
    expect(study.unlinked).toEqual([
      { code: "ORD061-S001", patientTerm: HIDDEN, timePointTerm: "D1" }, { code: "ORD061-S002", patientTerm: HIDDEN, timePointTerm: "D2" }]);
    expect(JSON.stringify(study)).not.toMatch(/00031|123 456/);
  });

  it("demo order page: a five-digit bare patient term is hidden", async () => {
    await writeDemoState({ ...emptyDemoState(), samples: [demoSample("ORD044-S101", "12 345", "D1")] });
    const study = await getOrderStudy("ORD044");
    expect(study.unlinked).toEqual([{ code: "ORD044-S101", patientTerm: HIDDEN, timePointTerm: "D1" }]);
  });

  it("live study matrix: a sample without an interpretable day shows no protected term", async () => {
    live({ ...base, patient: [], visit: [], sample_destination: [], client_pseudonym: [],
      sample: [{ id: "x-1", sample_code: "ORD061-S001", order_id: "o-1", matrix: "plasma", visit_id: null, patient_term: "00031", time_point_term: "Crisis", archived_at: null }] });
    const overview = (await getStudyOverview("STD004"))!;
    expect(overview.samples).toEqual([expect.objectContaining({ code: "ORD061-S001", patientTerm: HIDDEN, timePointTerm: "Crisis" })]);
    expect(coverage(overview).withoutDay).toEqual([{ patientTerm: HIDDEN, timePointTerm: "Crisis", samples: ["ORD061-S001"] }]);
    expect(JSON.stringify(overview)).not.toMatch(/00031/);
  });

  it("demo study matrix: the same rule", () => {
    const overview = demoOverview(seedDemoStudies(), "STD001", [{ code: "ORD044-S101", orderCode: "ORD044", matrix: "plasma", patient_term: "123456", time_point_term: "Crisis" }])!;
    expect(coverage(overview).withoutDay).toEqual([{ patientTerm: HIDDEN, timePointTerm: "Crisis", samples: ["ORD044-S101"] }]);
    expect(JSON.stringify(overview)).not.toMatch(/123456/);
  });
});

describe("ASTR15: the demo's link follows admin.pending_draw and admin.resolve_person", () => {
  const ids = () => { let n = 0; return () => `id-${++n}`; };
  const state = (visits: Visit[]): DemoStudyState => ({ ...emptyStudyState(), visits,
    patients: [{ id: "p-1", clientId: "c-1", code: "P-31", status: "pending_clinical", diseaseCategory: null }] });

  it("dates the pending tube received on the sample's shipment day, never a third visit", () => {
    const tubes = [{ id: "a", patientId: "p-1", day: null, label: null, receivedOn: "2099-03-01" }, { id: "b", patientId: "p-1", day: null, label: null, receivedOn: "2099-03-02" }];
    const { state: next, report } = assignVisits(state(tubes), "c-1", [{ code: "S1", sampleNumber: 1, patient_term: "P-31", time_point_term: "D4", receptionDays: ["2099-03-02"] }], ids());
    expect(next.sampleVisit.S1).toBe("b");
    expect(next.visits.map(visit => [visit.id, visit.day])).toEqual([["a", null], ["b", 4]]);
    expect(report).toMatchObject({ visitsCreated: 0, visitsDated: 1 });
  });

  it("keeps pending a lone tube received on another day than the sample's shipment", () => {
    const { state: next } = assignVisits(state([{ id: "a", patientId: "p-1", day: null, label: null, receivedOn: "2099-03-01" }]), "c-1",
      [{ code: "S1", sampleNumber: 1, patient_term: "P-31", time_point_term: "D4", receptionDays: ["2099-03-05"] }], ids());
    expect(next.visits.find(visit => visit.id === "a")?.day).toBeNull();
    expect(next.sampleVisit.S1).not.toBe("a");
  });

  it("an alias of a stored patient (p31, P-031, Patient 31) is that patient, never another person", () => {
    const { state: next, report } = assignVisits(state([]), "c-1", [
      { code: "S1", sampleNumber: 1, patient_term: "p31", time_point_term: "D1" },
      { code: "S2", sampleNumber: 2, patient_term: "P-031", time_point_term: "D1" },
      { code: "S3", sampleNumber: 3, patient_term: "Patient 31", time_point_term: "D2" },
    ], ids());
    expect(next.patients.map(patient => patient.code)).toEqual(["P-31"]);
    expect(report).toMatchObject({ patientsCreated: 0, visitsCreated: 2 });
    // A new person gets the standard spelling, and a protected term creates nobody.
    const fresh = assignVisits(emptyStudyState(), "c-1", [
      { code: "S1", sampleNumber: 1, patient_term: "p042", time_point_term: "D1" }, { code: "S2", sampleNumber: 2, patient_term: "00031", time_point_term: "D1" }], ids());
    expect(fresh.state.patients.map(patient => patient.code)).toEqual(["P-42"]);
    expect(fresh.report.withoutPatient).toEqual(["S2"]);
  });

  it("Link again in the demo passes each sample's shipment day (lab time)", async () => {
    await writeDemoState({ ...emptyDemoState(),
      shipments: [{ id: "sh-1", orderCode: "ORD044", carrier: "Synthetic", trackingNumber: null, condition: "ok", boxCount: 1, notes: null, receivedAt: "2099-03-03T02:00:00Z", receivedBy: "synthetic" }],
      samples: [demoSample("ORD044-S101", "p031", "D4", { shipmentId: "sh-1" })] });
    const seeded = seedDemoStudies();
    await writeDemoStudies({ ...seeded,
      patients: [...seeded.patients, { id: "p-31", clientId: "example-cedar", code: "P-31", status: "pending_clinical", diseaseCategory: null }],
      visits: [...seeded.visits, { id: "t-1", patientId: "p-31", day: null, label: null, receivedOn: "2099-03-01" }, { id: "t-2", patientId: "p-31", day: null, label: null, receivedOn: "2099-03-02" }] });
    await assignOrderVisits("ORD044");
    const after = (await readDemoStudies())!;
    // 02:00 UTC on 3 March is 2 March in New York: the tube received that day is the draw.
    expect(after.sampleVisit["ORD044-S101"]).toBe("t-2");
    expect(after.visits.filter(visit => visit.patientId === "p-31").map(visit => [visit.id, visit.day])).toEqual([["t-1", null], ["t-2", 4]]);
    expect(after.patients.filter(patient => patient.clientId === "example-cedar" && /31$/.test(patient.code))).toHaveLength(1);
  });
});

describe("ASTR18: a sample whose new link was refused never requests the Atlas for its old visit", () => {
  const REFUSED = "The PatientTerm looks like a medical record number: correct it on the sample; the sample keeps its previous tube";
  const tables = () => ({
    order: [{ id: "o-1", code: "ORD061", client_id: "c-1", study_id: "s-1", archived_at: null }],
    sample: [
      { id: "x-1", sample_code: "ORD061-S001", order_id: "o-1", visit_id: "v-old", archived_at: null, matrix: "live PMN" },
      { id: "x-2", sample_code: "ORD061-S002", order_id: "o-1", visit_id: "v-2", archived_at: null, matrix: "live PMN" },
    ],
  });
  const report = (refused: string[]) => ({ data: { linked: 2, visits: 2, patients_created: 0, visits_created: 0, without_day: [], without_patient: [],
    ...(refused.length ? { refused: refused.map(sample_code => ({ sample_code, reason: REFUSED })) } : {}) }, error: null });

  it("leaves the refused samples out of auto_mark_atlas_samples", async () => {
    live(tables());
    rpc.mockResolvedValueOnce(report(["ORD061-S001"])).mockResolvedValueOnce({ data: { marked: 1, skipped: [] }, error: null });
    expect(await assignOrderVisits("ORD061")).toMatchObject({ refused: [{ sampleCode: "ORD061-S001", reason: REFUSED }] });
    expect(rpc).toHaveBeenNthCalledWith(2, "auto_mark_atlas_samples", { p_sample_ids: ["x-2"] });
  });

  it("does not call the marking when every eligible sample was refused", async () => {
    live(tables());
    rpc.mockResolvedValueOnce(report(["ORD061-S001", "ORD061-S002"]));
    await assignOrderVisits("ORD061");
    expect(rpc).toHaveBeenCalledTimes(1);
  });
});

describe("ASTR19: a merge that met a link in progress keeps the retry hint", () => {
  it("merge_visits' 40001 says to try the merge again in a moment", async () => {
    vi.mocked(getAppSession).mockResolvedValue({ view: "staff", userId: "u-1", clients: [{ id: "c-1", name: "Synthetic client" }] } as never);
    const keep = "00000000-0000-4000-8000-000000000001";
    const drop = "00000000-0000-4000-8000-000000000002";
    live({
      visit: [{ id: keep, patient_id: "p-1", client_id: "c-1", archived_at: null }, { id: drop, patient_id: "p-1", client_id: "c-1", archived_at: null }],
      patient: [{ id: "p-1", client_id: "c-1", code: "P-31", archived_at: null }],
    });
    rpc.mockResolvedValueOnce({ data: null, error: { code: "40001", message: "Samples are being linked to these tubes right now: try the merge again in a moment" } });
    const form = new FormData();
    for (const [name, value] of Object.entries({ client: "c-1", patient: "P-31", visit: drop, keep, reason: "Synthetic duplicate tube", confirm: "yes" })) form.set(name, value);
    expect(await mergeVisitsAction({}, form)).toEqual({ error: "Samples are being linked to these tubes right now: try the merge again in a moment." });
    expect(rpc).toHaveBeenCalledWith("merge_visits", { p_keep: keep, p_drop: drop, p_reason: "Synthetic duplicate tube" });
  });
});

describe("ASTR2: a retried reception whose tube was merged or archived since", () => {
  const KEY = "30000000-0000-4000-8000-000000000001";
  const first = { patient_id: "p-1", visit_id: "v-1", patient_created: false, visit_created: true, received_on: "2099-03-01" };

  it("the database's archived answer offers no token, label or tube", async () => {
    live({ visit: [{ id: "v-1", patient_id: "p-1", requested_for: ["behaviour_atlas"], received_on: "2099-03-01", tube_token: "T-7K3QF", archived_at: "2099-03-02T00:00:00Z", patient: { code: "P-31" } }] });
    rpc.mockResolvedValue({ data: { ...first, archived: true, tube_token: null, tube_issue: null }, error: null });
    const tube = await receiveTube("c-1", { patient: "P-31", day: null, orderCode: null, requestKey: KEY });
    expect(tube).toMatchObject({ archived: true, token: null, issue: null, readBack: false, storedCode: null });
    expect(tube.visitId).toBeUndefined();
    expect(tubeMessage(tube)).toBe(RECEPTION_ARCHIVED);
    expect(RECEPTION_ARCHIVED).toBe("This reception was already recorded, but its tube was merged or archived since: its token is no longer valid. Check the patient page.");
    // The page gets the sentence only: no tube, so no token, file name, comment or Print label.
    vi.mocked(getAppSession).mockResolvedValue({ view: "staff", userId: "u-1", clients: [{ id: "c-1", name: "Synthetic client" }] } as never);
    expect(await receiveTubeAction({ client: "c-1", order: null, patient: "P-31", day: null, requestKey: KEY })).toEqual({ ok: true, message: RECEPTION_ARCHIVED });
  });

  it("the re-read reads only a live tube: one archived since the answer is not offered", async () => {
    live({ visit: [{ id: "v-1", patient_id: "p-1", requested_for: ["behaviour_atlas"], received_on: "2099-03-01", tube_token: "T-7K3QF", tube_issue: "00000000-0000-4000-8000-000000000051",
      archived_at: "2099-03-02T00:00:00Z", patient: { code: "P-31" } }] });
    rpc.mockResolvedValue({ data: { ...first, tube_token: "T-7K3QF", tube_issue: "00000000-0000-4000-8000-000000000051" }, error: null });
    const tube = await receiveTube("c-1", { patient: "P-31", day: null, orderCode: null, requestKey: KEY });
    expect(tube).toMatchObject({ archived: true, token: null, issue: null });
    expect(tube.visitId).toBeUndefined();
  });
});
