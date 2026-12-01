import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { StudyMatrix } from "@/components/study-matrix";
import { seedDemoStudies } from "@/lib/study";
import { demoOverview, demoStudyPool } from "@/lib/study-view";

// The synthetic study STD001: SYN-001..004, days 0, 7 and 14, plasma and neutrophils per draw; ORD044-S001 (SYN-001 D0)
// and ORD044-S007 (SYN-002 D7) go to the Atlas; SYN-003's "Crisis" draw has no day.
const overview = demoOverview(seedDemoStudies(), "STD001", demoStudyPool())!;

describe("study page: coverage matrix", () => {
  it("rows are patients, columns the days seen, cells the visit's samples with an Atlas dot when marked", () => {
    render(<StudyMatrix overview={overview} />);
    const table = screen.getByRole("table", { name: "Coverage" });
    expect(within(table).getAllByRole("columnheader").map(cell => cell.textContent)).toEqual(["Patient", "D0", "D7", "D14"]);
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows.map(row => within(row).getByRole("rowheader").textContent)).toEqual(
      ["SYN-001Pending clinical", "SYN-002Pending clinical", "SYN-003Pending clinical", "SYN-004Pending clinical"]);
    expect(within(rows[0]).getByRole("link", { name: "SYN-001" })).toHaveAttribute("href", "/studies/STD001/patients/SYN-001");
    expect(within(within(table).getByRole("list", { name: "SYN-001 D0" })).getAllByRole("listitem").map(item => item.textContent)).toEqual(["neutrophils", "plasma"]);
    expect(within(table).getByRole("img", { name: "goes to the Atlas as SYN-001-D0" })).toBeInTheDocument();
    expect(within(table).getByRole("img", { name: "goes to the Atlas as SYN-002-D7" })).toBeInTheDocument();
    expect(within(table).getAllByRole("img")).toHaveLength(2);
    expect(screen.getByText(/4 patients · 3 days · 24 samples on a visit · 2 for the Atlas/)).toBeInTheDocument();
    expect(screen.getByRole("list", { name: "Samples whose time point has no day" })).toHaveTextContent("SYN-003 · Crisis · ORD057-S009");
  });

  it("an empty cell is no visit", () => {
    const withoutDay14 = { ...overview, visits: overview.visits.filter(visit => !(visit.day === 14 && visit.patientId === overview.patients[3].id)) };
    render(<StudyMatrix overview={withoutDay14} />);
    const last = screen.getAllByRole("row").at(-1)!;
    expect(within(last).getByLabelText("No visit")).toBeInTheDocument();
  });
});

describe("a visit received with Day pending (0045)", () => {
  it("adds no column to the matrix and comes last in the patient's timeline as Day pending", async () => {
    const { coverage, patientTimeline, dayHeading } = await import("@/lib/study-view");
    const patient = overview.patients[0];
    const pending = { ...overview.visits.find(visit => visit.patientId === patient.id)!, id: "pending-visit", day: null, label: null };
    const withPending = { ...overview, visits: [pending, ...overview.visits] };
    expect(coverage(withPending).days).toEqual([0, 7, 14]);
    render(<StudyMatrix overview={{ ...withPending, visits: [{ ...pending, id: "pending-visit-2" }, ...withPending.visits] }} />);
    expect(screen.getByText("2 visits with day pending", { selector: "summary" })).toBeInTheDocument();
    expect(screen.getByText("2 visits with day pending", { selector: "strong" })).toBeInTheDocument();
    expect(screen.getByRole("list", { name: "Visits with day pending" })).toHaveTextContent("SYN-001 · 2 visits with day pending");
    expect(within(screen.getByRole("list", { name: "Visits with day pending" })).getByRole("link", { name: "SYN-001" })).toHaveAttribute("href", "/studies/STD001/patients/SYN-001");
    const timeline = patientTimeline(withPending, patient.id);
    expect(timeline.map(item => dayHeading(item.visit.day))).toEqual(["D0", "D7", "D14", "Day pending"]);
  });
});
