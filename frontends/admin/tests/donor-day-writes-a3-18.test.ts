// A3-18, revisión u21 (hallazgo 7): la regla "un donante no tiene día" vale también en las escrituras. La recepción
// guarda day null para un donante después de resolver la persona guardada (D-7 incluido), venga el día que venga; el
// libro clínico nunca da día a la visita de un donante, ni con una fila preparada antes que lo traiga; y la sincronización
// con un donante y un paciente en el libro solo da día al paciente. Un donante que pide el Atlas recibe su token.
// Camino real: la acción y los adaptadores de datos (demo y en vivo, con un PostgREST falso). Solo datos sintéticos.
import ExcelJS from "exceljs";
import { cookies } from "next/headers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { applyClinicalAction } from "@/app/(workspace)/clients/[id]/clinical/actions";
import { receiveTubeAction } from "@/app/(workspace)/receive/actions";
import { applyClinical } from "@/lib/data/clinical-import";
import { syncOnce } from "@/lib/data/clinical-sync";
import { readDemoStudies } from "@/lib/data/demo-store";
import { receiveTube } from "@/lib/data/study-intake";
import { demoSession } from "@/lib/demo";
import { getEnvironment } from "@/lib/environment";
import { getAppSession, requireWorkspace } from "@/lib/session";
import { createAdminClient } from "@/lib/supabase/server";
import { fakePostgrest } from "./helpers/fake-postgrest";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ cookies: vi.fn(), headers: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/environment", () => ({ getEnvironment: vi.fn() }));
vi.mock("@/lib/session", () => ({ getAppSession: vi.fn(), requireWorkspace: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: vi.fn() }));
vi.mock("@/lib/data/notifications", () => ({ drainOutbox: vi.fn() }));
vi.mock("@/lib/action-redirect", () => ({ redirectAfterAction: async (url: string) => { throw new Error(`redirect:${url}`); } }));

const CEDAR = "example-cedar";
const jar = new Map<string, string>();
const live = () => vi.mocked(getEnvironment).mockReturnValue({ mock: false, url: "https://example.test", anonKey: "synthetic" });
beforeEach(() => {
  vi.clearAllMocks(); jar.clear();
  vi.mocked(getEnvironment).mockReturnValue({ mock: true, url: "", anonKey: "" });
  vi.mocked(getAppSession).mockResolvedValue(demoSession);
  vi.mocked(requireWorkspace).mockResolvedValue(demoSession);
  vi.mocked(cookies).mockResolvedValue({ get: (name: string) => jar.has(name) ? { value: jar.get(name) } : undefined, set: (name: string, value: string) => jar.set(name, value) } as never);
});
const visitOf = async (code: string) => {
  const state = (await readDemoStudies())!;
  const patient = state.patients.find(item => item.clientId === CEDAR && item.code === code)!;
  return state.visits.filter(visit => visit.patientId === patient.id);
};

describe("A3-18 review: reception stores a donor's tube with no day", () => {
  it("demo: a day sent for a donor (new or stored the old way) is not kept", async () => {
    expect(await receiveTubeAction({ client: CEDAR, order: null, patient: "Donor-3", day: 5 })).toMatchObject({ ok: true, tube: { storedCode: "Donor-3", day: null } });
    expect((await visitOf("Donor-3")).map(visit => visit.day)).toEqual([null]);
    expect(await receiveTubeAction({ client: CEDAR, order: null, patient: "SYN-001", day: 5 })).toMatchObject({ ok: true, tube: { day: 5 } });
  });

  it("live: the call sends day null for the stored donor D-7, whatever day was submitted, and the receipt says no day", async () => {
    live();
    const tables = fakePostgrest({
      patient: [{ id: "p-7", client_id: "c-1", code: "D-7", archived_at: null }, { id: "p-1", client_id: "c-1", code: "SYN-001", archived_at: null }],
      visit: [{ id: "v-1", patient_id: "p-7", requested_for: [], received_on: "2099-03-01", patient: { code: "D-7" } }],
    });
    const rpc = vi.fn().mockResolvedValue({ data: { patient_id: "p-7", visit_id: "v-1", patient_created: false, visit_created: true, received_on: "2099-03-01" }, error: null });
    vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ rpc, from: tables.from }) } as never);
    const tube = await receiveTube("c-1", { patient: "Donor-7", kind: "donor", day: 4, orderCode: null });
    expect(rpc).toHaveBeenLastCalledWith("receive_tube", expect.objectContaining({ p_code: "D-7", p_day: null }));
    expect(tube).toMatchObject({ storedCode: "D-7", day: null });
    await receiveTube("c-1", { patient: "SYN-001", day: 4, orderCode: null });
    expect(rpc).toHaveBeenLastCalledWith("receive_tube", expect.objectContaining({ p_code: "SYN-001", p_day: 4 }));
  });

  it("demo: a no-day donor that asks for the Atlas gets its token", async () => {
    const saved = await receiveTubeAction({ client: CEDAR, order: null, patient: "Donor-12", day: null, requestedFor: ["behaviour_atlas"] });
    expect(saved).toMatchObject({ ok: true, tube: { storedCode: "Donor-12", day: null, token: expect.stringMatching(/^T-[A-Z0-9]{5}$/), issue: expect.any(String) } });
    expect(await visitOf("Donor-12")).toEqual([expect.objectContaining({ day: null, tubeToken: expect.stringMatching(/^T-/) })]);
  });
});

describe("A3-18 review: the clinical workbook never dates a donor's visit", () => {
  it("demo Apply: a row prepared with a day for the donor's visit dates only the patient", async () => {
    await receiveTubeAction({ client: CEDAR, order: null, patient: "Donor-6", day: null, receivedOn: "2026-11-02" });
    await receiveTubeAction({ client: CEDAR, order: null, patient: "SYN-010", day: null, receivedOn: "2026-11-02" });
    const [donor] = await visitOf("Donor-6");
    const [patient] = await visitOf("SYN-010");
    expect(await applyClinicalAction({ client: CEDAR, sha256: null, rows: [
      { patient: "Donor-6", patient_id: donor.patientId, draws: [], visit_days: [{ visit_id: donor.id, day: 12 }] },
      { patient: "SYN-010", patient_id: patient.patientId, draws: [], visit_days: [{ visit_id: patient.id, day: 12 }] },
    ] })).toMatchObject({ ok: true });
    expect((await visitOf("Donor-6")).map(visit => visit.day)).toEqual([null]);
    expect((await visitOf("SYN-010")).map(visit => visit.day)).toEqual([12]);
  });

  it("live Apply: the rows sent to admin.apply_clinical carry no day for a donor (any spelling)", async () => {
    live();
    const rpc = vi.fn().mockResolvedValue({ data: { patients_updated: 0, visits_dated: 1, times_set: 0, conflicts: 0, complete: 0, unknown: 0 }, error: null });
    vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ rpc }) } as never);
    await applyClinical({ id: "c-1", name: "Example" }, [
      { patient: "D-7", patient_id: "p-7", draws: [], visit_days: [{ visit_id: "v-7", day: 3 }] },
      { patient: "donor-8", patient_id: "p-8", draws: [], visit_days: [{ visit_id: "v-8", day: 3 }] },
      { patient: "SYN-010", patient_id: "p-10", draws: [], visit_days: [{ visit_id: "v-10", day: 3 }] },
    ], null);
    const rows = rpc.mock.calls[0][1].p_rows as { patient: string; visit_days: unknown[] }[];
    // apply_clinical busca al paciente por el código sin mayúsculas.
    expect(rows.map(row => [row.patient.toLowerCase(), row.visit_days])).toEqual([["d-7", []], ["donor-8", []], ["syn-010", [{ visit_id: "v-10", day: 3 }]]]);
  });

  it("sync: with matching donor and patient rows, only the patient gets a day", async () => {
    live();
    const A = "00000000-0000-4000-8000-000000000100";
    const blank = { status: "pending_clinical", disease_category: null, diagnosis: null, age: null, sex: null, hospitalized: null, care_level: null, died_in_hospital: null, days_to_discharge: null };
    const snapshot = { client: { id: A, name: "Synthetic Lab Alpha" },
      patients: [{ id: "p-1", code: "SYN-010", ...blank }, { id: "p-2", code: "Donor-6", ...blank }],
      visits: [{ id: "v-1", patient_id: "p-1", day: null, collection_time: null, order_id: null, received_at: null, received_on: "2026-11-02" },
        { id: "v-2", patient_id: "p-2", day: null, collection_time: null, order_id: null, received_at: null, received_on: "2026-11-02" }] };
    const calls: { fn: string; args: Record<string, unknown> }[] = [];
    const rpc = vi.fn(async (fn: string, args: Record<string, unknown>) => {
      calls.push({ fn, args });
      if (fn === "clinical_sync_sources") return { data: [{ client_id: A, client_name: "Synthetic Lab Alpha", site: "https://synthetic-my.sharepoint.com/personal/synthetic_alpha", file_id: "0a1b2c3d-0000-4000-8000-000000000001" }], error: null };
      if (fn === "clinical_sync_snapshot") return { data: snapshot, error: null };
      if (fn === "note_clinical_sync") return { data: true, error: null };
      if (fn === "note_clinical_sync_rows" || fn === "note_clinical_sync_ok") return { data: null, error: null }; // 0069
      if (fn === "sync_clinical_workbook_notify") return { data: { unchanged: false, completed: [], patients_updated: 0, visits_dated: 1, times_set: 0, conflicts: 0, complete: 0, unknown: 0 }, error: null };
      return { data: null, error: { code: "42883", message: "unknown function" } };
    });
    const book = new ExcelJS.Workbook();
    const sheet = book.addWorksheet("Clinical");
    sheet.addRow(["Patient ID", "ED arrival date", "Collection date"]);
    for (const code of ["SYN-010", "Donor-6"]) sheet.addRow([code, new Date("2026-10-20T00:00:00Z"), new Date("2026-11-01T09:15:00Z")]);
    const bytes = new Uint8Array(await book.xlsx.writeBuffer());
    const result = await syncOnce({ rpc, getBytes: async () => bytes, send: vi.fn(), log: () => undefined });
    expect(result.status).toBe("applied");
    const rows = calls.find(call => call.fn === "sync_clinical_workbook_notify")!.args.p_rows as { patient: string; visit_days: { visit_id: string; day: number }[] }[];
    expect(rows.find(row => row.patient === "SYN-010")!.visit_days).toEqual([{ visit_id: "v-1", day: 12 }]);
    expect(rows.find(row => row.patient === "Donor-6")?.visit_days ?? []).toEqual([]);
  });
});
