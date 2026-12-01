import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PatientTimeline } from "@/components/patient-timeline";
import { seedDemoStudies } from "@/lib/study";
import { demoOverview, demoStudyPool, findPatient } from "@/lib/study-view";

vi.mock("@/app/(workspace)/studies/[code]/patients/[pseudonym]/actions", () => ({ setAtlasAction: vi.fn() }));

// The synthetic study STD001; SYN-002's day 7 plasma (ORD044-S007) goes to the Atlas.
const overview = demoOverview(seedDemoStudies(), "STD001", demoStudyPool())!;

describe("patient page", () => {
  it("shows status, disease category and the visits by day with samples, orders and the Atlas toggle", () => {
    const patient = findPatient(overview, "syn-002")!;
    render(<PatientTimeline overview={overview} patient={patient} />);
    expect(screen.getByText("Status").nextSibling).toHaveTextContent("Pending clinical");
    expect(screen.getByText("Disease category").nextSibling).toHaveTextContent("Not in yet");
    const visits = within(screen.getByRole("list", { name: "Visits" })).getAllByRole("heading", { level: 3 }).map(item => item.textContent);
    expect(visits).toEqual(["D0 · BL", "D7", "D14"]);
    const day7 = screen.getByRole("list", { name: "Samples of D7" });
    expect(day7.closest("li")).toHaveTextContent("Atlas code SYN-002-D7");
    const plasma = within(day7).getByRole("link", { name: "ORD044-S007" }).closest("li")!;
    expect(within(plasma).getByRole("link", { name: "ORD044" })).toHaveAttribute("href", "/orders/ORD044");
    expect(within(plasma).getByRole("button", { name: /Goes to the Atlas/ })).toHaveAttribute("aria-pressed", "true");
    const neutrophils = within(day7).getByRole("link", { name: "ORD044-S008" }).closest("li")!;
    expect(within(neutrophils).getByRole("button", { name: "Goes to the Atlas SYN-002-D7" })).toHaveAttribute("aria-pressed", "false");
    expect(within(screen.getByRole("list", { name: "Samples of D14" })).getAllByRole("link", { name: "ORD057" })).toHaveLength(2);
  });

  it("a draw without a valid Atlas code says why and cannot be marked", () => {
    const patient = { ...findPatient(overview, "SYN-001")!, code: "P1_A", status: "complete" as const, diseaseCategory: "Synthetic category A" };
    const renamed = { ...overview, patients: overview.patients.map(item => item.id === patient.id ? patient : item) };
    render(<PatientTimeline overview={renamed} patient={patient} />);
    expect(screen.getByText("Status").nextSibling).toHaveTextContent("Complete");
    expect(screen.getByText("Disease category").nextSibling).toHaveTextContent("Synthetic category A");
    const day7 = screen.getByRole("list", { name: "Samples of D7" });
    expect(day7.closest("li")).toHaveTextContent("No Atlas code: The pseudonym P1_A is not letters then digits");
    for (const button of within(day7).getAllByRole("button", { name: /Goes to the Atlas/ })) expect(button).toBeDisabled();
    // ORD044-S001 was marked before: it can still be unmarked.
    expect(within(screen.getByRole("list", { name: "Samples of D0" })).getAllByRole("button", { pressed: true })[0]).toBeEnabled();
  });
});
