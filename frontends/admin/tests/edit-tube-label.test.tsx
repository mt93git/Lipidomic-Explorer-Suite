// 0095: "Edit label" on a tube of the patient page: the day, the reception date, the conditions and the patient's name
// (the whole patient, lab Owner or Admin), saved together with a reason, then the new label is offered for printing.
// Synthetic data only.
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EditTubeLabel } from "@/components/edit-tube-label";
import { PatientTimeline } from "@/components/patient-timeline";
import { auditSummary } from "@/lib/audit";
import { seedDemoStudies, type Patient, type Visit } from "@/lib/study";
import { demoPatientOverview, demoStudyPool } from "@/lib/study-view";
import { editDemoLabel, NAME_INVALID, NAME_RECORD_NUMBER, NOTHING_CHANGED, readLabelEdit } from "@/lib/tube-label-edit";

const session = vi.hoisted(() => ({ role: "Admin" }));
vi.mock("next/headers", () => ({ headers: vi.fn(async () => new Headers()) }));
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new Error(`redirect:${url}`); } }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/session", () => ({ getAppSession: vi.fn(async () => ({ view: "staff", role: session.role, userId: "u-1", clients: [{ id: "example-cedar", name: "Example Cedar" }] })) }));
vi.mock("@/lib/data/studies", () => ({ setVisitDay: vi.fn(), mergeVisits: vi.fn(), editTubeLabel: vi.fn(async () => "SYN-091") }));

const REASON = "Synthetic correction after checking";
beforeEach(() => { session.role = "Admin"; });

describe("reading an edit", () => {
  it("takes only what changed, the name in its standard spelling", () => {
    expect(readLabelEdit({ code: " p91 ", conditions: "Vehicle, LTB4 + RvD4" })).toEqual({ ok: true, edit: { code: "P-91", conditions: ["Vehicle", "LTB4+RvD4"] } });
    expect(readLabelEdit({ day: " 7 ", receivedOn: "2099-03-02" })).toEqual({ ok: true, edit: { day: 7, receivedOn: "2099-03-02" } });
  });
  it("refuses nothing, a name that is no ID or looks like a record number, and an emptied field", () => {
    expect(readLabelEdit({})).toEqual({ ok: false, error: NOTHING_CHANGED });
    expect(readLabelEdit({ code: "someone" })).toEqual({ ok: false, error: NAME_INVALID });
    expect(readLabelEdit({ code: "P-12345678" })).toEqual({ ok: false, error: NAME_RECORD_NUMBER });
    expect(readLabelEdit({ day: "" }).ok).toBe(false);
    expect(readLabelEdit({ receivedOn: "" }).ok).toBe(false);
    expect(readLabelEdit({ conditions: "" })).toEqual({ ok: false, error: "Type at least one condition." });
  });
});

describe("the demo's edit (as admin.edit_tube_label)", () => {
  const patients = [{ id: "p-1", clientId: "c", code: "P-19" }, { id: "p-2", clientId: "c", code: "P-91" }, { id: "p-3", clientId: "c", code: "Donor-3" }] as Patient[];
  const visits = [{ id: "a", patientId: "p-1", day: 5, label: null }, { id: "b", patientId: "p-1", day: 7, label: null }, { id: "d", patientId: "p-3", day: null, label: null }] as Visit[];
  it("renames the patient and edits only that tube", () => {
    const next = editDemoLabel(patients, visits, "a", { code: "P-20", day: 6, conditions: ["Vehicle"] });
    expect(next.patients[0].code).toBe("P-20");
    expect(next.visits[0]).toMatchObject({ day: 6, conditions: ["Vehicle"] });
    expect(next.visits[1]).toEqual(visits[1]);
  });
  it("a donor becomes a patient, with a day in the same edit", () => {
    const next = editDemoLabel(patients, visits, "d", { code: "P-37", day: 0 });
    expect(next.patients[2].code).toBe("P-37");
    expect(next.visits[2].day).toBe(0);
  });
  it("refuses a taken name or day, a donor's day and a patient turned into a donor", () => {
    expect(() => editDemoLabel(patients, visits, "a", { code: "P-91" })).toThrow("Another patient of this client is already called P-91");
    expect(() => editDemoLabel(patients, visits, "a", { day: 7 })).toThrow("This patient already has a tube of day 7");
    expect(() => editDemoLabel(patients, visits, "d", { day: 1 })).toThrow("A donor's tube has no day");
    expect(() => editDemoLabel(patients, visits, "a", { code: "Donor-9" })).toThrow(/cannot become a donor/);
  });
});

describe("the action", () => {
  const form = (extra: Record<string, string>) => {
    const data = new FormData();
    for (const [name, value] of Object.entries({ client: "example-cedar", patient: "SYN-002", visit: "visit-7", ...extra })) data.set(name, value);
    return data;
  };
  it("saves, then opens the patient under its new name at the tube, offering the new label", async () => {
    const { editTubeLabelAction } = await import("@/app/(workspace)/patients/[pseudonym]/visit-fix-actions");
    const { editTubeLabel } = await import("@/lib/data/studies");
    await expect(editTubeLabelAction({}, form({ code: "SYN-091", day: "8", reason: REASON })))
      .rejects.toThrow(/redirect:.*\/patients\/SYN-091\?client=example-cedar&edited=visit-7#visit-visit-7$/);
    expect(editTubeLabel).toHaveBeenCalledWith("example-cedar", "SYN-002", "visit-7", { code: "SYN-091", day: 8 }, REASON);
  });
  it("refuses a short reason, no change, and a rename by an operator, before the store", async () => {
    const { editTubeLabelAction } = await import("@/app/(workspace)/patients/[pseudonym]/visit-fix-actions");
    const { editTubeLabel } = await import("@/lib/data/studies");
    vi.mocked(editTubeLabel).mockClear();
    expect(await editTubeLabelAction({}, form({ day: "8", reason: "short" }))).toEqual({ error: "Write a reason of at least 10 characters" });
    expect(await editTubeLabelAction({}, form({ reason: REASON }))).toEqual({ error: NOTHING_CHANGED });
    session.role = "Operator";
    expect(await editTubeLabelAction({}, form({ code: "SYN-091", reason: REASON }))).toEqual({ error: "Only a lab Owner or Admin can rename a patient." });
    expect(editTubeLabel).not.toHaveBeenCalled();
  });
});

it("a donor's form offers the day once the new name is a patient's", () => {
  render(<EditTubeLabel client="c" patient="Donor-26" visit="v" heading="No day (donor)" day={null} receivedOn="2099-03-01" conditions={[]} tubes={1} donor canRename />);
  fireEvent.click(screen.getByText("Edit label"));
  return screen.findByLabelText("Patient name").then(name => {
    expect(screen.queryByLabelText("Day of the draw")).toBeNull();
    fireEvent.change(name, { target: { value: "P-37" } });
    fireEvent.change(screen.getByLabelText("Day of the draw"), { target: { value: "0" } });
    expect(screen.getByText("P-37-D0")).toBeInTheDocument();
  });
});

describe("the patient page", () => {
  const overview = () => {
    const state = seedDemoStudies();
    const patient = state.patients.find(item => item.code === "SYN-002")!;
    state.visits = state.visits.map(item => item.patientId === patient.id && item.day === 7 ? { ...item, receivedOn: "2099-03-20", conditions: ["Vehicle"] } : item);
    return demoPatientOverview(state, { id: "example-cedar", name: "Example Cedar" }, "SYN-002", demoStudyPool())!;
  };
  const tube = () => screen.getByRole("heading", { name: "D7" }).closest("li")!;

  it("shows the conditions and edits them, sending only what changed and previewing the label", async () => {
    render(<PatientTimeline overview={overview()} canCorrect />);
    expect(within(within(tube()).getByLabelText("Requests of D7")).getByText("Conditions").nextSibling).toHaveTextContent("Vehicle");
    fireEvent.click(within(tube()).getByText("Edit label"));
    const form = await within(tube()).findByRole("form", { name: "Edit the label of D7" }) as HTMLFormElement;
    expect(within(form).getByText("SYN-002-D7-Vehicle")).toBeInTheDocument();
    expect(within(form).getByRole("button", { name: "Save the label" })).toBeDisabled();
    fireEvent.change(within(form).getByLabelText("Conditions"), { target: { value: "Vehicle TL0259" } });
    expect(within(form).getByText("SYN-002-D7-Vehicle-TL0259")).toBeInTheDocument();
    expect(within(form).getByRole("button", { name: "Save the label" })).toBeEnabled();
    const sent = new FormData(form);
    expect(sent.get("conditions")).toBe("Vehicle TL0259");
    expect([sent.has("code"), sent.has("day"), sent.has("receivedOn")]).toEqual([false, false, false]);
  });

  it("says a new name renames every tube of the patient; an operator cannot change it", async () => {
    const view = render(<PatientTimeline overview={overview()} canCorrect />);
    fireEvent.click(within(tube()).getByText("Edit label"));
    const name = await within(tube()).findByLabelText("Patient name");
    fireEvent.change(name, { target: { value: "SYN-091" } });
    expect(within(tube()).getByRole("status")).toHaveTextContent(/SYN-002 becomes SYN-091 on all 3 of its tubes/);
    view.unmount();
    render(<PatientTimeline overview={overview()} />);
    fireEvent.click(within(tube()).getByText("Edit label"));
    expect(await within(tube()).findByLabelText("Patient name")).toBeDisabled();
  });

  it("offers the new label for printing once saved", () => {
    const shown = overview();
    const visit = shown.visits.find(item => item.day === 7)!;
    render(<PatientTimeline overview={shown} edited={visit.id} />);
    expect(within(tube()).getByRole("link", { name: "Print the new label" })).toHaveAttribute("href", `/receive/label?visit=${visit.id}`);
  });
});

it("the audit log names the edit", () => {
  expect(auditSummary({ id: 1, createdAt: "2099-03-01T00:00:00Z", actor: null, entity: "tube_label", entityId: "v", action: "UPDATE",
    before: { code: "P-19", day: 5 }, after: { code: "P-91", day: 6 } } as never, { orders: {}, people: {}, datasets: {} } as never)).toBe("Tube label edited (name, day)");
});
