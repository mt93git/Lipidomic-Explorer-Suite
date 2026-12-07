// 0061 (the patient naming rule inside the database): Receive a tube sends a stored person's id only when the operator
// chose it (p_patient_chosen; an id only inferred from the roster is never sent, review_u16 item 3), a
// create-only reception goes to admin.receive_tube with p_create_only (the database decides, inside the write), and
// every Confirm carries an idempotency key that a repeat of the same confirmation (a lost answer) sends again.
// Synthetic data only.
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { receiveTubeAction } from "@/app/(workspace)/receive/actions";
import { ReceiveTube } from "@/components/receive-tube";
import { receiveTube } from "@/lib/data/study-intake";
import { demoSession } from "@/lib/demo";
import { getEnvironment } from "@/lib/environment";
import { getAppSession, requireWorkspace } from "@/lib/session";
import type { TubeResult } from "@/lib/study-intake";
import { createAdminClient } from "@/lib/supabase/server";
import { fakePostgrest } from "./helpers/fake-postgrest";
import { typeConditions } from "./helpers/conditions";

vi.mock("next/headers", () => ({ cookies: vi.fn(), headers: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/environment", () => ({ getEnvironment: vi.fn() }));
vi.mock("@/lib/session", () => ({ getAppSession: vi.fn(), requireWorkspace: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/action-redirect", () => ({ redirectAfterAction: async (url: string) => { throw new Error(`redirect:${url}`); } }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getEnvironment).mockReturnValue({ mock: false, url: "https://example.test", anonKey: "synthetic" });
  vi.mocked(getAppSession).mockResolvedValue(demoSession);
  vi.mocked(requireWorkspace).mockResolvedValue(demoSession);
});

const CEDAR = { id: "example-cedar", name: "Example Cedar" };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEY = "00000000-0000-4000-8000-000000009001";
const ANSWER = { patient_id: "p-1", visit_id: "v-1", patient_created: false, visit_created: true, received_on: "2099-03-01" };
const rows = (...items: [string, string | null][]) => items.map(([code, archived], i) => ({ id: `p-${i + 1}`, client_id: "example-cedar", code, archived_at: archived }));
function liveWith(patients: ReturnType<typeof rows>, answer: (args: Record<string, unknown>) => { data: unknown; error: unknown } = () => ({ data: ANSWER, error: null })) {
  const tables = fakePostgrest({ patient: patients, visit: [{ id: "v-1", patient_id: "p-1", requested_for: [], received_on: "2099-03-01", patient: { code: patients[0]?.code ?? "P-1" } }] });
  const rpc = vi.fn(async (_name: string, args: Record<string, unknown>) => answer(args));
  vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ rpc, from: tables.from }) } as never);
  return { rpc, args: () => rpc.mock.calls.at(-1)![1] };
}

describe("the data layer", () => {
  it("sends the chosen person's id (P31 picked beside P-31 stays P31) and the idempotency key", async () => {
    const { args } = liveWith(rows(["P31", null], ["P-31", null]));
    await receiveTube("example-cedar", { patient: "P31", day: 4, orderCode: null, chosen: "P31", requestKey: KEY });
    expect(args()).toMatchObject({ p_code: "P31", p_patient_id: "p-1", p_patient_chosen: true, p_create_only: false, p_request_key: KEY });
    // A legacy P42 alone is only inferred: its stored spelling goes without an id and the database resolves it (item 3);
    // a new person goes without an id too.
    const legacy = liveWith(rows(["P42", null]));
    await receiveTube("example-cedar", { patient: "P-42", day: 0, orderCode: null });
    expect(legacy.args()).toMatchObject({ p_code: "P42", p_patient_id: null, p_patient_chosen: false, p_confirm_new: false, p_request_key: null });
    const fresh = liveWith(rows(["P42", null]));
    await receiveTube("example-cedar", { patient: "patient 43", day: 0, orderCode: null });
    expect(fresh.args()).toMatchObject({ p_code: "P-43", p_patient_id: null, p_create_only: false });
  });

  it("item 3: a person inferred from the roster goes without an id, and a fresh ambiguity gives the fresh choices", async () => {
    // The page read Patient-31 alone; P-31 was stored before the call: the database refuses, the app reads again.
    const roster = rows(["Patient-31", null]);
    const late = liveWith(roster, () => {
      roster.push({ id: "p-2", client_id: "example-cedar", code: "P-31", archived_at: null });
      return { data: null, error: { code: "21000", hint: "person_ambiguous", message: "Two or more people of this client have this ID: choose which one. Nothing was recorded." } };
    });
    await expect(receiveTube("example-cedar", { patient: "31", kind: "patient", day: 3, orderCode: null })).rejects.toThrow(/Patient-31 and P-31/);
    expect(late.args()).toMatchObject({ p_code: "Patient-31", p_patient_id: null, p_patient_chosen: false });
  });

  it("item 4: a bare legacy number refuses a new person until the operator confirms one", async () => {
    const message = "An existing patient is recorded only as 31: choose it or confirm a new person. Nothing was recorded.";
    const refused = liveWith(rows(["31", null]), () => ({ data: null, error: { code: "21000", hint: "person_bare_number", message } }));
    await expect(receiveTube("example-cedar", { patient: "P-31", day: 0, orderCode: null, createOnly: true })).rejects.toThrow(message);
    expect(refused.args()).toMatchObject({ p_code: "P-31", p_confirm_new: false });
    expect(await receiveTubeAction({ client: "example-cedar", order: null, patient: "P-31", day: 0, createOnly: true }))
      .toEqual({ ok: false, error: message, confirmNew: true });
    const confirmed = liveWith(rows(["31", null]));
    await receiveTubeAction({ client: "example-cedar", order: null, patient: "P-31", day: 0, createOnly: true, confirmNew: true });
    expect(confirmed.args()).toMatchObject({ p_code: "P-31", p_create_only: true, p_confirm_new: true });
  });

  it("a create-only reception is decided by the database; its refusal offers the next free code from a fresh read", async () => {
    const taken = liveWith(rows(["P-49", null], ["Patient-050", null]), () => ({ data: null,
      error: { code: "23505", hint: "person_taken", message: "This person is already recorded for this client: nothing was recorded" } }));
    await expect(receiveTube("example-cedar", { patient: "P-50", day: 7, orderCode: null, createOnly: true, requestKey: KEY }))
      .rejects.toThrow("Patient-050 was just used for this client: nothing was recorded. The next free code is P-51.");
    expect(taken.rpc).toHaveBeenCalledTimes(1);
    expect(taken.args()).toMatchObject({ p_code: "P-50", p_patient_id: null, p_create_only: true, p_request_key: KEY });
    expect(await receiveTubeAction({ client: "example-cedar", order: null, patient: "P-50", day: 7, createOnly: true }))
      .toMatchObject({ ok: false, suggested: "P-51" });
    // A lost answer repeated: the database answers the first reception (the person it created is now stored).
    const repeat = liveWith(rows(["P-49", null], ["P-50", null]));
    await receiveTube("example-cedar", { patient: "P-50", day: 7, orderCode: null, createOnly: true, requestKey: KEY });
    expect(repeat.args()).toMatchObject({ p_code: "P-50", p_create_only: true, p_request_key: KEY });
  });

  it("an ambiguous roster found by the database gives the fresh choices", async () => {
    liveWith(rows(["Yale-012", null], ["YALE012", null]), () => ({ data: null,
      error: { code: "21000", hint: "person_ambiguous", message: "Two or more people of this client have this ID: choose which one. Nothing was recorded." } }));
    await expect(receiveTube("example-cedar", { patient: "Yale 012", day: 0, orderCode: null })).rejects.toThrow(/Yale-012 and YALE012/);
  });
});

describe("the action", () => {
  it("passes a valid idempotency key through and drops anything else", async () => {
    const { args } = liveWith(rows(["P-31", null]));
    await receiveTubeAction({ client: "example-cedar", order: null, patient: "P-31", day: null, requestKey: KEY });
    expect(args()).toMatchObject({ p_request_key: KEY });
    await receiveTubeAction({ client: "example-cedar", order: null, patient: "P-31", day: null, requestKey: "not-a-key" });
    expect(args()).toMatchObject({ p_request_key: null });
  });
});

describe("the page", () => {
  const tube = (extra: Partial<TubeResult> = {}): TubeResult => ({ patient: "SYN-002", day: null, patientCreated: true, visitCreated: true, visitId: "v-1",
    receivedOn: "2099-03-22", token: null, issue: null, requestedFor: [], readBack: true, storedCode: "SYN-002", ...extra });
  function confirmLabel(text: string) {
    fireEvent.change(screen.getByLabelText("Label text"), { target: { value: text } });
    fireEvent.click(screen.getByRole("button", { name: "Use this ID" }));
    typeConditions();
    fireEvent.click(screen.getByLabelText(/Day pending/));
    fireEvent.click(screen.getByRole("button", { name: /^Confirm( |$)/ }));
  }

  it("sends the same key again for the same confirmation after a lost answer, and a new one for the next tube", async () => {
    const receive = vi.fn()
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValue({ ok: true, message: "SYN-002 · day pending", tube: tube() });
    render(<ReceiveTube client={CEDAR} orders={[]} patients={[{ code: "SYN-001", days: [], pending: 1 }]} draws={[]} receive={receive} today="2099-03-22" />);
    confirmLabel("SYN-002");
    await screen.findByText(/could not be confirmed|may be saved|not confirmed/i);
    fireEvent.click(screen.getByRole("button", { name: /^Confirm( |$)/ }));
    await screen.findByRole("heading", { name: "Tube saved" });
    const [first, second] = receive.mock.calls.map(call => call[0].requestKey);
    expect(first).toMatch(UUID);
    expect(second).toBe(first);
    fireEvent.click(screen.getByRole("button", { name: "Receive the next tube" }));
    confirmLabel("SYN-003");
    await vi.waitFor(() => expect(receive).toHaveBeenCalledTimes(3));
    expect(receive.mock.calls[2][0].requestKey).toMatch(UUID);
    expect(receive.mock.calls[2][0].requestKey).not.toBe(first);
  });

  it("item 4: Confirm a new person sends the same tube again with confirmNew", async () => {
    const receive = vi.fn()
      .mockResolvedValueOnce({ ok: false, error: "An existing patient is recorded only as 31: choose it or confirm a new person. Nothing was recorded.", confirmNew: true })
      .mockResolvedValue({ ok: true, message: "P-31 · day pending", tube: tube({ patient: "P-31", storedCode: "P-31" }) });
    render(<ReceiveTube client={CEDAR} orders={[]} patients={[{ code: "31", days: [], pending: 1 }]} draws={[]} receive={receive} today="2099-03-22" />);
    confirmLabel("P-31");
    fireEvent.click(await screen.findByRole("button", { name: "Confirm a new person" }));
    await screen.findByRole("heading", { name: "Tube saved" });
    expect(receive).toHaveBeenCalledTimes(2);
    expect(receive.mock.calls[0][0]).not.toHaveProperty("confirmNew");
    expect(receive.mock.calls[1][0]).toMatchObject({ patient: "P-31", day: null, confirmNew: true });
  });
});
