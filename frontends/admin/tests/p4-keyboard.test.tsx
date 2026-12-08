// P4 of the sweep's proposals (the project owner, 2026-12-05: "ok hazlo"): Receive a tube without the mouse. A
// scanner's Enter jumps to the day, the keys 0, 7 and 14 pick those days, Enter confirms: three actions per tube
// (research criterion C20). Synthetic data only.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ReceiveTube } from "@/components/receive-tube";
import { typeConditions } from "./helpers/conditions";

const CEDAR = { id: "example-cedar", name: "Example Cedar" };
// SYN-001: days 0 and 7, the client's usual gap 7, so D14 is suggested and the buttons are D0, D14, D21.
const patients = [{ code: "SYN-001", days: [0, 7], pending: 0 }, { code: "SYN-002", days: [0, 7], pending: 0 }];
function scan(text: string) {
  const field = screen.getByLabelText("Label text");
  fireEvent.change(field, { target: { value: text } });
  // A scanner types the code and presses Enter: the form submits.
  fireEvent.submit(field.closest("form")!);
  typeConditions();
}

describe("P4: Receive a tube without the mouse", () => {
  it("after a scan, focus is on the suggested day", () => {
    render(<ReceiveTube client={CEDAR} orders={[]} patients={patients} receive={vi.fn()} today="2099-03-22" />);
    scan("SYN-001");
    expect(screen.getByRole("radio", { name: "D14 suggested" })).toHaveFocus();
  });

  it("the keys pick the day: 0, 7, then 1 and 4 for 14; a day without a button goes to Other", () => {
    vi.useFakeTimers();
    try {
      render(<ReceiveTube client={CEDAR} orders={[]} patients={patients} receive={vi.fn()} today="2099-03-22" />);
      scan("SYN-001");
      const focused = () => document.activeElement as HTMLElement;
      fireEvent.keyDown(focused(), { key: "0" });
      expect(screen.getByRole("radio", { name: "D0" })).toBeChecked();
      act(() => { vi.advanceTimersByTime(1000); });
      fireEvent.keyDown(focused(), { key: "1" });
      fireEvent.keyDown(focused(), { key: "4" });
      expect(screen.getByRole("radio", { name: "D14 suggested" })).toBeChecked();
      act(() => { vi.advanceTimersByTime(1000); });
      fireEvent.keyDown(focused(), { key: "3" });
      expect(screen.getByLabelText("Day of the visit")).toHaveValue(3);
      expect(screen.getByRole("radio", { name: "D14 suggested" })).not.toBeChecked();
    } finally {
      vi.useRealTimers();
    }
  });

  it("Enter confirms the tube with the day picked", async () => {
    const receive = vi.fn().mockResolvedValue({ ok: false, error: "Synthetic refusal" });
    render(<ReceiveTube client={CEDAR} orders={[]} patients={patients} receive={receive} today="2099-03-22" />);
    scan("SYN-001");
    // The suggestion is never picked for you: a key picks it, then Enter confirms.
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "1" });
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "4" });
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Enter" });
    await screen.findByRole("alert");
    expect(receive).toHaveBeenCalledWith(expect.objectContaining({ patient: "SYN-001", day: 14 }));
  });

  it("Enter does nothing until a day is picked, and never from the request line", () => {
    const receive = vi.fn();
    render(<ReceiveTube client={CEDAR} orders={[]} patients={[]} receive={receive} today="2099-03-22" />);
    scan("SYN-050");
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Enter" });
    expect(receive).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("radio", { name: "D0" }));
    fireEvent.keyDown(screen.getByLabelText("Reception date"), { key: "Enter" });
    expect(receive).not.toHaveBeenCalled();
  });
});
