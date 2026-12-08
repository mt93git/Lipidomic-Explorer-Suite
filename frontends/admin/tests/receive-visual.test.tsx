// P5 of the 2026-12-04 visual proposal: Receive a tube's visual layer on top of U2. The order and the request fold into
// one line above the label (what is set stays in view), the photo comes first and Confirm stays under the thumb on a
// phone, and the finished state draws its tick. Behaviour is U2's and is tested there. Synthetic data only.
import { fireEvent, render, screen, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cookies } from "next/headers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ReceiveTube } from "@/components/receive-tube";
import styles from "@/components/study.module.css";
import { demoSession } from "@/lib/demo";
import { getEnvironment } from "@/lib/environment";
import { getAppSession, requireWorkspace } from "@/lib/session";
import type { TubeResult } from "@/lib/study-intake";
import { typeConditions } from "./helpers/conditions";

vi.mock("next/headers", () => ({ cookies: vi.fn(), headers: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/environment", () => ({ getEnvironment: vi.fn() }));
vi.mock("@/lib/session", () => ({ getAppSession: vi.fn(), requireWorkspace: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/action-redirect", () => ({ redirectAfterAction: async (url: string) => { throw new Error(`redirect:${url}`); } }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getEnvironment).mockReturnValue({ mock: true, url: "", anonKey: "" });
  vi.mocked(getAppSession).mockResolvedValue(demoSession);
  vi.mocked(requireWorkspace).mockResolvedValue(demoSession);
  vi.mocked(cookies).mockResolvedValue({ get: () => undefined, set: () => undefined } as never);
});

const CEDAR = { id: "example-cedar", name: "Example Cedar" };
const ORDERS = [{ code: "ORD044", title: "Synthetic follow-up" }];
const tube = (extra: Partial<TubeResult> = {}): TubeResult => ({ patient: "SYN-001", day: 21, patientCreated: false, visitCreated: true, visitId: "v-1",
  receivedOn: "2099-03-22", token: null, issue: null, requestedFor: [], readBack: true, storedCode: "SYN-001", ...extra });
const request = () => screen.getByText("Order and request").closest("details")!;

describe("P5: Receive a tube's visual layer", () => {
  // Step 3 of the prototype plan: the line sits under the steps (on desktop "Ready to save" lists it beside them).
  it("folds the order and the request into one closed line under the steps, naming what is set", () => {
    render(<ReceiveTube client={CEDAR} orders={ORDERS} patients={[]} receive={vi.fn()} today="2099-03-22" />);
    const details = request();
    expect(details).not.toHaveAttribute("open");
    expect(details).toContainElement(screen.getByLabelText("Arrived with order"));
    expect(details).toContainElement(screen.getByLabelText("Asked for by"));
    expect(within(details.querySelector("summary")!).getByText("No order · For nothing yet · Received today")).toBeInTheDocument();
    // The label area comes first, in view.
    expect(details.compareDocumentPosition(screen.getByLabelText("Label text")) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    expect(screen.getByLabelText("Label text")).toBeVisible();
    fireEvent.change(screen.getByLabelText("Arrived with order"), { target: { value: "ORD044" } });
    fireEvent.click(within(details).getByRole("checkbox", { name: "Behaviour Atlas" }));
    fireEvent.change(screen.getByLabelText("Reception date"), { target: { value: "2099-03-20" } });
    expect(within(details.querySelector("summary")!).getByText("ORD044 · For Behaviour Atlas · Received 2099-03-20")).toBeInTheDocument();
  });

  it("opens the line when the request stops a Confirm, so the field to fix is in view", async () => {
    const receive = vi.fn();
    render(<ReceiveTube client={CEDAR} orders={[]} patients={[]} receive={receive} today="2099-03-22" />);
    fireEvent.click(within(request()).getByRole("checkbox", { name: "Partner centre" }));
    fireEvent.change(screen.getByLabelText("Label text"), { target: { value: "SYN-001" } });
    fireEvent.click(screen.getByRole("button", { name: "Use this ID" }));
    typeConditions();
    fireEvent.click(screen.getByLabelText(/Day pending/));
    fireEvent.click(screen.getByRole("button", { name: /^Confirm( |$)/ }));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(receive).not.toHaveBeenCalled();
    expect(request()).toHaveAttribute("open");
  });

  // Step 4 of the prototype plan: the "saved" illustration (with its own tick) takes the drawn tick's place.
  it("shows the saved illustration on the finished state", async () => {
    const receive = vi.fn().mockResolvedValue({ ok: true, message: "SYN-001 · day pending", tube: tube({ day: null }) });
    render(<ReceiveTube client={CEDAR} orders={[]} patients={[]} receive={receive} today="2099-03-22" />);
    fireEvent.change(screen.getByLabelText("Label text"), { target: { value: "SYN-001" } });
    fireEvent.click(screen.getByRole("button", { name: "Use this ID" }));
    typeConditions();
    fireEvent.click(screen.getByLabelText(/Day pending/));
    fireEvent.click(screen.getByRole("button", { name: /^Confirm( |$)/ }));
    const heading = await screen.findByRole("heading", { name: "Tube saved" });
    expect(heading.closest("section")!.querySelector('[data-spot="saved"]')).not.toBeNull();
  });

  it("on a phone puts the photo first and keeps Confirm in a bar at the bottom", () => {
    const css = readFileSync(resolve(process.cwd(), "src/components/study.module.css"), "utf8").replace(/\r\n/g, "\n");
    const phone = css.slice(css.lastIndexOf("@media (max-width: 760px) {"));
    expect(phone).toMatch(/\.photoButton[^{]*\{ order: -1; \}/);
    expect(phone).toMatch(/\.confirmRow \{ position: sticky; bottom: 0;/);
  });
});

// The project owner (2026-12-05), on the Label step in production: "no se ve un buen padding". One grid of two equal
// columns, 12 px between every control, the field and the buttons 48 px tall, one column on a phone.
describe("the Label step's grid", () => {
  it("puts the field, its suggestion and the three ways to read the label in one grid", () => {
    render(<ReceiveTube client={CEDAR} orders={[]} patients={[{ code: "SYN-001", days: [0], pending: 0 }]} receive={vi.fn()} today="2099-03-22"
      readPhoto={vi.fn()} draws={[{ code: "SYN-001", day: 0, receivedOn: "2099-03-01" }]} />);
    const field = screen.getByLabelText("Label text");
    const grid = field.parentElement!;
    expect(grid).toHaveClass(styles.entryGrid);
    expect(grid).toHaveAttribute("data-suggested", "true");
    expect(within(grid).getByRole("button", { name: "Use suggested: SYN-002" })).toHaveClass(styles.suggestButton);
    for (const name of ["Use this ID", "Photo (optional)"]) expect(grid).toContainElement(screen.getByRole("button", { name }));
    fireEvent.change(field, { target: { value: "SYN-003" } });
    expect(grid).not.toHaveAttribute("data-suggested");
  });
  it("keeps 12 px between controls and 48 px for the field and the buttons", () => {
    const css = readFileSync(resolve(process.cwd(), "src/components/study.module.css"), "utf8").replace(/\r\n/g, "\n");
    expect(css).toMatch(/\n\.entryGrid \{ display: grid; grid-template-columns: repeat\(2, minmax\(0, 1fr\)\); gap: 12px;/);
    expect(css).toMatch(/\n\.entryInput \{ width: 100%; height: 48px;/);
    expect(css).toMatch(/\n\.entryGrid :global\(\.button\) \{ min-height: 48px; margin: 0; \}/);
    const phone = css.slice(css.lastIndexOf("@media (max-width: 760px) {"));
    expect(phone).toMatch(/\.entryGrid\.entryGrid \{ grid-template-columns: minmax\(0, 1fr\); \}/);
    // Under 440 px of form (768 and 1024 px windows, where the side card moves under the form): one column too.
    expect(css).toMatch(/\n\.stepBody \{ min-width: 0; container-type: inline-size; \}/);
    expect(css).toMatch(/@container \(max-width: 440px\) \{\n {2}\.entryGrid\.entryGrid \{ grid-template-columns: minmax\(0, 1fr\); \}/);
  });
});
