// The standard name of a patient (P-<n>) and of a donor (Donor-<n>), decided by the project owner on 2026-12-04: the
// people receiving tubes write "patient", "p", "donor" and "D" for the same kinds on purpose. One function owns it
// (lib/sample-label.ts) and typing, scan, photo, the suggestion and the server all go through it. Existing records are
// never renamed: a stored old spelling ("Patient-31", "D-24") is found and kept; two stored people that are one under
// the standard are never guessed between. Any other prefix (a study's patient code) is stored as before. Synthetic data only.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { cookies } from "next/headers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { receiveTubeAction } from "@/app/(workspace)/receive/actions";
import { ReceiveTube } from "@/components/receive-tube";
import styles from "@/components/study.module.css";
import { receiveTube } from "@/lib/data/study-intake";
import { demoSession } from "@/lib/demo";
import { getEnvironment } from "@/lib/environment";
import { findStoredPerson, readSampleLabel, standardName } from "@/lib/sample-label";
import { getAppSession, requireWorkspace } from "@/lib/session";
import { seedDemoStudies } from "@/lib/study";
import { receiveTubeInDemo, suggestCode, type IntakeDraw, type TubeResult } from "@/lib/study-intake";
import { createAdminClient } from "@/lib/supabase/server";
import { fakePostgrest } from "./helpers/fake-postgrest";

vi.mock("next/headers", () => ({ cookies: vi.fn(), headers: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/environment", () => ({ getEnvironment: vi.fn() }));
vi.mock("@/lib/session", () => ({ getAppSession: vi.fn(), requireWorkspace: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/action-redirect", () => ({ redirectAfterAction: async (url: string) => { throw new Error(`redirect:${url}`); } }));

const jar = new Map<string, string>();
beforeEach(() => {
  vi.clearAllMocks(); jar.clear();
  vi.mocked(getEnvironment).mockReturnValue({ mock: true, url: "", anonKey: "" });
  vi.mocked(getAppSession).mockResolvedValue(demoSession);
  vi.mocked(requireWorkspace).mockResolvedValue(demoSession);
  vi.mocked(cookies).mockResolvedValue({ get: (name: string) => jar.has(name) ? { value: jar.get(name) } : undefined, set: (name: string, value: string) => jar.set(name, value) } as never);
});

const CEDAR = { id: "example-cedar", name: "Example Cedar" };
const live = () => vi.mocked(getEnvironment).mockReturnValue({ mock: false, url: "https://example.test", anonKey: "synthetic" });
const tube = (extra: Partial<TubeResult> = {}): TubeResult => ({ patient: "P-31", day: null, patientCreated: true, visitCreated: true, visitId: "v-1",
  receivedOn: "2099-03-22", token: null, issue: null, requestedFor: [], readBack: true, storedCode: "P-31", ...extra });
function readLabel(text: string) {
  fireEvent.change(screen.getByLabelText("Label text"), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Use this ID" }));
  // Step 4 (0065): Confirm waits for the tube's conditions; every tube read here has them.
  const conditions = screen.queryByLabelText("Conditions");
  if (conditions) fireEvent.change(conditions, { target: { value: "Vehicle" } });
}
const patientsOf = (...codes: string[]) => codes.map(code => ({ code, days: [], pending: 1 }));
const drawsOf = (code: string): IntakeDraw[] => [{ code, day: null, receivedOn: "2099-03-01" }];

describe("the standard name", () => {
  it.each(["patient 31", "Patient-31", "PATIENT_031", "p31", "P 31", "p-31", "P-31", "patient.0031"])("reads %j as the patient P-31", text => {
    expect(standardName(text)).toEqual({ code: "P-31", kind: "patient" });
    expect(readSampleLabel(text).label).toMatchObject({ patient: "P-31", raw: text });
  });

  it.each(["donor 24", "DONOR-024", "d24", "D-24", "d 24", "Donor-24", "donor_0024"])("reads %j as the donor Donor-24, never D-24", text => {
    expect(standardName(text)).toEqual({ code: "Donor-24", kind: "donor" });
    expect(readSampleLabel(text).label).toMatchObject({ patient: "Donor-24", raw: text });
  });

  it("keeps the day and the tube read with the person", () => {
    expect(readSampleLabel("patient 31 day 5 tube 2").label).toMatchObject({ patient: "P-31", day: 5, tube: 2 });
    expect(readSampleLabel("D-24-D7").label).toMatchObject({ patient: "Donor-24", day: 7 });
    expect(readSampleLabel("Donor-024 extra").nearMisses[0].suggestion?.patient).toBe("Donor-24");
  });

  it("leaves every other prefix as the app stores it today", () => {
    for (const [text, code] of [["Yale-012", "Yale-012"], ["YALE012", "YALE-012"], ["SYN-001", "SYN-001"], ["syn 7", "syn-7"], ["Pa-3", "Pa-3"],
      ["Dd-3", "Dd-3"], ["Donorx-1", "Donorx-1"], ["Patients-4", "Patients-4"]] as const) {
      expect(standardName(text), text).toEqual({ code, kind: null });
      expect(readSampleLabel(text).label?.patient, text).toBe(code);
    }
  });

  it("reads a bare number by the kind chosen, as the clinical workbook reads its numbered cohort (one to four digits)", () => {
    expect(standardName("31", "patient")).toEqual({ code: "P-31", kind: "patient" });
    expect(standardName("031", "donor")).toEqual({ code: "Donor-31", kind: "donor" });
    expect(readSampleLabel("31", { kind: "patient" }).label).toMatchObject({ patient: "P-31", raw: "31" });
    expect(readSampleLabel(" 0031 ", { kind: "donor" }).label).toMatchObject({ patient: "Donor-31" });
    // No kind chosen: a number alone is not guessed.
    expect(standardName("31")).toBeNull();
    expect(readSampleLabel("31").label).toBeNull();
    expect(readSampleLabel("31").nearMisses[0].message).toMatch(/Patient or Donor/);
    // A longer number could be a record number: never read as a person.
    expect(standardName("12345", "patient")).toBeNull();
    expect(readSampleLabel("12345", { kind: "patient" }).label).toBeNull();
    // The prefix wins over the kind chosen.
    expect(standardName("d24", "patient")).toEqual({ code: "Donor-24", kind: "donor" });
  });
});

describe("a stored person written the old way", () => {
  it("is found by kind and number and keeps its stored spelling; a new one gets the standard name", () => {
    expect(findStoredPerson("patient 31", ["SYN-001", "Patient-31"])).toEqual({ code: "Patient-31" });
    expect(findStoredPerson("P-31", ["P-31"])).toEqual({ code: "P-31" });
    expect(findStoredPerson("p31", ["P-031"])).toEqual({ code: "P-031" });
    expect(findStoredPerson("donor 24", ["D-24"])).toEqual({ code: "D-24" });
    expect(findStoredPerson("d-24", ["donor-024"])).toEqual({ code: "donor-024" });
    expect(findStoredPerson("31", ["Patient-31"], "patient")).toEqual({ code: "Patient-31" });
    // A patient 31 is not the donor 31.
    expect(findStoredPerson("p31", ["Donor-31", "D-31"])).toEqual({ code: "P-31" });
    expect(findStoredPerson("patient 32", ["Patient-31"])).toEqual({ code: "P-32" });
    // Other prefixes: the stored spelling, ignoring case and the separator (0061: admin.person_key, as the database finds it).
    expect(findStoredPerson("YALE-012", ["Yale-012"])).toEqual({ code: "Yale-012" });
    expect(findStoredPerson("YALE 012", ["Yale-012", "YALE012"])).toEqual({ choices: ["Yale-012", "YALE012"] });
    expect(findStoredPerson("12345", ["P-1"], "patient")).toBeNull();
  });

  it("two stored people that are one under the standard: no guess, both are the choices; only the person chosen picks one", () => {
    expect(findStoredPerson("p31", ["Patient-31", "SYN-001", "P-31"])).toEqual({ choices: ["Patient-31", "P-31"] });
    expect(findStoredPerson("Donor-24", ["D-24", "Donor-024"])).toEqual({ choices: ["D-24", "Donor-024"] });
    // A text that equals one stored spelling is not a choice by itself (second review).
    expect(findStoredPerson("Patient-31", ["Patient-31", "P-31"])).toEqual({ choices: ["Patient-31", "P-31"] });
    expect(findStoredPerson("Patient-31", ["Patient-31", "P-31"], null, "Patient-31")).toEqual({ code: "Patient-31" });
    expect(findStoredPerson("P-31", ["Patient-31", "P-31"], null, "P-31")).toEqual({ code: "P-31" });
  });

  it("the demo's receive_tube records the tube on the stored person, and creates only a new one with the standard name", () => {
    const base = seedDemoStudies();
    const state = { ...base, patients: [...base.patients, { id: "old-31", clientId: "example-cedar", code: "Patient-31", status: "pending_clinical" as const, diseaseCategory: null }] };
    let n = 0;
    const next = () => `id-${++n}`;
    const kept = receiveTubeInDemo(state, "example-cedar", { patient: "p31", day: null, orderCode: null }, next, { today: "2099-03-01" });
    expect(kept.result).toMatchObject({ patient: "Patient-31", patientCreated: false });
    expect(kept.state.patients.filter(patient => patient.clientId === "example-cedar" && /31$/.test(patient.code)).map(patient => patient.code)).toEqual(["Patient-31"]);
    const made = receiveTubeInDemo(state, "example-cedar", { patient: "d 7", day: null, orderCode: null }, next, { today: "2099-03-01" });
    expect(made.result).toMatchObject({ patient: "Donor-7", patientCreated: true });
    const both = { ...state, patients: [...state.patients, { id: "new-31", clientId: "example-cedar", code: "P-31", status: "pending_clinical" as const, diseaseCategory: null }] };
    expect(() => receiveTubeInDemo(both, "example-cedar", { patient: "patient 31", day: null, orderCode: null }, next)).toThrow(/Patient-31.*P-31/);
    expect(() => receiveTubeInDemo(both, "example-cedar", { patient: "Patient-31", day: null, orderCode: null }, next)).toThrow(/Patient-31 and P-31/);
    expect(receiveTubeInDemo(both, "example-cedar", { patient: "Patient-31", day: null, orderCode: null, chosen: "Patient-31" }, next).result.patient).toBe("Patient-31");
  });
});

describe("the server applies the standard again", () => {
  it("the action stores the standard name whatever the browser sent, a bare number by the kind sent", async () => {
    expect(await receiveTubeAction({ client: "example-cedar", order: null, patient: "patient 31", day: null })).toMatchObject({ ok: true, tube: { storedCode: "P-31", patientCreated: true } });
    expect(await receiveTubeAction({ client: "example-cedar", order: null, patient: "D-24", day: null })).toMatchObject({ ok: true, tube: { storedCode: "Donor-24" } });
    expect(await receiveTubeAction({ client: "example-cedar", order: null, patient: "PATIENT_031", day: 3 })).toMatchObject({ ok: true, tube: { storedCode: "P-31", patientCreated: false } });
    expect(await receiveTubeAction({ client: "example-cedar", order: null, patient: "9", day: null, kind: "donor" })).toMatchObject({ ok: true, tube: { storedCode: "Donor-9" } });
    expect(await receiveTubeAction({ client: "example-cedar", order: null, patient: "9", day: null })).toMatchObject({ ok: false });
    expect(await receiveTubeAction({ client: "example-cedar", order: null, patient: "SYN 040", day: null })).toMatchObject({ ok: true, tube: { storedCode: "SYN-040" } });
  });

  it("live: the call carries the stored spelling of an existing person, the standard name of a new one, and refuses a collision before the call", async () => {
    live();
    const tables = fakePostgrest({
      patient: [{ id: "p-1", client_id: "c-1", code: "Patient-31", archived_at: null }, { id: "p-2", client_id: "c-1", code: "D-24", archived_at: null },
        { id: "p-3", client_id: "c-2", code: "P-77", archived_at: null }, { id: "p-4", client_id: "c-1", code: "Donor-8", archived_at: null }, { id: "p-5", client_id: "c-1", code: "D-08", archived_at: null }],
      visit: [{ id: "v-1", patient_id: "p-1", requested_for: [], received_on: "2099-03-01", patient: { code: "Patient-31" } }],
    });
    const rpc = vi.fn().mockResolvedValue({ data: { patient_id: "p-1", visit_id: "v-1", patient_created: false, visit_created: true, received_on: "2099-03-01" }, error: null });
    vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ rpc, from: tables.from }) } as never);
    const sent = () => rpc.mock.calls.at(-1)![1].p_code;
    await receiveTube("c-1", { patient: "p31", day: null, orderCode: null });
    expect(sent()).toBe("Patient-31");
    await receiveTube("c-1", { patient: "Donor-24", day: null, orderCode: null });
    expect(sent()).toBe("D-24");
    await receiveTube("c-1", { patient: "d-25", day: null, orderCode: null });
    expect(sent()).toBe("Donor-25");
    // Another client's P-77 is not this client's.
    await receiveTube("c-1", { patient: "patient 77", day: null, orderCode: null });
    expect(sent()).toBe("P-77");
    rpc.mockClear();
    await expect(receiveTube("c-1", { patient: "donor 8", day: null, orderCode: null })).rejects.toThrow(/Donor-8.*D-08/);
    expect(rpc).not.toHaveBeenCalled();
    // A suggested code is create-only: the database refuses it when an old spelling of that person exists (0061), and the
    // refusal names that person.
    rpc.mockResolvedValueOnce({ data: null, error: { code: "23505", hint: "person_taken", message: "This person is already recorded for this client: nothing was recorded" } });
    await expect(receiveTube("c-1", { patient: "P-31", day: null, orderCode: null, createOnly: true })).rejects.toThrow(/Patient-31 was just used/);
    expect(rpc).toHaveBeenLastCalledWith("receive_tube", expect.objectContaining({ p_code: "P-31", p_create_only: true, p_patient_id: null }));
  });
});

describe("the suggested code counts both spellings of the kind", () => {
  it("is the standard name with the highest number of that kind plus one, archived ones taken", () => {
    expect(suggestCode("patient", ["Patient-30", "P-12", "p-7"])).toBe("P-31");
    expect(suggestCode("patient", ["P-12", "Patient-30"], ["P-040"])).toBe("P-41");
    expect(suggestCode("donor", ["D-07", "Donor-24"], ["donor-30"])).toBe("Donor-31");
    expect(suggestCode("donor", ["D-07", "D-08", "SYN-001"])).toBe("Donor-9");
    expect(suggestCode("donor", ["Donor-09", "DONOR-10"])).toBe("Donor-11");
    // Two spellings of one kind are one prefix when the client's most used one is chosen.
    expect(suggestCode("patient", ["SYN-001", "P-5", "Patient-6"])).toBe("P-7");
    // A study's prefix stays as today.
    expect(suggestCode("patient", ["SYN-001", "SYN-002", "P-5"], ["Patient-9"])).toBe("SYN-003");
  });
});

describe("the confirm step", () => {
  it("shows the standard name large and the label text in one quiet line only when it differs", () => {
    render(<ReceiveTube client={CEDAR} orders={[]} patients={patientsOf("SYN-001")} draws={drawsOf("SYN-001")} receive={vi.fn()} today="2099-03-22" />);
    readLabel("patient 31");
    expect(screen.getByText("Patient P-31")).toHaveClass(styles.standardName);
    expect(screen.getByText(/^Label text:/)).toHaveTextContent("Label text: patient 31");
    fireEvent.click(screen.getByRole("button", { name: "Type it" }));
    readLabel("SYN-002");
    expect(screen.getByText("Patient SYN-002")).toBeVisible();
    expect(screen.queryByText(/^Label text:/)).toBeNull();
  });

  it("reads a bare number by the kind chosen and sends the standard name; another kind's prefix is shown, not refused", async () => {
    const receive = vi.fn().mockResolvedValue({ ok: true, message: "Donor-31 · day pending", tube: tube({ patient: "Donor-31", storedCode: "Donor-31" }) });
    render(<ReceiveTube client={CEDAR} orders={[]} patients={patientsOf("Donor-30")} draws={drawsOf("Donor-30")} receive={receive} today="2099-03-22" />);
    expect(screen.getByRole("radio", { name: "Donor" })).toBeChecked();
    readLabel("31");
    expect(screen.getByText("Donor Donor-31")).toBeVisible();
    expect(screen.getByText(/^Label text:/)).toHaveTextContent("Label text: 31");
    fireEvent.click(screen.getByRole("button", { name: "Type it" }));
    fireEvent.click(screen.getByRole("radio", { name: "Patient" }));
    readLabel("d 31");
    expect(screen.getByText("Donor Donor-31")).toBeVisible();
    expect(screen.getByText("Read as a donor")).toBeVisible();
    // A3-18: a donor's tube has no day, so there is no day to choose.
    fireEvent.click(screen.getByRole("button", { name: /^Confirm( |$)/ }));
    await screen.findByRole("heading", { name: "Tube saved" });
    expect(receive).toHaveBeenCalledWith(expect.objectContaining({ patient: "Donor-31" }));
  });

  it("names a person stored the old way by its stored spelling", async () => {
    const receive = vi.fn().mockResolvedValue({ ok: true, message: "Patient-31 · day pending", tube: tube({ patient: "Patient-31", storedCode: "Patient-31", patientCreated: false }) });
    render(<ReceiveTube client={CEDAR} orders={[]} patients={patientsOf("Patient-31")} draws={drawsOf("Patient-31")} receive={receive} today="2099-03-22" />);
    readLabel("p31");
    expect(screen.getByText("Patient Patient-31")).toBeVisible();
    fireEvent.click(screen.getByLabelText(/Day pending/));
    fireEvent.click(screen.getByRole("button", { name: /^Confirm( |$)/ }));
    await screen.findByRole("heading", { name: "Tube saved" });
    expect(receive).toHaveBeenCalledWith(expect.objectContaining({ patient: "Patient-31" }));
  });

  it("asks which person when two stored ones are one under the standard, and sends the one picked", async () => {
    const receive = vi.fn().mockResolvedValue({ ok: true, message: "P-31 · day pending", tube: tube({ patientCreated: false }) });
    render(<ReceiveTube client={CEDAR} orders={[]} patients={patientsOf("Patient-31", "P-31")} draws={drawsOf("P-31")} receive={receive} today="2099-03-22" />);
    readLabel("patient 31");
    const ask = screen.getByRole("radiogroup", { name: "Which person is this tube?" });
    expect(within(ask).getAllByRole("radio").map(radio => radio.closest("label")!.textContent!.trim())).toEqual(["Patient-31", "P-31"]);
    fireEvent.click(screen.getByLabelText(/Day pending/));
    expect(screen.getByRole("button", { name: /^Confirm( |$)/ })).toBeDisabled();
    fireEvent.click(within(ask).getByRole("radio", { name: "P-31" }));
    fireEvent.click(screen.getByRole("button", { name: /^Confirm( |$)/ }));
    await waitFor(() => expect(receive).toHaveBeenCalledWith(expect.objectContaining({ patient: "P-31" })));
  });

  it("suggests the next standard name counting both spellings", () => {
    render(<ReceiveTube client={CEDAR} orders={[]} patients={patientsOf("Patient-30", "Patient-12", "P-5")} draws={drawsOf("P-5")} receive={vi.fn()} archived={["P-40"]} today="2099-03-22" />);
    expect(screen.getByRole("button", { name: "Use suggested: P-41" })).toBeVisible();
  });
});

// The second review of U2 and the standard name (2026-12-04): a late read never uses a kind changed meanwhile, the
// suggestion and the save-time check read codes with one parser, and only the "Which person is this tube?" step picks a
// stored person among several.
describe("second review", () => {
  const deferred = <T,>() => {
    let settle: (value: T) => void = () => {};
    const promise = new Promise<T>(resolve => { settle = resolve; });
    return { promise, settle: (value: T) => settle(value) };
  };
  const rows = (...items: [string, string | null][]) => items.map(([code, archived], i) => ({ id: `p-${i + 1}`, client_id: "example-cedar", code, archived_at: archived }));
  function liveWith(patients: ReturnType<typeof rows>) {
    live();
    const tables = fakePostgrest({ patient: patients, visit: [{ id: "v-1", patient_id: "p-1", requested_for: [], received_on: "2099-03-01", patient: { code: patients[0].code } }] });
    const rpc = vi.fn().mockResolvedValue({ data: { patient_id: "p-1", visit_id: "v-1", patient_created: false, visit_created: true, received_on: "2099-03-01" }, error: null });
    vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ rpc, from: tables.from }) } as never);
    return { rpc, sent: () => rpc.mock.calls.at(-1)![1].p_code };
  }

  it("1. changing Patient or Donor drops a photo read started before: a late bare number is not put under review", async () => {
    const answer = deferred<{ text: string }>();
    const readPhoto = vi.fn(() => answer.promise);
    render(<ReceiveTube client={CEDAR} orders={[]} patients={patientsOf("P-30")} draws={drawsOf("P-30")} receive={vi.fn()} today="2099-03-22" readPhoto={readPhoto as never} />);
    expect(screen.getByRole("radio", { name: "Patient" })).toBeChecked();
    fireEvent.change(screen.getByLabelText("Label photo"), { target: { files: [new File([new Uint8Array([1])], "label.jpg", { type: "image/jpeg" })] } });
    await waitFor(() => expect(readPhoto).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("radio", { name: "Donor" }));
    await act(async () => { answer.settle({ text: "31" }); });
    expect(screen.queryByText(/^(Patient|Donor) (P|Donor)-31$/)).toBeNull();
    expect(screen.queryByRole("button", { name: /^Confirm( |$)/ })).toBeNull();
    expect(screen.getByLabelText("Label text")).toHaveValue("");
    expect(screen.getByRole("button", { name: "Photo (optional)" })).toBeEnabled();
  });

  it("2. the suggestion counts an archived person stored with another spelling of the kind and number", () => {
    expect(suggestCode("patient", ["P-30"], ["Patient_031"])).toBe("P-32");
    expect(suggestCode("donor", ["Donor-3"], ["donor.004"])).toBe("Donor-5");
    render(<ReceiveTube client={CEDAR} orders={[]} patients={patientsOf("P-30")} draws={drawsOf("P-30")} archived={["Patient_031"]} receive={vi.fn()} today="2099-03-22" />);
    expect(screen.getByRole("button", { name: "Use suggested: P-32" })).toBeVisible();
  });

  it("2. a refused suggestion never offers the same code again (the person was stored meanwhile with another spelling)", async () => {
    // 0061: the database refuses the create-only reception inside the write; the next code comes from a fresh read.
    const taken = { data: null, error: { code: "23505", hint: "person_taken", message: "This person is already recorded for this client: nothing was recorded" } };
    const { rpc } = liveWith(rows(["P-30", null], ["Patient_031", null]));
    rpc.mockResolvedValue(taken);
    await expect(receiveTube("example-cedar", { patient: "P-31", day: null, orderCode: null, createOnly: true })).rejects.toThrow("Patient_031 was just used for this client: nothing was recorded. The next free code is P-32.");
    liveWith(rows(["P-30", null], ["Patient_031", "2099-01-01"])).rpc.mockResolvedValue(taken);
    expect(await receiveTubeAction({ client: "example-cedar", order: null, patient: "P-31", day: null, createOnly: true }))
      .toMatchObject({ ok: false, suggested: "P-32" });
    expect(rpc).toHaveBeenCalledWith("receive_tube", expect.objectContaining({ p_create_only: true }));
  });

  it("3. a stored spelling sent without the person chosen is not a choice: two stored people are refused and named", async () => {
    // Only Patient-31 existed when the label was read; P-31 exists when the tube is saved.
    const { rpc, sent } = liveWith(rows(["Patient-31", null], ["P-31", null]));
    await expect(receiveTube("example-cedar", { patient: "Patient-31", day: null, orderCode: null })).rejects.toThrow(/Patient-31 and P-31 are both P-31/);
    expect(await receiveTubeAction({ client: "example-cedar", order: null, patient: "Patient-31", day: null })).toMatchObject({ ok: false, error: expect.stringMatching(/Patient-31 and P-31/) });
    expect(rpc).not.toHaveBeenCalled();
    // The person chosen in "Which person is this tube?" is that person.
    await receiveTube("example-cedar", { patient: "Patient-31", day: null, orderCode: null, chosen: "Patient-31" });
    expect(sent()).toBe("Patient-31");
    await receiveTubeAction({ client: "example-cedar", order: null, patient: "P-31", day: null, chosen: "P-31" });
    expect(sent()).toBe("P-31");
    // The only stored person that matches is simply that person.
    const one = liveWith(rows(["Patient-31", null]));
    await receiveTube("example-cedar", { patient: "Patient-31", day: null, orderCode: null });
    expect(one.sent()).toBe("Patient-31");
  });

  it("3. the page sends the person chosen only from the Which person step", async () => {
    const receive = vi.fn().mockResolvedValue({ ok: true, message: "Patient-31 · day pending", tube: tube({ patient: "Patient-31", storedCode: "Patient-31", patientCreated: false }) });
    const { unmount } = render(<ReceiveTube client={CEDAR} orders={[]} patients={patientsOf("Patient-31")} draws={drawsOf("Patient-31")} receive={receive} today="2099-03-22" />);
    readLabel("p31");
    fireEvent.click(screen.getByLabelText(/Day pending/));
    fireEvent.click(screen.getByRole("button", { name: /^Confirm( |$)/ }));
    await screen.findByRole("heading", { name: "Tube saved" });
    expect(receive.mock.lastCall![0]).toMatchObject({ patient: "Patient-31" });
    expect(receive.mock.lastCall![0]).not.toHaveProperty("chosen");
    unmount();
    render(<ReceiveTube client={CEDAR} orders={[]} patients={patientsOf("Patient-31", "P-31")} draws={drawsOf("P-31")} receive={receive} today="2099-03-22" />);
    readLabel("patient 31");
    fireEvent.click(within(screen.getByRole("radiogroup", { name: "Which person is this tube?" })).getByRole("radio", { name: "Patient-31" }));
    fireEvent.click(screen.getByLabelText(/Day pending/));
    fireEvent.click(screen.getByRole("button", { name: /^Confirm( |$)/ }));
    await waitFor(() => expect(receive.mock.lastCall![0]).toMatchObject({ patient: "Patient-31", chosen: "Patient-31" }));
  });

  it("3. the whole label is looked up among the stored codes before a day is split off: a stored P31D5 is that person", async () => {
    expect(findStoredPerson("P31D5", ["P31D5", "P-31"])).toEqual({ code: "P31D5" });
    const receive = vi.fn().mockResolvedValue({ ok: true, message: "P31D5 · day pending", tube: tube({ patient: "P31D5", storedCode: "P31D5", patientCreated: false }) });
    render(<ReceiveTube client={CEDAR} orders={[]} patients={patientsOf("P31D5", "P-31")} draws={drawsOf("P31D5")} receive={receive} today="2099-03-22" />);
    readLabel("p31d5");
    expect(screen.getByText("Patient P31D5")).toBeVisible();
    expect(screen.getByLabelText("Day of the visit")).toHaveValue(null);
    fireEvent.click(screen.getByLabelText(/Day pending/));
    fireEvent.click(screen.getByRole("button", { name: /^Confirm( |$)/ }));
    await screen.findByRole("heading", { name: "Tube saved" });
    expect(receive.mock.lastCall![0]).toMatchObject({ patient: "P31D5", day: null });
    // The server finds it as itself too.
    const { sent } = liveWith(rows(["P31D5", null], ["P-31", null]));
    expect(await receiveTubeAction({ client: "example-cedar", order: null, patient: "P31D5", day: null })).toMatchObject({ ok: true });
    expect(sent()).toBe("P31D5");
    // Without such a stored code, the same label is still P-31 on day 5.
    expect(readSampleLabel("P31D5").label).toMatchObject({ patient: "P-31", day: 5 });
  });
});
