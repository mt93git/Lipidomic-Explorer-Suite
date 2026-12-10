// Receive a tube, step 4 on a phone (the project owner, 2026-12-10: "haz que baje hasta el mensaje"): when Enter, a comma
// or Add cannot add a condition, the page scrolls the reason into view, and on a phone it stops above the sticky Confirm
// bar (scroll-margin-bottom), so the bar never covers it. An added condition does not scroll. Synthetic data only.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ReceiveTube } from "@/components/receive-tube";

vi.mock("next/navigation", () => ({
  usePathname: () => "/receive", useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }), useSearchParams: () => new URLSearchParams(),
}));

const CEDAR = { id: "example-cedar", name: "Example Cedar" };
const scrolled: { element: Element; options: unknown }[] = [];
const original = Element.prototype.scrollIntoView;
beforeEach(() => {
  scrolled.length = 0;
  Element.prototype.scrollIntoView = function (this: Element, options?: unknown) { scrolled.push({ element: this, options }); };
});
afterEach(() => { Element.prototype.scrollIntoView = original; });

function open() {
  render(<ReceiveTube client={CEDAR} orders={[]} patients={[{ code: "SYN-001", days: [0], pending: 0 }]} receive={vi.fn()} today="2099-03-22" />);
  fireEvent.change(screen.getByLabelText("Label text"), { target: { value: "SYN-001" } });
  fireEvent.click(screen.getByRole("button", { name: "Use this ID" }));
  fireEvent.change(screen.getByLabelText("Day of the visit"), { target: { value: "5" } });
  scrolled.length = 0;
}
const field = () => screen.getByLabelText("Conditions");

describe("Receive a tube: a refused condition is scrolled into view", () => {
  it("Enter and Add on a condition that is not valid scroll its reason into view, nearest", () => {
    open();
    fireEvent.change(field(), { target: { value: "LTB4-RvD4" } });
    expect(scrolled).toEqual([]);
    fireEvent.keyDown(field(), { key: "Enter" });
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("The condition LTB4-RvD4 must be letters, digits and + only.");
    expect(scrolled).toEqual([{ element: alert, options: { block: "nearest" } }]);
    fireEvent.click(screen.getByRole("button", { name: "Add condition" }));
    expect(scrolled).toHaveLength(2);
  });
  it("an added condition does not scroll", () => {
    open();
    fireEvent.change(field(), { target: { value: "Vehicle" } });
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(scrolled).toEqual([]);
  });
  it("on a phone the reason stops above the sticky Confirm bar", () => {
    const css = readFileSync(resolve(process.cwd(), "src/components/study.module.css"), "utf8");
    expect(css).toMatch(/\n\.conditionError \{ scroll-margin-bottom: 112px; \}/);
    expect(readFileSync(resolve(process.cwd(), "src/components/label-capture.tsx"), "utf8")).toMatch(/className=\{`field-error \$\{styles\.conditionError\}`\} role="alert"/);
  });
});
