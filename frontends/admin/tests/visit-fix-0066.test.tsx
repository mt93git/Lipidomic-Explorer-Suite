// 0066 (campaign "sample sync risks", W1-A): one blood draw, one visit. The rules of "Set day" and "Merge into..." as the
// database applies them (lib/visit-fix.ts, also the demo's), the patient page's two forms, the order page's "Samples not
// linked to a visit" with "Link again", and the clinical parser's pointer to Set day. Synthetic data only.
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { relinkOrderAction } from "@/app/(workspace)/orders/[code]/actions";
import { OrderStudyLine } from "@/components/order-study";
import { PatientTimeline } from "@/components/patient-timeline";
import { parseClinicalSheet, SET_DAY_BY_HAND } from "@/lib/clinical-sheet";
import { relinkMessage, seedDemoStudies, type Study, type Visit } from "@/lib/study";
import { demoPatientOverview, demoStudyPool } from "@/lib/study-view";
import { DAY_ALREADY_SET, DONOR_NO_DAY, KEEP_DATED, KEEP_TOKEN, mergeDemoVisits, OTHER_CONDITIONS, parseDay, reasonProblem, REASON_RECORD_NUMBER,
  REASON_TOO_LONG, REASON_TOO_SHORT, setDemoVisitDay, TOKEN_DAY_RANGE, TWO_DAYS, dayTaken } from "@/lib/visit-fix";

vi.mock("@/app/(workspace)/patients/[pseudonym]/actions", () => ({ setAtlasAction: vi.fn(), setVisitRequestAction: vi.fn(), setVisitReceivedOnAction: vi.fn(),
  requestLipidomicsAction: vi.fn(), saveAtlasExclusionAction: vi.fn(), saveTubeCommentAction: vi.fn() }));
vi.mock("@/app/(workspace)/patients/[pseudonym]/visit-fix-actions", () => ({ setVisitDayAction: vi.fn(async () => ({})), mergeVisitsAction: vi.fn(async () => ({})), editTubeLabelAction: vi.fn(async () => ({})) }));
vi.mock("@/app/(workspace)/orders/[code]/actions", () => ({ addToStudyAction: vi.fn(), relinkOrderAction: vi.fn(async () => ({ done: "2 samples linked to 1 visit · 0 without a day" })) }));

const REASON = "Synthetic correction after checking";
const tube = (id: string, day: number | null, extra: Partial<Visit> = {}): Visit => ({ id, patientId: "p-1", day, label: null, ...extra });

describe("the rules of Set day and Merge into... (as admin.set_visit_day and admin.merge_visits)", () => {
  it("a reason is 10 to 280 real characters and never record-number-like; a day is a whole number of five digits at most", () => {
    expect(reasonProblem("too short")).toBe(REASON_TOO_SHORT);
    expect(reasonProblem("​".repeat(20) + "short")).toBe(REASON_TOO_SHORT);
    expect(reasonProblem("x".repeat(281))).toBe(REASON_TOO_LONG);
    expect(reasonProblem("Record 123 4567 was wrong")).toBe(REASON_RECORD_NUMBER);
    expect(reasonProblem(REASON)).toBeNull();
    expect([" 7 ", "-3", "0", "-0", "99999", "100000", "7.5", "D7", ""].map(parseDay)).toEqual([7, -3, 0, 0, 99999, null, null, null, null]);
  });

  it("Set day dates only a pending tube, never a donor's, never a day the patient has, and 0-999 with a token", () => {
    const visits = [tube("a", null), tube("b", 5), tube("c", null, { tubeToken: "T-BBBBB" })];
    expect(setDemoVisitDay(visits, "P-1", "a", 6).find(item => item.id === "a")?.day).toBe(6);
    expect(() => setDemoVisitDay(visits, "P-1", "a", 5)).toThrow(dayTaken(5));
    expect(dayTaken(5)).toMatch(/merge the two tubes instead \(Merge into\.\.\.\)/);
    expect(() => setDemoVisitDay(visits, "P-1", "b", 6)).toThrow(DAY_ALREADY_SET);
    expect(() => setDemoVisitDay(visits, "Donor-3", "a", 6)).toThrow(DONOR_NO_DAY);
    expect(() => setDemoVisitDay(visits, "P-1", "c", 1000)).toThrow(TOKEN_DAY_RANGE);
  });

  it("Merge keeps the tube with the token, takes the other's day, details and requests, and drops the other", () => {
    const keep = tube("keep", null, { tubeToken: "T-BBBBB", requestedFor: ["behaviour_atlas"], receivedOn: "2099-03-01" });
    const drop = tube("drop", 7, { label: "Week 1", requestedFor: ["lipidomics"], comment: "Synthetic note", conditions: ["Vehicle"] });
    const merged = mergeDemoVisits([keep, drop], "keep", "drop");
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ id: "keep", day: 7, label: "Week 1", tubeToken: "T-BBBBB", requestedFor: ["behaviour_atlas", "lipidomics"],
      comment: "Synthetic note", conditions: ["Vehicle"], receivedOn: "2099-03-01" });
    expect(() => mergeDemoVisits([keep, drop], "drop", "keep")).toThrow(KEEP_TOKEN);
    expect(() => mergeDemoVisits([tube("x", 1), tube("y", 2)], "x", "y")).toThrow(TWO_DAYS);
    expect(() => mergeDemoVisits([keep, tube("t", 3, { tubeToken: "T-CCCCC" })], "keep", "t")).toThrow(KEEP_DATED);
    expect(() => mergeDemoVisits([tube("x", 1, { conditions: ["LPS"] }), tube("y", null, { conditions: ["Vehicle"] })], "x", "y")).toThrow(OTHER_CONDITIONS);
    expect(() => mergeDemoVisits([tube("x", 1), { ...tube("y", null), patientId: "p-2" }], "x", "y")).toThrow("Only two tubes of the same patient can be merged");
  });
});

describe("the patient page: Set day and Merge into...", () => {
  const CEDAR = { id: "example-cedar", name: "Example Cedar" };
  // SYN-002 of the demo, plus a tube received with its day pending.
  const withPending = () => {
    const state = seedDemoStudies();
    const patient = state.patients.find(item => item.code === "SYN-002")!;
    state.visits.push({ id: "pending-1", patientId: patient.id, day: null, label: null, receivedOn: "2099-03-20", requestedFor: [] });
    return demoPatientOverview(state, CEDAR, "SYN-002", demoStudyPool())!;
  };

  it("a pending tube offers Set day (a day and a reason); a dated tube does not", async () => {
    render(<PatientTimeline overview={withPending()} />);
    const pending = screen.getByText("Received 20 Mar 2099").closest("li")!;
    const summary = within(pending).getByText("Set day");
    expect(within(pending).queryByLabelText("Study day")).toBeNull(); // mounted only once opened
    fireEvent.click(summary);
    const form = await within(pending).findByRole("form", { name: "Set the day of Day pending" });
    expect(within(form).getByLabelText("Study day")).toHaveAttribute("name", "day");
    expect(within(form).getByLabelText("Reason")).toHaveAttribute("name", "reason");
    expect(within(form).getByRole("button", { name: "Set day" })).toBeInTheDocument();
    expect(within(screen.getByRole("heading", { name: "D7" }).closest("li")!).queryByText("Set day")).toBeNull();
  });

  it("Merge into... asks for the tube that stays and a reason, then a confirm step before anything is sent", async () => {
    const { mergeVisitsAction } = await import("@/app/(workspace)/patients/[pseudonym]/visit-fix-actions");
    render(<PatientTimeline overview={withPending()} />);
    const pending = screen.getByText("Received 20 Mar 2099").closest("li")!;
    fireEvent.click(within(pending).getByText("Merge into…"));
    const form = await within(pending).findByRole("form", { name: "Merge Day pending · received 20 Mar 2099 into another tube" });
    const choices = within(within(form).getByLabelText("The tube that stays")).getAllByRole("option").map(item => item.textContent);
    expect(choices).toEqual(["Choose a tube", "D0", "D7", "D14"]);
    fireEvent.click(within(form).getByRole("button", { name: "Continue" }));
    expect(within(form).getByRole("alert")).toHaveTextContent("Choose the tube that stays.");
    fireEvent.change(within(form).getByLabelText("The tube that stays"), { target: { value: within(form).getByRole("option", { name: "D7" }).getAttribute("value") } });
    fireEvent.change(within(form).getByLabelText("Reason"), { target: { value: "short" } });
    fireEvent.click(within(form).getByRole("button", { name: "Continue" }));
    expect(within(form).getByRole("alert")).toHaveTextContent(REASON_TOO_SHORT);
    fireEvent.change(within(form).getByLabelText("Reason"), { target: { value: REASON } });
    fireEvent.click(within(form).getByRole("button", { name: "Continue" }));
    const confirm = within(form).getByRole("group", { name: "Confirm the merge of Day pending · received 20 Mar 2099" });
    expect(confirm).toHaveTextContent("Merge Day pending · received 20 Mar 2099 into D7? Its samples, comment, conditions and requests move there, and this tube is archived.");
    expect(mergeVisitsAction).not.toHaveBeenCalled();
    expect(form.querySelector('input[name="confirm"]')).toHaveValue("yes");
    expect(form.querySelector('input[name="reason"]')).toHaveValue(REASON);
    fireEvent.click(within(confirm).getByRole("button", { name: "Back" }));
    expect(within(form).getByLabelText("Reason")).toHaveValue(REASON);
  });
});

describe("the order page: samples not linked to a visit", () => {
  const study: Study = { id: "example-study-1", clientId: "example-cedar", code: "STD001", title: "Synthetic follow-up study" };
  it("lists them with their terms and offers Link again; nothing is shown when every sample is linked", async () => {
    const view = render(<OrderStudyLine code="ORD044" value={{ study, choices: [study], linked: { samples: 2, visits: 1 },
      unlinked: [{ code: "ORD044-S017", patientTerm: "SYN-009", timePointTerm: "D1500" }, { code: "ORD044-S018", patientTerm: null, timePointTerm: "Crisis" }] }} />);
    const list = screen.getByRole("list", { name: "Samples not linked to a visit" });
    expect(screen.getByRole("heading", { name: "Samples not linked to a visit (2)" })).toBeInTheDocument();
    expect(within(list).getAllByRole("listitem").map(item => item.textContent)).toEqual([
      "ORD044-S017 · Patient SYN-009 · Time point D1500", "ORD044-S018 · Patient not given · Time point Crisis"]);
    const button = screen.getByRole("button", { name: "Link again" });
    expect(button.closest("form")!.querySelector('input[name="code"]')).toHaveValue("ORD044");
    view.unmount();
    render(<OrderStudyLine code="ORD044" value={{ study, choices: [study], linked: { samples: 2, visits: 1 } }} />);
    expect(screen.queryByRole("button", { name: "Link again" })).toBeNull();
  });

  it("Link again says what the link did and why a sample stayed unlinked", () => {
    expect(relinkMessage({ linked: 3, visits: 2, patientsCreated: 0, visitsCreated: 0, withoutDay: [], withoutPatient: [], visitsDated: 1,
      refused: [{ sampleCode: "ORD044-S017", reason: "The Atlas visit day must be between 0 and 999" }] }))
      .toBe("3 samples linked to 2 visits · 0 without a day · 1 pending tube dated · not linked: ORD044-S017 (The Atlas visit day must be between 0 and 999)");
  });

  it("ASTR9: a refused sample is listed with why, also when it keeps its previous visit (read again after a refresh)", () => {
    const study: Study = { id: "example-study-1", clientId: "example-cedar", code: "STD001", title: "Synthetic follow-up study" };
    render(<OrderStudyLine code="ORD044" value={{ study, choices: [study], linked: { samples: 2, visits: 1 },
      unlinked: [{ code: "ORD044-S017", patientTerm: "SYN-009", timePointTerm: "D1500", reason: "The Atlas visit day must be between 0 and 999", keepsLink: true }] }} />);
    const list = screen.getByRole("list", { name: "Samples not linked to a visit" });
    expect(within(list).getAllByRole("listitem").map(item => item.textContent)).toEqual([
      "ORD044-S017 · Patient SYN-009 · Time point D1500 · Not linked: The Atlas visit day must be between 0 and 999 (it keeps its previous visit)"]);
    expect(screen.getByRole("button", { name: "Link again" })).toBeInTheDocument();
  });

  it("ASTR1: Link again says which pending tubes it left pending and why", () => {
    expect(relinkMessage({ linked: 1, visits: 1, patientsCreated: 0, visitsCreated: 1, withoutDay: [], withoutPatient: [],
      pendingKept: [{ sampleCode: "ORD044-S017", reason: "This patient has a pending tube received on another day than this sample's shipment: it was left pending (set its day or merge it by hand)" }] }))
      .toBe("1 sample linked to 1 visit · 0 without a day · pending tube left pending: ORD044-S017 (This patient has a pending tube received on another day than this sample's shipment: it was left pending (set its day or merge it by hand))");
  });
});

describe("ASTR25: the answer of the last Link again outlives the list", () => {
  it("the notice of a tube left pending stays once the link empties the list and the page is read again", async () => {
    const done = "1 sample linked to 1 visit · 0 without a day · pending tube left pending: ORD044-S017 (This patient has a pending tube received on another day than this sample's shipment: it was left pending (set its day or merge it by hand))";
    vi.mocked(relinkOrderAction).mockResolvedValueOnce({ done });
    const study: Study = { id: "example-study-1", clientId: "example-cedar", code: "STD001", title: "Synthetic follow-up study" };
    const value = { study, choices: [study], linked: { samples: 1, visits: 1 }, unlinked: [{ code: "ORD044-S017", patientTerm: "SYN-009", timePointTerm: "D3" }] };
    const { rerender } = render(<OrderStudyLine code="ORD044" value={value} />);
    fireEvent.click(screen.getByRole("button", { name: "Link again" }));
    expect(await screen.findByText(done)).toBeInTheDocument();
    // The revalidated page: the sample is linked, so the list (and its form) is gone; the answer is still said.
    rerender(<OrderStudyLine code="ORD044" value={{ ...value, linked: { samples: 2, visits: 2 }, unlinked: undefined }} />);
    expect(screen.queryByRole("list", { name: "Samples not linked to a visit" })).toBeNull();
    expect(screen.getByText(done)).toHaveAttribute("role", "status");
  });
});

describe("the clinical parser (risk 4d)", () => {
  it("two draws matching a pending tube point to Set day on the patient page", () => {
    const sheet = parseClinicalSheet([["Patient ID", "Collection date"], ["Yale-030-D1", "2031-03-02"], ["Yale-030-D2", "2031-03-03"]],
      { pending: [{ visitId: "v-1", patient: "Yale-030", receivedOn: "2031-03-04", takenDays: [] }] });
    expect(sheet.visitDays).toEqual([]);
    expect(sheet.conflicts).toContainEqual(expect.objectContaining({ patient: "Yale-030", field: "visit day", message: SET_DAY_BY_HAND }));
    expect(SET_DAY_BY_HAND).toMatch(/Set day/);
  });
});
