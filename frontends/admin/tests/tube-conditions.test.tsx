// Receive a tube, step 4 (the project owner, 2026-12-07): after the day, "Conditions" asks for the assay's conditions
// (as the Atlas file name types them: letters, digits and +, separated by spaces, e.g. "Vehicle TL0259"). The step is
// required: Confirm waits for at least one valid condition. They are stored with the tube (0065, admin.visit_condition,
// lab-only, written by admin.set_visit_conditions; a second reception of the same draw keeps the first ones) and the
// printed label carries them in its one code: "<patient>-D<day>-<condition>-<condition>". Synthetic data only.
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { cookies } from "next/headers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { receiveTubeAction } from "@/app/(workspace)/receive/actions";
import LabelPage from "@/app/(workspace)/receive/label/page";
import { tubeLabelText } from "@/app/(workspace)/receive/label/label-layout";
import { ReceiveTube } from "@/components/receive-tube";
import { readDemoStudies } from "@/lib/data/demo-store";
import { receiveTube } from "@/lib/data/study-intake";
import { demoSession } from "@/lib/demo";
import { getEnvironment } from "@/lib/environment";
import { getAppSession, requireWorkspace } from "@/lib/session";
import { createAdminClient } from "@/lib/supabase/server";
import { readConditions } from "@/lib/tube-conditions";
import type { TubeResult } from "@/lib/study-intake";
import { fakePostgrest } from "./helpers/fake-postgrest";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ cookies: vi.fn(), headers: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => { throw new Error(`redirect:${url}`); },
  notFound: () => { throw new Error("not-found"); },
  usePathname: () => "/receive", useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }), useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/environment", () => ({ getEnvironment: vi.fn() }));
vi.mock("@/lib/session", () => ({ getAppSession: vi.fn(), requireWorkspace: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/action-redirect", () => ({ redirectAfterAction: async (url: string) => { throw new Error(`redirect:${url}`); } }));

const CEDAR = { id: "example-cedar", name: "Example Cedar" };
const jar = new Map<string, string>();
const live = () => vi.mocked(getEnvironment).mockReturnValue({ mock: false, url: "https://example.test", anonKey: "synthetic" });
beforeEach(() => {
  vi.clearAllMocks(); jar.clear();
  vi.mocked(getEnvironment).mockReturnValue({ mock: true, url: "", anonKey: "" });
  vi.mocked(getAppSession).mockResolvedValue(demoSession);
  vi.mocked(requireWorkspace).mockResolvedValue(demoSession);
  vi.mocked(cookies).mockResolvedValue({ get: (name: string) => jar.has(name) ? { value: jar.get(name) } : undefined, set: (name: string, value: string) => jar.set(name, value) } as never);
});
const tube = (extra: Partial<TubeResult> = {}): TubeResult => ({ patient: "SYN-001", day: 5, patientCreated: false, visitCreated: true, visitId: "v-1",
  receivedOn: "2099-03-22", token: null, issue: null, requestedFor: [], readBack: true, storedCode: "SYN-001", ...extra });
function readLabel(text: string) {
  fireEvent.change(screen.getByLabelText("Label text"), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Use this ID" }));
}
const confirmButton = () => screen.getByRole("button", { name: /^Confirm( |$)/ });

describe("the conditions as typed", () => {
  it("reads letters, digits and + separated by spaces, commas or underscores", () => {
    expect(readConditions("Vehicle TL0259")).toEqual({ ok: true, conditions: ["Vehicle", "TL0259"] });
    expect(readConditions("  LPS+IFN, Vehicle_x2 ")).toEqual({ ok: true, conditions: ["LPS+IFN", "Vehicle", "x2"] });
  });
  it("refuses none, a hyphen or other sign, a record number, more than six and a condition over 30 characters", () => {
    expect(readConditions("   ")).toEqual({ ok: false, error: "Type at least one condition." });
    expect(readConditions("Vehicle-TL")).toEqual({ ok: false, error: "The condition Vehicle-TL must be letters, digits and + only." });
    expect(readConditions("Vehicle 12345678")).toEqual({ ok: false, error: "The conditions look like a record number (seven digits or more)." });
    expect(readConditions("a b c d e f g")).toEqual({ ok: false, error: "Six conditions at most." });
    expect(readConditions("A".repeat(31))).toEqual({ ok: false, error: "A condition is 30 characters at most." });
  });
});

describe("Receive a tube: step 4, Conditions, before Confirm", () => {
  it("asks for the conditions after the day; Confirm waits for valid ones and sends them", async () => {
    const receive = vi.fn().mockResolvedValue({ ok: true, message: "SYN-001 · day 5", tube: tube({ conditions: ["Vehicle", "TL0259"] }) });
    render(<ReceiveTube client={CEDAR} orders={[]} patients={[{ code: "SYN-001", days: [0], pending: 0 }]} receive={receive} today="2099-03-22" />);
    // Before a label is read the step is shown, quiet, as the fourth.
    expect(screen.getByRole("heading", { name: "Conditions" })).toBeVisible();
    readLabel("SYN-001");
    fireEvent.change(screen.getByLabelText("Day of the visit"), { target: { value: "5" } });
    const field = screen.getByLabelText("Conditions");
    // The fourth numbered step: Patient or Donor, Label, Day of the draw, Conditions.
    expect(screen.getByRole("heading", { name: "Conditions" }).parentElement!.parentElement!.querySelector("span")).toHaveTextContent(/^4$/);
    expect(confirmButton()).toBeDisabled();
    fireEvent.change(field, { target: { value: "Vehicle-TL0259" } });
    expect(screen.getByText("The condition Vehicle-TL0259 must be letters, digits and + only.")).toBeVisible();
    expect(confirmButton()).toBeDisabled();
    fireEvent.change(field, { target: { value: "Vehicle TL0259" } });
    expect(confirmButton()).toBeEnabled();
    fireEvent.click(confirmButton());
    await waitFor(() => expect(receive).toHaveBeenCalledWith(expect.objectContaining({ patient: "SYN-001", day: 5, conditions: ["Vehicle", "TL0259"] })));
    const done = (await screen.findByRole("heading", { name: "Tube saved" })).closest("section")!;
    expect(within(done).getByText("Conditions").nextSibling).toHaveTextContent("Vehicle TL0259");
    // The next tube starts with the conditions empty: each tube's are typed for that tube.
    fireEvent.click(within(done).getByRole("button", { name: "Receive the next tube" }));
    readLabel("SYN-002");
    fireEvent.click(screen.getByLabelText(/Day pending/));
    expect(screen.getByLabelText("Conditions")).toHaveValue("");
    expect(confirmButton()).toBeDisabled();
  });

  it("the Ready to save card lists the conditions", () => {
    render(<ReceiveTube client={CEDAR} orders={[]} patients={[]} receive={vi.fn()} today="2099-03-22" />);
    readLabel("SYN-001");
    fireEvent.change(screen.getByLabelText("Conditions"), { target: { value: "Vehicle TL0259" } });
    expect(screen.getByText("Conditions", { selector: "span" }).nextSibling).toHaveTextContent("Vehicle TL0259");
  });
});

describe("the conditions are stored with the tube", () => {
  const visitOf = async (code: string) => {
    const state = (await readDemoStudies())!;
    const patient = state.patients.find(item => item.clientId === CEDAR.id && item.code === code)!;
    return state.visits.filter(visit => visit.patientId === patient.id);
  };
  it("demo: saved on the visit and read back; a second reception of the draw keeps the first ones", async () => {
    const first = await receiveTubeAction({ client: CEDAR.id, order: null, patient: "SYN-731", day: 5, conditions: ["Vehicle", "TL0259"] });
    expect(first).toMatchObject({ ok: true, tube: { conditions: ["Vehicle", "TL0259"] } });
    const again = await receiveTubeAction({ client: CEDAR.id, order: null, patient: "SYN-731", day: 5, conditions: ["LPS"] });
    expect(again).toMatchObject({ ok: true, tube: { visitCreated: false, conditions: ["Vehicle", "TL0259"] } });
    expect((await visitOf("SYN-731")).map(visit => visit.conditions)).toEqual([["Vehicle", "TL0259"]]);
  });
  it("the action refuses conditions that are not valid, and records nothing", async () => {
    expect(await receiveTubeAction({ client: CEDAR.id, order: null, patient: "SYN-732", day: 5, conditions: ["Vehicle-TL"] }))
      .toEqual({ ok: false, error: "The condition Vehicle-TL must be letters, digits and + only." });
    expect((await readDemoStudies())?.patients.some(item => item.code === "SYN-732") ?? false).toBe(false);
  });
  it("live: admin.set_visit_conditions after admin.receive_tube, with the visit and the conditions; the receipt shows what it stored", async () => {
    live();
    const tables = fakePostgrest({
      patient: [{ id: "p-1", client_id: "c-1", code: "SYN-001", archived_at: null }],
      visit: [{ id: "v-1", patient_id: "p-1", requested_for: [], received_on: "2099-03-01", patient: { code: "SYN-001" } }],
    });
    const rpc = vi.fn(async (name: string) => name === "receive_tube"
      ? { data: { patient_id: "p-1", visit_id: "v-1", patient_created: false, visit_created: true, received_on: "2099-03-01" }, error: null }
      : { data: { conditions: ["Vehicle", "TL0259"] }, error: null });
    vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ rpc, from: tables.from }) } as never);
    const saved = await receiveTube("c-1", { patient: "SYN-001", day: 5, orderCode: null, conditions: ["Vehicle", "TL0259"] });
    expect(rpc).toHaveBeenNthCalledWith(1, "receive_tube", expect.any(Object));
    expect(rpc).toHaveBeenNthCalledWith(2, "set_visit_conditions", { p_visit_id: "v-1", p_conditions: ["Vehicle", "TL0259"] });
    expect(saved.conditions).toEqual(["Vehicle", "TL0259"]);
  });
  it("live: the tube stays saved when the conditions could not be saved; the receipt says so", async () => {
    live();
    const tables = fakePostgrest({ patient: [], visit: [{ id: "v-2", patient_id: "p-2", requested_for: [], received_on: "2099-03-01", patient: { code: "SYN-002" } }] });
    const rpc = vi.fn(async (name: string) => name === "receive_tube"
      ? { data: { patient_id: "p-2", visit_id: "v-2", patient_created: true, visit_created: true, received_on: "2099-03-01" }, error: null }
      : { data: null, error: { code: "42501", message: "denied" } });
    vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ rpc, from: tables.from }) } as never);
    const saved = await receiveTube("c-1", { patient: "SYN-002", day: 5, orderCode: null, conditions: ["LPS"] });
    expect(saved).toMatchObject({ visitId: "v-2", conditions: null });
    const receive = vi.fn().mockResolvedValue({ ok: true, message: "SYN-002 · day 5", tube: tube({ patient: "SYN-002", storedCode: "SYN-002", conditions: null }) });
    render(<ReceiveTube client={CEDAR} orders={[]} patients={[]} receive={receive} today="2099-03-22" />);
    readLabel("SYN-002");
    fireEvent.click(screen.getByLabelText(/Day pending/));
    fireEvent.change(screen.getByLabelText("Conditions"), { target: { value: "LPS" } });
    fireEvent.click(confirmButton());
    const done = (await screen.findByRole("heading", { name: "Tube saved" })).closest("section")!;
    expect(within(done).getByText("Conditions").nextSibling).toHaveTextContent("Could not be saved");
  });
});

describe("the printed label carries the conditions in its code", () => {
  it("<patient>-D<day>-<conditions>, and the code alone with the conditions for a pending day", () => {
    expect(tubeLabelText("P-91", 5, ["Vehicle", "TL0259"])).toBe("P-91-D5-Vehicle-TL0259");
    expect(tubeLabelText("P-91", null, ["LPS"])).toBe("P-91-LPS");
    expect(tubeLabelText("P-91", -3, [])).toBe("P-91-D-3");
    expect(tubeLabelText("P-91", 5)).toBe("P-91-D5");
  });
  it("the label page prints the stored conditions of a tube received with them", async () => {
    const saved = await receiveTubeAction({ client: CEDAR.id, order: null, patient: "SYN-733", day: 5, conditions: ["Vehicle", "TL0259"] });
    if (!saved.ok) throw new Error(saved.error);
    render(await LabelPage({ searchParams: Promise.resolve({ visit: saved.tube!.visitId! }) }));
    expect(screen.getByRole("figure", { name: "Tube label SYN-733-D5-Vehicle-TL0259" })).toBeVisible();
  });
});

describe("0065: the conditions' table and its one writer", () => {
  const dir = resolve(__dirname, "../../../db/admin/migrations") + "/";
  const file = readdirSync(dir).find(name => name.startsWith("0065_"));
  const sql = file ? readFileSync(dir + file, "utf8") : "";
  it("is a new migration 0065 with a lab-only table, never deleted, and a writer for the roles that receive tubes", () => {
    expect(file).toBe("0065_visit_conditions.sql");
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS admin\.visit_condition \(\s*visit_id\s+uuid PRIMARY KEY REFERENCES admin\.visit/);
    expect(sql).toContain("CREATE OR REPLACE TRIGGER refuse_delete BEFORE DELETE ON admin.visit_condition");
    expect(sql).toContain("USING (admin.is_lab_staff(auth.uid()))");
    // Replay-safe, as the migrations after 0057 are (applied twice, nothing changes).
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION admin\.set_visit_conditions\(p_visit_id uuid, p_conditions text\[\]\)/);
    expect(sql).toContain("PERFORM admin.require_lab_writer(");
    expect(sql).toContain("admin.looks_like_mrn(");
    // A second reception keeps the first conditions.
    expect(sql).toContain("ON CONFLICT (visit_id) DO NOTHING");
    expect(sql).toContain("GRANT SELECT ON admin.visit_condition TO authenticated;");
    expect(sql).not.toMatch(/GRANT (INSERT|UPDATE|DELETE)/);
  });
});
