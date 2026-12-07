// Admin UX sweep 2026-12-04, brief U2: Receive a tube ends in its own finished state (Tube saved, Receive another
// tube, Open <code>), says before Confirm that a draw was already received today, asks Patient or Donor first with a
// suggested next code, and each tube gets a comment (Receive a tube and the patient page, the same stored text).
// Synthetic data only.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cookies } from "next/headers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { saveTubeCommentAction } from "@/app/(workspace)/patients/[pseudonym]/actions";
import { receiveTubeAction } from "@/app/(workspace)/receive/actions";
import { PatientTimeline } from "@/components/patient-timeline";
import { ReceiveTube } from "@/components/receive-tube";
import { ReceiveTubePanel } from "@/components/receive-tube-panel";
import styles from "@/components/study.module.css";
import PatientPage from "@/app/(workspace)/patients/[pseudonym]/page";
import { getClientIntake, receiveTube } from "@/lib/data/study-intake";
import { getPatientOverview } from "@/lib/data/studies";
import { demoSession } from "@/lib/demo";
import { getEnvironment } from "@/lib/environment";
import { labToday } from "@/lib/lab-time";
import { getAppSession, requireWorkspace } from "@/lib/session";
import { lastKind, patientKind, sameDrawNotice, suggestCode, type IntakeDraw, type TubeResult } from "@/lib/study-intake";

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
const STAFF = [{ userId: "example-staff", name: "Demo Operator", kind: "lab_staff" as const }];
function readLabel(text: string) {
  fireEvent.change(screen.getByLabelText("Label text"), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Use this ID" }));
  // Step 4 (0065): Confirm waits for the tube's conditions; every tube read here has them.
  const conditions = screen.queryByLabelText("Conditions");
  if (conditions) fireEvent.change(conditions, { target: { value: "Vehicle" } });
}
function confirmPending(code: string) {
  readLabel(code);
  fireEvent.click(screen.getByLabelText(/Day pending/));
  fireEvent.click(screen.getByRole("button", { name: /^Confirm( |$)/ }));
}
const finished = () => screen.findByRole("heading", { name: "Tube saved" });
// Step 4 (0065) for a tube read with "Use suggested" (readLabel types them itself).
const typeConditions = () => fireEvent.change(screen.getByLabelText("Conditions"), { target: { value: "Vehicle" } });
// The comment's live region: always on the page, empty until "Saved".
const liveRegion = (scope: HTMLElement) => scope.querySelector<HTMLElement>("[data-comment-status]")!;
const tube = (extra: Partial<TubeResult> = {}): TubeResult => ({ patient: "SYN-001", day: 21, patientCreated: false, visitCreated: true, visitId: "v-1",
  receivedOn: "2099-03-22", token: null, issue: null, requestedFor: [], readBack: true, storedCode: "SYN-001", ...extra });

describe("1. a clear end after recording", () => {
  it("shows Tube saved with what was recorded, hides the label field, and offers Receive the next tube and Open <code>", async () => {
    const receive = vi.fn().mockResolvedValue({ ok: true, message: "SYN-001 · day 21", tube: tube({ requestedFor: ["partner_centre"] }) });
    render(<ReceiveTube client={CEDAR} orders={[]} patients={[{ code: "SYN-001", days: [0, 7, 14], pending: 0 }]} receive={receive} today="2099-03-22" />);
    readLabel("SYN-001");
    fireEvent.change(screen.getByLabelText("Day of the visit"), { target: { value: "21" } });
    fireEvent.click(screen.getByRole("button", { name: /^Confirm( |$)/ }));
    const heading = await finished();
    await waitFor(() => expect(heading).toHaveFocus());
    const done = heading.closest("section")!;
    expect(within(done).getByText("Patient").nextSibling).toHaveTextContent("SYN-001");
    expect(within(done).getByText("Day").nextSibling).toHaveTextContent("21");
    expect(within(done).getByText("Received").nextSibling).toHaveTextContent("2099-03-22");
    expect(within(done).getByText("Requested for").nextSibling).toHaveTextContent("Partner centre");
    // No second reception by accident: the label field and its buttons are gone while this is shown.
    expect(screen.queryByLabelText("Label text")).toBeNull();
    expect(screen.queryByRole("button", { name: "Use this ID" })).toBeNull();
    expect(screen.queryByText(/Last recorded/)).toBeNull();
    const again = within(done).getByRole("button", { name: "Receive the next tube" });
    expect(again).toHaveClass("button");
    expect(again).not.toHaveClass("secondary");
    const open = within(done).getByRole("link", { name: "Open SYN-001" });
    expect(open).toHaveAttribute("href", "/patients/SYN-001?client=example-cedar");
    expect(open).toHaveClass("button", "secondary");
    expect(done.querySelectorAll(".button:not(.secondary)")).toHaveLength(1);

    fireEvent.click(again);
    expect(screen.queryByRole("heading", { name: "Tube saved" })).toBeNull();
    expect(screen.getByLabelText("Label text")).toHaveValue("");
    // The first field of the label area: Patient or Donor (Patient, the kind of this client's last reception).
    expect(screen.getByRole("radio", { name: "Patient" })).toHaveFocus();
  });

  // A3-18: a donor's tube has no day (no Day pending to choose; the receipt says No day (donor)).
  it("names a donor as a donor with no day and a pending day as pending; no Open link when the stored code could not be read", async () => {
    const receive = vi.fn()
      .mockResolvedValueOnce({ ok: true, message: "Donor-07 · no day", tube: tube({ patient: "Donor-07", storedCode: "Donor-07", day: null }) })
      .mockResolvedValueOnce({ ok: true, message: "Tube saved · day pending", tube: tube({ patient: null, storedCode: null, readBack: false, requestedFor: null, day: null }) });
    render(<ReceiveTube client={CEDAR} orders={[]} patients={[]} receive={receive} today="2099-03-22" />);
    readLabel("Donor-07");
    fireEvent.click(screen.getByRole("button", { name: /^Confirm( |$)/ }));
    const done = (await finished()).closest("section")!;
    expect(within(done).getByText("Donor").nextSibling).toHaveTextContent("Donor-07");
    expect(within(done).getByText("Day").nextSibling).toHaveTextContent("No day (donor)");
    expect(within(done).getByRole("link", { name: "Open Donor-07" })).toBeVisible();
    fireEvent.click(within(done).getByRole("button", { name: "Receive the next tube" }));
    confirmPending("P-91");
    const unread = (await finished()).closest("section")!;
    expect(unread).toHaveTextContent("The tube was saved. Its stored patient code could not be read back.");
    expect(within(unread).getByText("Day").nextSibling).toHaveTextContent("Pending");
    expect(within(unread).queryByRole("link", { name: /^Open/ })).toBeNull();
  });

  it("an error keeps the label area on screen with its review (nothing is finished)", async () => {
    const receive = vi.fn().mockResolvedValue({ ok: false, error: "The patient code is not an Atlas bridge code" });
    render(<ReceiveTube client={CEDAR} orders={[]} patients={[]} receive={receive} today="2099-03-22" />);
    confirmPending("SYN-001");
    expect(await screen.findByRole("alert")).toHaveTextContent("The patient code is not an Atlas bridge code");
    expect(screen.queryByRole("heading", { name: "Tube saved" })).toBeNull();
    expect(screen.getByText("Patient SYN-001")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Type it" }));
    expect(screen.getByLabelText("Label text")).toHaveValue("SYN-001");
  });

  it("says before Confirm that the draw was already received today, for a dated draw and a pending one", async () => {
    const today = "2099-03-22";
    const draws: IntakeDraw[] = [{ code: "SYN-001", day: 21, receivedOn: today }, { code: "P-91", day: null, receivedOn: today }, { code: "SYN-002", day: 14, receivedOn: "2099-03-15" }];
    render(<ReceiveTube client={CEDAR} orders={[]} patients={[{ code: "SYN-001", days: [21], pending: 0 }]} draws={draws} receive={vi.fn()} today={today} />);
    readLabel("syn-001");
    fireEvent.change(screen.getByLabelText("Day of the visit"), { target: { value: "14" } });
    expect(screen.queryByText(/Already received/)).toBeNull();
    fireEvent.change(screen.getByLabelText("Day of the visit"), { target: { value: "21" } });
    expect(screen.getByText("Already received today: this records a second tube of the same draw.")).toBeVisible();
    expect(screen.getByRole("button", { name: /^Confirm( |$)/ })).toBeEnabled(); // possible, on purpose
    fireEvent.click(screen.getByRole("button", { name: "Type it" }));
    readLabel("P-91");
    expect(screen.queryByText(/Already received/)).toBeNull();
    fireEvent.click(screen.getByLabelText(/Day pending/));
    expect(screen.getByText("Already received today: this records a second tube of the same draw.")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Type it" }));
    // Another reception date typed: the pending draw of today is not the same draw.
    fireEvent.change(screen.getByLabelText("Reception date"), { target: { value: "2099-03-21" } });
    readLabel("P-91");
    fireEvent.click(screen.getByLabelText(/Day pending/));
    expect(screen.queryByText(/Already received/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Type it" }));
    readLabel("SYN-002");
    fireEvent.change(screen.getByLabelText("Day of the visit"), { target: { value: "14" } });
    expect(screen.getByText("Already received on 2099-03-15: this records a second tube of the same draw.")).toBeVisible();
    expect(sameDrawNotice("SYN-009", 1, draws, today, today)).toBeNull();
  });

  it("with the demo store, a draw recorded on this screen is known at once for the next tube", async () => {
    const intake = await getClientIntake(CEDAR);
    render(<ReceiveTube client={CEDAR} orders={[]} patients={intake.patients} draws={intake.draws} receive={receiveTubeAction} />);
    confirmPending("P-93");
    fireEvent.click((await screen.findByRole("button", { name: "Receive the next tube" })));
    readLabel("P-93");
    fireEvent.click(screen.getByLabelText(/Day pending/));
    expect(screen.getByText("Already received today: this records a second tube of the same draw.")).toBeVisible();
    expect((await getClientIntake(CEDAR)).draws).toContainEqual({ code: "P-93", day: null, receivedOn: labToday() });
  });
});

describe("2. Patient or Donor first, then a suggested number", () => {
  it("derives the kind from the code's prefix: Donor in any case is a donor, anything else a patient", () => {
    for (const code of ["Donor-07", "DONOR-1", "donor12"]) expect(patientKind(code)).toBe("donor");
    for (const code of ["SYN-001", "Yale-012", "Donorx-1", "Dd-3"]) expect(patientKind(code)).toBe("patient");
    expect(lastKind([])).toBeNull();
    expect(lastKind([{ code: "SYN-001", day: 0, receivedOn: null }, { code: "Donor-3", day: null, receivedOn: null }])).toBe("donor");
  });

  it("suggests the most used prefix of that kind with the highest number plus one, keeping the zero padding", () => {
    const codes = ["SYN-001", "SYN-003", "Yale-012", "Donor-09", "donor-24", "Donor-3"];
    expect(suggestCode("patient", codes)).toBe("SYN-004");
    expect(suggestCode("donor", codes)).toBe("Donor-25");
    expect(suggestCode("patient", ["SYN-099", "SYN-001"])).toBe("SYN-100");
    expect(suggestCode("donor", ["Donor-09", "Donor-10"])).toBe("Donor-11");
    expect(suggestCode("donor", ["SYN-001"])).toBeNull();
    expect(suggestCode("patient", [])).toBeNull();
  });

  it("no history: no kind chosen and no suggestion; the placeholder shows the pattern of the kind", () => {
    render(<ReceiveTube client={CEDAR} orders={[]} patients={[]} draws={[]} receive={vi.fn()} today="2099-03-22" />);
    const kind = screen.getByRole("radiogroup", { name: "Patient or donor" });
    expect(within(kind).getAllByRole("radio").map(radio => (radio as HTMLInputElement).checked)).toEqual([false, false]);
    expect(screen.queryByRole("button", { name: /^Use suggested/ })).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "Donor" }));
    expect(screen.queryByRole("button", { name: /^Use suggested/ })).toBeNull();
    expect(screen.getByLabelText("Label text")).toHaveAttribute("placeholder", "e.g. Donor-1");
    fireEvent.click(screen.getByRole("radio", { name: "Patient" }));
    expect(screen.getByLabelText("Label text")).toHaveAttribute("placeholder", "e.g. Yale-012");
  });

  it("preselects the kind of the client's last reception and suggests its next code, one click to the same confirm step", async () => {
    const patients = [{ code: "SYN-001", days: [0], pending: 0 }, { code: "Donor-24", days: [], pending: 1 }];
    const draws: IntakeDraw[] = [{ code: "SYN-001", day: 0, receivedOn: "2099-03-01" }, { code: "Donor-24", day: null, receivedOn: "2099-03-02" }];
    const receive = vi.fn().mockResolvedValue({ ok: true, message: "Donor-25 · day pending", tube: tube({ patient: "Donor-25", storedCode: "Donor-25", day: null }) });
    render(<ReceiveTube client={CEDAR} orders={[]} patients={patients} draws={draws} receive={receive} today="2099-03-22" />);
    expect(screen.getByRole("radio", { name: "Donor" })).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "Use suggested: Donor-25" }));
    expect(screen.getByText("Donor Donor-25")).toBeVisible();
    typeConditions();
    fireEvent.click(screen.getByRole("button", { name: /^Confirm( |$)/ }));
    await finished();
    expect(receive).toHaveBeenCalledWith(expect.objectContaining({ patient: "Donor-25", day: null }));
    fireEvent.click(screen.getByRole("button", { name: "Receive the next tube" }));
    fireEvent.click(screen.getByRole("radio", { name: "Patient" }));
    expect(screen.getByRole("button", { name: "Use suggested: SYN-002" })).toBeVisible();
  });

  it("typing wins over the suggestion, and a code against the chosen kind is not refused: the confirm step says so", () => {
    const patients = [{ code: "Donor-24", days: [], pending: 1 }];
    const draws: IntakeDraw[] = [{ code: "Donor-24", day: null, receivedOn: "2099-03-02" }];
    const receive = vi.fn();
    render(<ReceiveTube client={CEDAR} orders={[]} patients={patients} draws={draws} receive={receive} today="2099-03-22" />);
    fireEvent.change(screen.getByLabelText("Label text"), { target: { value: "SYN-005" } });
    expect(screen.queryByRole("button", { name: /^Use suggested/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Use this ID" }));
    expect(screen.getByText("Patient SYN-005")).toBeVisible();
    expect(screen.getByText("Read as a patient")).toBeVisible();
    fireEvent.click(screen.getByLabelText(/Day pending/));
    typeConditions();
    expect(screen.getByRole("button", { name: /^Confirm( |$)/ })).toBeEnabled();
  });

  it("the panel passes the client's draws: the demo client's last reception is a patient", async () => {
    render(<ReceiveTubePanel intake={await getClientIntake(CEDAR)} />);
    expect(screen.getByRole("radio", { name: "Patient" })).toBeChecked();
    expect(screen.getByRole("button", { name: "Use suggested: SYN-005" })).toBeVisible();
  });
});

describe("3. comments, on the patient page and once on Receive a tube", () => {
  it("each tube on the patient page has Comments with its hint, 280 characters, one line growing to three, and its own Save", async () => {
    const overview = (await getPatientOverview(CEDAR, "SYN-002"))!;
    render(<PatientTimeline overview={overview} requesters={STAFF} />);
    const day7 = screen.getByRole("heading", { name: "D7" }).closest("li")!;
    const field = within(day7).getByLabelText("Comments");
    expect(field.tagName).toBe("TEXTAREA");
    expect(field).toHaveAttribute("maxLength", "280");
    expect(field).toHaveAttribute("rows", "1");
    expect(field).toHaveAccessibleDescription("No names or record numbers.");
    fireEvent.change(field, { target: { value: "a\nb\nc\nd" } });
    expect(field).toHaveAttribute("rows", "3");
    expect(within(day7).getByRole("button", { name: "Save" })).toHaveClass("button", "secondary");
    expect(screen.getAllByLabelText("Comments")).toHaveLength(overview.visits.length);
  });

  it("Save stores the comment, says Saved, and shows who wrote it and when; the page shows it on the next read", async () => {
    const overview = (await getPatientOverview(CEDAR, "SYN-002"))!;
    const view = render(<PatientTimeline overview={overview} requesters={STAFF} />);
    const day7 = screen.getByRole("heading", { name: "D7" }).closest("li")!;
    fireEvent.click(within(day7).getByText("Add a comment"));
    fireEvent.change(within(day7).getByLabelText("Comments"), { target: { value: "  Cap loose on arrival  " } });
    fireEvent.click(within(day7).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(liveRegion(day7)).toHaveTextContent("Saved"));
    expect(within(day7).getByText(/^Demo Operator · /)).toBeVisible();
    expect(within(day7).getByLabelText("Comments")).toHaveValue("Cap loose on arrival");
    view.unmount();

    const again = (await getPatientOverview(CEDAR, "SYN-002"))!;
    const stored = again.visits.find(visit => visit.day === 7)!;
    expect(stored).toMatchObject({ comment: "Cap loose on arrival", commentBy: "example-staff", commentAt: expect.any(String) });
    render(<PatientTimeline overview={again} requesters={STAFF} />);
    const shown = screen.getByRole("heading", { name: "D7" }).closest("li")!;
    // The stored comment is a note on the tube; who wrote it and when is with its editor.
    expect(within(shown).getByText("Cap loose on arrival", { selector: "p" })).toBeVisible();
    fireEvent.click(within(shown).getByText("Edit the comment"));
    expect(within(shown).getByLabelText("Comments")).toHaveValue("Cap loose on arrival");
    expect(within(shown).getByText(/^Demo Operator · /)).toBeVisible();
  });

  it("refuses a record-number-like comment without repeating it, and sends nothing", async () => {
    const save = vi.fn();
    const overview = (await getPatientOverview(CEDAR, "SYN-002"))!;
    render(<PatientTimeline overview={overview} requesters={STAFF} saveComment={save} />);
    const day7 = screen.getByRole("heading", { name: "D7" }).closest("li")!;
    fireEvent.change(within(day7).getByLabelText("Comments"), { target: { value: "chart 1234567" } });
    fireEvent.click(within(day7).getByRole("button", { name: "Save" }));
    const alert = await within(day7).findByRole("alert");
    expect(alert).toHaveTextContent("A comment must not contain a medical record number");
    expect(alert).not.toHaveTextContent("1234567");
    expect(save).not.toHaveBeenCalled();
    // The action refuses it too (the database does, with the same sentence).
    const visit = overview.visits.find(item => item.day === 7)!.id;
    expect(await saveTubeCommentAction({ client: CEDAR.id, patient: "SYN-002", visit, comment: "chart 1234567" }))
      .toEqual({ ok: false, error: "A comment must not contain a medical record number" });
    expect(await saveTubeCommentAction({ client: CEDAR.id, patient: "SYN-002", visit, comment: "x".repeat(281) }))
      .toEqual({ ok: false, error: "A comment is 280 characters at most" });
    expect(await saveTubeCommentAction({ client: CEDAR.id, patient: "SYN-001", visit, comment: "Wrong patient" }))
      .toEqual({ ok: false, error: "That visit is not a visit of this patient." });
    expect(await saveTubeCommentAction({ client: "not-a-client", patient: "SYN-002", visit, comment: "x" }))
      .toEqual({ ok: false, error: "That visit is not valid." });
  });

  it("Receive a tube offers Add a comment once, in the finished state, and it is the patient page's comment", async () => {
    const intake = await getClientIntake(CEDAR);
    render(<ReceiveTube client={CEDAR} orders={[]} patients={intake.patients} draws={intake.draws} receive={receiveTubeAction} requesters={STAFF} />);
    expect(screen.queryByLabelText("Add a comment")).toBeNull();
    confirmPending("P-94");
    const done = (await finished()).closest("section")!;
    const field = within(done).getByLabelText("Add a comment");
    expect(field).toHaveAccessibleDescription("No names or record numbers.");
    fireEvent.change(field, { target: { value: "Label smudged" } });
    fireEvent.click(within(done).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(liveRegion(done)).toHaveTextContent("Saved"));
    const page = (await getPatientOverview(CEDAR, "P-94"))!;
    expect(page.visits[0]).toMatchObject({ comment: "Label smudged", commentBy: "example-staff" });
  });
});

// Review of U2 (2026-12-04): create-only suggestions, guarded saves, late reads dropped, the suggestion's rules, the
// comment editor, and long codes that wrap at 390 px.
describe("4. review fixes", () => {
  type Outcome = Awaited<ReturnType<typeof receiveTubeAction>>;
  const deferred = <T,>() => {
    let settle: { resolve: (value: T) => void; reject: (error: unknown) => void } = { resolve: () => {}, reject: () => {} };
    const promise = new Promise<T>((resolve, reject) => { settle = { resolve, reject }; });
    return { promise, settle: () => settle };
  };

  it("a suggested code is create-only: used meanwhile (another tab), nothing is recorded and the next code is offered", async () => {
    const intake = await getClientIntake(CEDAR);
    render(<ReceiveTube client={CEDAR} orders={[]} patients={intake.patients} draws={intake.draws} receive={receiveTubeAction} today={labToday()} />);
    fireEvent.click(screen.getByRole("button", { name: "Use suggested: SYN-005" }));
    // Another tab records SYN-005 first.
    expect(await receiveTubeAction({ client: CEDAR.id, order: null, patient: "SYN-005", day: 3 })).toMatchObject({ ok: true });
    fireEvent.click(screen.getByLabelText(/Day pending/));
    typeConditions();
    fireEvent.click(screen.getByRole("button", { name: /^Confirm( |$)/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("SYN-005 was just used for this client: nothing was recorded. The next free code is SYN-006.");
    expect(screen.queryByRole("heading", { name: "Tube saved" })).toBeNull();
    const after = await getClientIntake(CEDAR);
    expect(after.patients.find(patient => patient.code === "SYN-005")).toEqual({ code: "SYN-005", days: [3], pending: 0 });
    fireEvent.click(screen.getByRole("button", { name: "Use suggested: SYN-006" }));
    expect(screen.getByText("Patient SYN-006")).toBeVisible();
    fireEvent.click(screen.getByLabelText(/Day pending/));
    typeConditions();
    fireEvent.click(screen.getByRole("button", { name: /^Confirm( |$)/ }));
    expect(within((await finished()).closest("section")!).getByText("Patient").nextSibling).toHaveTextContent("SYN-006");
  });

  it("only the suggestion is create-only: a typed code of a known patient is a reception as before", async () => {
    const receive = vi.fn().mockResolvedValue({ ok: true, message: "SYN-001 · day pending", tube: tube({ day: null }) });
    const patients = [{ code: "SYN-001", days: [0], pending: 0 }];
    render(<ReceiveTube client={CEDAR} orders={[]} patients={patients} draws={[{ code: "SYN-001", day: 0, receivedOn: "2099-03-01" }]} receive={receive} today="2099-03-22" />);
    fireEvent.click(screen.getByRole("button", { name: "Use suggested: SYN-002" }));
    fireEvent.click(screen.getByLabelText(/Day pending/));
    typeConditions();
    fireEvent.click(screen.getByRole("button", { name: /^Confirm( |$)/ }));
    await finished();
    expect(receive).toHaveBeenLastCalledWith(expect.objectContaining({ patient: "SYN-002", createOnly: true }));
    fireEvent.click(screen.getByRole("button", { name: "Receive the next tube" }));
    confirmPending("SYN-001");
    await finished();
    expect(receive.mock.lastCall![0]).not.toHaveProperty("createOnly");
    // The action passes it on, and the store refuses an existing code for it, before anything is recorded.
    await expect(receiveTube(CEDAR.id, { patient: "syn-001", day: null, orderCode: null, createOnly: true }))
      .rejects.toThrow("SYN-001 was just used for this client: nothing was recorded. The next free code is SYN-005.");
    expect(await receiveTubeAction({ client: CEDAR.id, order: null, patient: "SYN-002", day: null, createOnly: true }))
      .toEqual({ ok: false, error: "SYN-002 was just used for this client: nothing was recorded. The next free code is SYN-005.", suggested: "SYN-005" });
  });

  it("while a tube saves, Confirm cannot be pressed again and no new label is taken; the review stays with Saving...", async () => {
    const answer = deferred<Outcome>();
    const receive = vi.fn(() => answer.promise);
    render(<ReceiveTube client={CEDAR} orders={[]} patients={[]} receive={receive} today="2099-03-22" />);
    readLabel("P-91");
    fireEvent.click(screen.getByLabelText(/Day pending/));
    const confirm = screen.getByRole("button", { name: /^Confirm( |$)/ });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    const saving = screen.getByRole("button", { name: "Saving..." });
    expect(saving).toBe(confirm);
    expect(saving).toBeDisabled();
    fireEvent.click(saving);
    expect(receive).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Patient P-91")).toBeVisible();
    expect(screen.getByRole("button", { name: "Type it" })).toBeDisabled();
    expect(screen.getByLabelText(/Day pending/)).toBeDisabled();
    expect(screen.queryByLabelText("Label text")).toBeNull();
    expect(screen.queryByRole("button", { name: "Use this ID" })).toBeNull();
    await act(async () => { answer.settle().resolve({ ok: false, error: "The requester must be lab staff or a live client member" }); });
    // The error, with the review intact: the same label, Day pending still chosen, Confirm back.
    expect(screen.getByRole("alert")).toHaveTextContent("The requester must be lab staff or a live client member");
    expect(screen.getByText("Patient P-91")).toBeVisible();
    expect(screen.getByLabelText(/Day pending/)).toBeChecked();
    expect(screen.getByRole("button", { name: /^Confirm( |$)/ })).toBeEnabled();
  });

  it("a late photo answer never replaces the label under review, nor reopens a review after Change ID", async () => {
    const photo = () => new File([new Uint8Array([1, 2, 3])], "label.jpg", { type: "image/jpeg" });
    const reads = [deferred<{ text: string }>(), deferred<{ text: string }>(), deferred<{ text: string }>()];
    let call = 0;
    const readPhoto = vi.fn(() => reads[call++].promise);
    render(<ReceiveTube client={CEDAR} orders={[]} patients={[]} receive={vi.fn()} today="2099-03-22" readPhoto={readPhoto as never} />);
    // 1. typed while the photo is read: the typed label stays under review.
    fireEvent.change(screen.getByLabelText("Label photo"), { target: { files: [photo()] } });
    await waitFor(() => expect(readPhoto).toHaveBeenCalledTimes(1));
    readLabel("SYN-002");
    await act(async () => { reads[0].settle().resolve({ text: "P-77" }); });
    expect(screen.getByText("Patient SYN-002")).toBeVisible();
    expect(screen.queryByText("Patient P-77")).toBeNull();
    // 2. Change ID while a second photo is read: its answer does not reopen a review.
    fireEvent.click(screen.getByRole("button", { name: "Type it" }));
    fireEvent.change(screen.getByLabelText("Label photo"), { target: { files: [photo()] } });
    await waitFor(() => expect(readPhoto).toHaveBeenCalledTimes(2));
    fireEvent.change(screen.getByLabelText("Label text"), { target: { value: "SYN-00" } });
    await act(async () => { reads[1].settle().resolve({ text: "P-78" }); });
    expect(screen.queryByText("Patient P-78")).toBeNull();
    expect(screen.getByLabelText("Label text")).toHaveValue("SYN-00");
    expect(screen.getByRole("button", { name: "Photo (optional)" })).toBeEnabled();
    // 3. the current read still works.
    fireEvent.change(screen.getByLabelText("Label photo"), { target: { files: [photo()] } });
    await act(async () => { reads[2].settle().resolve({ text: "P-79" }); });
    expect(screen.getByText("Patient P-79")).toBeVisible();
  });

  it("a late barcode answer after Stop camera or a typed label is dropped", async () => {
    const detected = deferred<{ rawValue: string }[]>();
    const track = { stop: vi.fn() };
    class Detector { static getSupportedFormats = async () => ["qr_code"]; detect = () => detected.promise; }
    vi.stubGlobal("BarcodeDetector", Detector);
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [track] }) } });
    const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    try {
      render(<ReceiveTube client={CEDAR} orders={[]} patients={[]} receive={vi.fn()} today="2099-03-22" />);
      fireEvent.click(await screen.findByRole("button", { name: "Scan barcode" }));
      fireEvent.click(await screen.findByRole("button", { name: "Stop camera" }));
      await act(async () => { detected.settle().resolve([{ rawValue: "P-80" }]); });
      expect(screen.queryByText("Patient P-80")).toBeNull();
      expect(screen.getByLabelText("Label text")).toBeVisible();
    } finally {
      play.mockRestore();
      vi.unstubAllGlobals();
      Reflect.deleteProperty(navigator, "mediaDevices");
    }
  });

  it("the suggestion: archived codes are taken, the prefix comes from live patients only, and the reader must accept it", () => {
    expect(suggestCode("patient", ["SYN-001", "SYN-003"], ["SYN-005"])).toBe("SYN-006");
    expect(suggestCode("patient", ["SYN-001"], ["OLD-001", "OLD-002", "OLD-003"])).toBe("SYN-002");
    expect(suggestCode("patient", [], ["SYN-004"])).toBeNull();
    // A code the label reader refuses (record-number-like) is never offered.
    expect(suggestCode("patient", ["SYN-999999"])).toBeNull();
    // 0051 (line 55, admin.is_atlas_bridge_code: p_code !~ '^[Dd]-'): the single letter D is a donor, as Donor is.
    for (const code of ["D-24", "d-3", "D07"]) expect(patientKind(code)).toBe("donor");
    // The standard name (2026-12-04): a donor is offered as Donor-<n>, never D-<n> (the bridge refuses D).
    expect(suggestCode("donor", ["D-07", "D-08", "SYN-001"])).toBe("Donor-9");
    expect(suggestCode("patient", ["D-07", "D-08"])).toBeNull();
  });

  it("the intake gives the archived codes, and the panel never suggests one", async () => {
    const intake = await getClientIntake(CEDAR);
    render(<ReceiveTube client={CEDAR} orders={[]} patients={intake.patients} draws={intake.draws} archived={["SYN-005", "SYN-006"]} receive={vi.fn()} today="2099-03-22" />);
    expect(screen.getByRole("button", { name: "Use suggested: SYN-007" })).toBeVisible();
    expect(intake.archived).toEqual([]);
  });

  it("the comment editor keeps newer typing, keeps focus on Save, and announces Saved in a live region", async () => {
    const answer = deferred<{ ok: true; comment: string; commentBy: string; commentAt: string }>();
    const save = vi.fn(() => answer.promise);
    const overview = (await getPatientOverview(CEDAR, "SYN-002"))!;
    render(<PatientTimeline overview={overview} requesters={STAFF} saveComment={save} />);
    const day7 = screen.getByRole("heading", { name: "D7" }).closest("li")!;
    fireEvent.click(within(day7).getByText("Add a comment"));
    const status = liveRegion(day7);
    expect(status).toHaveAttribute("aria-live", "polite");
    expect(status).toHaveTextContent("");
    const field = within(day7).getByLabelText("Comments");
    const button = within(day7).getByRole("button", { name: "Save" });
    fireEvent.change(field, { target: { value: " Cap loose " } });
    button.focus();
    fireEvent.click(button);
    // Saving: the button stays focusable (aria-disabled, never disabled) and a second press sends nothing.
    expect(button).toHaveAttribute("aria-disabled", "true");
    expect(button).not.toBeDisabled();
    fireEvent.click(button);
    expect(save).toHaveBeenCalledTimes(1);
    fireEvent.change(field, { target: { value: " Cap loose, label smudged" } });
    await act(async () => { answer.settle().resolve({ ok: true, comment: "Cap loose", commentBy: "example-staff", commentAt: "2099-03-01T15:00:00Z" }); });
    expect(field).toHaveValue(" Cap loose, label smudged");
    expect(button).toHaveFocus();
    expect(status).toHaveTextContent("Saved");
    expect(within(day7).getByText(/^Demo Operator · /)).toBeVisible();
    // When the field still holds what was sent, it takes the stored (trimmed) text.
    save.mockResolvedValueOnce({ ok: true, comment: "Cap loose, label smudged", commentBy: "example-staff", commentAt: "2099-03-01T15:05:00Z" });
    fireEvent.click(button);
    await waitFor(() => expect(field).toHaveValue("Cap loose, label smudged"));
    expect(save).toHaveBeenCalledTimes(2);
  });

  it("long codes wrap anywhere at 390 px: the review, the finished state with its Open link, and the patient page heading", async () => {
    const long = `Synthetic-${"0".repeat(5)}1`;
    const receive = vi.fn().mockResolvedValue({ ok: true, message: `${long} · day pending`, tube: tube({ patient: long, storedCode: long, day: null }) });
    render(<ReceiveTube client={CEDAR} orders={[]} patients={[]} receive={receive} today="2099-03-22" />);
    // The label text is shown only when it differs from the name read (2026-12-04): written with an underscore here.
    readLabel(long.replace("-", "_"));
    expect(screen.getByText(`Patient ${long}`)).toHaveClass(styles.wrap);
    expect(screen.getByText(long.replace("-", "_"), { selector: "span" })).toHaveClass(styles.wrap);
    fireEvent.click(screen.getByLabelText(/Day pending/));
    fireEvent.click(screen.getByRole("button", { name: /^Confirm( |$)/ }));
    const done = (await finished()).closest("section")!;
    expect(done).toHaveClass(styles.wrap);
    expect(within(done).getByRole("link", { name: `Open ${long}` })).toHaveClass(styles.wrap);
    const css = readFileSync(resolve(process.cwd(), "src/components/study.module.css"), "utf8");
    expect(css).toMatch(/\n\.wrap \{[^}]*overflow-wrap: anywhere;/);
    render(await PatientPage({ params: Promise.resolve({ pseudonym: "SYN-002" }), searchParams: Promise.resolve({ client: CEDAR.id }) }));
    expect(screen.getByRole("heading", { level: 1, name: "SYN-002" })).toHaveClass(styles.wrap);
  });
});
