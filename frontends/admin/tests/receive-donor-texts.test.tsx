// Receive a tube with Donor chosen says donor, not patient (the project owner, 2026-12-05: "Sí, antes", before the
// mail to Paula). With Patient chosen, every text is as before. Synthetic data only.
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ReceiveTube } from "@/components/receive-tube";
import { suggestDay } from "@/lib/study-intake";

const CEDAR = { id: "example-cedar", name: "Example Cedar" };
const people = [{ code: "SYN-001", days: [0, 7], pending: 0 }, { code: "Donor-3", days: [], pending: 1 }];
const page = () => render(<ReceiveTube client={CEDAR} orders={[]} patients={people} draws={[]} receive={vi.fn()} today="2099-03-22" />);

describe("Receive a tube says donor when Donor is chosen", () => {
  it("the Label step asks for the donor ID with Donor, the patient ID with Patient", () => {
    page();
    fireEvent.click(screen.getByRole("radio", { name: "Donor" }));
    expect(screen.getByText("Type or paste the donor ID on the tube, or scan its barcode.")).toBeVisible();
    fireEvent.click(screen.getByRole("radio", { name: "Patient" }));
    expect(screen.getByText("Type or paste the patient ID on the tube, or scan its barcode.")).toBeVisible();
  });

  it("the day's note names a new donor, and a known donor with no day yet", () => {
    expect(suggestDay("Donor-7", people, 7).note).toBe("New donor for this client: enter the day of this visit.");
    expect(suggestDay("Donor-3", people, 7).note).toBe("This donor has no visit with a day yet: enter the day of this visit.");
    // Patients: as before.
    expect(suggestDay("SYN-050", people, 7).note).toBe("New patient for this client: enter the day of this visit.");
    expect(suggestDay("SYN-001", people, 7)).toEqual({ day: 14, note: "(last visit 7 + usual gap 7)" });
  });

  // A3-18: a donor's tube has no day: the day step is the one line "No day (donor)".
  it("after reading Donor-7 the label says new donor and the day step is No day (donor)", () => {
    page();
    fireEvent.click(screen.getByRole("radio", { name: "Donor" }));
    fireEvent.change(screen.getByLabelText("Label text"), { target: { value: "Donor-7" } });
    fireEvent.click(screen.getByRole("button", { name: "Use this ID" }));
    expect(screen.queryByText("New donor for this client: enter the day of this visit.")).toBeNull();
    expect(screen.getByRole("heading", { name: "No day (donor)" })).toBeVisible();
    expect(screen.getByText("New donor for Example Cedar")).toBeVisible();
  });
});
