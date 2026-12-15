// 0096: "Move to another client" on the patient page (lab Owner or Admin): the whole patient with their tubes, with a
// reason and a confirm step, then the page opens under the new client. Synthetic data only.
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MovePatient } from "@/components/move-patient";
import { auditSummary } from "@/lib/audit";
import { moveDemoPatient } from "@/lib/move-patient";
import { seedDemoStudies, type DemoStudyState } from "@/lib/study";

const session = vi.hoisted(() => ({ role: "Admin" }));
vi.mock("next/headers", () => ({ headers: vi.fn(async () => new Headers()) }));
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new Error(`redirect:${url}`); } }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/session", () => ({ getAppSession: vi.fn(async () => ({ view: "staff", role: session.role, userId: "u-1",
  clients: [{ id: "example-cedar", name: "Example Cedar" }, { id: "example-birch", name: "Example Birch" }] })) }));
vi.mock("@/lib/data/studies", () => ({ movePatient: vi.fn(async () => undefined) }));
const REASON = "Synthetic: registered under the wrong client";
beforeEach(() => { session.role = "Admin"; });

describe("the demo's move (as admin.move_patient_to_client)", () => {
  const state = (): DemoStudyState => ({ ...seedDemoStudies(), sampleVisit: { "ORD001-S001": "v-2" },
    patients: [{ id: "p-1", clientId: "a", code: "P-31" }, { id: "p-2", clientId: "a", code: "P-32" }, { id: "p-3", clientId: "b", code: "Patient-031" }] as never,
    visits: [{ id: "v-1", patientId: "p-1", day: 5, label: null, orderCode: "ORD001" }, { id: "v-2", patientId: "p-2", day: 5, label: null }] });
  it("moves the patient and detaches its tubes from the old client's order", () => {
    const next = moveDemoPatient({ ...state(), patients: state().patients.slice(0, 2) }, "a", "P-31", "b");
    expect(next.patients[0].clientId).toBe("b");
    expect(next.visits[0]).toMatchObject({ day: 5, orderCode: null });
  });
  it("refuses a patient with samples and a name the other client has", () => {
    expect(() => moveDemoPatient(state(), "a", "P-32", "b")).toThrow(/has samples in this client's orders/);
    expect(() => moveDemoPatient(state(), "a", "P-31", "b")).toThrow(/already has a patient called P-31/);
  });
});

describe("the action", () => {
  const form = (extra: Record<string, string> = {}) => {
    const data = new FormData();
    for (const [name, value] of Object.entries({ client: "example-cedar", patient: "SYN-002", to: "example-birch", reason: REASON, confirm: "yes", ...extra })) data.set(name, value);
    return data;
  };
  it("moves after the confirm step, then opens the patient under the new client", async () => {
    const { movePatientAction } = await import("@/app/(workspace)/patients/[pseudonym]/move-action");
    const { movePatient } = await import("@/lib/data/studies");
    await expect(movePatientAction({}, form())).rejects.toThrow(/redirect:.*\/patients\/SYN-002\?client=example-birch$/);
    expect(movePatient).toHaveBeenCalledWith("example-cedar", "SYN-002", "example-birch", REASON);
  });
  it("refuses without the confirm step, to an unknown or the same client, with a short reason, and by an operator", async () => {
    const { movePatientAction } = await import("@/app/(workspace)/patients/[pseudonym]/move-action");
    const { movePatient } = await import("@/lib/data/studies");
    vi.mocked(movePatient).mockClear();
    expect(await movePatientAction({}, form({ confirm: "" }))).toEqual({ error: "Confirm the move first." });
    for (const to of ["example-cedar", "someone-else", ""]) expect(await movePatientAction({}, form({ to }))).toEqual({ error: "Choose the client that takes this patient." });
    expect(await movePatientAction({}, form({ reason: "short" }))).toEqual({ error: "Write a reason of at least 10 characters" });
    session.role = "Operator";
    expect(await movePatientAction({}, form())).toEqual({ error: "Only a lab Owner or Admin can move a patient to another client." });
    expect(movePatient).not.toHaveBeenCalled();
  });
});

it("the form asks for the client and a reason, then says what moves before anything is sent", async () => {
  render(<MovePatient client="example-cedar" clientName="Example Cedar" patient="SYN-002" tubes={3} others={[{ id: "example-birch", name: "Example Birch" }]} />);
  fireEvent.click(screen.getByText("Move to another client"));
  fireEvent.click(await screen.findByRole("button", { name: "Continue" }));
  expect(screen.getByRole("alert")).toHaveTextContent("Choose the client that takes this patient.");
  fireEvent.change(screen.getByLabelText("New client"), { target: { value: "example-birch" } });
  fireEvent.change(screen.getByLabelText("Reason for the move"), { target: { value: REASON } });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  expect(screen.getByRole("group", { name: "Confirm the move of SYN-002" })).toHaveTextContent("Move SYN-002 and its 3 tubes from Example Cedar to Example Birch?");
  expect(new FormData(screen.getByRole("form") as HTMLFormElement).get("to")).toBe("example-birch");
  expect(screen.getByRole("button", { name: "Move the patient" })).toBeEnabled();
});

it("the audit log names the move", () => {
  expect(auditSummary({ id: 1, createdAt: "2099-03-01T00:00:00Z", actor: null, entity: "patient_client", entityId: "p", action: "UPDATE",
    before: { client_id: "a" }, after: { client_id: "b", code: "P-31", tubes: 2 } } as never, { orders: {}, people: {}, datasets: {} } as never)).toBe("Patient moved to another client (2 tubes)");
});
