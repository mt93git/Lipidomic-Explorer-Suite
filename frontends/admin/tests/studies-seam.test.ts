// @vitest-environment node
// Follow-up studies (0043) through the data seam and the registry action: demo mode (this browser's demo store, seeded
// with the synthetic study) and live mode (the admin functions over rpc). Synthetic data only.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cookies } from "next/headers";
import { registerSamplesAction } from "@/app/(workspace)/sample-registry/actions";
import { addOrderToStudy, assignOrderVisits, getOrderStudy } from "@/lib/data/studies";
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
  it("knows the synthetic study: two orders of Example Cedar, their linked samples and visits", async () => {
    expect(await getOrderStudy("ORD044")).toMatchObject({ study: { code: "STD001", title: "Synthetic follow-up study" }, choices: [{ code: "STD001" }], linked: { samples: 16, visits: 8 } });
    expect(await getOrderStudy("ORD057")).toMatchObject({ study: { code: "STD001" }, linked: { samples: 8, visits: 4 } });
    // Another order of the same client may join it; another client's order has no study and no choice.
    expect(await getOrderStudy("ORD047")).toMatchObject({ study: null, choices: [{ code: "STD001" }], linked: { samples: 0, visits: 0 } });
    expect(await getOrderStudy("ORD043")).toMatchObject({ study: null, choices: [] });
  });

  it("adds an order to a new or an existing study of its client, refuses another client's study", async () => {
    await expect(addOrderToStudy("ORD043", { studyId: "example-study-1" })).rejects.toThrow(/study not found for the client of ORD043/);
    await addOrderToStudy("ORD043", { title: "  Synthetic pilot follow-up " });
    expect(await getOrderStudy("ORD043")).toMatchObject({ study: { code: "STD002", title: "Synthetic pilot follow-up", clientId: "example-meridian" } });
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
});

describe("live mode", () => {
  it("reads the order's study and calls admin.assign_order_visits with the order id", async () => {
    vi.mocked(getEnvironment).mockReturnValue({ mock: false, url: "https://example.supabase.co", anonKey: "public-example" });
    const db = fakePostgrest({
      order: [{ id: "o-1", code: "ORD061", client_id: "c-1", study_id: "s-1", archived_at: null }],
      study: [{ id: "s-1", client_id: "c-1", code: "STD004", title: "Synthetic follow-up", study_number: 4, archived_at: null }],
      sample: [{ order_id: "o-1", visit_id: "v-1", archived_at: null }, { order_id: "o-1", visit_id: "v-1", archived_at: null }, { order_id: "o-1", visit_id: null, archived_at: null }],
    });
    vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ rpc, from: db.from }) } as never);
    expect(await getOrderStudy("ORD061")).toEqual({ study: { id: "s-1", clientId: "c-1", code: "STD004", title: "Synthetic follow-up" }, choices: [{ id: "s-1", clientId: "c-1", code: "STD004", title: "Synthetic follow-up" }], linked: { samples: 2, visits: 1 } });
    rpc.mockResolvedValueOnce({ data: { linked: 2, visits: 1, patients_created: 1, visits_created: 1, without_day: [{ sample_code: "ORD061-S003", time_point_term: "Crisis" }], without_patient: [] }, error: null });
    expect(await assignOrderVisits("ORD061")).toEqual({ linked: 2, visits: 1, patientsCreated: 1, visitsCreated: 1, withoutDay: [{ sampleCode: "ORD061-S003", timePointTerm: "Crisis" }], withoutPatient: [] });
    expect(rpc).toHaveBeenCalledWith("assign_order_visits", { p_order_id: "o-1" });
  });
});
