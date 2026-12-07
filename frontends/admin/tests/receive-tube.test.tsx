// "Receive a tube" (0045, 0047): a client's tube label with the patient ID only goes to the confirm step's day picker (the
// label's day, else empty with "Use suggested: <the patient's next day>", or Day pending), and Confirm creates the
// client's patient and the tube (visit) in this browser's demo store, with no study; the client's patients panel and
// "Last recorded" follow. Synthetic data only.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { cookies } from "next/headers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readLabelPhotoAction, receiveTubeAction } from "@/app/(workspace)/receive/actions";
import ReceiveTubeRedirect from "@/app/(workspace)/studies/[code]/receive/page";
import StudyPage from "@/app/(workspace)/studies/[code]/page";
import { ReceiveTube } from "@/components/receive-tube";
import { ReceiveTubePanel } from "@/components/receive-tube-panel";
import { readAtlasStatus } from "@/lib/data/atlas-status";
import { getClientIntake } from "@/lib/data/study-intake";
import { demoSession } from "@/lib/demo";
import { getEnvironment } from "@/lib/environment";
import { getAppSession, requireWorkspace } from "@/lib/session";
import { suggestDay, tubeMessage, usualGap, type TubeResult } from "@/lib/study-intake";

vi.mock("next/headers", () => ({ cookies: vi.fn(), headers: vi.fn() }));
vi.mock("@/lib/environment", () => ({ getEnvironment: vi.fn() }));
vi.mock("@/lib/data/atlas-status", () => ({ readAtlasStatus: vi.fn(() => ({ readable: false })) }));
vi.mock("@/lib/session", () => ({ getAppSession: vi.fn(), requireWorkspace: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: vi.fn() }));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("not-found"); }, redirect: (url: string) => { throw new Error(`redirect:${url}`); } }));
vi.mock("@/lib/action-redirect", () => ({ redirectAfterAction: async (url: string) => { throw new Error(`redirect:${url}`); } }));

const jar = new Map<string, string>();
beforeEach(() => {
  vi.clearAllMocks(); jar.clear();
  vi.mocked(getEnvironment).mockReturnValue({ mock: true, url: "", anonKey: "" });
  vi.mocked(getAppSession).mockResolvedValue(demoSession);
  vi.mocked(requireWorkspace).mockResolvedValue(demoSession);
  vi.mocked(cookies).mockResolvedValue({ get: (name: string) => jar.has(name) ? { value: jar.get(name) } : undefined, set: (name: string, value: string) => jar.set(name, value) } as never);
});

function readLabel(text: string) {
  fireEvent.change(screen.getByLabelText("Label text"), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Use this ID" }));
  // Step 4 (0065): Confirm waits for the tube's conditions; every tube read here has them.
  const conditions = screen.queryByLabelText("Conditions");
  if (conditions) fireEvent.change(conditions, { target: { value: "Vehicle" } });
}
// U2: the step ends in "Tube saved" (its region names the tube) instead of the label field; "Receive the next tube"
// brings the label field back.
const recorded = (name: string) => screen.findByRole("region", { name: `Recorded tube ${name}` });
const another = () => fireEvent.click(screen.getByRole("button", { name: "Receive the next tube" }));
// Step 3 of the prototype plan: the side card lists the client's tubes received today, in place of the patients list.
const todayCard = () => screen.getByRole("region", { name: "Example Cedar today" });
const CEDAR = { id: "example-cedar", name: "Example Cedar" };
const intakeOf = () => getClientIntake(CEDAR);

describe("day suggestion", () => {
  it("is the last visit day plus the client's usual gap, or empty", () => {
    const patients = [{ code: "SYN-001", days: [0, 7, 14], pending: 0 }, { code: "SYN-002", days: [0, 7], pending: 1 }, { code: "SYN-003", days: [], pending: 1 }];
    expect(usualGap(patients)).toBe(7);
    expect(suggestDay("syn-001", patients, 7).day).toBe(21);
    expect(suggestDay("SYN-003", patients, 7).day).toBeNull();
    expect(suggestDay("Yale-012", patients, 7)).toMatchObject({ day: null, note: expect.stringMatching(/new patient/i) });
    expect(usualGap([{ code: "A-1", days: [3], pending: 0 }])).toBeNull();
  });
});

describe("receive a tube (demo store)", () => {
  it("client's tube, no study: ID only → day picker → Confirm creates the patient and its tube; Day pending makes one without a day", async () => {
    const intake = (await intakeOf());
    expect(intake.usualGap).toBe(7);
    render(<ReceiveTube client={CEDAR} orders={intake.orders} patients={intake.patients} receive={receiveTubeAction} />);
    expect(screen.queryByLabelText(/study/i, { selector: "select" })).not.toBeInTheDocument(); // no study step
    expect(screen.getByLabelText("Arrived with order")).toHaveValue(""); // optional: any order of the client
    expect(intake.orders.map(order => order.code)).toEqual(expect.arrayContaining(["ORD044", "ORD047", "ORD057"]));

    // A known patient: the day field starts empty, the suggestion (last day 14 + gap 7) is one click away, and Confirm
    // waits for a day or Day pending.
    readLabel("SYN-001");
    expect(screen.getByText("Patient SYN-001")).toBeVisible();
    expect(screen.getByLabelText("Day of the visit")).toHaveValue(null);
    expect(screen.getByRole("button", { name: /^Confirm( |$)/ })).toBeDisabled();
    expect(screen.getByText("(last visit 14 + usual gap 7)")).toBeVisible();
    fireEvent.click(screen.getByRole("radio", { name: "D21 suggested" }));
    expect(screen.getByRole("radio", { name: "D21 suggested" })).toBeChecked();
    expect(screen.getByRole("button", { name: /^Confirm( |$)/ })).toBeEnabled();
    // Typing in Other drops the day button; an empty Other is no day.
    fireEvent.change(screen.getByLabelText("Day of the visit"), { target: { value: "5" } });
    expect(screen.getByRole("radio", { name: "D21 suggested" })).not.toBeChecked();
    fireEvent.change(screen.getByLabelText("Day of the visit"), { target: { value: "" } });
    expect(screen.getByRole("button", { name: /^Confirm( |$)/ })).toBeDisabled();
    fireEvent.click(screen.getByLabelText(/Day pending/));
    expect(screen.getByRole("button", { name: /^Confirm( |$)/ })).toBeEnabled();
    fireEvent.click(screen.getByLabelText(/Day pending/));
    fireEvent.change(screen.getByLabelText("Day of the visit"), { target: { value: "21" } });
    fireEvent.click(screen.getByRole("button", { name: /^Confirm( |$)/ }));
    expect(await recorded("SYN-001 · D21")).toBeVisible();

    // A new patient: no suggestion; Day pending.
    another();
    readLabel("Yale-012");
    expect(screen.getByLabelText("Day of the visit")).toHaveValue(null);
    expect(screen.queryByRole("button", { name: /Use suggested/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Confirm( |$)/ })).toBeDisabled();
    fireEvent.click(screen.getByLabelText(/Day pending/));
    fireEvent.click(screen.getByRole("button", { name: /^Confirm( |$)/ }));
    expect(await recorded("Yale-012 · Day pending")).toBeVisible();

    const after = (await intakeOf());
    expect(after.patients.find(patient => patient.code === "SYN-001")?.days).toEqual([0, 7, 14, 21]);
    expect(after.patients.find(patient => patient.code === "Yale-012")).toEqual({ code: "Yale-012", days: [], pending: 1 });
  });

  it("shows a known patient with its stored spelling, and keeps a new one as typed (dashes and spaces normalised)", async () => {
    const intake = (await intakeOf());
    render(<ReceiveTube client={CEDAR} orders={intake.orders} patients={intake.patients} receive={receiveTubeAction} />);
    readLabel("syn-002");
    expect(screen.getByText("Patient SYN-002")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Type it" }));
    readLabel("SYN 099");
    expect(screen.getByText("Patient SYN-099")).toBeVisible();
    fireEvent.click(screen.getByLabelText(/Day pending/));
    fireEvent.click(screen.getByRole("button", { name: /^Confirm( |$)/ }));
    expect(await recorded("SYN-099 · Day pending")).toBeVisible();
    expect((await intakeOf()).patients.map(patient => patient.code)).toContain("SYN-099");
  });

  // U2: the last tube's result is the step's end, in place of the label field; the next tube starts from "Receive another
  // tube", and the result is gone from then on.
  it("shows the last tube's result in place of the label field, and drops it for the next tube", async () => {
    const intake = (await intakeOf());
    render(<ReceiveTube client={CEDAR} orders={intake.orders} patients={intake.patients} receive={receiveTubeAction} />);
    readLabel("Yale-012");
    fireEvent.click(screen.getByLabelText(/Day pending/));
    fireEvent.click(screen.getByRole("button", { name: /^Confirm( |$)/ }));
    expect(await recorded("Yale-012 · Day pending")).toBeVisible();
    expect(screen.queryByLabelText("Label text")).toBeNull();
    another();
    readLabel("SYN-002");
    expect(screen.getByRole("button", { name: /^Confirm( |$)/ })).toBeVisible();
    expect(screen.queryByRole("region", { name: /^Recorded tube/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Type it" }));
    expect(screen.queryByRole("region", { name: /^Recorded tube/ })).not.toBeInTheDocument();
  });

  it("the side card lists the tubes received today after every Confirm, Day pending included, and counts the patients", async () => {
    const intake = (await intakeOf());
    render(<ReceiveTube client={CEDAR} orders={intake.orders} patients={intake.patients} receive={receiveTubeAction} />);
    expect(todayCard()).toHaveTextContent("0 tubes received · 4 patients");
    expect(within(todayCard()).getByText("No tube received today yet.")).toBeVisible();
    readLabel("syn-002");
    fireEvent.click(screen.getByLabelText(/Day pending/));
    fireEvent.click(screen.getByRole("button", { name: /^Confirm( |$)/ }));
    await recorded("SYN-002 · Day pending");
    another();
    readLabel("Yale-012");
    fireEvent.click(screen.getByLabelText(/Day pending/));
    fireEvent.click(screen.getByRole("button", { name: /^Confirm( |$)/ }));
    await recorded("Yale-012 · Day pending");
    expect(todayCard()).toHaveTextContent("2 tubes received · 5 patients");
    const today = within(todayCard()).getByRole("list", { name: "Tubes received today" });
    expect(within(today).getAllByRole("listitem").map(item => item.textContent)).toEqual(["SYN-002Day pending", "Yale-012Day pending"]);
    expect(within(today).getByRole("link", { name: "SYN-002" })).toHaveAttribute("href", "/patients/SYN-002?client=example-cedar");
    expect(within(todayCard()).getByRole("link", { name: "See all patients" })).toHaveAttribute("href", "/patients?client=example-cedar");
  });

  it("the label card says how many tubes a known patient has, and that a new one is new", async () => {
    const intake = (await intakeOf());
    render(<ReceiveTube client={CEDAR} orders={intake.orders} patients={intake.patients} receive={receiveTubeAction} />);
    readLabel("SYN-003");
    expect(screen.getByText("Known patient · 3 tubes so far")).toBeVisible();
    fireEvent.click(screen.getByRole("radio", { name: "D21 suggested" }));
    fireEvent.click(screen.getByRole("button", { name: /^Confirm( |$)/ }));
    await recorded("SYN-003 · D21");
    another();
    readLabel("SYN-003");
    expect(screen.getByText("Known patient · 4 tubes so far")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Type it" }));
    readLabel("Yale-012");
    expect(screen.getByText("New patient for Example Cedar")).toBeVisible();
  });

  it("refuses what is not a patient ID before reaching the store", async () => {
    expect(await receiveTubeAction({ client: "example-cedar", order: null, patient: "2026-01-05", day: 1 })).toMatchObject({ ok: false });
    expect(await receiveTubeAction({ client: "example-cedar", order: "ORD041", patient: "Yale-012", day: 1 })).toEqual({ ok: false, error: "Order ORD041 is not an order of this client." });
    expect(await receiveTubeAction({ client: "not-a-client", order: null, patient: "Yale-012", day: 1 })).toEqual({ ok: false, error: "Choose the client first." });
    await waitFor(async () => expect((await intakeOf()).patients.some(patient => patient.code === "Yale-012")).toBe(false));
  });
});

describe("receive a tube: who asked, what for, the reception date, the token and the file name (0051)", () => {
  const requesters = [{ userId: "example-staff", name: "Demo Operator", kind: "lab_staff" as const }, { userId: "example-requester", name: "Demo Requester", kind: "client_member" as const }];
  // U2: a tube already recorded on screen is closed with "Receive the next tube" first.
  const confirmPending = async (code: string) => {
    if (screen.queryByRole("button", { name: "Receive the next tube" })) another();
    readLabel(code);
    fireEvent.click(screen.getByLabelText(/Day pending/));
    fireEvent.click(screen.getByRole("button", { name: /^Confirm( |$)/ }));
    return recorded(`${code} · Day pending`);
  };

  it("lists the requesters of the lab and of the client, defaults the date to today and sends them all with the tube", async () => {
    const receive = vi.fn().mockResolvedValue({ ok: true, message: "SYN-001 · day 21" });
    const intake = await intakeOf();
    expect(intake.requesters?.map(person => person.name)).toEqual(expect.arrayContaining(["Demo Operator", "Demo Requester"]));
    expect(intake.requesters?.some(person => person.name === "Demo Client Admin")).toBe(false); // another client's member
    render(<ReceiveTube client={CEDAR} orders={[]} patients={intake.patients} receive={receive} requesters={requesters} today="2099-03-01" />);
    const by = screen.getByLabelText("Asked for by");
    expect(within(by).getAllByRole("option").map(option => option.textContent)).toEqual(["Not recorded", "Demo Operator", "Demo Requester"]);
    expect(within(by).getByRole("group", { name: "Example Cedar" })).toHaveTextContent("Demo Requester");
    expect(screen.getByLabelText("Reception date")).toHaveValue("2099-03-01");
    fireEvent.change(by, { target: { value: "example-requester" } });
    fireEvent.click(screen.getByLabelText("Behaviour Atlas"));
    fireEvent.click(screen.getByLabelText("Partner centre"));
    fireEvent.change(screen.getByLabelText("Partner recipient"), { target: { value: " Synthetic centre " } });
    fireEvent.change(screen.getByLabelText("Reception date"), { target: { value: "2099-02-28" } });
    readLabel("SYN-001");
    fireEvent.change(screen.getByLabelText("Day of the visit"), { target: { value: "21" } });
    fireEvent.click(screen.getByRole("button", { name: /^Confirm( |$)/ }));
    expect(await screen.findByRole("heading", { name: "Tube saved" })).toBeVisible();
    expect(receive).toHaveBeenCalledWith({ client: "example-cedar", order: null, patient: "SYN-001", day: 21, requestedBy: "example-requester",
      requestedFor: ["behaviour_atlas", "partner_centre"], partnerRecipient: "Synthetic centre", receivedOn: "2099-02-28",
      conditions: ["Vehicle"], // step 4 (0065)
      requestKey: expect.stringMatching(/^[0-9a-f-]{36}$/) }); // 0061: the confirmation's idempotency key
  });

  it("refuses a partner centre without a recipient, or with a record number, before sending anything", async () => {
    const receive = vi.fn();
    render(<ReceiveTube client={CEDAR} orders={[]} patients={[]} receive={receive} today="2099-03-01" />);
    fireEvent.click(screen.getByLabelText("Partner centre"));
    readLabel("SYN-001");
    fireEvent.click(screen.getByLabelText(/Day pending/));
    fireEvent.click(screen.getByRole("button", { name: /^Confirm( |$)/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("A partner recipient is required for a partner centre request");
    expect(await receiveTubeAction({ client: "example-cedar", order: null, patient: "SYN-001", day: 1, requestedFor: ["partner_centre"], partnerRecipient: "Centre 123 4567" }))
      .toEqual({ ok: false, error: "The partner recipient must not contain a medical record number" });
    expect(await receiveTubeAction({ client: "example-cedar", order: null, patient: "SYN-001", day: 1, receivedOn: "2099-02-30" }))
      .toEqual({ ok: false, error: "Enter the reception date as a calendar date." });
    expect(receive).not.toHaveBeenCalled();
  });

  it("after saving shows the token and the file name to copy; a second reception of the pending draw says so and keeps its date and token", async () => {
    const intake = await intakeOf();
    render(<ReceiveTube client={CEDAR} orders={[]} patients={intake.patients} receive={receiveTubeAction} />);
    fireEvent.click(screen.getByLabelText("Behaviour Atlas"));
    // Typed: the default is the day of the save (review A2), and this test's clock is not in 2099.
    fireEvent.change(screen.getByLabelText("Reception date"), { target: { value: "2099-03-01" } });
    await confirmPending("P-91");
    const receipt = screen.getByRole("region", { name: "Recorded tube P-91 · Day pending" });
    expect(receipt).not.toHaveTextContent(/D0/);
    expect(within(receipt).getByText("Received").nextSibling).toHaveTextContent("2099-03-01");
    const file = within(receipt).getByRole("group", { name: /^File name for T-[BCDFGHJKLMNPQRSTVWXZ23456789]{5}$/ });
    const token = file.getAttribute("aria-label")!.replace("File name for ", "");
    fireEvent.change(within(file).getByLabelText("Conditions"), { target: { value: "Vehicle TL0259" } });
    expect(within(file).getByLabelText("File name")).toHaveTextContent(`20990301_P91_Behaviour_Vehicle_TL0259_${token}.nd2`);
    expect(within(file).getByRole("button", { name: "Copy file name" })).toBeVisible();
    expect(screen.queryByText(/Second reception/)).toBeNull();

    // The same pending draw on the same date: the same visit and token, no new tube in the side panel.
    await confirmPending("P-91");
    const again = screen.getByRole("region", { name: "Recorded tube P-91 · Day pending" });
    expect(within(again).getByText(/^Second reception of this draw\./).closest("[role=status]")).toHaveTextContent(`Second reception of this draw. One more reception of P-91 · Day pending is recorded on the same visit: its reception date stays 2099-03-01 and it keeps its token ${token}.`);
    // A tube dated another day is not one of today's.
    expect(todayCard()).toHaveTextContent("0 tubes received");
  });

  it("says why no file name is offered for a one-letter prefix other than P, and shows only the token", async () => {
    render(<ReceiveTube client={CEDAR} orders={[]} patients={[]} receive={receiveTubeAction} today="2099-03-01" />);
    fireEvent.click(screen.getByLabelText("Behaviour Atlas"));
    await confirmPending("Q-12");
    const file = screen.getByRole("group", { name: /^File name for T-/ });
    expect(within(file).getByRole("note")).toHaveTextContent(/single letter other than P/);
    expect(within(file).queryByLabelText("Conditions")).toBeNull();
    expect(within(file).queryByRole("button", { name: "Copy file name" })).toBeNull();
  });

  it("an Atlas request for a code that is not a bridge code is refused with the reason, and nothing is recorded", async () => {
    // A prefix of more than twelve letters is not a bridge code (D-92 no longer serves here: it is stored as Donor-92,
    // a bridge code, since the standard name of 2026-12-04).
    expect(await receiveTubeAction({ client: "example-cedar", order: null, patient: "Syntheticcode-92", day: 1, requestedFor: ["behaviour_atlas"] }))
      .toEqual({ ok: false, error: "The patient code is not an Atlas bridge code" });
    expect((await intakeOf()).patients.some(patient => patient.code === "Syntheticcode-92")).toBe(false);
  });
});

// The review of 4 December 2026 (docs/integration/admin-atlas-bridge-review-screens.md).
describe("receive a tube: findings of the screens review", () => {
  // U2: a tube already recorded on screen is closed with "Receive the next tube" first.
  const confirmPending = async (code: string) => {
    if (screen.queryByRole("button", { name: "Receive the next tube" })) another();
    readLabel(code);
    fireEvent.click(screen.getByLabelText(/Day pending/));
    fireEvent.click(screen.getByRole("button", { name: /^Confirm( |$)/ }));
    return screen.findByRole("heading", { name: "Tube saved" });
  };
  const tube = (extra: Partial<TubeResult> = {}): TubeResult => ({ patient: "P-91", day: null, patientCreated: true, visitCreated: true, visitId: "v-1", receivedOn: "2099-03-01",
    token: "T-7K3QF", issue: "00000000-0000-4000-8000-000000000051", requestedFor: ["behaviour_atlas"], readBack: true, storedCode: "P-91", ...extra });

  // Review A2: the screen opened before midnight in New York, the tube saved after it: the date is the day of the save.
  it("decides the default reception date when the tube is saved, never when the screen opened", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2099-03-02T04:58:00Z")); // 23:58 on 1 March in New York
      const receive = vi.fn(receiveTubeAction);
      render(<ReceiveTube client={CEDAR} orders={[]} patients={[]} receive={receive} today="2099-03-01" />);
      fireEvent.click(screen.getByLabelText("Behaviour Atlas"));
      await confirmPending("P-91");
      const first = within(screen.getByRole("region", { name: "Recorded tube P-91 · Day pending" })).getByRole("group", { name: /^File name for / }).getAttribute("aria-label");
      expect(within(screen.getByRole("region", { name: "Recorded tube P-91 · Day pending" })).getByText("Received").nextSibling).toHaveTextContent("2099-03-01");
      vi.setSystemTime(new Date("2099-03-02T05:01:00Z")); // 00:01 on 2 March in New York
      await confirmPending("P-91");
      expect(receive).toHaveBeenLastCalledWith(expect.objectContaining({ receivedOn: null }));
      const receipt = screen.getByRole("region", { name: "Recorded tube P-91 · Day pending" });
      expect(within(receipt).getByText("Received").nextSibling).toHaveTextContent("2099-03-02");
      expect(screen.queryByText(/Second reception/)).toBeNull(); // not yesterday's visit and token
      expect(within(receipt).getByRole("group", { name: /^File name for / }).getAttribute("aria-label")).not.toBe(first);
      // A date typed by hand is sent as typed.
      fireEvent.change(screen.getByLabelText("Reception date"), { target: { value: "2099-02-27" } });
      await confirmPending("P-92");
      expect(receive).toHaveBeenLastCalledWith(expect.objectContaining({ receivedOn: "2099-02-27" }));
    } finally {
      vi.useRealTimers();
    }
  });

  // Review A3, then U2's review: B cannot be read while A is still saving (the label area waits), so A's answer is
  // only ever shown next to A.
  it("never shows a late answer for one tube next to another tube: no other label is read while one saves", async () => {
    let finish: (value: { ok: true; message: string; tube: TubeResult }) => void = () => {};
    const receive = vi.fn(() => new Promise<{ ok: true; message: string; tube: TubeResult }>(resolve => { finish = resolve; }));
    render(<ReceiveTube client={CEDAR} orders={[]} patients={[]} receive={receive} today="2099-03-01" />);
    readLabel("P-91");
    fireEvent.click(screen.getByLabelText(/Day pending/));
    fireEvent.click(screen.getByRole("button", { name: /^Confirm( |$)/ }));
    expect(screen.queryByLabelText("Label text")).toBeNull();
    expect(screen.getByText("Patient P-91")).toBeVisible();
    await act(async () => { finish({ ok: true, message: "P-91 · day pending", tube: tube() }); });
    expect(screen.getByRole("region", { name: "Recorded tube P-91 · Day pending" })).toBeVisible();
  });

  // Review A4 and S4: what the database stored could not be read back: no file name, and the page says so.
  it("offers no file name when the stored code or requests could not be read back, and says so", async () => {
    const receive = vi.fn().mockResolvedValue({ ok: true, message: "P-91 · day pending", tube: tube({ readBack: false, storedCode: null, requestedFor: null }) });
    render(<ReceiveTube client={CEDAR} orders={[]} patients={[]} receive={receive} today="2099-03-01" />);
    await confirmPending("P-91");
    const file = screen.getByRole("group", { name: "File name for T-7K3QF" });
    expect(within(file).getByRole("note")).toHaveTextContent("The stored patient code and requests of this tube could not be read back: no file name is offered.");
    expect(within(file).queryByLabelText("Conditions")).toBeNull();
    expect(screen.getByRole("region", { name: /^Recorded tube/ })).toHaveTextContent("Requested forCould not be read back");
  });

  // Review A4: the file name uses the code as stored (p-91 stored, P-91 typed): the constructor refuses p-91.
  it("builds the file name from the stored code, not the typed one", async () => {
    const receive = vi.fn().mockResolvedValue({ ok: true, message: "p-91 · day pending", tube: tube({ patient: "P-91", storedCode: "p-91" }) });
    render(<ReceiveTube client={CEDAR} orders={[]} patients={[]} receive={receive} today="2099-03-01" />);
    readLabel("P-91");
    fireEvent.click(screen.getByLabelText(/Day pending/));
    fireEvent.click(screen.getByRole("button", { name: /^Confirm( |$)/ }));
    const file = await screen.findByRole("group", { name: "File name for T-7K3QF" });
    expect(within(file).getByRole("note")).toHaveTextContent(/single letter other than P/);
    expect(within(file).queryByLabelText("Conditions")).toBeNull();
  });

  // Review A7 and S2: one rule with the patient page: no file name while the visit's Atlas request is removed.
  it("offers no file name on the receipt for a visit whose Atlas request was removed, as the patient page", async () => {
    const receive = vi.fn().mockResolvedValue({ ok: true, message: "P-91 · day pending", tube: tube({ visitCreated: false, requestedFor: ["partner_centre"] }) });
    render(<ReceiveTube client={CEDAR} orders={[]} patients={[]} receive={receive} today="2099-03-01" />);
    await confirmPending("P-91");
    const file = screen.getByRole("group", { name: "File name for T-7K3QF" });
    expect(file).toHaveTextContent("The Atlas request was removed: no file name is offered.");
    expect(within(file).queryByLabelText("Conditions")).toBeNull();
    expect(within(file).queryByRole("button", { name: "Copy file name" })).toBeNull();
  });

  // Review A8: the action accepts only a requester of the list (lab staff or a live member of this client).
  it("refuses a requester who is not lab staff or a live member of this client, before recording anything", async () => {
    expect(await receiveTubeAction({ client: "example-cedar", order: null, patient: "SYN-077", day: 1, requestedBy: "example-client-member" }))
      .toEqual({ ok: false, error: "Choose who asked for the tube from the list." });
    expect(await receiveTubeAction({ client: "example-cedar", order: null, patient: "SYN-077", day: 1, requestedBy: "texto" }))
      .toEqual({ ok: false, error: "Choose who asked for the tube from the list." });
    expect((await intakeOf()).patients.some(patient => patient.code === "SYN-077")).toBe(false);
    expect(await receiveTubeAction({ client: "example-cedar", order: null, patient: "SYN-077", day: 1, requestedBy: "example-requester" })).toMatchObject({ ok: true });
  });
});

describe("study page", () => {
  it("links to Receive a tube and the Clinical workbook of the study's client; the old study address redirects", async () => {
    render(await StudyPage({ params: Promise.resolve({ code: "STD001" }) }));
    expect(screen.getByRole("link", { name: "Receive a tube" })).toHaveAttribute("href", "/receive?client=example-cedar");
    expect(screen.getByRole("link", { name: "Clinical workbook" })).toHaveAttribute("href", "/clients/example-cedar/clinical");
    await expect(ReceiveTubeRedirect({ params: Promise.resolve({ code: "STD002" }) })).rejects.toThrow("redirect:/receive?client=example-cedar");
    await expect(ReceiveTubeRedirect({ params: Promise.resolve({ code: "STD999" }) })).rejects.toThrow("not-found");
  });

  it("filters to marked Atlas codes with their visit's token and the Atlas's status of it (0051)", async () => {
    const now = new Date().toISOString();
    vi.mocked(readAtlasStatus).mockReturnValueOnce({ readable: true, writtenAt: now, registryReadAt: null, rows: {
      "T-7K3QF": { movies: 3, positions: 9, ready: 2, pending: 1, excluded: 0, sentBack: 0, toReview: 0 },
    } });
    render(await StudyPage({ params: Promise.resolve({ code: "STD001" }), searchParams: Promise.resolve({ atlas: "1" }) }));
    expect(screen.getByRole("link", { name: "Atlas" })).toHaveAttribute("aria-current", "page");
    expect(readAtlasStatus).toHaveBeenCalledWith([
      { key: "SYN-001-D0", token: "T-7K3QF", issue: "00000000-0000-4000-8000-000000000051" },
      { key: "SYN-002-D7", token: "T-B2C4D", issue: "00000000-0000-4000-8000-000000000052" },
    ]);
    const codes = screen.getByRole("list", { name: "Atlas codes" });
    expect(within(codes).getAllByRole("listitem").map(item => item.textContent)).toEqual([
      "SYN-001-D0 · T-7K3QF · 3 movies (1 pending) · 9 positions", "SYN-002-D7 · T-B2C4D · Not seen by the Atlas yet"]);
    expect(screen.getByRole("status")).toHaveTextContent("The Atlas has not read the registry since an unknown time");
    expect(screen.queryByRole("table", { name: "Coverage" })).toBeNull();
  });

  it("does not read the Atlas's status file without the Atlas filter", async () => {
    render(await StudyPage({ params: Promise.resolve({ code: "STD001" }) }));
    expect(readAtlasStatus).not.toHaveBeenCalled();
  });
});

describe("Photo (optional)", () => {
  it("is shown only when the server has a vision model (a local URL or an OpenAI key, and a model); what it read goes to the same confirm step", async () => {
    const intake = await intakeOf();
    const takePhoto = async (env: Record<string, string>, mock = false) => {
      for (const name of ["LABEL_VISION_URL", "LABEL_VISION_API_KEY", "LABEL_VISION_MODEL"]) vi.stubEnv(name, env[name] ?? "");
      vi.mocked(getEnvironment).mockReturnValue({ mock, url: "", anonKey: "" });
      const view = render(<ReceiveTubePanel intake={intake} />);
      expect(screen.getByRole("heading", { name: "Tube label" })).toBeVisible();
      const shown = screen.queryByRole("button", { name: "Photo (optional)" }) !== null;
      view.unmount();
      return shown;
    };
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await takePhoto({})).toBe(false);
    expect(await takePhoto({ LABEL_VISION_API_KEY: "fake" })).toBe(false); // no model
    expect(await takePhoto({ LABEL_VISION_URL: "http://127.0.0.1:9/v1/chat/completions" })).toBe(false); // no model
    expect(await takePhoto({ LABEL_VISION_URL: "http://127.0.0.1:9/v1/chat/completions", LABEL_VISION_MODEL: "synthetic-vision" })).toBe(true);
    expect(await takePhoto({ LABEL_VISION_API_KEY: "fake", LABEL_VISION_MODEL: "synthetic-vision" })).toBe(true);
    vi.unstubAllEnvs();
    vi.mocked(getEnvironment).mockReturnValue({ mock: true, url: "", anonKey: "" });

    const readPhoto = vi.fn().mockResolvedValue({ text: "Yale-012" });
    render(<ReceiveTube client={CEDAR} orders={[]} patients={[]} receive={vi.fn()} readPhoto={readPhoto} />);
    fireEvent.change(screen.getByLabelText("Label photo"), { target: { files: [new File([new Uint8Array([1, 2, 3])], "label.jpg", { type: "image/jpeg" })] } });
    expect(await screen.findByText("Patient Yale-012")).toBeVisible();
    expect(screen.getByLabelText("Day of the visit")).toBeVisible();
    expect((readPhoto.mock.calls[0][0] as FormData).get("image")).toBeInstanceOf(File);
  });

  it("the demo shows it without a vision model and reads every photo as an example ID, sending it nowhere", async () => {
    for (const name of ["LABEL_VISION_URL", "LABEL_VISION_API_KEY", "LABEL_VISION_MODEL"]) vi.stubEnv(name, "");
    const fetch = vi.spyOn(globalThis, "fetch");
    render(<ReceiveTubePanel intake={await intakeOf()} />);
    expect(screen.getByRole("button", { name: "Use this ID" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Photo (optional)" })).toBeVisible();
    const form = new FormData();
    form.set("image", new File([new Uint8Array([1, 2, 3])], "label.jpg", { type: "image/jpeg" }));
    expect(await readLabelPhotoAction(form)).toEqual({ text: "SYN-001" });
    expect(fetch).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
  });

  it("says a photo still over 5 MB is too big, without sending it", async () => {
    const readPhoto = vi.fn();
    render(<ReceiveTube client={CEDAR} orders={[]} patients={[]} receive={vi.fn()} readPhoto={readPhoto} />);
    fireEvent.change(screen.getByLabelText("Label photo"), { target: { files: [new File([new Uint8Array(5 * 1024 * 1024 + 1)], "big.jpg", { type: "image/jpeg" })] } });
    expect(await screen.findByText(/The photo must be 5 MB at most/)).toBeVisible();
    expect(readPhoto).not.toHaveBeenCalled();
  });
});

// Round 2 of the screens review (docs/integration/admin-atlas-bridge-review-screens.md, decisions FIX).
describe("receive a tube: screens review round 2", () => {
  const tube = (extra: Partial<TubeResult> = {}): TubeResult => ({ patient: "P-91", day: null, patientCreated: true, visitCreated: true, visitId: "v-1", receivedOn: "2099-03-01",
    token: "T-7K3QF", issue: "00000000-0000-4000-8000-000000000051", requestedFor: ["behaviour_atlas"], readBack: true, storedCode: "P-91", ...extra });
  type Outcome = { ok: true; message: string; tube: TubeResult } | { ok: false; error: string };
  const deferred = () => {
    let settle: { resolve: (value: Outcome) => void; reject: (error: unknown) => void } = { resolve: () => {}, reject: () => {} };
    const receive = vi.fn(() => new Promise<Outcome>((resolve, reject) => { settle = { resolve, reject }; }));
    return { receive, settle: () => settle };
  };
  const confirmPending = (code: string) => {
    readLabel(code);
    fireEvent.click(screen.getByLabelText(/Day pending/));
    fireEvent.click(screen.getByRole("button", { name: /^Confirm( |$)/ }));
  };

  // A3: a label of another patient that is only suggested ("SYN-002 extra") is the next tube too; while P-91 saves no
  // label at all is read (U2's review), so its receipt never shows next to another.
  it("A3: never shows a receipt or file name of one tube next to a suggested label of another", async () => {
    const { receive, settle } = deferred();
    render(<ReceiveTube client={CEDAR} orders={[]} patients={[]} receive={receive} today="2099-03-01" />);
    confirmPending("P-91");
    expect(screen.queryByLabelText("Label text")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Use Patient/ })).toBeNull();
    await act(async () => { settle().resolve({ ok: true, message: "P-91 · day pending", tube: tube() }); });
    expect(screen.getByRole("region", { name: "Recorded tube P-91 · Day pending" })).toBeVisible();
    another();
    readLabel("SYN-002 extra");
    expect(screen.queryByRole("region", { name: /^Recorded tube/ })).toBeNull();
    expect(screen.queryByRole("group", { name: /^File name for/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Use Patient SYN-002" })).toBeVisible();
  });

  it("A3: a receipt already shown goes away when a label of another patient is suggested", async () => {
    const receive = vi.fn().mockResolvedValue({ ok: true, message: "P-91 · day pending", tube: tube() });
    render(<ReceiveTube client={CEDAR} orders={[]} patients={[]} receive={receive} today="2099-03-01" />);
    confirmPending("P-91");
    await screen.findByRole("region", { name: "Recorded tube P-91 · Day pending" });
    another();
    readLabel("SYN-002 extra");
    expect(screen.queryByRole("region", { name: /^Recorded tube/ })).toBeNull();
    expect(screen.queryByRole("group", { name: /^File name for/ })).toBeNull();
    expect(screen.queryByText(/Last recorded: P-91/)).toBeNull();
  });

  // A24: an error for one tube never shows next to another, and never repeats the code it was refused for.
  it("A24: a refusal of one tube shows with that tube only, and goes away with the next label", async () => {
    const { receive, settle } = deferred();
    render(<ReceiveTube client={CEDAR} orders={[]} patients={[]} receive={receive} today="2099-03-01" />);
    // (A record-number-like label never reaches Confirm: the label field refuses it without showing it.)
    confirmPending("SYN-091");
    expect(screen.queryByLabelText("Label text")).toBeNull();
    await act(async () => { settle().resolve({ ok: false, error: "The requester must be lab staff or a live client member" }); });
    expect(screen.getByText("Patient SYN-091")).toBeVisible();
    expect(screen.getByRole("alert")).toHaveTextContent("The requester must be lab staff or a live client member");
    fireEvent.click(screen.getByRole("button", { name: "Type it" }));
    readLabel("SYN-002");
    expect(screen.getByText("Patient SYN-002")).toBeVisible();
    expect(document.body).not.toHaveTextContent(/SYN-091/);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("A24: the action refuses a record-number-like patient code before the store, without repeating it", async () => {
    for (const patient of ["SYN-1234567", "SYN-123-4567"]) {
      expect(await receiveTubeAction({ client: "example-cedar", order: null, patient, day: 1 })).toEqual({ ok: false, error: "Use a patient pseudonym without a medical record number" });
    }
    expect((await intakeOf()).patients.some(item => /123/.test(item.code))).toBe(false);
  });

  // A28: the answer lost: the save may have happened, so the page never says it did not.
  it("A28: when the answer is lost, says the save could not be confirmed and to look at the patient's page", async () => {
    const { receive, settle } = deferred();
    render(<ReceiveTube client={CEDAR} orders={[]} patients={[]} receive={receive} today="2099-03-01" />);
    confirmPending("P-91");
    await act(async () => { settle().reject(new TypeError("Failed to fetch")); });
    expect(screen.getByRole("alert")).toHaveTextContent("The save could not be confirmed. Look at the patient's page before trying again.");
    expect(screen.getByRole("alert")).not.toHaveTextContent(/not recorded|Nothing was saved/);
  });

  // A4: the receipt names only the stored code; unreadable, it says the tube was saved and names no code.
  it("A4: when the stored code could not be read, the receipt says the tube was saved and names no code", async () => {
    const unread = tube({ patient: null, storedCode: null, readBack: false, requestedFor: null });
    const receive = vi.fn().mockResolvedValue({ ok: true, message: tubeMessage(unread), tube: unread });
    render(<ReceiveTube client={CEDAR} orders={[]} patients={[]} receive={receive} today="2099-03-01" />);
    confirmPending("P-91");
    const receipt = await screen.findByRole("region", { name: "Recorded tube Day pending" });
    expect(receipt).toHaveTextContent("The tube was saved. Its stored patient code could not be read back.");
    expect(receipt).not.toHaveTextContent("P-91");
    expect(within(receipt).getByRole("heading", { name: "Tube saved" })).toBeVisible();
    expect(within(receipt).queryByRole("link", { name: /^Open/ })).toBeNull();
  });
});
