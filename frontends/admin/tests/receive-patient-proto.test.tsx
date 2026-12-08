// Step 3 of the prototype plan (2026-12-05; the project owner approved "Day buttons, Receive for this patient, Tubes
// received today"): Receive a tube and the patient page as in the mock-ups of the visual proposal. Numbered steps, the
// day as buttons (the suggested one marked, Other and Day pending kept), "Ready to save" beside the form with a Confirm
// that repeats what it records, a green receipt with the next tube, the client's tubes received today, and the patient
// page's day badges, clinical card and "Receive a tube for <code>". Behaviour is U2's and is tested there. Synthetic
// data only.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { cookies } from "next/headers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import ReceivePage from "@/app/(workspace)/receive/page";
import PatientPage from "@/app/(workspace)/patients/[pseudonym]/page";
import { PatientTimeline } from "@/components/patient-timeline";
import { ReceiveTube } from "@/components/receive-tube";
import styles from "@/components/study.module.css";
import { demoSession } from "@/lib/demo";
import { getEnvironment } from "@/lib/environment";
import { getAppSession, requireWorkspace } from "@/lib/session";
import { seedDemoStudies } from "@/lib/study";
import type { TubeResult } from "@/lib/study-intake";
import { demoPatientOverview, demoStudyPool } from "@/lib/study-view";

vi.mock("next/headers", () => ({ cookies: vi.fn(), headers: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/environment", () => ({ getEnvironment: vi.fn() }));
vi.mock("@/lib/data/atlas-status", () => ({ readAtlasStatus: vi.fn(() => ({ readable: false })) }));
vi.mock("@/lib/session", () => ({ getAppSession: vi.fn(), requireWorkspace: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: vi.fn() }));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("not-found"); }, redirect: (url: string) => { throw new Error(`redirect:${url}`); } }));
vi.mock("@/lib/action-redirect", () => ({ redirectAfterAction: async (url: string) => { throw new Error(`redirect:${url}`); } }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getEnvironment).mockReturnValue({ mock: true, url: "", anonKey: "" });
  vi.mocked(getAppSession).mockResolvedValue(demoSession);
  vi.mocked(requireWorkspace).mockResolvedValue(demoSession);
  vi.mocked(cookies).mockResolvedValue({ get: () => undefined, set: () => undefined } as never);
});

const CEDAR = { id: "example-cedar", name: "Example Cedar" };
const PATIENTS = [{ code: "SYN-001", days: [0, 7], pending: 0 }, { code: "SYN-002", days: [0], pending: 0 }];
const tube = (extra: Partial<TubeResult> = {}): TubeResult => ({ patient: "SYN-001", day: 14, patientCreated: false, visitCreated: true, visitId: "v-1",
  receivedOn: "2099-03-22", token: null, issue: null, requestedFor: ["behaviour_atlas"], readBack: true, storedCode: "SYN-001", ...extra });
function readLabel(text: string) {
  fireEvent.change(screen.getByLabelText("Label text"), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Use this ID" }));
  // Step 4 (0065): Confirm waits for the tube's conditions; every tube read here has them.
  const conditions = screen.queryByLabelText("Conditions");
  if (conditions) fireEvent.change(conditions, { target: { value: "Vehicle" } });
}
const days = () => within(screen.getByRole("radiogroup", { name: "Day of the draw" })).getAllByRole("radio").map(radio => radio.closest("label")!.textContent);

describe("Receive a tube as in the mock-up", () => {
  // Project owner's decision (2026-12-05): a donor's movies go to the Atlas, as a healthy donor; the hint said the opposite.
  it("tells the operator that a donor's movies also go to the Atlas", () => {
    render(<ReceiveTube client={CEDAR} orders={[]} patients={PATIENTS} receive={vi.fn()} today="2099-03-22" />);
    expect(screen.getByText("A donor's movies also go to the Atlas, as a healthy donor.")).toBeVisible();
    expect(screen.queryByText(/never goes to the Atlas/)).toBeNull();
  });
  // Step 4 (the project owner, 2026-12-07): the conditions, after the day.
  it("asks four numbered questions: who the tube is from, the label, the day of the draw, the conditions", () => {
    render(<ReceiveTube client={CEDAR} orders={[]} patients={PATIENTS} receive={vi.fn()} today="2099-03-22" />);
    expect(screen.getAllByRole("heading", { level: 3 }).map(heading => heading.textContent)).toEqual(["Who is the tube from?", "Label", "Day of the draw", "Conditions"]);
    expect(screen.getByRole("radiogroup", { name: "Patient or donor" }).closest(`.${styles.step}`)).not.toBeNull();
    readLabel("SYN-001");
    expect(screen.getAllByRole("heading", { level: 3 }).map(heading => heading.textContent)).toEqual(["Who is the tube from?", "Label", "Day of the draw", "Conditions"]);
    // The label read is the card's large code, with Retake (only with a photo reader) and Type it.
    expect(screen.getByText("Patient SYN-001").closest(`.${styles.labelCard}`)).not.toBeNull();
    expect(screen.getByRole("button", { name: "Type it" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Retake" })).toBeNull();
  });

  it("offers the day as buttons: day 0, the suggested day (marked) and the one after it, Other and Day pending", () => {
    render(<ReceiveTube client={CEDAR} orders={[]} patients={PATIENTS} receive={vi.fn()} today="2099-03-22" />);
    readLabel("SYN-001");
    expect(days()).toEqual(["D0", "D14 suggested", "D21"]);
    expect(screen.getByRole("radio", { name: "D14 suggested" })).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Confirm SYN-001" })).toBeDisabled();
    fireEvent.click(screen.getByRole("radio", { name: "D14 suggested" }));
    expect(screen.getByRole("button", { name: "Confirm SYN-001 · D14" })).toBeEnabled();
    fireEvent.change(screen.getByLabelText("Day of the visit"), { target: { value: "3" } });
    expect(screen.getByRole("radio", { name: "D14 suggested" })).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Confirm SYN-001 · D3" })).toBeEnabled();
    fireEvent.click(screen.getByLabelText(/Day pending/));
    for (const radio of within(screen.getByRole("radiogroup", { name: "Day of the draw" })).getAllByRole("radio")) expect(radio).toBeDisabled();
    expect(screen.getByLabelText("Day of the visit")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Confirm SYN-001 · day pending" })).toBeEnabled();
  });

  it("a new person gets the client's schedule (0, one gap, two gaps); a label's own day is offered and picked", () => {
    render(<ReceiveTube client={CEDAR} orders={[]} patients={PATIENTS} receive={vi.fn()} today="2099-03-22" />);
    readLabel("SYN-050");
    expect(days()).toEqual(["D0", "D7", "D14"]);
    fireEvent.click(screen.getByRole("button", { name: "Type it" }));
    readLabel("SYN-001 D5");
    // The label gives the day: no suggestion is made, so the buttons are day 0 and that day.
    expect(days()).toEqual(["D0", "D5"]);
    expect(screen.getByRole("radio", { name: "D5" })).toBeChecked();
    expect(screen.getByText("Read from the label.")).toBeVisible();
  });

  it("lists what Confirm records in Ready to save, beside the form, and Change the request opens the request", () => {
    render(<ReceiveTube client={CEDAR} orders={[]} patients={PATIENTS} receive={vi.fn()} today="2099-03-22" />);
    readLabel("SYN-001");
    fireEvent.click(screen.getByRole("radio", { name: "D14 suggested" }));
    const ready = screen.getByRole("region", { name: "Ready to save" });
    expect(ready.closest(`.${styles.receiveSide}`)).not.toBeNull();
    expect(within(ready).getAllByRole("listitem").map(item => item.textContent)).toEqual(["TubeSYN-001", "DayD14", "ConditionsVehicle", "RequestNothing yet", "ReceivedToday, 22 Mar 2099"]);
    expect(within(ready).getByRole("button", { name: "Confirm SYN-001 · D14" })).toBeVisible();
    const request = screen.getByText("Order and request").closest("details")!;
    expect(request).not.toHaveAttribute("open");
    fireEvent.click(within(ready).getByRole("button", { name: "Change the request" }));
    expect(request).toHaveAttribute("open");
    fireEvent.click(within(request).getByRole("checkbox", { name: "Behaviour Atlas" }));
    expect(within(ready).getByText("Request").nextSibling).toHaveTextContent("Behaviour Atlas");
  });

  it("ends in a green receipt and a Next tube card whose one filled button is Receive the next tube", async () => {
    const receive = vi.fn().mockResolvedValue({ ok: true, message: "SYN-001 · D14", tube: tube() });
    render(<ReceiveTube client={CEDAR} orders={[]} patients={PATIENTS} receive={receive} today="2099-03-22" />);
    readLabel("SYN-001");
    fireEvent.click(screen.getByRole("radio", { name: "D14 suggested" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm SYN-001 · D14" }));
    const heading = await screen.findByRole("heading", { name: "Tube saved" });
    expect(heading.closest(`.${styles.receiptBanner}`)).not.toBeNull();
    expect(screen.queryByRole("region", { name: "Ready to save" })).toBeNull();
    const next = screen.getByRole("heading", { name: "Next tube" }).closest(`.${styles.nextTube}`)! as HTMLElement;
    expect(within(next).getByRole("button", { name: "Receive the next tube" })).toHaveClass("button");
    expect(within(next).getByRole("link", { name: "Open SYN-001" })).toHaveClass("secondary");
  });

  it("Receive a tube for one patient: the page reads that patient's code first; a code not of the client is ignored", async () => {
    const shown = render(await ReceivePage({ searchParams: Promise.resolve({ client: "example-cedar", patient: "syn-003" }) }));
    expect(await screen.findByText("Patient SYN-003")).toBeVisible();
    expect(screen.getByText("Known patient · 3 tubes so far")).toBeVisible();
    expect(screen.getByRole("radio", { name: "D21 suggested" })).toBeVisible();
    shown.unmount();
    render(await ReceivePage({ searchParams: Promise.resolve({ client: "example-cedar", patient: "SYN-999" }) }));
    expect(screen.getByLabelText("Label text")).toHaveValue("");
    expect(screen.queryByText("Patient SYN-999")).toBeNull();
  });

  it("names the client under the title, with Change client, instead of the long paragraph", async () => {
    render(await ReceivePage({ searchParams: Promise.resolve({ client: "example-cedar" }) }));
    const intro = screen.getByRole("heading", { level: 1, name: "Receive a tube" }).nextElementSibling!;
    expect(intro.textContent).toMatch(/^Example Cedar( · Change client)?$/);
  });

  it("keeps Confirm in the bar at the bottom on a phone and the steps' colours in tokens", () => {
    const css = readFileSync(resolve(process.cwd(), "src/components/study.module.css"), "utf8");
    const step3 = css.slice(css.indexOf("/* Step 3 of the prototype plan (2026-12-05)"));
    expect(step3).not.toMatch(/#[0-9a-f]{3,6}\b/i);
    expect(step3).toMatch(/\.stepNum\[data-done="true"\] \{ background: var\(--ok\);/);
    expect(step3).toMatch(/\.dayChip:has\(input:checked\) \{ background: var\(--tint\); border-color: var\(--blue\); color: var\(--blue\); \}/);
    expect(step3).toMatch(/\.dayChip \{[^}]*min-height: 44px;/);
    expect(step3).toMatch(/\.segment \{[^}]*min-height: 48px;/);
  });
});

describe("the patient page as in the mock-up", () => {
  const overview = () => demoPatientOverview(seedDemoStudies(), CEDAR, "SYN-002", demoStudyPool())!;

  it("each tube has a day badge (its visit label under it) and Received <date> as its title", () => {
    render(<PatientTimeline overview={overview()} />);
    const day0 = screen.getByRole("heading", { name: "D0 · BL" });
    expect(day0).toHaveClass(styles.dayBadge);
    expect(day0.closest("li")).toHaveClass(styles.tube);
    expect(within(day0.closest("li")!).getByText(/^Received \d{1,2} [A-Z][a-z]{2} \d{4}/)).toHaveClass(styles.tubeTitle);
  });

  it("the clinical card shows the status as a pill and five fields; the other three wait behind 3 more fields", () => {
    render(<PatientTimeline overview={overview()} />);
    const card = screen.getByRole("region", { name: "Clinical data" });
    expect(within(card).getByText("Status").nextSibling!.firstChild).toHaveClass("status-pill");
    expect(within(card).getAllByRole("term").filter(term => term.checkVisibility?.() ?? !term.closest("details:not([open])")).map(term => term.textContent))
      .toEqual(["Status", "Disease category", "Age", "Sex", "Hospitalized", "Care level"]);
    const more = within(card).getByText("3 more fields").closest("details")!;
    expect(more).not.toHaveAttribute("open");
    expect(within(more).getByText("Diagnosis")).not.toBeVisible();
    fireEvent.click(within(more).getByText("3 more fields"));
    expect(within(more).getByText("Days to discharge")).toBeVisible();
  });

  it("its one filled button is Receive a tube for <code>, with that patient chosen", async () => {
    render(await PatientPage({ params: Promise.resolve({ pseudonym: "SYN-002" }), searchParams: Promise.resolve({ client: "example-cedar" }) }));
    const button = screen.getByRole("link", { name: "Receive a tube for SYN-002" });
    expect(button).toHaveAttribute("href", "/receive?client=example-cedar&patient=SYN-002");
    expect(button).toHaveClass("button");
    expect(button).not.toHaveClass("secondary");
    expect(screen.getByRole("heading", { level: 1 }).nextElementSibling!.textContent).toMatch(/^Patient · \d+ tubes · In /);
  });
});
