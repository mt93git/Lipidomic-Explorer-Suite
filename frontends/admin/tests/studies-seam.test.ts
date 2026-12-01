// @vitest-environment node
// Follow-up studies (0043) through the data seam and the registry action: demo mode (this browser's demo store, seeded
// with the synthetic study) and live mode (the admin functions over rpc). Synthetic data only.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cookies } from "next/headers";
import { registerSamplesAction } from "@/app/(workspace)/sample-registry/actions";
import { addOrderToStudy, assignOrderVisits, getOrderStudy, getPatientOverview, getStudyOverview, setAtlasMark } from "@/lib/data/studies";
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

  it("an order outside a study saves as before, without the link counts", async () => {
    const payload = { orderId: "ORD043", orderCode: "ORD043", shipmentId: null, samples: [sample("Q_1", "P-001", "D7")] };
    expect(await redirected(registerSamplesAction({}, payload))).toEqual({ redirect: "/sample-registry?order=ORD043&saved=1" });
    expect(await assignOrderVisits("ORD043")).toBeNull();
  });

  it("automatically marks eligible samples when registered or linked later and preserves a staff unmark", async () => {
    const order = { orderId: "ORD043", orderCode: "ORD043", shipmentId: null };
    const save = (samples: SampleInput[]) => redirected(registerSamplesAction({}, { ...order, samples }));
    expect(await save([sample("live_later", "SYN-003", "D5", "live PMN")])).toEqual({ redirect: "/sample-registry?order=ORD043&saved=1" });
    await addOrderToStudy("ORD043", { title: "Synthetic pilot follow-up" });
    expect(await save([
      sample("live_now", "SYN-003", "D7", "Neutrophils (live)"),
      sample("plain", "SYN-003", "D7", "neutrophils"),
      sample("invalid_code", "SYN-003", "D-3", "live neutrophils"),
    ])).toMatchObject({ redirect: expect.stringContaining("saved=3&linked=4") });
    const marks = async () => (await getStudyOverview("STD003"))!.samples.map(item => [item.code, item.atlas]);
    expect(await marks()).toEqual([["ORD043-S001", true], ["ORD043-S002", true], ["ORD043-S003", false], ["ORD043-S004", false]]);
    await setAtlasMark("ORD043-S001", false);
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
        { id: "x-1", order_id: "o-1", visit_id: "v-1", archived_at: null, matrix: "live PMN" },
        { id: "x-2", order_id: "o-1", visit_id: "v-1", archived_at: null, matrix: "neutrophils" },
        { id: "x-3", order_id: "o-1", visit_id: null, archived_at: null, matrix: "live neutrophils" },
      ],
    });
    vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ rpc, from: db.from }) } as never);
    expect(await getOrderStudy("ORD061")).toEqual({ study: { id: "s-1", clientId: "c-1", code: "STD004", title: "Synthetic follow-up" }, choices: [{ id: "s-1", clientId: "c-1", code: "STD004", title: "Synthetic follow-up" }], linked: { samples: 2, visits: 1 } });
    rpc.mockResolvedValueOnce({ data: { linked: 2, visits: 1, patients_created: 1, visits_created: 1, without_day: [{ sample_code: "ORD061-S003", time_point_term: "Crisis" }], without_patient: [] }, error: null });
    rpc.mockResolvedValueOnce({ data: null, error: null });
    expect(await assignOrderVisits("ORD061")).toEqual({ linked: 2, visits: 1, patientsCreated: 1, visitsCreated: 1, withoutDay: [{ sampleCode: "ORD061-S003", timePointTerm: "Crisis" }], withoutPatient: [] });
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
