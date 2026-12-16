// The tube card of the patient page (the project owner, 2026-12-16): the label as it prints comes first, with Edit label
// and Print label as buttons; then one row per thing (Atlas, Lipidomics, Storage, Comment) with its state and its one
// action; what is rare waits behind More actions. No "Edit" beside "Edit label". Synthetic data only.
import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { PatientTimeline } from "@/components/patient-timeline";
import { seedDemoStudies, type Visit } from "@/lib/study";
import { demoPatientOverview, demoStudyPool } from "@/lib/study-view";

vi.mock("@/app/(workspace)/patients/[pseudonym]/actions", () => ({ setAtlasAction: vi.fn(), setVisitRequestAction: vi.fn(), requestLipidomicsAction: vi.fn(),
  saveAtlasExclusionAction: vi.fn(), saveTubeCommentAction: vi.fn(), correctClinicalAction: vi.fn() }));
vi.mock("@/app/(workspace)/patients/[pseudonym]/visit-fix-actions", () => ({ setVisitDayAction: vi.fn(), mergeVisitsAction: vi.fn(), editTubeLabelAction: vi.fn(async () => ({})) }));
vi.mock("@/app/(workspace)/patients/[pseudonym]/tube-location-actions", () => ({ setTubeLocationAction: vi.fn(), clearTubeLocationAction: vi.fn() }));

const FREEZERS = [{ id: "f-1", name: "Freezer F1" }];
const overview = (change: Partial<Visit> = {}) => {
  const state = seedDemoStudies();
  const patient = state.patients.find(item => item.code === "SYN-002")!;
  state.visits = state.visits.map(item => item.patientId === patient.id && item.day === 7 ? { ...item, conditions: ["Vehicle", "LTB4"], ...change } : item);
  return demoPatientOverview(state, { id: "example-cedar", name: "Example Cedar" }, "SYN-002", demoStudyPool())!;
};
const tube = (heading = "D7") => screen.getByRole("heading", { name: heading }).closest("li")!;
const row = (name: string, heading = "D7") => within(tube(heading)).getByRole("group", { name: `${name} of ${heading}` });

it("leads with the label as it prints, and Edit label and Print label as buttons beside it", async () => {
  render(<PatientTimeline overview={overview()} freezers={FREEZERS} canCorrect />);
  expect(within(tube()).getByText("SYN-002-D7-Vehicle-LTB4")).toBeVisible();
  const edit = within(tube()).getByRole("button", { name: "Edit label" });
  expect(edit).toHaveAttribute("aria-expanded", "false");
  expect(within(tube()).getByRole("link", { name: "Print label of SYN-002 day 7" })).toHaveClass("button", "secondary");
  fireEvent.click(edit);
  expect(edit).toHaveAttribute("aria-expanded", "true");
  expect(within(await within(tube()).findByRole("form", { name: "Edit the label of D7" })).getByLabelText("Date received")).toBeInTheDocument();
  fireEvent.click(edit);
  expect(within(tube()).queryByRole("form", { name: "Edit the label of D7" })).toBeNull();
});

it("has no 'Edit' to confuse with Edit label, and the date received is corrected only there", () => {
  render(<PatientTimeline overview={overview()} freezers={FREEZERS} canCorrect />);
  expect(within(tube()).queryByText("Edit", { exact: true })).toBeNull();
  expect(within(tube()).queryByRole("form", { name: /^Reception date of/ })).toBeNull();
});

it("gives Atlas, Lipidomics, Storage and Comment a row each, with the state in words and its action in view", () => {
  const shown = overview({ lipidomicsRequestedBy: null });
  render(<PatientTimeline overview={shown} atlas={{ statuses: { [shown.visits.find(item => item.day === 7)!.id]: "2 movies · 8 positions" }, notice: null }} freezers={FREEZERS} canCorrect />);
  expect(row("Atlas")).toHaveTextContent(/Requested.*T-B2C4D.*2 movies · 8 positions/);
  expect(within(row("Atlas")).getByText("File name")).toBeVisible();
  expect(row("Lipidomics")).toHaveTextContent("Not requested");
  expect(within(row("Lipidomics")).getByRole("button", { name: "Request for Lipidomics" })).toBeVisible();
  expect(row("Storage")).toHaveTextContent("No place yet");
  expect(within(row("Storage")).getByText("Set place")).toBeVisible();
  expect(row("Comment")).toHaveTextContent("None");
  expect(within(row("Comment")).getByText("Add a comment")).toBeVisible();
  // A tube not requested for the Atlas is requested from its own row.
  expect(row("Atlas", "D14")).toHaveTextContent("Not requested");
  expect(within(row("Atlas", "D14")).getByRole("button", { name: "Request for the Atlas" })).toBeVisible();
});

it("shows a partner centre's request only when there is one", () => {
  render(<PatientTimeline overview={overview({ requestedFor: ["behaviour_atlas", "partner_centre"], partnerRecipient: "Synthetic Centre South" })} />);
  expect(row("Partner centre")).toHaveTextContent("Synthetic Centre South");
  expect(within(tube("D14")).queryByRole("group", { name: /^Partner centre/ })).toBeNull();
});

it("keeps merging, excluding and removing the Atlas request behind More actions", () => {
  render(<PatientTimeline overview={overview()} freezers={FREEZERS} canCorrect />);
  const more = within(tube()).getByText("More actions").closest("details")!;
  expect(more).not.toHaveAttribute("open");
  for (const action of ["Merge into…", "Exclude from the Atlas", "Remove the Atlas request"]) expect(more).toContainElement(within(tube()).getByText(action));
});
