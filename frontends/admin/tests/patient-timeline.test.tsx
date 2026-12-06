import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PatientTimeline } from "@/components/patient-timeline";
import styles from "@/components/study.module.css";
import { seedDemoStudies } from "@/lib/study";
import { demoPatientOverview, demoStudyPool } from "@/lib/study-view";

vi.mock("@/app/(workspace)/patients/[pseudonym]/actions", () => ({ setAtlasAction: vi.fn(), setVisitRequestAction: vi.fn(), setVisitReceivedOnAction: vi.fn(),
  requestLipidomicsAction: vi.fn(), saveAtlasExclusionAction: vi.fn() }));

// The patient page (0047): a patient of Example Cedar whose tubes feed two studies, STD001 (plasma and neutrophils,
// ORD044 and ORD057) and STD002 (monocytes, ORD047). SYN-002's day 7 plasma (ORD044-S007) goes to the Atlas.
const CEDAR = { id: "example-cedar", name: "Example Cedar" };
const overview = (pseudonym: string) => demoPatientOverview(seedDemoStudies(), CEDAR, pseudonym, demoStudyPool())!;

describe("patient page", () => {
  it("shows status, clinical fields and the tubes by day, each with its samples grouped by study and order", () => {
    const syn2 = overview("syn-002");
    expect(syn2.patient.code).toBe("SYN-002");
    expect(syn2.studies.map(study => study.code)).toEqual(["STD001", "STD002"]);
    render(<PatientTimeline overview={syn2} />);
    expect(screen.getByText("Status").nextSibling).toHaveTextContent("Pending clinical");
    expect(screen.getByText("Disease category").nextSibling).toHaveTextContent("Not in yet");
    const tubes = within(screen.getByRole("list", { name: "Tubes" })).getAllByRole("heading", { level: 3 }).map(item => item.textContent);
    expect(tubes).toEqual(["D0 · BL", "D7", "D14"]);
    const day7 = screen.getByRole("heading", { name: "D7" }).closest("li")!;
    expect(day7).toHaveTextContent("Atlas code SYN-002-D7");
    expect(within(day7).getAllByRole("heading", { level: 4 }).map(item => item.textContent)).toEqual([
      "STD001 · Synthetic follow-up study · Order ORD044", "STD002 · Synthetic monocyte study · Order ORD047"]);
    const std1 = screen.getByRole("list", { name: "Samples of D7 in STD001 ORD044" });
    expect(within(std1).getByRole("link", { name: "ORD044-S007" }).closest("li")).toHaveTextContent("plasma");
    expect(within(within(std1).getByRole("link", { name: "ORD044-S007" }).closest("li")!).getByRole("button", { name: "Goes to the Atlas · SYN-002-D7" })).toHaveAttribute("aria-pressed", "true");
    const std2 = screen.getByRole("list", { name: "Samples of D7 in STD002 ORD047" });
    expect(within(std2).getAllByRole("listitem").map(item => item.querySelector("span")!.textContent)).toEqual(["monocytes"]);
    expect(within(std2).getByRole("button", { name: "Send to Atlas" })).toHaveAttribute("aria-pressed", "false");
    expect(within(screen.getByRole("heading", { name: "D14" }).closest("li")!).getAllByRole("heading", { level: 4 })).toHaveLength(1); // only STD001's day 14
  });

  it("a draw without a valid Atlas code says why and cannot be marked", () => {
    const base = overview("SYN-001");
    const renamed = { ...base, patient: { ...base.patient, code: "P1_A", status: "complete" as const, diseaseCategory: "Synthetic category A" } };
    render(<PatientTimeline overview={renamed} />);
    expect(screen.getByText("Status").nextSibling).toHaveTextContent("Complete");
    expect(screen.getByText("Disease category").nextSibling).toHaveTextContent("Synthetic category A");
    const day7 = screen.getByRole("heading", { name: "D7" }).closest("li")!;
    expect(day7).toHaveTextContent("No Atlas code: The pseudonym P1_A is not letters then digits");
    for (const button of within(day7).getAllByRole("button", { name: "Send to Atlas" })) expect(button).toBeDisabled();
    // ORD044-S001 was marked before: it can still be unmarked.
    expect(within(screen.getByRole("heading", { name: "D0 · BL" }).closest("li")!).getAllByRole("button", { pressed: true })[0]).toBeEnabled();
  });

  it("shows each visit's requests, its Atlas token with the Atlas's status, and the file name to copy (0051)", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    const syn2 = overview("SYN-002");
    const day7 = syn2.visits.find(visit => visit.day === 7)!;
    render(<PatientTimeline overview={syn2} atlas={{ statuses: { [day7.id]: "2 movies · 8 positions" }, notice: "The Atlas has not read the registry since Mar 1, 2099, 04:00 EST" }}
      requesters={[{ userId: "example-staff", name: "Demo Operator", kind: "lab_staff" }]} />);
    expect(screen.getByRole("status")).toHaveTextContent("The Atlas has not read the registry since Mar 1, 2099, 04:00 EST");
    const draw = screen.getByRole("heading", { name: "D7" }).closest("li")!;
    expect(within(draw).getByText("Received 8 Mar 2099")).toBeVisible();
    expect(within(draw).getByLabelText("Requests of D7")).toHaveTextContent(/Requested forBehaviour Atlas/);
    // Step 3 of the prototype plan: the token is in the tube's line; the file name opens under "File name".
    expect(within(draw).getByLabelText("Requests of D7")).toHaveTextContent("TokenT-B2C4D");
    fireEvent.click(within(draw).getByText("File name"));
    const file = within(draw).getByRole("group", { name: "File name for T-B2C4D" });
    expect(file).toHaveTextContent("Atlas token T-B2C4D · 2 movies · 8 positions");
    expect(within(file).getByRole("note")).toHaveTextContent("Type at least one condition.");
    expect(within(file).queryByRole("button", { name: "Copy file name" })).toBeNull();
    fireEvent.change(within(file).getByLabelText("Conditions"), { target: { value: "Vehicle TL0259" } });
    expect(within(file).getByLabelText("File name")).toHaveTextContent("20990308_SYN-002_Behaviour_Vehicle_TL0259_T-B2C4D.nd2");
    expect(file).toHaveTextContent("Positions: Vehicle_<n>, TL0259_<n>");
    fireEvent.change(within(file).getByLabelText("Assay"), { target: { value: "Phago" } });
    fireEvent.click(within(file).getByRole("button", { name: "Copy file name" }));
    expect(writeText).toHaveBeenCalledWith("20990308_SYN-002_Phago_Vehicle_TL0259_T-B2C4D.nd2");
    expect(await within(file).findByText("Copied")).toBeVisible();
    // The request can be removed and the reception date corrected; a visit without a token can be requested.
    expect(within(draw).getByRole("button", { name: "Remove the Atlas request" })).toBeEnabled();
    expect(within(within(draw).getByRole("form", { name: "Reception date of D7" })).getByLabelText("Reception date")).toHaveValue("2099-03-08");
    const day14 = screen.getByRole("heading", { name: "D14" }).closest("li")!;
    expect(within(day14).queryByRole("group", { name: /File name/ })).toBeNull();
    expect(within(day14).getByLabelText("Requests of D14")).toHaveTextContent("Requested forNothing requested");
    expect(within(day14).getByRole("button", { name: "Request for the Atlas" })).toBeEnabled();
    // The marked sample no longer carries a movie count: the status is the draw's.
    expect(within(screen.getByRole("form", { name: "Atlas mark of ORD044-S007" })).queryByText(/movie/)).toBeNull();
  });

  it("a pending day shows as Day pending, never D0, and its file name carries no day", () => {
    const base = overview("SYN-001");
    const pending = { id: "pending-visit", patientId: base.patient.id, day: null, label: null, receivedOn: "2099-04-02", requestedFor: ["behaviour_atlas"],
      requestedBy: "example-gone", tubeToken: "T-9XQ4M", tubeIssue: "00000000-0000-4000-8000-000000000099" };
    render(<PatientTimeline overview={{ ...base, visits: [...base.visits, pending] }} atlas={{ statuses: { "pending-visit": "Not seen by the Atlas yet" }, notice: null }} />);
    const headings = within(screen.getByRole("list", { name: "Tubes" })).getAllByRole("heading", { level: 3 }).map(item => item.textContent);
    expect(headings).toEqual(["D0 · BL", "D7", "D14", "Day pending"]);
    const draw = screen.getByRole("heading", { name: "Day pending" }).closest("li")!;
    expect(draw).not.toHaveTextContent(/SYN-001-D0|D0/);
    expect(draw).toHaveTextContent("No Atlas code yet: the day is pending.");
    expect(within(draw).getByLabelText("Requests of Day pending")).toHaveTextContent("Asked bySomeone no longer listed");
    const file = within(draw).getByRole("group", { name: "File name for T-9XQ4M" });
    expect(file).toHaveTextContent("Not seen by the Atlas yet");
    fireEvent.change(within(file).getByLabelText("Conditions"), { target: { value: "Vehicle" } });
    expect(within(file).getByLabelText("File name")).toHaveTextContent(/^20990402_SYN-001_Behaviour_Vehicle_T-9XQ4M\.nd2$/);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("for a one-letter prefix other than P, or P with a leading zero, shows only the token and why", () => {
    for (const code of ["Q-12", "P-091"]) {
      const base = overview("SYN-002");
      const view = render(<PatientTimeline overview={{ ...base, patient: { ...base.patient, code } }} />);
      const file = screen.getByRole("group", { name: "File name for T-B2C4D" });
      expect(within(file).getByRole("note")).toHaveTextContent(code === "Q-12" ? /single letter other than P/ : /leading zero/);
      expect(within(file).getByRole("note")).toHaveTextContent("…_T-B2C4D.nd2");
      expect(within(file).queryByLabelText("Conditions")).toBeNull();
      expect(within(file).queryByRole("button", { name: "Copy file name" })).toBeNull();
      expect(file).not.toHaveTextContent(/\d{8}_/);
      view.unmount();
    }
  });

  it("after the request was removed, keeps the token and its status but offers no file name", () => {
    const base = overview("SYN-002");
    const visits = base.visits.map(visit => visit.tubeToken ? { ...visit, requestedFor: [], requestClearedAt: "2099-03-09T10:00:00Z" } : visit);
    render(<PatientTimeline overview={{ ...base, visits }} atlas={{ statuses: { [visits.find(visit => visit.tubeToken)!.id]: "Atlas status unavailable" }, notice: null }} />);
    const draw = screen.getByRole("heading", { name: "D7" }).closest("li")!;
    expect(within(draw).getByLabelText("Requests of D7")).toHaveTextContent("Nothing requested · Atlas request removed");
    expect(within(draw).getByRole("group", { name: "File name for T-B2C4D" })).toHaveTextContent("Atlas token T-B2C4D · Atlas status unavailableThe Atlas request was removed: no file name is offered.");
    expect(within(draw).getByRole("button", { name: "Request for the Atlas" })).toBeEnabled();
  });

  // Review A15: SYN092 matches the old pattern letters-digits, but has no hyphen: not a bridge code. (0064: a donor
  // stored as D-92 is sent as Donor-92, legacy-donor-atlas-label.test.tsx.)
  it("never presents a code that is not a bridge code as a valid Atlas code, and does not let it be marked", () => {
    const base = overview("SYN-002");
    render(<PatientTimeline overview={{ ...base, patient: { ...base.patient, code: "SYN092" } }} />);
    const day14 = screen.getByRole("heading", { name: "D14" }).closest("li")!;
    expect(day14).not.toHaveTextContent("Atlas code SYN092-D14");
    expect(day14).toHaveTextContent(/No Atlas code: .*not an Atlas bridge code/);
    for (const button of within(day14).getAllByRole("button", { name: "Send to Atlas" })) expect(button).toBeDisabled();
  });

  it("is null for another client's pseudonym", () => {
    expect(demoPatientOverview(seedDemoStudies(), { id: "example-atlas", name: "Example Atlas" }, "SYN-001", demoStudyPool())).toBeNull();
  });
});

// Round 2 of the screens review (docs/integration/admin-atlas-bridge-review-screens.md).
describe("patient page: screens review round 2", () => {
  // A15: no "Request for the Atlas" for a visit whose patient code is not a bridge code: the reason instead.
  it("A15: offers no Atlas request for a patient code that is not a bridge code, and says why", () => {
    const base = overview("SYN-002");
    render(<PatientTimeline overview={{ ...base, patient: { ...base.patient, code: "SYN092" } }} />);
    const day14 = screen.getByRole("heading", { name: "D14" }).closest("li")!;
    expect(within(day14).queryByRole("button", { name: "Request for the Atlas" })).toBeNull();
    expect(within(day14).getByRole("form", { name: "Atlas request of D14" })).toHaveTextContent("No Atlas request: the patient code is not an Atlas bridge code");
    // A visit already requested can still have its request removed.
    const day7 = screen.getByRole("heading", { name: "D7" }).closest("li")!;
    expect(within(day7).getByRole("button", { name: "Remove the Atlas request" })).toBeEnabled();
  });

  it("A15: never repeats a record-number-like patient code in the reason", () => {
    const base = overview("SYN-002");
    render(<PatientTimeline overview={{ ...base, patient: { ...base.patient, code: "SYN-1234567" } }} />);
    const day14 = screen.getByRole("heading", { name: "D14" }).closest("li")!;
    expect(within(day14).queryByRole("button", { name: "Request for the Atlas" })).toBeNull();
    expect(within(day14).getByRole("form", { name: "Atlas request of D14" })).not.toHaveTextContent("1234567");
  });

  // A33: the date field is required on every visit: a correction never empties it.
  it("A33: the reception date of every visit is required", () => {
    render(<PatientTimeline overview={overview("SYN-002")} />);
    for (const form of screen.getAllByRole("form", { name: /^Reception date of / })) expect(within(form).getByLabelText("Reception date")).toBeRequired();
  });
});

// P6 of the visual proposal (2026-12-04): the tubes lead, the clinical data sit beside them, the Atlas mark is a quiet
// badge, and the corrections (Atlas request, reception date) wait behind Edit.
describe("patient page layout (P6)", () => {
  it("puts the tubes first and the clinical data second, in one grid", () => {
    const { container } = render(<PatientTimeline overview={overview("SYN-002")} />);
    const regions = [...container.querySelectorAll("section")].map(section => section.querySelector("h2")?.textContent);
    expect(regions).toEqual(["Tubes", "Clinical data"]);
    expect(container.firstElementChild).toHaveClass(styles.patientGrid);
  });
  it("keeps each tube's Atlas request and reception date behind a closed Edit", () => {
    render(<PatientTimeline overview={overview("SYN-002")} />);
    const day7 = screen.getByRole("heading", { name: "D7" }).closest("li")!;
    const edit = within(day7).getByText("Edit").closest("details")!;
    expect(edit).not.toHaveAttribute("open");
    expect(edit).toContainElement(within(day7).getByRole("button", { name: "Correct the date" }));
    expect(within(day7).getByRole("button", { name: "Correct the date" })).not.toBeVisible();
    fireEvent.click(within(edit).getByText("Edit"));
    expect(edit).toHaveAttribute("open");
  });
  it("shows a marked sample as a quiet green badge, not a filled button", () => {
    const css = readFileSync(resolve(process.cwd(), "src/components/study.module.css"), "utf8");
    expect(css).toMatch(/\n\.toggle\[aria-pressed="true"\] \{ border-color: var\(--ok\); background: var\(--ok-tint\); color: var\(--ok\); \}/);
  });
});
