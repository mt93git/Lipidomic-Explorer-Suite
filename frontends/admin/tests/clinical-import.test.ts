// @vitest-environment node
// The clinical workbook import (0045; per client since 0047) end to end in demo mode: a SYNTHETIC .xlsx shaped like the hospital's, with
// columns that must never be read (MRN, names, birth date, race, ethnicity, history, medications) and real-looking
// dates, goes through the preview action and Apply. Proves that dropped columns and dates never appear in the preview,
// in the applied rows or in the demo store, and that a pending visit gets its day from the order's received date.
// All values are invented.
import ExcelJS from "exceljs";
import { cookies } from "next/headers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { applyClinicalAction, previewClinicalAction } from "@/app/(workspace)/clients/[id]/clinical/actions";
import { receiveTube } from "@/lib/data/study-intake";
import { readDemoStudies } from "@/lib/data/demo-store";
import { seedDemoStudies } from "@/lib/study";
import { demoSession } from "@/lib/demo";
import { getEnvironment } from "@/lib/environment";
import { getAppSession } from "@/lib/session";

vi.mock("next/headers", () => ({ cookies: vi.fn(), headers: vi.fn() }));
vi.mock("@/lib/environment", () => ({ getEnvironment: vi.fn() }));
vi.mock("@/lib/session", () => ({ getAppSession: vi.fn(), requireWorkspace: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/action-redirect", () => ({ redirectAfterAction: async (url: string) => { throw new Error(`redirect:${url}`); } }));

const jar = new Map<string, string>();
beforeEach(() => {
  vi.clearAllMocks(); jar.clear();
  vi.mocked(getEnvironment).mockReturnValue({ mock: true, url: "", anonKey: "" });
  vi.mocked(getAppSession).mockResolvedValue(demoSession);
  vi.mocked(cookies).mockResolvedValue({ get: (name: string) => jar.has(name) ? { value: jar.get(name) } : undefined, set: (name: string, value: string) => jar.set(name, value) } as never);
});

const utc = (iso: string) => new Date(`${iso}Z`);
// Example Cedar's patients SYN-001..004 (in STD001 and STD002) with tubes of days 0, 7 and 14; its order ORD057 was
// received 2026-11-02.
const HEADER = ["MRN", "First name", "Last name", "Patient ID", "DOB", "Race", "Ethnicity", "ED arrival date", "Collection date", "Collection time",
  "Discharge date", "Disease category", "Diagnosis", "Age", "Sex", "Hospitalized", "Care level", "Died in hospital", "History", "Medications"];
const ROWS: unknown[][] = [
  ["MRN-SYN-40001", "Synthfirst", "Synthlast", "SYN-001", utc("1931-02-03T00:00:00"), "Synthetic race A", "Synthetic ethnicity A", utc("2026-10-01T00:00:00"), null, null,
    utc("2026-10-09T00:00:00"), "Type A", "Synthetic diagnosis", 95, "F", "Yes", "Ward", "No", "Synthetic history of something", "Synthdrug 5 mg"],
  ["MRN-SYN-40001", "Synthfirst", "Synthlast", "SYN-001-D0", null, null, null, utc("2026-10-01T00:00:00"), utc("2026-10-01T08:30:00"), null, null, null, null, null, null, null, null, null, null, null],
  ["MRN-SYN-40001", "Synthfirst", "Synthlast", "SYN-001", null, null, null, utc("2026-10-01T00:00:00"), utc("2026-10-08T00:00:00"), utc("1899-12-30T14:05:00"), null, null, null, null, null, null, null, null, null, null],
  // SYN-002: a tube received with Day pending on ORD057 (2026-11-02); its draw of 2026-11-01 is day 12 from ED arrival.
  ["MRN-SYN-40002", "Othersynth", "Person", "SYN-002", null, null, null, utc("2026-10-20T00:00:00"), utc("2026-11-01T09:15:00"), null, null, "Type B", "Synthetic diagnosis B", 44, "M", "No", "ED only", null, null, null],
  ["MRN-SYN-40099", "Notinstudy", "Person", "Yale-099", null, null, null, null, null, null, null, "Type C", null, 30, "F", "No", "ED only", null, null, null],
];
const SECRETS = /MRN-SYN|Synthfirst|Synthlast|Othersynth|Notinstudy|Synthetic race|Synthetic ethnicity|Synthetic history|Synthdrug|1931|2026-1[01]|10\/0?1\/2026|\b95\b/;

async function workbook(): Promise<File> {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("Clinical");
  sheet.addRow(HEADER);
  for (const row of ROWS) sheet.addRow(row);
  return new File([await book.xlsx.writeBuffer()], "synthetic-clinical.xlsx", { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}

describe("clinical workbook import (demo)", () => {
  it("previews and applies only the allowlist; dropped columns and real dates never reach the preview, the rows or the store", async () => {
    // 0051: the tube's own reception date places it (database review R25); here it is the order's, 2026-11-02.
    await receiveTube("example-cedar", { patient: "SYN-002", day: null, orderCode: "ORD057", receivedOn: "2026-11-02" });
    const form = new FormData();
    form.set("client", "example-cedar");
    form.set("workbook", await workbook());
    const result = await previewClinicalAction(form);
    if (!result.ok) throw new Error(result.error);
    const { preview } = result;

    expect(preview.ignoredColumns).toEqual(["MRN", "First name", "Last name", "DOB", "Race", "Ethnicity", "History", "Medications"]);
    expect(preview.dateColumns).toEqual(["ED arrival date", "Collection date", "Discharge date"]);
    expect(preview).toMatchObject({ patientsUpdated: 2, visitsDated: 1, timesSet: 3, complete: 2, unknownPatients: ["Yale-099"], conflicts: [] });
    expect(preview.rows).toEqual([
      // ASTR45 (0071): each row names its stored patient's id too.
      { patient: "SYN-001", patient_id: expect.any(String), disease_category: "Type A", diagnosis: "Synthetic diagnosis", age: 90, sex: "female", hospitalized: true, care_level: "Ward",
        died_in_hospital: false, days_to_discharge: 8, draws: [{ day: 0, collection_time: "08:30" }, { day: 7, collection_time: "14:05" }], visit_days: [] },
      { patient: "SYN-002", patient_id: expect.any(String), disease_category: "Type B", diagnosis: "Synthetic diagnosis B", age: 44, sex: "male", hospitalized: false, care_level: "ED only",
        died_in_hospital: null, days_to_discharge: null, draws: [{ day: 12, collection_time: "09:15" }], visit_days: [{ visit_id: expect.any(String), day: 12 }] },
    ]);
    // The preview sent to the browser carries no PHI and no date, in any form (ISO text or day numbers).
    const epochDays = ["2026-10-01", "2026-10-08", "2026-10-09", "2026-10-20", "2026-11-01", "1931-02-03"].map(day => String(Date.parse(day) / 86_400_000));
    const sent = JSON.stringify(result);
    expect(sent).not.toMatch(SECRETS);
    for (const day of epochDays) expect(sent).not.toContain(day);

    expect(await applyClinicalAction({ client: "example-cedar", rows: preview.rows, sha256: result.sha256 }))
      .toEqual({ ok: true, message: "Applied: 2 patients updated, 1 visit dated, 3 collection times set, 2 patients now complete." });
    const stored = await readDemoStudies();
    const syn2 = stored!.patients.find(patient => patient.code === "SYN-002")!;
    expect(stored!.visits.filter(visit => visit.patientId === syn2.id).map(visit => visit.day).sort((a, b) => a! - b!)).toEqual([0, 7, 12, 14]);
    // The visit's reception date is the lab's (typed at reception), not a value of the workbook.
    const kept = JSON.stringify(stored).replaceAll('"receivedOn":"2026-11-02"', "");
    expect(kept).not.toMatch(SECRETS);
    for (const day of epochDays) expect(kept).not.toContain(day);
  });

  // Database review R25: the order's shipment date is not the date of every tube of the order. A tube of ORD057
  // (shipped 2026-11-02) received on 2026-12-20 is not the draw of 2026-11-01.
  it("places a pending tube by its own reception date, not by its order's shipment date", async () => {
    await receiveTube("example-cedar", { patient: "SYN-002", day: null, orderCode: "ORD057", receivedOn: "2026-12-20" });
    const form = new FormData();
    form.set("client", "example-cedar");
    form.set("workbook", await workbook());
    const result = await previewClinicalAction(form);
    if (!result.ok) throw new Error(result.error);
    expect(result.preview).toMatchObject({ visitsDated: 0 });
    expect(result.preview.rows.find(row => row.patient === "SYN-002")).toMatchObject({ visit_days: [] });
  });

  it("Apply re-reads the rows: smuggled keys and date-shaped values are dropped before they are stored", async () => {
    const syn003 = seedDemoStudies().patients.find(patient => patient.code === "SYN-003")!.id;
    const result = await applyClinicalAction({ client: "example-cedar", sha256: null, rows: [
      { patient: "SYN-003", patient_id: syn003, mrn: "MRN-SYN-40003", ed_date: "2026-10-01", diagnosis: "seen 10/01/2026", care_level: "ICU", draws: [{ day: 0, collection_time: "07:00", collection_date: "2026-10-01" }], visit_days: [] },
    ] });
    expect(result).toMatchObject({ ok: true });
    const kept = JSON.stringify(await readDemoStudies());
    expect(kept).not.toMatch(SECRETS);
    expect(kept).toContain("ICU");
    expect(await applyClinicalAction({ client: "not-a-client", sha256: null, rows: [] })).toEqual({ ok: false, error: "That client is not valid." });
  });
});
