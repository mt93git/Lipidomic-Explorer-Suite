// @vitest-environment node
// 0069 (campaign "sample sync risks", W2): the data layer of the clinical correction (risk 12), the sync's status line
// notes (risks 14 and 23), the workbook's row limit and the paged reads of the manual upload (risk 23), the decline
// email (risk 34) and the invited person's name (F10). Synthetic data only; no email is sent (the transport is a fake).
import ExcelJS from "exceljs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DECLINE_SUBJECT, declineEmailMessage, sendDeclineEmail } from "@/lib/activation";
import { ROWS_CUT, STALE_READ, syncWarnings, WORKBOOK_ROW_LIMIT, type SyncState } from "@/lib/clinical-source";
import { MAX_ROWS, readWorkbook } from "@/lib/clinical-workbook";
import { liveSnapshot, previewFor } from "@/lib/data/clinical-import";
import { correctPatientClinical } from "@/lib/data/studies";
import { getEnvironment } from "@/lib/environment";
import { notifyConfig, type LogEntry } from "@/lib/notifications";
import { displayNameProblem } from "@/lib/people";
import { createAdminClient } from "@/lib/supabase/server";
import { fakePostgrest } from "./helpers/fake-postgrest";

vi.mock("next/headers", () => ({ cookies: vi.fn(), headers: vi.fn() }));
vi.mock("@/lib/environment", () => ({ getEnvironment: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/session", () => ({ getAppSession: vi.fn(), requireWorkspace: vi.fn() }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getEnvironment).mockReturnValue({ mock: false, url: "https://example.test", anonKey: "synthetic" });
});

describe("risk 12: correctPatientClinical (live)", () => {
  function live(answer: { data: unknown; error: unknown } = { data: { status: "complete" }, error: null }) {
    const tables = fakePostgrest({ patient: [
      { id: "p-1", client_id: "example-cedar", code: "SYN-002", archived_at: null },
      { id: "p-2", client_id: "example-atlas", code: "SYN-002", archived_at: null },
    ] });
    const rpc = vi.fn(async () => answer);
    vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ rpc, from: tables.from }) } as never);
    return rpc;
  }
  it("calls admin.correct_patient_clinical for THAT client's patient, with the field, the value typed and the reason", async () => {
    const rpc = live();
    await correctPatientClinical("example-atlas", "SYN-002", "sex", "F", "Synthetic: rechecked");
    expect(rpc).toHaveBeenCalledWith("correct_patient_clinical", { p_patient: "p-2", p_field: "sex", p_value: "F", p_reason: "Synthetic: rechecked" });
  });
  it("refuses a bad value or no reason before the database, and says a role refusal in words", async () => {
    const rpc = live({ data: null, error: { code: "42501", message: "Only a lab Owner or Admin can correct clinical data" } });
    await expect(correctPatientClinical("example-cedar", "SYN-002", "age", "about forty", "Synthetic: rechecked")).rejects.toThrow(/Age/);
    await expect(correctPatientClinical("example-cedar", "SYN-002", "age", "47", " ")).rejects.toThrow("Say why the value is corrected.");
    expect(rpc).not.toHaveBeenCalled();
    await expect(correctPatientClinical("example-cedar", "SYN-002", "age", "47", "Synthetic: rechecked")).rejects.toThrow("Only a lab Owner or Admin can correct clinical data.");
    await expect(correctPatientClinical("example-cedar", "SYN-404", "age", "47", "Synthetic: rechecked")).rejects.toThrow("This patient was not found for this client.");
  });
});

describe("risks 14 and 23: the sync's status line notes", () => {
  const source = { clientId: "example-cedar", kind: "hospital_workbook" as const, site: "https://example.sharepoint.com/sites/synthetic", fileId: "0a1b2c3d-0000-4000-8000-000000000001", enabled: true, setAt: null };
  const now = Date.parse("2099-03-22T12:00:00Z");
  const state = (extra: Partial<SyncState>): SyncState => ({ source, checkedAt: null, refusedSince: null, syncAppliedAt: null, ...extra });
  it("says in amber when the last good read is more than 2 hours old, and when the last read was cut at the row limit", () => {
    expect(syncWarnings(state({ checkedAt: "2099-03-22T10:30:00Z" }), now)).toEqual([]);
    expect(syncWarnings(state({ checkedAt: "2099-03-22T09:59:00Z" }), now)).toEqual([STALE_READ]);
    // The later of the two instants is the last good read (an apply stamps both).
    expect(syncWarnings(state({ checkedAt: "2099-03-22T08:00:00Z", syncAppliedAt: "2099-03-22T11:00:00Z" }), now)).toEqual([]);
    expect(syncWarnings(state({ checkedAt: "2099-03-22T11:00:00Z", rowsTruncated: true }), now)).toEqual([ROWS_CUT]);
    expect(ROWS_CUT).toBe("Only the first 5000 rows of the workbook were read");
    expect(STALE_READ).toBe("Last good read more than 2 hours ago");
    // Off, or never read: nothing to warn about here (the line itself says so).
    expect(syncWarnings(state({ source: { ...source, enabled: false }, checkedAt: "2099-03-01T00:00:00Z", rowsTruncated: true }), now)).toEqual([]);
    expect(syncWarnings(state({}), now)).toEqual([]);
  });
});

describe("risk 23: the workbook's row limit and the paged reads", () => {
  it("a sheet longer than the limit is read up to it and says so; the preview carries the limit", async () => {
    expect(MAX_ROWS).toBe(WORKBOOK_ROW_LIMIT);
    const book = new ExcelJS.Workbook();
    const sheet = book.addWorksheet("Synthetic");
    sheet.addRow(["Patient ID", "Age"]);
    for (let i = 1; i <= MAX_ROWS; i++) sheet.addRow([`SYN-${i}`, 40]);
    const read = await readWorkbook(new Uint8Array(await book.xlsx.writeBuffer()));
    expect(read.truncated).toBe(true);
    expect(read.rows).toHaveLength(MAX_ROWS);
    const snapshot = { client: { id: "example-cedar", name: "Example Cedar" }, stored: [], pending: [] };
    expect(previewFor(read.rows, snapshot as never, true)).toMatchObject({ rowLimit: MAX_ROWS });
    expect(previewFor(read.rows, snapshot as never, false)).not.toHaveProperty("rowLimit");
    const small = new ExcelJS.Workbook();
    small.addWorksheet("Synthetic").addRow(["Patient ID", "Age"]);
    expect((await readWorkbook(new Uint8Array(await small.xlsx.writeBuffer()))).truncated).toBe(false);
  });

  it("the manual upload reads all of a client's patients past PostgREST's row cap", async () => {
    const patients = Array.from({ length: 1205 }, (_, i) => ({ id: `p-${String(i).padStart(5, "0")}`, client_id: "example-cedar", archived_at: null, code: `SYN-${i + 1}`, status: "pending_clinical",
      disease_category: null, diagnosis: null, age: null, sex: null, hospitalized: null, care_level: null, died_in_hospital: null, days_to_discharge: null }));
    const visits = patients.map((patient, i) => ({ id: `v-${String(i).padStart(5, "0")}`, patient_id: patient.id, day: 0, collection_time: null, order_id: null, received_on: null, archived_at: null }));
    const db = fakePostgrest({ patient: patients, visit: visits, shipment: [] }, {}, { maxRows: 1000 });
    const snapshot = await liveSnapshot(db as never, { id: "example-cedar", name: "Example Cedar" });
    expect(snapshot.stored).toHaveLength(1205);
  });
});

describe("risk 34: the decline email", () => {
  const config = { ...notifyConfig({}), send: true, apiKey: "fake", from: "Lab <lab@example.test>", origin: "https://admin.example.test", allow: null };
  it("thanks the requester, says the lab cannot give access now, and adds only the lab's note to them", () => {
    const message = declineEmailMessage({ reference: "AR-0011", note: "Synthetic:  try   again next year" });
    expect(message.subject).toBe(DECLINE_SUBJECT);
    expect(message.text).toMatch(/^Hello,\n/); // 0070 (ASTR39): a fixed greeting
    expect(message.text).toContain("access request AR-0011");
    expect(message.text).toContain("The lab cannot give you access at this time.");
    expect(message.text).toContain("A note from the lab: Synthetic: try again next year");
    expect(declineEmailMessage({ reference: null, note: null }).text).not.toContain("A note from the lab");
  });
  it("goes through the gate and logs kind access_declined without a user", async () => {
    const transport = vi.fn(async () => undefined);
    const log = vi.fn(async (_entries: LogEntry[]) => undefined);
    expect(await sendDeclineEmail({ email: "robin@larch.example.test", reference: "AR-0011", note: null }, { config, transport, log }))
      .toEqual({ status: "sent", error: null });
    expect(transport).toHaveBeenCalledWith(expect.objectContaining({ to: "robin@larch.example.test", subject: DECLINE_SUBJECT }));
    // 0070 (ASTR33): the log names the request, never the address.
    expect(log.mock.calls[0][0]).toEqual([expect.objectContaining({ kind: "access_declined", userId: null, email: "the requester of AR-0011", reference: "AR-0011", status: "sent" })]);
    // Sending off: nothing goes, the row says skipped.
    transport.mockClear();
    expect(await sendDeclineEmail({ email: "robin@larch.example.test", reference: null, note: null }, { config: { ...config, send: false }, transport, log }))
      .toMatchObject({ status: "skipped" });
    expect(transport).not.toHaveBeenCalled();
  });
});

describe("F10: the invited person's name", () => {
  it("is required, 120 characters at most once its spaces are collapsed", () => {
    expect(displayNameProblem("  ")).toBe("Write your name.");
    expect(displayNameProblem("x".repeat(121))).toBe("Your name is 120 characters at most.");
    expect(displayNameProblem("  Robin   Example ")).toBeNull();
  });
  it("is not an email address (0094), full-width @ and single-label domains included", () => {
    for (const address of ["kai@cedar.example.test", " kai＠localhost ", "kai@localhost"]) expect(displayNameProblem(address), address).toBe("Write your name, not an email address.");
  });
});
