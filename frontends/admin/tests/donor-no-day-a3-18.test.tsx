// A3-18 (auditoría UX del 2026-12-04, decisión del coordinador): un donante no tiene curso clínico, así que su tubo no
// tiene día: ni día 0 ni "Day pending". En Receive a tube el paso del día es una línea "No day (donor)" y Confirm dice
// "Confirm <code> · no day"; se guarda con day null, y ningún sitio que cuenta o lista "day pending" cuenta los tubos
// de donantes (la portada, la lista de pacientes, la página del paciente, el libro clínico). El donante se reconoce por
// el código (patientKind), también uno guardado a la antigua (D-7). Solo datos sintéticos.
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { LabelCapture } from "@/components/label-capture";
import { PatientRoster, type RosterRow } from "@/components/patient-roster";
import { PatientTimeline } from "@/components/patient-timeline";
import { StudyMatrix } from "@/components/study-matrix";
import { printLabelName } from "@/app/(workspace)/receive/label/label-layout";
import { ReceiveTube } from "@/components/receive-tube";
import { snapshotOf } from "@/lib/data/clinical-import";
import { staffHome } from "@/lib/staff-home";
import { seedDemoStudies } from "@/lib/study";
import { tubeMessage, tubeSummary, type TubeResult } from "@/lib/study-intake";
import { coverage, demoOverview, demoPatientOverview, demoStudyPool } from "@/lib/study-view";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }), usePathname: () => "/receive", useSearchParams: () => new URLSearchParams() }));
vi.mock("@/app/(workspace)/patients/[pseudonym]/actions", () => ({ setAtlasAction: vi.fn(), setVisitRequestAction: vi.fn(), setVisitReceivedOnAction: vi.fn(),
  requestLipidomicsAction: vi.fn(), saveAtlasExclusionAction: vi.fn(), saveTubeCommentAction: vi.fn() }));

const CEDAR = { id: "example-cedar", name: "Example Cedar" };
const kinds = (initial: "patient" | "donor" | null = "donor") => ({ initial, suggest: () => null });
function readLabel(text: string) {
  fireEvent.change(screen.getByLabelText("Label text"), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Use this ID" }));
  // Step 4 (0065): Confirm waits for the tube's conditions; every tube read here has them.
  const conditions = screen.queryByLabelText("Conditions");
  if (conditions) fireEvent.change(conditions, { target: { value: "Vehicle" } });
}

describe("A3-18: Receive a tube, a donor's tube has no day", () => {
  it("with Donor chosen, the day step is one line and Confirm records day null", () => {
    const onConfirm = vi.fn();
    render(<LabelCapture onConfirm={onConfirm} kinds={kinds("donor")} />);
    expect(screen.getByText("No day (donor)")).toBeInTheDocument();
    readLabel("3");
    expect(screen.getByText("No day (donor)")).toBeVisible();
    expect(screen.queryByRole("radiogroup", { name: "Day of the draw" })).toBeNull();
    expect(screen.queryByLabelText(/Day pending/)).toBeNull();
    expect(screen.queryByLabelText("Day of the visit")).toBeNull();
    const confirm = screen.getByRole("button", { name: "Confirm Donor-3 · no day" });
    expect(confirm).toBeEnabled();
    expect(confirm).toHaveFocus();
    fireEvent.click(confirm);
    expect(onConfirm).toHaveBeenCalledWith(expect.objectContaining({ patient: "Donor-3", day: null, kind: "donor" }));
  });

  it("a day on a donor's label is not kept; a donor stored the old way (D-7) is a donor too", () => {
    const onConfirm = vi.fn();
    render(<LabelCapture onConfirm={onConfirm} kinds={kinds("patient")} spell={code => code === "Donor-7" ? "D-7" : code} />);
    readLabel("D-7");
    expect(screen.getByText("No day (donor)")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Confirm D-7 · no day" }));
    expect(onConfirm).toHaveBeenCalledWith(expect.objectContaining({ patient: "D-7", day: null }));
  });

  it("a patient keeps the day step and Day pending", () => {
    render(<LabelCapture onConfirm={vi.fn()} kinds={kinds("patient")} />);
    readLabel("SYN-005");
    expect(screen.getByRole("radiogroup", { name: "Day of the draw" })).toBeVisible();
    expect(screen.getByLabelText(/Day pending/)).toBeVisible();
    expect(screen.queryByText("No day (donor)")).toBeNull();
  });

  it("Ready to save and the finished receipt say No day (donor); the side panel does not call it pending", async () => {
    const tube: TubeResult = { patient: "Donor-3", day: null, patientCreated: true, visitCreated: true, visitId: "v-1", receivedOn: "2099-03-22",
      token: null, issue: null, requestedFor: [], readBack: true, storedCode: "Donor-3" };
    const receive = vi.fn().mockResolvedValue({ ok: true, message: tubeMessage(tube), tube });
    render(<ReceiveTube client={CEDAR} orders={[]} patients={[]} draws={[{ code: "Donor-2", day: null, receivedOn: "2099-03-01" }]} receive={receive} today="2099-03-22" />);
    readLabel("Donor-3");
    const ready = screen.getByRole("region", { name: "Ready to save" });
    expect(within(ready).getByText("Day").nextSibling).toHaveTextContent("No day (donor)");
    fireEvent.click(within(ready).getByRole("button", { name: "Confirm Donor-3 · no day" }));
    const done = (await screen.findByRole("heading", { name: "Tube saved" })).closest("section")!;
    expect(within(done).getByText("Day").nextSibling).toHaveTextContent("No day (donor)");
    expect(receive).toHaveBeenCalledWith(expect.objectContaining({ patient: "Donor-3", day: null }));
    expect(tubeMessage(tube)).toBe("Donor-3 · no day");
    expect(tubeSummary({ code: "Donor-3", days: [], pending: 1 })).toBe("1 tube · 1 with no day");
    expect(tubeSummary({ code: "SYN-001", days: [], pending: 1 })).toBe("1 tube · 1 day pending");
  });
});

describe("A3-18: donor tubes are never counted as day pending", () => {
  it("Home's tubes with day pending leave donor tubes out (any spelling of the donor prefix)", () => {
    const home = staffHome({ now: new Date("2099-03-10T12:00:00-05:00"), clients: [], orders: [], checkins: [], signatures: [], tubes: [{ client: CEDAR, draws: [
      { visitId: "v-1", code: "Donor-4", day: null, receivedOn: "2099-03-09" }, { visitId: "v-2", code: "D-5", day: null, receivedOn: "2099-03-09" },
      { visitId: "v-3", code: "P-002", day: null, receivedOn: "2099-03-09" },
    ] }] });
    expect(home.waiting.find(line => line.key === "day-pending")).toMatchObject({ count: 1, label: "1 tube with day pending", detail: "P-002 · Example Cedar" });
    const donorsOnly = staffHome({ now: new Date("2099-03-10T12:00:00-05:00"), clients: [], orders: [], checkins: [], signatures: [], tubes: [{ client: CEDAR, draws: [
      { visitId: "v-1", code: "Donor-4", day: null, receivedOn: "2099-03-09" }] }] });
    expect(donorsOnly.waiting.find(line => line.key === "day-pending")).toBeUndefined();
  });

  it("the clinical workbook neither counts nor dates a donor's tube", () => {
    const person = (id: string, code: string) => ({ id, code, status: "pending_clinical", disease_category: null, diagnosis: null, age: null, sex: null, hospitalized: null,
      care_level: null, died_in_hospital: null, days_to_discharge: null });
    const visit = (id: string, patient: string) => ({ id, patient_id: patient, day: null, collection_time: null, order_id: null, receivedOn: "2099-03-02" });
    const snapshot = snapshotOf([person("p-1", "SYN-002"), person("p-2", "Donor-6")], [visit("v-1", "p-1"), visit("v-2", "p-2")]);
    expect(snapshot.pending.map(item => item.patient)).toEqual(["SYN-002"]);
  });

  it("the Patients list shows a donor's tube as with no day, not pending", () => {
    const row = (code: string, kind: string): RosterRow => ({ code, href: `/patients/${code}`, kind, client: CEDAR, days: [], pending: 1, lastReceived: "2099-03-02", status: "Pending clinical", complete: false });
    render(<PatientRoster rows={[row("Donor-6", "Donor"), row("SYN-009", "Patient")]} clients={[CEDAR]} />);
    const donor = screen.getByRole("link", { name: "Donor-6" }).closest("tr")!;
    expect(donor).toHaveTextContent("1 with no day");
    expect(donor).not.toHaveTextContent("pending");
    expect(screen.getByRole("link", { name: "SYN-009" }).closest("tr")).toHaveTextContent("1 pending");
  });

  it("the patient page shows No day (donor) for a donor's tube, never Day pending", () => {
    const base = demoPatientOverview(seedDemoStudies(), CEDAR, "SYN-001", demoStudyPool())!;
    const first = base.visits.find(visit => visit.patientId === base.patient.id)!;
    const donor = { ...base, patient: { ...base.patient, code: "Donor-6" }, visits: [{ ...first, day: null, label: null }], samples: [] };
    render(<PatientTimeline overview={donor} />);
    const tubes = screen.getByRole("list", { name: "Tubes" });
    expect(within(tubes).getByRole("heading", { level: 3 })).toHaveTextContent("No day (donor)");
    expect(tubes).not.toHaveTextContent(/pending/i);
    expect(within(tubes).getByText("No day code: a donor's movies go to the Atlas as a healthy donor.")).toBeVisible();
    // Print label of a donor's tube: no day, never "day pending".
    expect(within(tubes).getByRole("link", { name: /^Print label of Donor-6/ })).toBeInTheDocument();
  });

  it("the study matrix lists a donor's visits as with no day, not with day pending", () => {
    const base = demoOverview(seedDemoStudies(), "STD001", demoStudyPool())!;
    const [syn1, syn2] = base.patients;
    const donor = { ...syn2, code: "Donor-6" };
    const first = (patientId: string) => base.visits.find(visit => visit.patientId === patientId)!;
    const overview = { ...base, patients: base.patients.map(patient => patient.id === syn2.id ? donor : patient),
      visits: [{ ...first(syn1.id), id: "pending-1", day: null, label: null }, { ...first(syn2.id), id: "donor-1", day: null, label: null },
        { ...first(syn2.id), id: "donor-2", day: null, label: null }, ...base.visits] };
    const { pending, noDay } = coverage(overview);
    expect(pending.map(item => [item.patient.code, item.visits])).toEqual([[syn1.code, 1]]);
    expect(noDay.map(item => [item.patient.code, item.visits])).toEqual([["Donor-6", 2]]);
    render(<StudyMatrix overview={overview} />);
    expect(screen.getByText("1 visit with day pending", { selector: "strong" })).toBeInTheDocument();
    expect(screen.getByRole("list", { name: "Visits with day pending" })).not.toHaveTextContent("Donor-6");
    expect(screen.getByText("2 donor visits with no day", { selector: "summary" })).toBeInTheDocument();
    expect(screen.getByRole("list", { name: "Donor visits with no day" })).toHaveTextContent("Donor-6 · 2 visits, no day (donor)");
  });

  it("the Print label name of a donor's tube says no day, never day pending", () => {
    expect(printLabelName("Donor-6", null, null)).toBe("Print label of Donor-6, no day");
    expect(printLabelName("D-7", null, "2099-03-01")).toBe("Print label of D-7, received 2099-03-01");
    expect(printLabelName("SYN-001", null, null)).toBe("Print label of SYN-001, day pending");
  });
});
