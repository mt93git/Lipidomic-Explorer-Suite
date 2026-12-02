import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PatientTimeline } from "@/components/patient-timeline";
import { seedDemoStudies } from "@/lib/study";
import { demoPatientOverview, demoStudyPool } from "@/lib/study-view";

vi.mock("@/app/(workspace)/patients/[pseudonym]/actions", () => ({ setAtlasAction: vi.fn() }));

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

  it("shows read-only movie counts for the draw and its marked sample", () => {
    render(<PatientTimeline overview={overview("SYN-002")} movieCounts={{ "SYN-002-D7": 2, "SYN-002-D14": 0 }} />);
    const draw = (day: string) => screen.getByRole("heading", { name: day }).parentElement;
    expect(draw("D7")).toHaveTextContent("Atlas code SYN-002-D7 · 2 movies");
    const mark = screen.getByRole("form", { name: "Atlas mark of ORD044-S007" });
    expect(within(mark).getByText("2 movies")).toBeVisible();
    expect(within(mark).getByRole("button", { name: "Goes to the Atlas · SYN-002-D7" })).toBeEnabled();
    expect(within(screen.getByRole("form", { name: "Atlas mark of ORD044-S008" })).queryByText(/movies/)).toBeNull();
    expect(draw("D14")).toHaveTextContent("Atlas code SYN-002-D14 · 0 movies");
  });

  it("is null for another client's pseudonym", () => {
    expect(demoPatientOverview(seedDemoStudies(), { id: "example-atlas", name: "Example Atlas" }, "SYN-001", demoStudyPool())).toBeNull();
  });
});
