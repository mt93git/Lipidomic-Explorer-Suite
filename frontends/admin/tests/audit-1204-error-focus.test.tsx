// Admin UX audit 2026-12-04, lot B (A1-04, A1-14, A1-27): after an error, a step change or a result the keyboard
// focus lands somewhere on purpose: the error summary's first field, the new step's heading, the draft confirmation,
// the sign-in refusal, the saved preference, the refused tube's message or the field to fix, the label field after
// "Type it". Synthetic data only.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { emptyWizard, type WizardPanel } from "@/lib/order-wizard";
import { demoSession } from "@/lib/demo";
import { requireWorkspace } from "@/lib/session";
import { typeConditions } from "./helpers/conditions";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }), usePathname: () => "/", useSearchParams: () => new URLSearchParams() }));
vi.mock("@/lib/session", () => ({ requireWorkspace: vi.fn(), getAppSession: vi.fn() }));
vi.mock("@/app/actions", () => ({ signIn: vi.fn(), enterDemo: vi.fn() }));
vi.mock("@/app/(workspace)/new-order/actions", () => ({ placeOrderAction: vi.fn(), saveDraftAction: vi.fn(), discardDraftAction: vi.fn() }));
vi.mock("@/app/(workspace)/notifications/actions", () => ({ setNotificationAction: vi.fn(), setRuleAction: vi.fn() }));
vi.mock("@/lib/data/notifications", () => ({
  myNotificationSwitches: vi.fn(async () => []), recentNotificationLog: vi.fn(async () => []), notificationMatrix: vi.fn(async () => []),
  mayReadNotificationLog: () => false, mayEditNotificationRules: () => false, LOG_ROWS: 50,
}));
vi.mock("@/app/(workspace)/patients/[pseudonym]/actions", () => ({ saveTubeCommentAction: vi.fn() }));

const { signIn } = await import("@/app/actions");
const { saveDraftAction } = await import("@/app/(workspace)/new-order/actions");
const { OrderWizard } = await import("@/app/(workspace)/new-order/order-wizard");
const { SignInForm } = await import("@/components/sign-in-form");
const { ReceiveTube } = await import("@/components/receive-tube");

const clients = [{ id: "example-atlas", name: "Example Atlas", color: "atlas" as const }];
const panels: WizardPanel[] = [{ id: "panel-a", name: "Panel A", instrumentName: "Demo QQQ 1", rate: null }];
const wizard = (step: 1 | 2 | 3 | 4, fields: Partial<ReturnType<typeof emptyWizard>> = {}) =>
  render(<OrderWizard clients={clients} panels={panels} placedBy="Demo lab person" initial={{ draftId: null, step, data: { ...emptyWizard(), ...fields } }} />);
beforeEach(() => { vi.mocked(requireWorkspace).mockResolvedValue(demoSession); });

describe("A1-14 · New order", () => {
  it("lists the displayed step's errors in a summary that links each field, and focuses the first", async () => {
    wizard(1);
    fireEvent.click(screen.getByRole("button", { name: "Next: service" }));
    const summary = await screen.findByRole("alert");
    expect(summary).toHaveTextContent("2 fields need attention.");
    expect(screen.getByRole("link", { name: "Client" })).toHaveAttribute("href", "#wizard-clientId");
    expect(screen.getByRole("link", { name: "Order title" })).toHaveAttribute("href", "#wizard-title");
    await waitFor(() => expect(document.getElementById("wizard-clientId")).toHaveFocus());
  });
  it("fixing one field does not move the focus away from the person", async () => {
    wizard(1);
    fireEvent.click(screen.getByRole("button", { name: "Next: service" }));
    await waitFor(() => expect(document.getElementById("wizard-clientId")).toHaveFocus());
    fireEvent.change(document.getElementById("wizard-clientId")!, { target: { value: "example-atlas" } });
    await new Promise(resolve => setTimeout(resolve, 40));
    expect(document.getElementById("wizard-clientId")).toHaveFocus();
    expect(screen.getByRole("alert")).toHaveTextContent("1 field needs attention.");
  });
  it("a valid step change focuses the new step's heading", async () => {
    wizard(1, { clientId: "example-atlas", title: "Serum lipidome" });
    fireEvent.click(screen.getByRole("button", { name: "Next: service" }));
    await waitFor(() => expect(screen.getByRole("heading", { level: 2, name: "Service" })).toHaveFocus());
  });
  it("Edit on the review focuses the step it opens", async () => {
    wizard(4, { clientId: "example-atlas", title: "Serum lipidome", panelId: "panel-a" });
    fireEvent.click(screen.getByRole("button", { name: "Edit panel" }));
    await waitFor(() => expect(screen.getByRole("heading", { level: 2, name: "Service" })).toHaveFocus());
  });
  it("a saved draft focuses its confirmation", async () => {
    vi.mocked(saveDraftAction).mockResolvedValue({ ok: true, id: "draft-1", savedAt: "2099-03-22T10:00:00Z" } as never);
    wizard(1, { clientId: "example-atlas", title: "Serum lipidome" });
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(screen.getByText(/^Draft saved at/)).toHaveFocus());
  });
});

describe("A1-27 · Sign-in refusal", () => {
  it("takes the focus, on every refused attempt", async () => {
    vi.mocked(signIn).mockResolvedValue({ error: "Email or password is not right." });
    render(<SignInForm mock={false} />);
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "person@example.invalid" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "not-the-password" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveFocus());
    expect(screen.getByRole("alert")).toHaveTextContent("Email or password is not right.");
    // React clears the form after its action: the person types both fields again.
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "person@example.invalid" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "still-not-it" } });
    screen.getByLabelText("Password").focus();
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() => expect(signIn).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveFocus());
  });
});

describe("A1-27 · Notifications after a preference is saved", () => {
  it("the result takes the focus", async () => {
    const { default: NotificationsPage } = await import("@/app/(workspace)/notifications/page");
    render(await NotificationsPage({ searchParams: Promise.resolve({ saved: "batch_acquired-off" }) }));
    await waitFor(() => expect(screen.getByText(/A batch is acquired: off\./).closest("p")).toHaveFocus());
  });
});

describe("A1-04 · Receive a tube", () => {
  const CEDAR = { id: "example-cedar", name: "Example Cedar" };
  const readLabel = (text: string) => {
    fireEvent.change(screen.getByLabelText("Label text"), { target: { value: text } });
    fireEvent.click(screen.getByRole("button", { name: "Use this ID" }));
    typeConditions();
  };
  const confirmPending = (code: string) => {
    readLabel(code);
    fireEvent.click(screen.getByLabelText(/Day pending/));
    fireEvent.click(screen.getByRole("button", { name: /^Confirm( |$)/ }));
  };
  it("a refused save focuses its message, with the review still there", async () => {
    const receive = vi.fn().mockResolvedValue({ ok: false, error: "The save was refused." });
    render(<ReceiveTube client={CEDAR} orders={[]} patients={[]} receive={receive} today="2099-03-22" />);
    confirmPending("SYN-001");
    await waitFor(() => expect(screen.getByRole("alert")).toHaveFocus());
    expect(screen.getByRole("alert")).toHaveTextContent("The save was refused.");
  });
  it("a request refused before saving focuses the field to fix", async () => {
    const receive = vi.fn();
    render(<ReceiveTube client={CEDAR} orders={[]} patients={[]} receive={receive} today="2099-03-22" />);
    fireEvent.click(screen.getByLabelText("Partner centre"));
    confirmPending("SYN-001");
    await waitFor(() => expect(screen.getByLabelText("Partner recipient")).toHaveFocus());
    expect(receive).not.toHaveBeenCalled();
  });
  it("Type it puts the focus in the label field", async () => {
    render(<ReceiveTube client={CEDAR} orders={[]} patients={[]} receive={vi.fn()} today="2099-03-22" />);
    readLabel("SYN-001");
    fireEvent.click(screen.getByRole("button", { name: "Type it" }));
    await waitFor(() => expect(screen.getByLabelText("Label text")).toHaveFocus());
  });
});
