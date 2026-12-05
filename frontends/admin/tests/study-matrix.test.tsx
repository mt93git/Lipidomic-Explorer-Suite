import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { StudyMatrix } from "@/components/study-matrix";
import { DEMO_CLIENT, seedDemoStudies } from "@/lib/study";
import { receiveTubeInDemo } from "@/lib/study-intake";
import { demoOverview, demoPatientOverview, demoStudyPool } from "@/lib/study-view";

// The synthetic study STD001: SYN-001..004 (Example Cedar's), days 0, 7 and 14, plasma and neutrophils per tube;
// ORD044-S001 (SYN-001 D0) and ORD044-S007 (SYN-002 D7) go to the Atlas; SYN-003's "Crisis" draw has no day. STD002 takes
// monocytes from the same tubes of days 0 and 7 (ORD047).
const overview = demoOverview(seedDemoStudies(), "STD001", demoStudyPool())!;

describe("study page: coverage matrix", () => {
  it("rows are patients, columns the days seen, cells the visit's samples with an Atlas dot when marked", () => {
    render(<StudyMatrix overview={overview} />);
    const table = screen.getByRole("table", { name: "Coverage" });
    expect(within(table).getAllByRole("columnheader").map(cell => cell.textContent)).toEqual(["Patient", "D0", "D7", "D14"]);
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows.map(row => within(row).getByRole("rowheader").textContent)).toEqual(
      ["SYN-001Pending clinical", "SYN-002Pending clinical", "SYN-003Pending clinical", "SYN-004Pending clinical"]);
    expect(within(rows[0]).getByRole("link", { name: "SYN-001" })).toHaveAttribute("href", "/patients/SYN-001?client=example-cedar");
    expect(within(within(table).getByRole("list", { name: "SYN-001 D0" })).getAllByRole("listitem").map(item => item.textContent)).toEqual(["neutrophils", "plasma"]);
    expect(within(table).getByRole("img", { name: "goes to the Atlas as SYN-001-D0" })).toBeInTheDocument();
    expect(within(table).getByRole("img", { name: "goes to the Atlas as SYN-002-D7" })).toBeInTheDocument();
    expect(within(table).getAllByRole("img")).toHaveLength(2);
    expect(screen.getByText(/4 patients · 3 days · 24 samples on a visit · 2 for the Atlas/)).toBeInTheDocument();
    expect(screen.getByRole("list", { name: "Samples whose time point has no day" })).toHaveTextContent("SYN-003 · Crisis · ORD057-S009");
  });

  it("is built from the study's orders' samples: STD002 shows the same patients, only the days and matrix of its samples", () => {
    render(<StudyMatrix overview={demoOverview(seedDemoStudies(), "STD002", demoStudyPool())!} />);
    const table = screen.getByRole("table", { name: "Coverage" });
    expect(within(table).getAllByRole("columnheader").map(cell => cell.textContent)).toEqual(["Patient", "D0", "D7"]);
    expect(within(table).getAllByRole("row").slice(1).map(row => within(row).getByRole("link").textContent)).toEqual(["SYN-001", "SYN-002", "SYN-003", "SYN-004"]);
    expect(within(within(table).getByRole("list", { name: "SYN-002 D7" })).getAllByRole("listitem").map(item => item.textContent)).toEqual(["monocytes"]);
    expect(screen.getByText(/4 patients · 2 days · 8 samples on a visit · 0 for the Atlas/)).toBeInTheDocument();
  });

  it("an empty cell is no visit", () => {
    const withoutDay14 = { ...overview, visits: overview.visits.filter(visit => !(visit.day === 14 && visit.patientId === overview.patients[3].id)) };
    render(<StudyMatrix overview={withoutDay14} />);
    const last = screen.getAllByRole("row").at(-1)!;
    expect(within(last).getByLabelText("No visit")).toBeInTheDocument();
  });

  it("on a phone the matrix scrolls inside its own focusable region, with a hint and the patient pinned", () => {
    render(<StudyMatrix overview={overview} />);
    const region = screen.getByRole("region", { name: "Coverage (scrolls)" });
    expect(region).toHaveClass("grid-scroll");
    expect(region).toHaveAttribute("tabindex", "0");
    expect(region.parentElement).toHaveClass("grid-frame");
    const table = within(region).getByRole("table", { name: "Coverage" });
    expect(within(table).getByRole("columnheader", { name: "Patient" })).toHaveClass("pinned");
    expect(within(table).getAllByRole("rowheader").every(cell => cell.classList.contains("pinned"))).toBe(true);
    expect(region.parentElement!.querySelector(".grid-hint")).toHaveTextContent("↔ 3 days · Patient stays pinned");
  });
});

describe("a tube received for the client and not split yet", () => {
  it("shows in the matrix of a study its patient is in, and as a line under it for a patient of the client not in the study yet", () => {
    let n = 0;
    const nextId = () => `unsplit-${++n}`;
    let state = seedDemoStudies();
    state = receiveTubeInDemo(state, DEMO_CLIENT, { patient: "SYN-003", day: 21, orderCode: null }, nextId).state;
    state = receiveTubeInDemo(state, DEMO_CLIENT, { patient: "SYN-005", day: 0, orderCode: null }, nextId).state;
    render(<StudyMatrix overview={demoOverview(state, "STD001", demoStudyPool())!} />);
    const table = screen.getByRole("table", { name: "Coverage" });
    expect(within(table).getAllByRole("columnheader").map(cell => cell.textContent)).toEqual(["Patient", "D0", "D7", "D14", "D21"]);
    const syn3 = within(table).getAllByRole("row").find(row => within(row).queryByRole("link", { name: "SYN-003" }))!;
    expect(within(syn3).getByRole("link", { name: "Tube received · not split yet" })).toHaveAttribute("href", "/sample-registry");
    expect(within(table).getAllByRole("link", { name: "Tube received · not split yet" })).toHaveLength(1);
    expect(within(table).queryByRole("link", { name: "SYN-005" })).not.toBeInTheDocument();
    expect(screen.getByText(/1 received tube not split yet/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "SYN-005" })).toHaveAttribute("href", "/patients/SYN-005?client=example-cedar");
  });

  it("is gone once its samples are registered in any order", () => {
    let n = 0;
    const state = receiveTubeInDemo(seedDemoStudies(), DEMO_CLIENT, { patient: "SYN-005", day: 0, orderCode: null }, () => `unsplit-${++n}`).state;
    const split = { ...state, sampleVisit: { ...state.sampleVisit, "ORD047-S099": state.visits.at(-1)!.id } };
    render(<StudyMatrix overview={demoOverview(split, "STD001", demoStudyPool())!} />);
    expect(screen.queryByText(/received tubes? not split yet/)).not.toBeInTheDocument();
  });
});

describe("a visit received with Day pending (0045)", () => {
  it("adds no column to the matrix and comes last in the patient's timeline as Day pending", async () => {
    const { coverage, patientTubes, dayHeading } = await import("@/lib/study-view");
    const patient = overview.patients[0];
    const pending = { ...overview.visits.find(visit => visit.patientId === patient.id)!, id: "pending-visit", day: null, label: null };
    const withPending = { ...overview, visits: [pending, ...overview.visits] };
    expect(coverage(withPending).days).toEqual([0, 7, 14]);
    render(<StudyMatrix overview={{ ...withPending, visits: [{ ...pending, id: "pending-visit-2" }, ...withPending.visits] }} />);
    expect(screen.getByText("2 visits with day pending", { selector: "summary" })).toBeInTheDocument();
    expect(screen.getByText("2 visits with day pending", { selector: "strong" })).toBeInTheDocument();
    expect(screen.getByRole("list", { name: "Visits with day pending" })).toHaveTextContent("SYN-001 · 2 visits with day pending");
    expect(within(screen.getByRole("list", { name: "Visits with day pending" })).getByRole("link", { name: "SYN-001" })).toHaveAttribute("href", "/patients/SYN-001?client=example-cedar");
    const state = seedDemoStudies();
    const one = demoPatientOverview({ ...state, visits: [{ ...pending, id: "pending-visit" }, ...state.visits] }, { id: "example-cedar", name: "Example Cedar" }, "SYN-001", demoStudyPool())!;
    const timeline = patientTubes(one);
    expect(timeline.map(item => dayHeading(item.visit.day))).toEqual(["D0", "D7", "D14", "Day pending"]);
  });
});

describe("client pseudonyms (0058, lab staff only)", () => {
  it("each patient's client pseudonym shows next to its code once a build gave one, the same in every study of the client; none before", () => {
    const state = seedDemoStudies();
    const ids = Object.fromEntries(state.patients.map(patient => [patient.code, patient.id]));
    const client = state.studies.find(study => study.code === "STD001")!.clientId;
    // The client's builds gave SYN-001..003 their pseudonyms (SYN-004 has none yet); a term key (an order sample
    // without a visit) is not a patient of the matrix; another client's numbers are not this one's.
    const pseudonyms = { [client]: { [`patient:${ids["SYN-001"]}`]: 1, [`patient:${ids["SYN-002"]}`]: 2, "term:patient:3": 3, [`patient:${ids["SYN-003"]}`]: 10 }, "other-client": { [`patient:${ids["SYN-004"]}`]: 4 } };
    const view = render(<StudyMatrix overview={demoOverview({ ...state, pseudonyms }, "STD001", demoStudyPool())!} />);
    const rows = within(screen.getByRole("table", { name: "Coverage" })).getAllByRole("row").slice(1);
    expect(rows.map(row => within(row).getByRole("rowheader").textContent)).toEqual([
      "SYN-001Pseudonym PX-01Pending clinical", "SYN-002Pseudonym PX-02Pending clinical", "SYN-003Pseudonym PX-10Pending clinical", "SYN-004Pending clinical",
    ]);
    expect(within(rows[0]).getByText("PX-01")).toHaveAttribute("title", "Pseudonym in this client's published datasets (what the client sees in Nexo)");
    view.unmount();
    // STD002, same client: the same pseudonym.
    render(<StudyMatrix overview={demoOverview({ ...state, pseudonyms }, "STD002", demoStudyPool())!} />);
    expect(within(screen.getByRole("table", { name: "Coverage" })).getAllByRole("rowheader").map(cell => cell.textContent)[0]).toBe("SYN-001Pseudonym PX-01Pending clinical");
  });
});
