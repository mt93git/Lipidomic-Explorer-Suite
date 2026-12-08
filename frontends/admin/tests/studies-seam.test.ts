// @vitest-environment node
// Follow-up studies (0043) through the data seam and the registry action: demo mode (this browser's demo store, seeded
// with the synthetic study) and live mode (the admin functions over rpc). Synthetic data only.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cookies } from "next/headers";
import { registerSamplesAction } from "@/app/(workspace)/sample-registry/actions";
import { addOrderToStudy, assignOrderVisits, getOrderStudy, getPatientOverview, getStudyOverview, setAtlasMark, setTubeComment, setVisitAtlasRequest, setVisitReceivedOn } from "@/lib/data/studies";
import { getClientIntake, getRequesters, receiveTube } from "@/lib/data/study-intake";
import { demoSession } from "@/lib/demo";
import { getEnvironment } from "@/lib/environment";
import type { SampleInput } from "@/lib/samples";
import { getAppSession } from "@/lib/session";
import { createAdminClient } from "@/lib/supabase/server";
import { fakePostgrest } from "./helpers/fake-postgrest";

vi.mock("next/headers", () => ({ cookies: vi.fn(), headers: vi.fn() }));
vi.mock("@/lib/environment", () => ({ getEnvironment: vi.fn() }));
vi.mock("@/lib/session", () => ({ getAppSession: vi.fn(), requireWorkspace: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/action-redirect", () => ({ redirectAfterAction: async (url: string) => { throw new Error(`redirect:${url}`); } }));

const jar = new Map<string, string>();
const rpc = vi.fn();
beforeEach(() => {
  vi.clearAllMocks(); jar.clear();
  vi.mocked(getEnvironment).mockReturnValue({ mock: true, url: "", anonKey: "" });
  vi.mocked(getAppSession).mockResolvedValue(demoSession);
  vi.mocked(cookies).mockResolvedValue({ get: (name: string) => jar.has(name) ? { value: jar.get(name) } : undefined, set: (name: string, value: string) => jar.set(name, value) } as never);
});

const sample = (full_name: string, patient_term: string | null, time_point_term: string | null, matrix = "plasma"): SampleInput =>
  ({ full_name, client_sample_id: null, group1_term: null, group2_term: null, replicate_term: null, patient_term, time_point_term, matrix, volume_ul: null });
const redirected = (promise: Promise<unknown>) => promise.then(value => ({ value }), (error: Error) => ({ redirect: error.message.replace(/^redirect:/, "") }));

describe("demo mode", () => {
  it("knows the synthetic studies: three orders of Example Cedar, their linked samples and the client's tubes", async () => {
    expect(await getOrderStudy("ORD044")).toMatchObject({ study: { code: "STD001", title: "Synthetic follow-up study" }, choices: [{ code: "STD001" }, { code: "STD002" }], linked: { samples: 16, visits: 8 } });
    expect(await getOrderStudy("ORD057")).toMatchObject({ study: { code: "STD001" }, linked: { samples: 8, visits: 4 } });
    // STD002's monocytes come from the same tubes as STD001's days 0 and 7; another client's order has no study and no choice.
    expect(await getOrderStudy("ORD047")).toMatchObject({ study: { code: "STD002" }, linked: { samples: 8, visits: 8 } });
    expect(await getOrderStudy("ORD043")).toMatchObject({ study: null, choices: [] });
  });

  it("adds an order to a new or an existing study of its client, refuses another client's study", async () => {
    await expect(addOrderToStudy("ORD043", { studyId: "example-study-1" })).rejects.toThrow(/study not found for the client of ORD043/);
    await addOrderToStudy("ORD043", { title: "  Synthetic pilot follow-up " });
    expect(await getOrderStudy("ORD043")).toMatchObject({ study: { code: "STD003", title: "Synthetic pilot follow-up", clientId: "example-meridian" } });
    await addOrderToStudy("ORD047", { studyId: "example-study-1" });
    expect(await getOrderStudy("ORD047")).toMatchObject({ study: { code: "STD001" } });
    await expect(addOrderToStudy("ORD043", { title: " " })).rejects.toThrow(/Enter the study title/);
  });

  it("after the registry saves samples of an order in a study, links them and says so in the page's address", async () => {
    await addOrderToStudy("ORD043", { title: "Synthetic pilot follow-up" });
    const payload = { orderId: "ORD043", orderCode: "ORD043", shipmentId: null, samples: [
      sample("P1_BL_plasma", "P-001", "BL"), sample("P1_BL_neutro", "P-001", "BL", "neutrophils"), sample("P1_D7_plasma", "P-001", "D7"), sample("P1_crisis", "P-001", "Crisis"),
    ] };
    expect(await redirected(registerSamplesAction({}, payload))).toEqual({ redirect: "/sample-registry?order=ORD043&saved=4&linked=3&visits=2&noday=1&nopatient=0" });
    expect(await getOrderStudy("ORD043")).toMatchObject({ linked: { samples: 3, visits: 2 } });
    expect(await assignOrderVisits("ORD043")).toMatchObject({ linked: 3, visits: 2, patientsCreated: 0, visitsCreated: 0 });
  });

  it("says in the address which live neutrophil samples were not requested for the Atlas, and why (0051)", async () => {
    await addOrderToStudy("ORD043", { title: "Synthetic pilot follow-up" });
    const payload = { orderId: "ORD043", orderCode: "ORD043", shipmentId: null, samples: [
      sample("donor_live", "D-005", "D7", "live PMN"), sample("syn_live", "SYN-003", "D7", "live PMN"),
    ] };
    expect(await redirected(registerSamplesAction({}, payload))).toEqual({
      // SYN-003's day 7 visit is created by the link, without a reception date (0051 gives assign_order_visits none), so
      // the automatic path cannot request it. 0066 (ASTR6): a donor's tube has no day, so D-005's sample goes to a new
      // tube without a day, which the automatic path leaves alone without a reason (as auto_mark_atlas_samples does).
      redirect: `/sample-registry?order=ORD043&saved=2&linked=2&visits=2&noday=0&nopatient=0&atlasskip=${encodeURIComponent("date.ORD043-S002")}`,
    });
    const marks = (await getStudyOverview("STD003"))!.samples.map(item => [item.code, item.atlas]);
    expect(marks).toEqual([["ORD043-S001", false], ["ORD043-S002", false]]);
  });

  it("an order outside a study saves as before, without the link counts", async () => {
    const payload = { orderId: "ORD043", orderCode: "ORD043", shipmentId: null, samples: [sample("Q_1", "P-001", "D7")] };
    expect(await redirected(registerSamplesAction({}, payload))).toEqual({ redirect: "/sample-registry?order=ORD043&saved=1" });
    expect(await assignOrderVisits("ORD043")).toBeNull();
  });

  it("automatically marks eligible samples when registered or linked later and preserves a staff unmark", async () => {
    // 0051: the Atlas request needs the visit's reception date, so the tubes of days 5 and 7 are received first.
    for (const day of [5, 7]) await receiveTube("example-meridian", { patient: "SYN-003", day, orderCode: null, receivedOn: "2099-03-01" });
    const order = { orderId: "ORD043", orderCode: "ORD043", shipmentId: null };
    const save = (samples: SampleInput[]) => redirected(registerSamplesAction({}, { ...order, samples }));
    expect(await save([sample("live_later", "SYN-003", "D5", "live PMN")])).toEqual({ redirect: "/sample-registry?order=ORD043&saved=1" });
    await addOrderToStudy("ORD043", { title: "Synthetic pilot follow-up" });
    expect(await save([
      sample("live_now", "SYN-003", "D7", "Neutrophils (live)"),
      sample("plain", "SYN-003", "D7", "neutrophils"),
      sample("invalid_code", "SYN-003", "D-3", "live neutrophils"),
    // Review S6: the day -3 sample is neither marked nor reported, exactly as auto_mark_atlas_samples (0051) selects
    // only visits with a day of 0 or more and returns false, not a refusal, for any other: the address has no atlasskip.
    ])).toEqual({ redirect: "/sample-registry?order=ORD043&saved=3&linked=4&visits=3&noday=0&nopatient=0" });
    const marks = async () => (await getStudyOverview("STD003"))!.samples.map(item => [item.code, item.atlas]);
    expect(await marks()).toEqual([["ORD043-S001", true], ["ORD043-S002", true], ["ORD043-S003", false], ["ORD043-S004", false]]);
    // 0051: marking requested the visit for the Atlas and issued its token; the reception dates stay as received.
    // Review S3: the tubes are received first because 0051 refuses an Atlas request without a reception date (a visit
    // born from the link has none, as the test above shows with its "date" reason); this test still proves that the
    // automatic path marks a live sample registered before the order joined a study, and one registered after.
    const requested = (await getStudyOverview("STD003"))!.visits.filter(visit => visit.tubeToken);
    expect(requested.map(visit => [visit.day, visit.receivedOn, visit.requestedFor]).sort()).toEqual([[5, "2099-03-01", ["behaviour_atlas"]], [7, "2099-03-01", ["behaviour_atlas"]]]);
    await setAtlasMark("example-meridian", "SYN-003", "ORD043-S001", false);
    await assignOrderVisits("ORD043");
    expect(await marks()).toEqual([["ORD043-S001", false], ["ORD043-S002", true], ["ORD043-S003", false], ["ORD043-S004", false]]);
  });
});

describe("live mode", () => {
  it("reads the order's study and calls admin.assign_order_visits with the order id", async () => {
    vi.mocked(getEnvironment).mockReturnValue({ mock: false, url: "https://example.supabase.co", anonKey: "public-example" });
    const db = fakePostgrest({
      order: [{ id: "o-1", code: "ORD061", client_id: "c-1", study_id: "s-1", archived_at: null }],
      study: [{ id: "s-1", client_id: "c-1", code: "STD004", title: "Synthetic follow-up", study_number: 4, archived_at: null }],
      sample: [
        { id: "x-1", sample_code: "ORD061-S001", order_id: "o-1", visit_id: "v-1", archived_at: null, matrix: "live PMN" },
        { id: "x-2", order_id: "o-1", visit_id: "v-1", archived_at: null, matrix: "neutrophils" },
        { id: "x-3", sample_code: "ORD061-S003", order_id: "o-1", visit_id: null, archived_at: null, matrix: "live neutrophils", sample_number: 3, time_point_term: "Crisis" },
      ],
    });
    vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ rpc, from: db.from }) } as never);
    // 0066 (risk 13): the order's sample without a visit is listed for "Link again".
    expect(await getOrderStudy("ORD061")).toEqual({ study: { id: "s-1", clientId: "c-1", code: "STD004", title: "Synthetic follow-up" }, choices: [{ id: "s-1", clientId: "c-1", code: "STD004", title: "Synthetic follow-up" }], linked: { samples: 2, visits: 1 },
      unlinked: [{ code: "ORD061-S003", patientTerm: null, timePointTerm: "Crisis" }] });
    rpc.mockResolvedValueOnce({ data: { linked: 2, visits: 1, patients_created: 1, visits_created: 1, without_day: [{ sample_code: "ORD061-S003", time_point_term: "Crisis" }], without_patient: [] }, error: null });
    rpc.mockResolvedValueOnce({ data: { marked: 0, skipped: [{ sample_id: "x-1", reason: "The patient code is not an Atlas bridge code" }] }, error: null });
    expect(await assignOrderVisits("ORD061")).toEqual({
      linked: 2, visits: 1, patientsCreated: 1, visitsCreated: 1, withoutDay: [{ sampleCode: "ORD061-S003", timePointTerm: "Crisis" }], withoutPatient: [],
      atlasSkipped: [{ sampleCode: "ORD061-S001", reason: "code" }],
    });
    expect(rpc).toHaveBeenCalledWith("assign_order_visits", { p_order_id: "o-1" });
    expect(rpc).toHaveBeenNthCalledWith(2, "auto_mark_atlas_samples", { p_sample_ids: ["x-1"] });
  });

  // 0047: client C-1's patient SYN-001 gave tubes on days 0 and 7. Day 0's plasma went to an order of STD004, day 7's
  // monocytes to an order of STD005; SYN-002's only tube (day 3) went to STD005. A tube received with STD004's order and
  // not split yet (SYN-003, day pending) still shows in STD004.
  const liveTables = (moreVisits: Record<string, unknown>[] = []) => fakePostgrest({
    study: [{ id: "s-4", client_id: "c-1", code: "STD004", title: "Synthetic lipidomics", study_number: 4 }, { id: "s-5", client_id: "c-1", code: "STD005", title: "Synthetic Atlas cohort", study_number: 5 }],
    order: [{ id: "o-1", code: "ORD061", client_id: "c-1", study_id: "s-4" }, { id: "o-2", code: "ORD062", client_id: "c-1", study_id: "s-5" }],
    patient: [
      { id: "p-1", client_id: "c-1", code: "SYN-001", status: "pending_clinical", disease_category: null, archived_at: null },
      { id: "p-2", client_id: "c-1", code: "SYN-002", status: "complete", disease_category: "Type A", archived_at: null },
      { id: "p-3", client_id: "c-1", code: "SYN-003", status: "pending_clinical", disease_category: null, archived_at: null },
    ],
    visit: [
      { id: "v-1", patient_id: "p-1", day: 0, label: null, order_id: null, archived_at: null }, { id: "v-2", patient_id: "p-1", day: 7, label: null, order_id: null, archived_at: null },
      { id: "v-3", patient_id: "p-2", day: 3, label: null, order_id: null, archived_at: null }, { id: "v-4", patient_id: "p-3", day: null, label: null, order_id: "o-1", archived_at: null },
      ...moreVisits,
    ],
    sample: [
      { id: "x-1", sample_code: "ORD061-S001", order_id: "o-1", matrix: "plasma", visit_id: "v-1", patient_term: "SYN-001", time_point_term: "D0", archived_at: null },
      { id: "x-2", sample_code: "ORD062-S001", order_id: "o-2", matrix: "monocytes", visit_id: "v-2", patient_term: "SYN-001", time_point_term: "D7", archived_at: null },
      { id: "x-3", sample_code: "ORD062-S002", order_id: "o-2", matrix: "monocytes", visit_id: "v-3", patient_term: "SYN-002", time_point_term: "D3", archived_at: null },
    ],
    sample_destination: [{ sample_id: "x-2", destination: "behaviour_atlas", unmarked_at: null }],
  });

  it("builds a study's matrix from its orders' samples → their tubes → the client's patients", async () => {
    vi.mocked(getEnvironment).mockReturnValue({ mock: false, url: "https://example.supabase.co", anonKey: "public-example" });
    vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ rpc, from: liveTables().from }) } as never);
    const std4 = (await getStudyOverview("std004"))!;
    expect(std4.patients.map(item => item.code)).toEqual(["SYN-001", "SYN-003"]);
    expect(std4.visits.map(item => [item.id, item.day, item.orderCode ?? null]).sort()).toEqual([["v-1", 0, null], ["v-4", null, "ORD061"]]);
    expect(std4.samples).toEqual([expect.objectContaining({ code: "ORD061-S001", visitId: "v-1", studyId: "s-4", atlas: false })]);
    const std5 = (await getStudyOverview("STD005"))!;
    expect(std5.patients.map(item => item.code)).toEqual(["SYN-001", "SYN-002"]);
    expect(std5.samples.map(item => [item.code, item.visitId, item.atlas])).toEqual([["ORD062-S001", "v-2", true], ["ORD062-S002", "v-3", false]]);
    expect(await getStudyOverview("STD999")).toBeNull();
  });

  it("adds the client's tubes received without an order and not split yet: in the matrix for the study's patients, else counted", async () => {
    vi.mocked(getEnvironment).mockReturnValue({ mock: false, url: "https://example.supabase.co", anonKey: "public-example" });
    const tables = liveTables([{ id: "v-5", patient_id: "p-1", day: 14, label: null, order_id: null, archived_at: null },
      { id: "v-6", patient_id: "p-2", day: 10, label: null, order_id: null, archived_at: null }]);
    vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ rpc, from: tables.from }) } as never);
    const std4 = (await getStudyOverview("STD004"))!;
    expect(std4.visits.map(item => item.id).sort()).toEqual(["v-1", "v-4", "v-5"]);
    expect(std4.unsplit).toEqual([{ patient: expect.objectContaining({ code: "SYN-002" }), tubes: 1 }]);
    const std5 = (await getStudyOverview("STD005"))!;
    expect(std5.visits.map(item => item.id).sort()).toEqual(["v-2", "v-3", "v-5", "v-6"]);
    expect(std5.unsplit).toEqual([]);
  });

  it("shows one patient of the client with its tubes and the samples of every study they went to", async () => {
    vi.mocked(getEnvironment).mockReturnValue({ mock: false, url: "https://example.supabase.co", anonKey: "public-example" });
    vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ rpc, from: liveTables().from }) } as never);
    const one = (await getPatientOverview({ id: "c-1", name: "Synthetic Lab Alpha" }, "syn-001"))!;
    expect(one.patient).toMatchObject({ code: "SYN-001", clientId: "c-1" });
    expect(one.studies.map(item => item.code)).toEqual(["STD004", "STD005"]);
    expect(one.samples.map(item => [item.code, item.studyId, item.orderCode])).toEqual([["ORD061-S001", "s-4", "ORD061"], ["ORD062-S001", "s-5", "ORD062"]]);
    expect(await getPatientOverview({ id: "c-2", name: "Synthetic Company Beta" }, "SYN-001")).toBeNull();
  });
});

// 0051: the patient page's visit actions over the demo's records, and the live calls.
describe("visit requests (0051)", () => {
  beforeEach(() => { vi.mocked(getEnvironment).mockReturnValue({ mock: true, url: "", anonKey: "" }); });
  const CEDAR = { id: "example-cedar", name: "Example Cedar" };
  const visitOf = async (day: number) => (await getPatientOverview(CEDAR, "SYN-002"))!.visits.find(visit => visit.day === day)!;

  it("removes the Atlas request keeping the token, asks again without a new token, and corrects the date but never empties it", async () => {
    const day7 = await visitOf(7);
    expect(day7).toMatchObject({ tubeToken: "T-B2C4D", requestedFor: ["behaviour_atlas"], receivedOn: "2099-03-08" });
    await setVisitAtlasRequest("example-cedar", "SYN-002", day7.id, false);
    expect(await visitOf(7)).toMatchObject({ tubeToken: "T-B2C4D", requestedFor: [], requestClearedAt: expect.any(String) });
    await setVisitAtlasRequest("example-cedar", "SYN-002", day7.id, true);
    expect(await visitOf(7)).toMatchObject({ tubeToken: "T-B2C4D", requestedFor: ["behaviour_atlas"] });
    await setVisitReceivedOn("example-cedar", "SYN-002", day7.id, "2099-03-09");
    expect(await visitOf(7)).toMatchObject({ receivedOn: "2099-03-09" });
    await expect(setVisitReceivedOn("example-cedar", "SYN-002", day7.id, null)).rejects.toThrow(/requires a valid reception date/);
    await expect(setVisitReceivedOn("example-cedar", "SYN-002", day7.id, "2099-02-30")).rejects.toThrow(/calendar date/);
    await expect(setVisitAtlasRequest("example-meridian", "SYN-002", day7.id, false)).rejects.toThrow("That visit is not a visit of this patient.");
    // A visit without a token: requesting it issues one.
    const day14 = await visitOf(14);
    expect(day14.tubeToken).toBeUndefined();
    await setVisitAtlasRequest("example-cedar", "SYN-002", day14.id, true);
    expect((await visitOf(14)).tubeToken).toMatch(/^T-[BCDFGHJKLMNPQRSTVWXZ23456789]{5}$/);
  });

  // Synthetic ids: two patients of client c-1 and one of client c-2, one visit each.
  const V1 = "10000000-0000-4000-8000-000000000001", V2 = "10000000-0000-4000-8000-000000000002", V3 = "10000000-0000-4000-8000-000000000003";
  const liveVisits = () => {
    vi.mocked(getEnvironment).mockReturnValue({ mock: false, url: "https://example.test", anonKey: "synthetic" });
    const rpc = vi.fn().mockResolvedValue({ data: null, error: null });
    const tables = fakePostgrest({
      patient: [{ id: "p-1", client_id: "c-1", code: "SYN-001", archived_at: null }, { id: "p-2", client_id: "c-1", code: "SYN-002", archived_at: null },
        { id: "p-3", client_id: "c-2", code: "SYN-001", archived_at: null }],
      visit: [{ id: V1, patient_id: "p-1", client_id: "c-1", archived_at: null }, { id: V2, patient_id: "p-2", client_id: "c-1", archived_at: null },
        { id: V3, patient_id: "p-3", client_id: "c-2", archived_at: null }],
    });
    const from = vi.fn(tables.from);
    vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ rpc, from }) } as never);
    return { rpc, from };
  };

  // 0054: the patient page (lab staff only) reads each tube's comment from admin.visit_comment, never from admin.visit.
  it("live: the patient page reads the comments from admin.visit_comment", async () => {
    const { from } = liveVisits();
    const tables = fakePostgrest({
      patient: [{ id: "p-1", client_id: "c-1", code: "SYN-001", archived_at: null }],
      visit: [{ id: V1, patient_id: "p-1", client_id: "c-1", day: 0, label: null, archived_at: null }, { id: V2, patient_id: "p-1", client_id: "c-1", day: 7, label: null, archived_at: null }],
      visit_comment: [{ visit_id: V1, comment: "Cap loose", comment_by: "u-1", comment_at: "2099-03-01T15:00:00Z" }, { visit_id: V3, comment: "Another's", comment_by: "u-1", comment_at: "2099-03-01T15:00:00Z" }],
    });
    const selects: string[] = [];
    from.mockImplementation((table: string) => { const query = tables.from(table); const select = query.select.bind(query); query.select = (columns?: string) => { selects.push(`${table}: ${columns}`); return select(columns); }; return query; });
    const overview = (await getPatientOverview({ id: "c-1", name: "Synthetic Lab Alpha" }, "SYN-001"))!;
    expect(overview.visits.map(visit => [visit.day, visit.comment ?? null, visit.commentBy ?? null])).toEqual([[0, "Cap loose", "u-1"], [7, null, null]]);
    expect(selects.filter(item => item.startsWith("visit:")).join()).not.toMatch(/comment/);
    expect(selects).toContain("visit_comment: visit_id, comment, comment_by, comment_at");
  });

  it("live: calls set_visit_atlas_request and set_visit_received_on and passes on the database's refusal", async () => {
    const { rpc } = liveVisits();
    await setVisitAtlasRequest("c-1", "SYN-001", V1, false);
    expect(rpc).toHaveBeenCalledWith("set_visit_atlas_request", { p_visit_id: V1, p_on: false });
    await setVisitReceivedOn("c-1", "syn-001", V1, "2099-03-02");
    expect(rpc).toHaveBeenCalledWith("set_visit_received_on", { p_visit_id: V1, p_received_on: "2099-03-02" });
    rpc.mockResolvedValueOnce({ data: null, error: { code: "22023", message: "The patient code is not an Atlas bridge code" } });
    await expect(setVisitAtlasRequest("c-1", "SYN-001", V1, true)).rejects.toThrow("The patient code is not an Atlas bridge code");
  });

  // U2 (0054): the tube's comment goes through admin.set_visit_comment, only for a visit of the page's patient and
  // client, and a refusal is said in the database's own sentence (never the text typed).
  it("live: calls set_visit_comment for the page's own visit and answers what was stored", async () => {
    const { rpc } = liveVisits();
    rpc.mockResolvedValueOnce({ data: { comment: "Cap loose", comment_by: "u-1", comment_at: "2099-03-01T15:00:00Z" }, error: null });
    expect(await setTubeComment("c-1", "syn-001", V1, " Cap loose ", "ignored-live")).toEqual({ comment: "Cap loose", commentBy: "u-1", commentAt: "2099-03-01T15:00:00Z" });
    expect(rpc).toHaveBeenCalledWith("set_visit_comment", { p_visit_id: V1, p_comment: " Cap loose " });
    rpc.mockResolvedValueOnce({ data: null, error: { code: "42501", message: "only lab staff (owner, admin, operator) may comment on a tube" } });
    await expect(setTubeComment("c-1", "SYN-001", V1, "Fine", "u-1")).rejects.toThrow("You do not have permission to do this for this client.");
    rpc.mockClear();
    await expect(setTubeComment("c-1", "SYN-001", V2, "Fine", "u-1")).rejects.toThrow("That visit is not a visit of this patient.");
    await expect(setTubeComment("c-1", "SYN-001", V1, "MRN 1234567", "u-1")).rejects.toThrow("A comment must not contain a medical record number");
    expect(rpc).not.toHaveBeenCalled();
  });

  // Review A1 and S5: a form of patient A carrying the visit of patient B (or of another client) changes nothing.
  it("live: refuses a visit that is not of the page's patient and client, before any write", async () => {
    const { rpc } = liveVisits();
    await expect(setVisitAtlasRequest("c-1", "SYN-001", V2, false)).rejects.toThrow("That visit is not a visit of this patient.");
    await expect(setVisitReceivedOn("c-1", "SYN-001", V2, "2099-03-02")).rejects.toThrow("That visit is not a visit of this patient.");
    await expect(setVisitAtlasRequest("c-1", "SYN-001", V3, false)).rejects.toThrow("That visit is not a visit of this patient.");
    await expect(setVisitAtlasRequest("c-2", "SYN-001", V1, false)).rejects.toThrow("That visit is not a visit of this patient.");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("demo: refuses a visit that is not of the page's patient", async () => {
    const day7 = await visitOf(7);
    await expect(setVisitAtlasRequest("example-cedar", "SYN-001", day7.id, false)).rejects.toThrow("That visit is not a visit of this patient.");
    await expect(setVisitReceivedOn("example-cedar", "SYN-001", day7.id, "2099-03-09")).rejects.toThrow("That visit is not a visit of this patient.");
    expect(await visitOf(7)).toMatchObject({ requestedFor: ["behaviour_atlas"], receivedOn: "2099-03-08" });
  });

  // Review A12: an identifier is checked before the call, and no raw database error or internal name reaches the page.
  it("live: checks the visit id before the call and never passes on a raw database error or an internal name", async () => {
    const { rpc, from } = liveVisits();
    await expect(setVisitAtlasRequest("c-1", "SYN-001", "texto", true)).rejects.toThrow("That visit is not valid.");
    expect(from).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
    rpc.mockResolvedValueOnce({ data: null, error: { code: "23505", message: 'duplicate key value violates unique constraint "visit_pending_reception"' } });
    const pending = await setVisitReceivedOn("c-1", "SYN-001", V1, "2099-03-02").catch((error: Error) => error.message);
    expect(pending).toBe("This patient already has a visit with the day pending received on that date.");
    rpc.mockResolvedValueOnce({ data: null, error: { code: "22P02", message: 'invalid input syntax for type uuid: "texto"' } });
    const syntax = await setVisitAtlasRequest("c-1", "SYN-001", V1, true).catch((error: Error) => error.message);
    rpc.mockResolvedValueOnce({ data: null, error: { code: "23514", message: 'new row for relation "visit" violates check constraint "visit_atlas_requires_token"' } });
    const check = await setVisitAtlasRequest("c-1", "SYN-001", V1, true).catch((error: Error) => error.message);
    rpc.mockResolvedValueOnce({ data: null, error: { code: "P0002", message: `visit ${V1} not found` } });
    const missing = await setVisitAtlasRequest("c-1", "SYN-001", V1, true).catch((error: Error) => error.message);
    for (const message of [syntax, check, missing]) {
      expect(message).toMatch(/^[A-Z]/);
      expect(message).not.toMatch(/texto|uuid|syntax|relation|constraint|visit_|10000000/);
    }
  });

  // Review A16: the demo keeps one pending visit per patient and reception date, as visit_pending_reception does.
  it("demo: refuses a date correction that gives a patient two pending visits on the same reception date", async () => {
    await receiveTube("example-cedar", { patient: "SYN-002", day: null, orderCode: null, receivedOn: "2099-04-01" });
    await receiveTube("example-cedar", { patient: "SYN-002", day: null, orderCode: null, receivedOn: "2099-04-02" });
    const pending = (await getPatientOverview(CEDAR, "SYN-002"))!.visits.filter(visit => visit.day === null);
    expect(pending.map(visit => visit.receivedOn).sort()).toEqual(["2099-04-01", "2099-04-02"]);
    const second = pending.find(visit => visit.receivedOn === "2099-04-02")!;
    await expect(setVisitReceivedOn("example-cedar", "SYN-002", second.id, "2099-04-01")).rejects.toThrow("This patient already has a visit with the day pending received on that date.");
    expect((await getPatientOverview(CEDAR, "SYN-002"))!.visits.filter(visit => visit.day === null).map(visit => visit.receivedOn).sort()).toEqual(["2099-04-01", "2099-04-02"]);
    // A dated visit may share its date with a pending one.
    await setVisitReceivedOn("example-cedar", "SYN-002", (await visitOf(14)).id, "2099-04-01");
  });
});

describe("receive a tube, live (0051)", () => {
  const live = () => vi.mocked(getEnvironment).mockReturnValue({ mock: false, url: "https://example.test", anonKey: "synthetic" });
  const saved = { data: { patient_id: "p-1", visit_id: "v-1", patient_created: false, visit_created: true, received_on: "2099-03-01", tube_token: "T-7K3QF",
    tube_issue: "00000000-0000-4000-8000-000000000051" }, error: null };
  // A read that the database refuses, for one table.
  const failing = (table: string, tables: ReturnType<typeof fakePostgrest>) => (name: string) => name !== table ? tables.from(name) : {
    select() { return this; }, eq() { return this; }, is() { return this; }, maybeSingle() { return this; },
    then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data: null, error: { code: "42501", message: "permission denied for table synthetic" } }).then(resolve),
  };

  // Review A4 and S4: the receipt uses only what the database stored; when it cannot be read back there is nothing to
  // fall back on (the typed p-91 is not the stored P-91), and the result says so.
  it("never falls back on what was typed when the stored code or requests cannot be read", async () => {
    live();
    // Round 2 (A22): one read of the visit with its patient's code embedded; a patient RLS hides reads as null.
    const tables = fakePostgrest({ visit: [{ id: "v-1", patient_id: "p-1", requested_for: ["behaviour_atlas"], patient: { code: "p-91" } }] });
    const rpc = vi.fn().mockResolvedValue(saved);
    for (const from of [fakePostgrest({ visit: [{ id: "v-1", requested_for: ["behaviour_atlas"], patient: null }] }).from, failing("visit", tables), fakePostgrest({ visit: [{ id: "v-1", requested_for: ["behaviour_atlas"] }] }).from]) {
      vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ rpc, from }) } as never);
      const result = await receiveTube("c-1", { patient: "P-91", day: null, orderCode: null, requestedFor: ["behaviour_atlas"] });
      expect(result).toMatchObject({ readBack: false, storedCode: null, requestedFor: null, token: "T-7K3QF", receivedOn: "2099-03-01" });
    }
    vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ rpc, from: tables.from }) } as never);
    expect(await receiveTube("c-1", { patient: "P-91", day: null, orderCode: null, requestedFor: ["behaviour_atlas"] }))
      .toMatchObject({ readBack: true, storedCode: "p-91", requestedFor: ["behaviour_atlas"] });
  });

  // Review A12: a requester that is not an id never reaches the uuid parameter, and a raw error never reaches the page.
  it("checks the requester before the call and never passes on a raw database error", async () => {
    live();
    const rpc = vi.fn();
    vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ rpc, from: fakePostgrest({}).from }) } as never);
    await expect(receiveTube("c-1", { patient: "P-91", day: null, orderCode: null, requestedBy: "texto" })).rejects.toThrow("Choose who asked for the tube from the list.");
    expect(rpc).not.toHaveBeenCalled();
    rpc.mockResolvedValueOnce({ data: null, error: { code: "22P02", message: 'invalid input syntax for type uuid: "texto"' } });
    const message = await receiveTube("c-1", { patient: "P-91", day: null, orderCode: null, requestedBy: "20000000-0000-4000-8000-000000000001" }).catch((error: Error) => error.message);
    expect(message).not.toMatch(/texto|uuid|syntax/);
    rpc.mockResolvedValueOnce({ data: null, error: { code: "22023", message: "The requester must be lab staff or a live client member" } });
    await expect(receiveTube("c-1", { patient: "P-91", day: null, orderCode: null, requestedBy: "20000000-0000-4000-8000-000000000001" })).rejects.toThrow("The requester must be lab staff or a live client member");
  });

  // Review A8: the requesters are lab staff as admin.is_lab_staff counts them (owner, admin, operator; not member) and
  // the live members of THAT client.
  it("lists as requesters the lab staff admin.is_lab_staff counts and the live members of the client", async () => {
    live();
    const tables = fakePostgrest({
      lab_staff: [
        { user_id: "u-owner", display_name: "Synthetic Owner", role: "owner", archived_at: null }, { user_id: "u-operator", display_name: "Synthetic Operator", role: "operator", archived_at: null },
        { user_id: "u-member", display_name: "Synthetic Lab Member", role: "member", archived_at: null }, { user_id: "u-gone", display_name: "Synthetic Gone", role: "admin", archived_at: "2099-01-01T00:00:00Z" },
      ],
      client_member: [
        { user_id: "u-a", client_id: "c-1", display_name: "Synthetic Requester A", archived_at: null }, { user_id: "u-member", client_id: "c-2", display_name: "Synthetic Lab Member", archived_at: null },
        { user_id: "u-old", client_id: "c-1", display_name: "Synthetic Former", archived_at: "2099-01-01T00:00:00Z" },
      ],
    });
    vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ rpc: vi.fn(), from: tables.from }) } as never);
    expect((await getRequesters("c-1")).map(person => [person.name, person.kind])).toEqual([
      ["Synthetic Operator", "lab_staff"], ["Synthetic Owner", "lab_staff"], ["Synthetic Requester A", "client_member"]]);
  });

  it("sends who asked, what for, the recipient and the date, and returns the stored code, the token and the date", async () => {
    vi.mocked(getEnvironment).mockReturnValue({ mock: false, url: "https://example.test", anonKey: "synthetic" });
    const tables = fakePostgrest({
      patient: [{ id: "p-1", client_id: "c-1", code: "Yale-012" }],
      visit: [{ id: "v-1", patient_id: "p-1", requested_for: ["behaviour_atlas", "partner_centre"], received_on: "2099-03-01", tube_token: "T-7K3QF",
        tube_issue: "00000000-0000-4000-8000-000000000051", patient: { code: "Yale-012" } }],
    });
    const rpc = vi.fn().mockResolvedValue({ data: { patient_id: "p-1", visit_id: "v-1", patient_created: false, visit_created: false,
      received_on: "2099-03-01", tube_token: "T-7K3QF", tube_issue: "00000000-0000-4000-8000-000000000051" }, error: null });
    vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ rpc, from: tables.from }) } as never);
    const result = await receiveTube("c-1", { patient: "YALE-012", day: null, orderCode: null, requestedBy: "20000000-0000-4000-8000-000000000001", requestedFor: ["behaviour_atlas", "partner_centre"],
      partnerRecipient: "Synthetic centre", receivedOn: "2099-03-02" });
    // 0061: the stored person goes with its stored spelling, without an id (only a person the operator chose goes by
    // its id, review_u16 item 3); no key, no create-only and no confirmed new person here.
    expect(rpc).toHaveBeenCalledWith("receive_tube", { p_client_id: "c-1", p_code: "Yale-012", p_day: null, p_order_id: null, p_requested_by: "20000000-0000-4000-8000-000000000001",
      p_requested_for: ["behaviour_atlas", "partner_centre"], p_partner_recipient: "Synthetic centre", p_received_on: "2099-03-02",
      p_patient_id: null, p_create_only: false, p_request_key: null, p_patient_chosen: false, p_confirm_new: false });
    expect(result).toEqual({ patient: "Yale-012", day: null, patientCreated: false, visitCreated: false, visitId: "v-1", receivedOn: "2099-03-01",
      token: "T-7K3QF", issue: "00000000-0000-4000-8000-000000000051", requestedFor: ["behaviour_atlas", "partner_centre"], readBack: true, storedCode: "Yale-012", comment: null });
  });

  // U2: the client's draws, oldest first (the kind of the last reception, a draw already received), with their dates.
  it("gives Receive a tube the client's draws, oldest first, with their reception dates", async () => {
    vi.mocked(getEnvironment).mockReturnValue({ mock: false, url: "https://example.test", anonKey: "synthetic" });
    const tables = fakePostgrest({
      order: [], lab_staff: [], client_member: [],
      patient: [{ id: "p-1", client_id: "c-1", code: "SYN-001", archived_at: null }, { id: "p-2", client_id: "c-1", code: "Donor-24", archived_at: null }],
      visit: [
        { id: "v-3", patient_id: "p-2", client_id: "c-1", day: null, received_on: "2099-03-02", created_at: "2099-03-02T10:00:00Z", archived_at: null },
        { id: "v-1", patient_id: "p-1", client_id: "c-1", day: 0, received_on: "2099-03-01", created_at: "2099-03-01T10:00:00Z", archived_at: null },
        { id: "v-2", patient_id: "p-1", client_id: "c-1", day: 7, received_on: null, created_at: "2099-03-01T11:00:00Z", archived_at: "2099-03-05T00:00:00Z" },
      ],
    });
    vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ rpc: vi.fn(), from: tables.from }) } as never);
    expect((await getClientIntake({ id: "c-1", name: "Synthetic client" })).draws).toEqual([
      { code: "SYN-001", day: 0, receivedOn: "2099-03-01" }, { code: "Donor-24", day: null, receivedOn: "2099-03-02" }]);
  });

  // U2 (0054): a second reception shows the comment already on the visit, read from the lab-only admin.visit_comment
  // (never a column of admin.visit, which a client member reads).
  it("reads back the visit's comment with the receipt, from admin.visit_comment", async () => {
    vi.mocked(getEnvironment).mockReturnValue({ mock: false, url: "https://example.test", anonKey: "synthetic" });
    const tables = fakePostgrest({
      visit: [{ id: "v-1", patient_id: "p-1", requested_for: [], received_on: "2099-03-01", tube_token: null, tube_issue: null, patient: { code: "Yale-012" } }],
      visit_comment: [{ visit_id: "v-1", comment: "Cap loose", comment_by: "20000000-0000-4000-8000-000000000001", comment_at: "2099-03-01T15:00:00Z" }],
    });
    const selects: string[] = [];
    const from = (table: string) => { const query = tables.from(table); const select = query.select.bind(query); query.select = (columns?: string) => { selects.push(`${table}: ${columns}`); return select(columns); }; return query; };
    const rpc = vi.fn().mockResolvedValue({ data: { patient_id: "p-1", visit_id: "v-1", patient_created: false, visit_created: false, received_on: "2099-03-01" }, error: null });
    vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ rpc, from }) } as never);
    expect((await receiveTube("c-1", { patient: "Yale-012", day: null, orderCode: null })).comment)
      .toEqual({ comment: "Cap loose", commentBy: "20000000-0000-4000-8000-000000000001", commentAt: "2099-03-01T15:00:00Z" });
    expect(selects.filter(item => item.startsWith("visit:")).join()).not.toMatch(/comment/);
    expect(selects).toContain("visit_comment: comment, comment_by, comment_at");
  });

  // Review of U2: the suggestion reads every patient of the client page by page by client_id (as getPatientRoster), the
  // archived ones apart (their codes are taken, never offered), and the tubes by client_id too.
  it("reads the client's patients and tubes page by page by client_id, archived codes apart", async () => {
    vi.mocked(getEnvironment).mockReturnValue({ mock: false, url: "https://example.test", anonKey: "synthetic" });
    // More than PostgREST's 1000 rows (max-rows): the fake caps each answer the same way, and refuses an in() on visits.
    const ids = Array.from({ length: 1203 }, (_, index) => index + 1);
    const pad = (n: number) => String(n).padStart(4, "0");
    const tables = fakePostgrest({
      order: [], lab_staff: [], client_member: [],
      patient: [...ids.map(n => ({ id: `p-${pad(n)}`, client_id: "c-1", code: `SYN-${pad(n)}`, archived_at: n === 1203 ? "2099-03-05T00:00:00Z" : null })),
        { id: "p-x", client_id: "c-2", code: "SYN-9000", archived_at: null }],
      visit: ids.map(n => ({ id: `v-${pad(n)}`, patient_id: `p-${pad(n)}`, client_id: "c-1", day: 0, received_on: null, created_at: `2099-03-01T10:00:00.${pad(n)}Z`, archived_at: null })),
    }, {}, { maxRows: 1000 });
    const from = (table: string) => { const query = tables.from(table); if (table === "visit") query.in = () => { throw new Error("in() over the patient ids"); }; return query; };
    vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ rpc: vi.fn(), from }) } as never);
    const intake = await getClientIntake({ id: "c-1", name: "Synthetic client" });
    expect(intake.patients).toHaveLength(1202);
    expect(intake.archived).toEqual(["SYN-1203"]);
    expect(intake.draws).toHaveLength(1202);
    expect(intake.draws!.at(-1)).toEqual({ code: "SYN-1202", day: 0, receivedOn: null });
  });

  // Review of U2: a suggested code is create-only, decided at save time before anything is recorded.
  it("refuses a suggested code that exists by then (archived included), in the database's write, and offers the next one", async () => {
    vi.mocked(getEnvironment).mockReturnValue({ mock: false, url: "https://example.test", anonKey: "synthetic" });
    const tables = fakePostgrest({
      patient: [{ id: "p-1", client_id: "c-1", code: "SYN-001", archived_at: null }, { id: "p-2", client_id: "c-1", code: "SYN-002", archived_at: "2099-03-05T00:00:00Z" },
        { id: "p-3", client_id: "c-2", code: "SYN-003", archived_at: null }],
      visit: [{ id: "v-1", patient_id: "p-9", requested_for: [], received_on: "2099-03-01", patient: { code: "SYN-003" } }],
    });
    const rpc = vi.fn().mockResolvedValue({ data: { patient_id: "p-9", visit_id: "v-1", patient_created: true, visit_created: true, received_on: "2099-03-01" }, error: null });
    vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ rpc, from: tables.from }) } as never);
    // 0061: admin.receive_tube refuses a taken person inside its write (hint person_taken); the data layer reads the
    // client's codes again for the next one.
    const taken = { data: null, error: { code: "23505", hint: "person_taken", message: "This person is already recorded for this client: nothing was recorded" } };
    rpc.mockResolvedValueOnce(taken).mockResolvedValueOnce(taken);
    await expect(receiveTube("c-1", { patient: "syn-001", day: null, orderCode: null, createOnly: true }))
      .rejects.toThrow("SYN-001 was just used for this client: nothing was recorded. The next free code is SYN-003.");
    await expect(receiveTube("c-1", { patient: "SYN-002", day: null, orderCode: null, createOnly: true })).rejects.toMatchObject({ next: "SYN-003" });
    expect(rpc).toHaveBeenCalledTimes(2);
    // Another client's code is not this client's: recorded.
    expect(await receiveTube("c-1", { patient: "SYN-003", day: null, orderCode: null, createOnly: true })).toMatchObject({ patient: "SYN-003", patientCreated: true });
    expect(rpc).toHaveBeenCalledTimes(3);
  });
});

// Round 2 of the screens review (docs/integration/admin-atlas-bridge-review-screens.md, decisions FIX).
describe("screens review round 2: the data seam", () => {
  const live = () => vi.mocked(getEnvironment).mockReturnValue({ mock: false, url: "https://example.test", anonKey: "synthetic" });
  const useDb = (from: (table: string) => unknown, rpc = vi.fn()) => {
    vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ rpc, from }) } as never);
    return rpc;
  };
  // A read refused for one table, with an error of PostgREST's schema cache that names an internal table.
  const refused = (table: string, tables: ReturnType<typeof fakePostgrest>) => (name: string) => name !== table ? tables.from(name) : {
    select() { return this; }, eq() { return this; }, is() { return this; }, in() { return this; }, not() { return this; }, order() { return this; }, limit() { return this; }, range() { return this; }, maybeSingle() { return this; },
    then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data: null, error: { code: "PGRST205", message: `Could not find the table 'admin.${table}' in the schema cache` } }).then(resolve),
  };
  const saved = { data: { patient_id: "p-1", visit_id: "v-1", patient_created: false, visit_created: false, received_on: "2099-03-01", tube_token: "T-7K3QF",
    tube_issue: "00000000-0000-4000-8000-000000000051" }, error: null };

  // A22: the receipt comes from one read of what the database stored, never the RPC's date mixed with a later read.
  it("A22: the receipt's date, token and requests come from one read of the visit", async () => {
    live();
    const tables = fakePostgrest({ visit: [{ id: "v-1", patient_id: "p-1", received_on: "2099-03-05", tube_token: "T-7K3QF", tube_issue: "00000000-0000-4000-8000-000000000051",
      requested_for: ["behaviour_atlas"], patient: { code: "P-91" } }] });
    useDb(tables.from, vi.fn().mockResolvedValue(saved));
    expect(await receiveTube("c-1", { patient: "P-91", day: null, orderCode: null, requestedFor: ["behaviour_atlas"] }))
      .toMatchObject({ patient: "P-91", storedCode: "P-91", receivedOn: "2099-03-05", token: "T-7K3QF", requestedFor: ["behaviour_atlas"], readBack: true });
  });

  // A4: when the stored code cannot be read, the receipt names no code (never the typed one).
  it("A4: names only the stored code, and no code when it cannot be read", async () => {
    live();
    const tables = fakePostgrest({ visit: [{ id: "v-1", patient_id: "p-1", requested_for: ["behaviour_atlas"], patient: { code: "p-91" } }] });
    useDb(refused("visit", tables), vi.fn().mockResolvedValue(saved));
    const result = await receiveTube("c-1", { patient: "P-91", day: null, orderCode: null, requestedFor: ["behaviour_atlas"] });
    expect(result).toMatchObject({ patient: null, storedCode: null, readBack: false, token: "T-7K3QF", receivedOn: "2099-03-01" });
    useDb(tables.from, vi.fn().mockResolvedValue(saved));
    expect(await receiveTube("c-1", { patient: "P-91", day: null, orderCode: null, requestedFor: ["behaviour_atlas"] })).toMatchObject({ patient: "p-91", storedCode: "p-91" });
  });

  // A31: no raw database error or internal name on any path of Receive a tube and the patient page.
  it("A31: a failed read says so in the page's words, never the database's", async () => {
    live();
    const tables = fakePostgrest({ order: [{ id: "o-1", code: "ORD061", client_id: "c-1" }], patient: [{ id: "p-1", client_id: "c-1", code: "SYN-001", archived_at: null }] });
    const rpc = useDb(refused("order", tables));
    const order = await receiveTube("c-1", { patient: "P-91", day: null, orderCode: "ORD061" }).catch((error: Error) => error.message);
    expect(order).toBe("The records could not be read. Reload the page.");
    expect(rpc).not.toHaveBeenCalled();
    for (const table of ["patient", "visit"]) {
      useDb(refused(table, tables));
      const intake = await getClientIntake({ id: "c-1", name: "Synthetic" }).catch((error: Error) => error.message);
      expect(intake).toBe("The records could not be read. Reload the page.");
      const page = await getPatientOverview({ id: "c-1", name: "Synthetic" }, "SYN-001").catch((error: Error) => error.message);
      expect(page).toBe("The records could not be read. Reload the page.");
    }
    // The write's answer lost on the way back: never "Nothing was saved".
    useDb(tables.from, vi.fn().mockResolvedValue({ data: null, error: { code: "", message: "TypeError: fetch failed" } }));
    await expect(receiveTube("c-1", { patient: "P-91", day: null, orderCode: null })).rejects.toThrow("The save could not be confirmed. Look at the patient's page before trying again.");
    useDb(tables.from, vi.fn().mockRejectedValue(new TypeError("fetch failed")));
    await expect(receiveTube("c-1", { patient: "P-91", day: null, orderCode: null })).rejects.toThrow("The save could not be confirmed. Look at the patient's page before trying again.");
  });

  // A13: the samples are linked; a failed read after linking keeps the counts and says only the Atlas path failed.
  it("A13: a failed read after linking never reports the link as failed nor loses its counts", async () => {
    live();
    const tables = fakePostgrest({ order: [{ id: "o-1", code: "ORD061", client_id: "c-1", study_id: "s-1", archived_at: null }] });
    const rpc = useDb(refused("sample", tables), vi.fn().mockResolvedValueOnce({ data: { linked: 2, visits: 1, patients_created: 0, visits_created: 1, without_day: [], without_patient: [] }, error: null }));
    expect(await assignOrderVisits("ORD061")).toEqual({ linked: 2, visits: 1, patientsCreated: 0, visitsCreated: 1, withoutDay: [], withoutPatient: [], atlasFailed: true });
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  // A20: a sample action is scoped to the patient and client of the page, in live and demo.
  const V1 = "10000000-0000-4000-8000-000000000001", V2 = "10000000-0000-4000-8000-000000000002", V3 = "10000000-0000-4000-8000-000000000003";
  it("A20 live: the sample form of patient A never marks a sample of patient B or of another client", async () => {
    live();
    const tables = fakePostgrest({
      patient: [{ id: "p-1", client_id: "c-1", code: "SYN-001", archived_at: null }, { id: "p-2", client_id: "c-1", code: "SYN-002", archived_at: null },
        { id: "p-3", client_id: "c-2", code: "SYN-001", archived_at: null }],
      visit: [{ id: V1, patient_id: "p-1", client_id: "c-1", archived_at: null }, { id: V2, patient_id: "p-2", client_id: "c-1", archived_at: null },
        { id: V3, patient_id: "p-3", client_id: "c-2", archived_at: null }],
      sample: [{ id: "x-1", sample_code: "ORD061-S001", client_id: "c-1", visit_id: V1 }, { id: "x-2", sample_code: "ORD061-S002", client_id: "c-1", visit_id: V2 },
        { id: "x-3", sample_code: "ORD070-S001", client_id: "c-2", visit_id: V3 }],
    });
    const rpc = useDb(tables.from, vi.fn().mockResolvedValue({ data: null, error: null }));
    for (const [client, patient, code] of [["c-1", "SYN-001", "ORD061-S002"], ["c-1", "SYN-001", "ORD070-S001"], ["c-2", "SYN-001", "ORD061-S001"]]) {
      await expect(setAtlasMark(client, patient, code, true)).rejects.toThrow("That sample is not a sample of this patient.");
    }
    expect(rpc).not.toHaveBeenCalled();
    await setAtlasMark("c-1", "syn-001", "ORD061-S001", true);
    expect(rpc).toHaveBeenCalledWith("set_sample_destination", { p_sample_id: "x-1", p_destination: "behaviour_atlas", p_on: true });
  });

  it("A20 demo: the sample form of patient A never marks a sample of patient B or of another client", async () => {
    // ORD044-S007 is SYN-002's day 7 plasma of Example Cedar, marked for the Atlas.
    await expect(setAtlasMark("example-cedar", "SYN-001", "ORD044-S007", false)).rejects.toThrow("That sample is not a sample of this patient.");
    await expect(setAtlasMark("example-meridian", "SYN-002", "ORD044-S007", false)).rejects.toThrow("That sample is not a sample of this patient.");
    expect((await getPatientOverview({ id: "example-cedar", name: "Example Cedar" }, "SYN-002"))!.samples.find(item => item.code === "ORD044-S007")?.atlas).toBe(true);
    await setAtlasMark("example-cedar", "syn-002", "ORD044-S007", false);
    expect((await getPatientOverview({ id: "example-cedar", name: "Example Cedar" }, "SYN-002"))!.samples.find(item => item.code === "ORD044-S007")?.atlas).toBe(false);
  });

  // A24: the demo refuses what the database refuses: a record-number-like patient code, with or without an Atlas request.
  it("A24: the demo refuses a record-number-like patient code with the database's words, and lists nothing", async () => {
    for (const patient of ["SYN-1234567", "SYN-123-4567"]) {
      await expect(receiveTube("example-cedar", { patient, day: 1, orderCode: null })).rejects.toThrow("Use a patient pseudonym without a medical record number");
    }
    expect((await getClientIntake({ id: "example-cedar", name: "Example Cedar" })).patients.some(item => /1234567|123-4567/.test(item.code))).toBe(false);
  });
});
