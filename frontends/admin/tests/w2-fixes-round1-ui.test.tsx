// W2 fixes, round 1 (the adversarial review of 0069), on screen: ASTR29 (a whole stored code up to leading zeros is
// offered before the label is split into a person and a day), ASTR30 ("Use <existing>" sends what the form shows now),
// ASTR38 (an existing account gives its name) and ASTR41 (why P-09 needs no zero-variant confirmation: the screen reads
// it as P-9 and says so before Confirm). Synthetic data only.
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AcceptMineForm } from "@/app/invite/[token]/accept-form";
import { ReceiveTube } from "@/components/receive-tube";
import type { TubeResult } from "@/lib/study-intake";
import { typeConditions } from "./helpers/conditions";

vi.mock("next/headers", () => ({ cookies: vi.fn(), headers: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/environment", () => ({ getEnvironment: vi.fn(() => ({ mock: true })) }));
vi.mock("@/lib/session", () => ({ getAppSession: vi.fn(), requireWorkspace: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/app/invite/[token]/actions", () => ({ acceptInvitationAction: vi.fn(async () => ({})), acceptMyInvitationAction: vi.fn(async () => ({})) }));

const CEDAR = { id: "example-cedar", name: "Example Cedar" };
const tube = (patient: string, extra: Partial<TubeResult> = {}): TubeResult => ({ patient, day: null, patientCreated: false, visitCreated: true, visitId: "v-1",
  receivedOn: "2099-03-22", token: null, issue: null, requestedFor: [], readBack: true, storedCode: patient, ...extra });
const known = (code: string) => ({ code, days: [], pending: 0 });
function typeLabel(text: string) {
  fireEvent.change(screen.getByLabelText("Label text"), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Use this ID" }));
}

describe("ASTR29: P31D05 beside a stored P31D5 and P-31", () => {
  it("asks which before splitting a day off the label; each choice opens its own review", async () => {
    const receive = vi.fn().mockResolvedValue({ ok: true, message: "P31D5 · day pending", tube: tube("P31D5") });
    render(<ReceiveTube client={CEDAR} orders={[]} patients={[known("P31D5"), known("P-31")]} draws={[]} receive={receive} today="2099-03-22" />);
    typeLabel("P31D05");
    expect(screen.queryByRole("button", { name: /^Confirm( |$)/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Use Patient P-31 · Day 5" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Use Patient P31D5" }));
    typeConditions();
    fireEvent.click(screen.getByLabelText(/Day pending/));
    fireEvent.click(screen.getByRole("button", { name: /^Confirm P31D5/ }));
    await screen.findByRole("heading", { name: "Tube saved" });
    expect(receive.mock.calls[0][0]).toMatchObject({ patient: "P31D5", day: null });
  });
  it("an exact stored P31D5 is still that person at once, and Yale-099 (no day) still goes to the database's refusal", () => {
    const receive = vi.fn();
    render(<ReceiveTube client={CEDAR} orders={[]} patients={[known("P31D5"), known("P-31"), known("Yale-99")]} draws={[]} receive={receive} today="2099-03-22" />);
    typeLabel("p31d5");
    expect(screen.getByRole("button", { name: /^Confirm P31D5/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Type it" }));
    typeLabel("Yale-099");
    expect(screen.getByRole("button", { name: /^Confirm Yale-099/ })).toBeInTheDocument();
  });
});

describe("ASTR30: Use <existing> confirms what the form shows now", () => {
  const REFUSAL = "Patient Yale-99 is already recorded for this client (Yale-099 differs only by leading zeros): use Yale-99. Nothing was recorded.";
  it("a day and conditions changed after the refusal are the ones sent for Yale-99", async () => {
    const receive = vi.fn()
      .mockResolvedValueOnce({ ok: false, error: REFUSAL, existing: "Yale-99" })
      .mockResolvedValue({ ok: true, message: "Yale-99 · D7", tube: tube("Yale-99", { day: 7 }) });
    render(<ReceiveTube client={CEDAR} orders={[]} patients={[known("Yale-99")]} draws={[]} receive={receive} today="2099-03-22" />);
    typeLabel("Yale-099");
    typeConditions("Vehicle");
    fireEvent.click(screen.getByLabelText(/Day pending/));
    fireEvent.click(screen.getByRole("button", { name: /^Confirm( |$)/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent(REFUSAL);
    // The operator corrects the day and the conditions, then takes the stored code.
    fireEvent.click(screen.getByLabelText(/Day pending/));
    fireEvent.change(screen.getByLabelText("Day of the visit"), { target: { value: "7" } });
    typeConditions("TL0259");
    fireEvent.click(await screen.findByRole("button", { name: "Use Yale-99" }));
    await screen.findByRole("heading", { name: "Tube saved" });
    expect(receive).toHaveBeenCalledTimes(2);
    expect(receive.mock.calls[0][0]).toMatchObject({ patient: "Yale-099", day: null, conditions: ["Vehicle"] });
    expect(receive.mock.calls[1][0]).toMatchObject({ patient: "Yale-99", day: 7, conditions: ["TL0259"] });
    expect(receive.mock.calls[1][0]).not.toHaveProperty("createOnly");
    expect(receive.mock.calls[1][0]).not.toHaveProperty("chosen");
  });
});

describe("ASTR41 (not a defect): P-09 is P-9, shown before Confirm", () => {
  it("the review names the stored P-9 and that is what is sent", async () => {
    const receive = vi.fn().mockResolvedValue({ ok: true, message: "P-9 · day pending", tube: tube("P-9") });
    render(<ReceiveTube client={CEDAR} orders={[]} patients={[known("P-9")]} draws={[]} receive={receive} today="2099-03-22" />);
    typeLabel("P-09");
    typeConditions();
    fireEvent.click(screen.getByLabelText(/Day pending/));
    fireEvent.click(screen.getByRole("button", { name: /^Confirm P-9 · day pending$/ }));
    await screen.findByRole("heading", { name: "Tube saved" });
    expect(receive.mock.calls[0][0]).toMatchObject({ patient: "P-9" });
  });
});

describe("ASTR38: accepting with an existing account asks for the name", () => {
  it("Your name is a required field of the one-button form", () => {
    render(<AcceptMineForm token={"c".repeat(64)} target="Example Larch (viewer)" />);
    const name = screen.getByLabelText("Your name");
    expect(name).toBeRequired();
    expect(name).toHaveAttribute("name", "name");
    expect(name).toHaveAttribute("maxLength", "120");
  });
});
