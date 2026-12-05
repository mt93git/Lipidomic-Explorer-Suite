// Receive a tube remembers, in this browser, the last Patient or Donor chosen for each client (the project owner,
// 2026-12-05: "Remember last choice", for the donors' client, where no field says the client is one of donors). Nothing
// remembered: as before (the kind of the client's last reception). The switch is still there. Synthetic data only.
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ReceiveTube } from "@/components/receive-tube";
import type { IntakeDraw } from "@/lib/study-intake";

const CEDAR = { id: "example-cedar", name: "Example Cedar" };
const ATLAS = { id: "example-atlas", name: "Example Atlas" };
const patients = [{ code: "P-32", days: [0], pending: 0 }, { code: "Donor-24", days: [0], pending: 0 }];
// The last reception is a patient: without a remembered choice the page starts on Patient.
const draws: IntakeDraw[] = [{ code: "Donor-24", day: 0, receivedOn: "2099-03-01" }, { code: "P-32", day: 0, receivedOn: "2099-03-02" }];
const page = (client = CEDAR, extra: { preset?: string } = {}) => render(<ReceiveTube client={client} orders={[]} patients={patients} draws={draws} receive={vi.fn()} today="2099-03-22" {...extra} />);

describe("Receive a tube remembers Patient or Donor per client", () => {
  it("nothing remembered: starts on the kind of the last reception, as before", () => {
    page();
    expect(screen.getByRole("radio", { name: "Patient" })).toBeChecked();
    expect(screen.getByRole("button", { name: "Use suggested: P-33" })).toBeVisible();
  });

  it("choosing Donor is remembered for that client: the next visit starts on Donor and suggests the next donor", () => {
    const first = page();
    fireEvent.click(screen.getByRole("radio", { name: "Donor" }));
    first.unmount();
    page();
    expect(screen.getByRole("radio", { name: "Donor" })).toBeChecked();
    expect(screen.getByRole("button", { name: "Use suggested: Donor-25" })).toBeVisible();
    // The switch still changes it, and that is remembered in turn.
    fireEvent.click(screen.getByRole("radio", { name: "Patient" }));
    expect(screen.getByRole("button", { name: "Use suggested: P-33" })).toBeVisible();
  });

  it("is kept per client: another client starts as before", () => {
    const first = page();
    fireEvent.click(screen.getByRole("radio", { name: "Donor" }));
    first.unmount();
    page(ATLAS);
    expect(screen.getByRole("radio", { name: "Patient" })).toBeChecked();
  });

  it("Receive a tube for one patient (from the patient page) still reads that patient", () => {
    const first = page();
    fireEvent.click(screen.getByRole("radio", { name: "Donor" }));
    first.unmount();
    page(CEDAR, { preset: "P-32" });
    expect(screen.getByText("Patient P-32")).toBeVisible();
  });

  it("stores only the kind, under the client's id, in this browser", () => {
    const first = page();
    fireEvent.click(screen.getByRole("radio", { name: "Donor" }));
    first.unmount();
    expect(window.localStorage.getItem("le-receive-kind:example-cedar")).toBe("donor");
  });
});
