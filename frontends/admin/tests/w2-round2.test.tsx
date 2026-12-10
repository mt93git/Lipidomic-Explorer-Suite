// W2 fixes, round 2 (the adversarial review of 0069 and 0070), in the Admin app: ASTR28 (the key lowers A-Z only and
// keeps 0069's for P/D codes), ASTR29 (Receive a tube sends the label it split), ASTR32 (a record-number-like workbook
// value is never kept), ASTR34 (a stored twin that looks like a record number is never shown), ASTR35 (a new source's
// reads), ASTR37 (a paste is cut after a whole row), ASTR42 (the demo reports a refusal of a linked sample), ASTR45 (each
// row names its patient's id; P31 is never P-31; Yale99 is kept as stored), ASTR47 (the preview and the sync's email
// read the holds), ASTR48 (no draw list is cut) and ASTR49 (pages start after the last id). Synthetic data only.
import { fireEvent, render, screen } from "@testing-library/react";
import ExcelJS from "exceljs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ReceiveTube } from "@/components/receive-tube";
import { applyRowsFrom, HELD_CONFLICT, parseClinicalSheet, planClinicalImport, type StoredPatient } from "@/lib/clinical-sheet";
import { NEVER_GOOD_READ, syncStatusLine, syncWarnings, type SyncState } from "@/lib/clinical-source";
import { MAX_ROWS } from "@/lib/clinical-workbook";
import { readSource } from "@/lib/data/clinical-import";
import { syncOnce } from "@/lib/data/clinical-sync";
import { readPaged, receiveTube } from "@/lib/data/study-intake";
import { getEnvironment } from "@/lib/environment";
import { patientCodeKey } from "@/lib/sample-label";
import { assignVisits, seedDemoStudies } from "@/lib/study";
import type { TubeResult } from "@/lib/study-intake";
import { createAdminClient } from "@/lib/supabase/server";
import { typeConditions } from "./helpers/conditions";
import { fakePostgrest } from "./helpers/fake-postgrest";

vi.mock("next/headers", () => ({ cookies: vi.fn(), headers: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/environment", () => ({ getEnvironment: vi.fn(() => ({ mock: true })) }));
vi.mock("@/lib/session", () => ({ getAppSession: vi.fn(async () => null), requireWorkspace: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: vi.fn() }));
vi.mock("@/lib/data/notifications", () => ({ drainOutbox: vi.fn() }));

beforeEach(() => { vi.mocked(getEnvironment).mockReturnValue({ mock: true } as never); });

const blank = { disease_category: null, diagnosis: null, age: null, sex: null, hospitalized: null, care_level: null, died_in_hospital: null, days_to_discharge: null };
const stored = (id: string, code: string, extra: Partial<StoredPatient> = {}): StoredPatient => ({ id, code, complete: false, visits: [], ...blank, ...extra });

describe("ASTR45: each workbook row reaches its own stored patient, by id", () => {
  it("P31 is the legacy P31 beside P-31, P-031 is P-31, Patient-31 is neither; each row carries its patient's id", () => {
    const both = [stored("id-p31", "P31"), stored("id-dash", "P-31")];
    const plan = planClinicalImport(parseClinicalSheet("Patient ID\tDiagnosis\nP31\tAlpha\nP-031\tBeta\nPatient-31\tGamma"), both);
    expect(plan.rows.map(row => [row.patient, row.patient_id, row.diagnosis])).toEqual([["P31", "id-p31", "Alpha"], ["P-31", "id-dash", "Beta"]]);
    expect(plan.unknownPatients).toEqual(["Patient-31"]);
  });
  it("Apply keeps a legacy Yale99 as stored and refuses a row without its patient's id", () => {
    const plan = planClinicalImport(parseClinicalSheet("Patient ID\tDiagnosis\nYale-099\tDelta"), [stored("id-yale", "Yale99"), stored("id-yale9", "Yale-9")]);
    const rows = applyRowsFrom(JSON.parse(JSON.stringify(plan.rows)));
    expect(rows?.map(row => [row.patient, row.patient_id])).toEqual([["Yale99", "id-yale"]]);
    expect(applyRowsFrom([{ patient: "Yale99", diagnosis: "Delta" }])).toBeNull();
  });
});

describe("ASTR48: Apply never cuts a patient's draws", () => {
  it("501 draws of one patient are 501 draws", () => {
    const draws = Array.from({ length: 501 }, (_, day) => ({ day, collection_time: "08:00" }));
    expect(applyRowsFrom([{ patient: "SYN-001", patient_id: "id-1", draws }])?.[0].draws).toHaveLength(501);
  });
});

describe("ASTR32: a record-number-like workbook value is never kept", () => {
  it("is skipped with a reason that does not quote it", () => {
    const sheet = parseClinicalSheet("Patient ID\tDiagnosis\nSYN-001\tSeen as MRN 1234567");
    expect(sheet.patients[0].diagnosis).toBeNull();
    expect(sheet.skippedRows).toEqual([{ row: 2, reason: "Diagnosis looks like a medical record number, not kept" }]);
    expect(JSON.stringify(sheet)).not.toContain("1234567");
  });
});

describe("ASTR28: the key lowers A-Z only and keeps 0069's for P and D codes", () => {
  it("as admin.patient_code_key (0071)", () => {
    expect(patientCodeKey("P–31")).toBe("p–31");
    expect(patientCodeKey("Éx-01")).toBe("Éx-1");
    expect(patientCodeKey("Yale–099")).toBe("yale-99");
  });
});

describe("ASTR37: a paste is cut only after a whole row", () => {
  it("a diagnosis quoted across lines at the row limit is read whole, and the cut is said", async () => {
    const rows = ["Patient ID\tDiagnosis", ...Array.from({ length: MAX_ROWS - 2 }, (_, i) => `SYN-${i + 10}\tType A`), 'SYN-9\t"First line\nsecond line"', "SYN-8\tType B"];
    const read = await readSource({ kind: "paste", text: rows.join("\n") });
    expect(read.truncated).toBe(true);
    const sheet = parseClinicalSheet(read.table);
    expect(sheet.patients.find(patient => patient.patient === "SYN-9")?.diagnosis).toBe("First line second line");
    expect(sheet.patients.some(patient => patient.patient === "SYN-8")).toBe(false);
  });
});

describe("ASTR47: the preview and the sync read the corrected fields", () => {
  it("a held age is not filled and its workbook value is a conflict", () => {
    const plan = planClinicalImport(parseClinicalSheet("Patient ID\tAge\nSYN-001\t41"), [stored("id-1", "SYN-001", { held: ["age"] })]);
    expect(plan.patientsUpdated).toBe(0);
    expect(plan.conflicts).toEqual([expect.objectContaining({ patient: "SYN-001", field: "age", message: HELD_CONFLICT })]);
  });
  it("the sync's email lists the held field as a conflict, never as a fill", async () => {
    vi.mocked(getEnvironment).mockReturnValue({ mock: false, url: "https://db.example.test", anonKey: "anon" } as never);
    const book = new ExcelJS.Workbook();
    const sheet = book.addWorksheet("Clinical");
    sheet.addRow(["Patient ID", "Age"]);
    sheet.addRow(["SYN-001", 41]);
    const bytes = new Uint8Array(await book.xlsx.writeBuffer());
    const A = "00000000-0000-4000-8000-000000000100";
    const sent: Record<string, unknown>[] = [];
    const rpc = vi.fn(async (fn: string, args: Record<string, unknown>) => {
      if (fn === "clinical_sync_sources") return { data: [{ client_id: A, client_name: "Synthetic Lab Alpha", site: "https://synthetic-my.sharepoint.com/personal/a", file_id: "0a1b2c3d-0000-4000-8000-000000000001" }], error: null };
      if (fn === "clinical_sync_snapshot") return { data: { client: { id: A, name: "Synthetic Lab Alpha" }, patients: [{ id: "p-1", code: "SYN-001", status: "pending_clinical", ...blank, held: ["age"] }], visits: [] }, error: null };
      if (fn === "note_clinical_sync") return { data: true, error: null };
      if (fn === "sync_clinical_workbook_notify") { sent.push(args); return { data: { unchanged: false, completed: [], patients_updated: 0, visits_dated: 0, times_set: 0, conflicts: 1, complete: 0, unknown: 0, outbox: "ob-1" }, error: null }; }
      return { data: null, error: null };
    });
    const send = vi.fn();
    await syncOnce({ rpc, getBytes: async () => bytes, send, log: () => undefined });
    expect((sent[0].p_rows as { patient_id: string }[])[0].patient_id).toBe("p-1");
    // 0087: the conflicts go with the apply (by pseudonym and field name); the database queues the email.
    expect(sent[0].p_conflicts).toEqual([{ patient: "SYN-001", fields: ["Age"] }]);
    expect(send).toHaveBeenCalledWith("ob-1");
  });
});

describe("ASTR35: a new source never shows the previous one's reads", () => {
  it("reads before the source was set are not this source's", () => {
    const state: SyncState = { source: { clientId: "c", kind: "hospital_workbook", site: "https://x.sharepoint.com/sites/b", fileId: "0a1b2c3d-0000-4000-8000-000000000002", enabled: true, setAt: "2099-03-01T10:00:00Z" },
      checkedAt: "2099-03-01T09:00:00Z", refusedSince: null, syncAppliedAt: "2099-03-01T09:00:00Z" };
    expect(syncStatusLine(state, iso => iso)).toBe("Synced automatically every hour · no sync yet");
    expect(syncWarnings(state, Date.parse("2099-03-01T13:00:00Z"))).toEqual([NEVER_GOOD_READ]);
  });
});

describe("ASTR42: the demo reports the refusal of a sample still linked from before", () => {
  it("a linked sample whose PatientTerm became Yale-099 beside Yale-99 is reported refused", () => {
    const state = seedDemoStudies();
    const withYale = { ...state, patients: [...state.patients, { id: "yale-1", clientId: "example-cedar", code: "Yale-99", status: "pending_clinical" as const, diseaseCategory: null },
      { id: "yale-5", clientId: "example-cedar", code: "Yale-5", status: "pending_clinical" as const, diseaseCategory: null }],
      visits: [...state.visits, { id: "v-yale5", patientId: "yale-5", day: 0, label: null }], sampleVisit: { ...state.sampleVisit, "ORD901-S001": "v-yale5" } };
    const { report } = assignVisits(withYale, "example-cedar", [{ code: "ORD901-S001", sampleNumber: 1, patient_term: "Yale-099", time_point_term: "D0" }], () => "synthetic-1");
    expect(report.refused).toEqual([{ sampleCode: "ORD901-S001", reason: "Patient Yale-99 is already recorded for this client: write Yale-99 in the PatientTerm" }]);
  });
});

describe("ASTR49: pages start after the last id read", () => {
  it("a row archived between two pages skips nothing", async () => {
    const rows = Array.from({ length: 1201 }, (_, i) => ({ id: `r-${String(i).padStart(5, "0")}`, archived_at: null as string | null }));
    const db = fakePostgrest({ visit: rows }, {}, { maxRows: 1000 });
    let calls = 0;
    const read = await readPaged<{ id: string }>(() => {
      if (calls++ === 1) rows[0].archived_at = "2099-03-01T00:00:00Z"; // archived while the first page was being used
      return db.from("visit").select("id").is("archived_at", null).order("id") as never;
    }, { byId: true });
    expect(read.map(row => row.id)).toContain("r-01000");
    expect(read).toHaveLength(1201);
  });
});

const CEDAR = { id: "example-cedar", name: "Example Cedar" };
const tube = (patient: string): TubeResult => ({ patient, day: 5, patientCreated: false, visitCreated: true, visitId: "v-1",
  receivedOn: "2099-03-22", token: null, issue: null, requestedFor: [], readBack: true, storedCode: patient });
const known = (code: string) => ({ code, days: [], pending: 0 });
function typeLabel(text: string) {
  fireEvent.change(screen.getByLabelText("Label text"), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Use this ID" }));
}

describe("ASTR34: a stored twin that looks like a record number is never shown", () => {
  it("P31D5 beside a stored P31D0000005: a fixed message, no code, nothing offered", () => {
    render(<ReceiveTube client={CEDAR} orders={[]} patients={[known("P31D0000005")]} draws={[]} receive={vi.fn()} today="2099-03-22" />);
    typeLabel("P31D5");
    expect(screen.getByText(/looks like a medical record number, so it is not shown/)).toBeVisible();
    expect(document.body.textContent).not.toContain("0000005");
  });
});

describe("ASTR29: the label split into a person and a day goes with the reception", () => {
  it("the page sends it; the server checks it inside the write (admin.receive_tube_label)", async () => {
    const receive = vi.fn().mockResolvedValue({ ok: true, message: "P-31 · D5", tube: tube("P-31") });
    render(<ReceiveTube client={CEDAR} orders={[]} patients={[known("P-31")]} draws={[]} receive={receive} today="2099-03-22" />);
    typeLabel("P31D05");
    typeConditions();
    fireEvent.click(screen.getByRole("button", { name: /^Confirm/ }));
    await screen.findByRole("heading", { name: "Tube saved" });
    expect(receive.mock.calls[0][0]).toMatchObject({ patient: "P-31", day: 5, label: "P31D05" });
  });
  it("live: the data layer calls admin.receive_tube_label and says the database's words", async () => {
    vi.mocked(getEnvironment).mockReturnValue({ mock: false, url: "https://db.example.test", anonKey: "anon" } as never);
    const tables = fakePostgrest({ patient: [{ id: "p-31", client_id: "example-cedar", code: "P-31", archived_at: null }] });
    const message = "Patient P31D5 of this client is recorded as this whole label. Nothing was recorded: read the label again and choose P31D5 or the person and day it reads as.";
    const rpc = vi.fn(async () => ({ data: null, error: { code: "21000", hint: "person_label_twin", details: "P31D5", message } }));
    vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ rpc, from: tables.from }) } as never);
    const refused = await receiveTube("example-cedar", { patient: "P-31", day: 5, orderCode: null, label: "P31D05" }).catch(error => error);
    expect(rpc).toHaveBeenCalledWith("receive_tube_label", expect.objectContaining({ p_label: "P31D05", p_code: "P-31", p_day: 5 }));
    expect((refused as Error).message).toBe(message);
  });
});
