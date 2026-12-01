// @vitest-environment node
// The hourly clinical workbook check (0045): only a new hash (admin.note_clinical_workbook says so) produces the
// preview and a lab-only email with its counts; nothing is ever applied. A synthetic workbook in a temp folder.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ExcelJS from "exceljs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { runClinicalWorkbookCheck } from "@/lib/data/clinical-check";
import { getEnvironment } from "@/lib/environment";
import { buildMessage, defaultRules, labOnlyKinds, type NotificationEvent } from "@/lib/notifications";
import { fakePostgrest } from "./helpers/fake-postgrest";

vi.mock("@/lib/environment", () => ({ getEnvironment: vi.fn() }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: vi.fn() }));
vi.mock("@/lib/data/notifications", () => ({ notify: vi.fn() }));

let folder = "";
beforeEach(() => { vi.mocked(getEnvironment).mockReturnValue({ mock: false, url: "https://db.example.test", anonKey: "anon" }); });
beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "clinical-check-"));
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("Clinical");
  sheet.addRow(["MRN", "Patient ID", "Disease category", "Age"]);
  sheet.addRow(["MRN-SYN-50001", "SYN-001", "Type A", 51]);
  await writeFile(join(folder, "clinical.xlsx"), Buffer.from(await book.xlsx.writeBuffer()));
});
afterAll(() => rm(folder, { recursive: true, force: true }));

function service(noted: boolean) {
  const db = fakePostgrest({
    study: [{ id: "s-1", client_id: "c-1", code: "STD004", title: "Synthetic follow-up", archived_at: null }],
    patient: [{ id: "p-1", study_id: "s-1", code: "SYN-001", status: "pending_clinical", disease_category: null, diagnosis: null, age: null, sex: null,
      hospitalized: null, care_level: null, died_in_hospital: null, days_to_discharge: null, archived_at: null }],
    visit: [{ id: "v-1", patient_id: "p-1", day: 0, collection_time: null, order_id: null, archived_at: null }],
    client: [{ id: "c-1", name: "Synthetic Lab Alpha" }],
  });
  const rpc = vi.fn().mockResolvedValue({ data: noted, error: null });
  return { rpc, client: { schema: () => ({ from: db.from, rpc }) } as never };
}
const env = () => ({ CLINICAL_WORKBOOK_PATH: join(folder, "clinical.xlsx"), CLINICAL_WORKBOOK_STUDY: "STD004" });

describe("hourly clinical workbook check", () => {
  it("does nothing without CLINICAL_WORKBOOK_PATH, or when the hash is not new", async () => {
    const notify = vi.fn();
    expect(await runClinicalWorkbookCheck({ env: {}, notify })).toEqual({ checked: false, changed: false });
    const { rpc, client } = service(false);
    expect(await runClinicalWorkbookCheck({ env: env(), service: client, notify })).toEqual({ checked: true, changed: false });
    expect(rpc).toHaveBeenCalledWith("note_clinical_workbook", { p_study_id: "s-1", p_sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(notify).not.toHaveBeenCalled();
  });

  it("a changed workbook gives lab staff the preview's counts, and nothing is applied", async () => {
    const notify = vi.fn();
    const { rpc, client } = service(true);
    expect(await runClinicalWorkbookCheck({ env: env(), service: client, notify })).toEqual({ checked: true, changed: true, patientsUpdated: 1, visitsDated: 0, conflicts: 0 });
    expect(rpc).toHaveBeenCalledTimes(1); // note_clinical_workbook only: never apply_clinical
    const event = notify.mock.calls[0][0] as NotificationEvent;
    expect(event).toEqual({ kind: "clinical_workbook_changed", orderId: null, code: "STD004", title: "Synthetic follow-up", clientId: "c-1", clientName: "Synthetic Lab Alpha", patients: 1, visits: 0, conflicts: 0 });
    expect(JSON.stringify(event)).not.toMatch(/MRN|Type A|\b51\b/);
    const message = buildMessage(event, "https://admin.example.test");
    expect(message.subject).toBe("Clinical workbook changed for STD004");
    expect(message.text).toContain("1 patient updated, 0 visits get a day, 0 conflicts. Nothing is applied until you preview and apply it.");
    expect(message.text).toContain("https://admin.example.test/admin/studies/STD004/clinical");
    expect(labOnlyKinds).toContain("clinical_workbook_changed");
    expect(defaultRules.clinical_workbook_changed).toMatchObject({ labRoles: ["operator", "admin"], clientAdmin: false, requester: false, clientMembers: false });
  });
});
