// Receive a tube, step 4 as tags (the project owner, 2026-12-10: "estilo etiquetas que se van añadiendo una a una, en
// vez de usar un solo campo de texto"). A condition is typed and added with Enter, a comma or Add; each one is a tag
// with its own Remove button; Backspace in the empty field takes the last one back. A combined condition is ONE tag:
// "LTB4 + RvD4" is added as LTB4+RvD4 (spaces around + are dropped), never as three. What is saved is the same list as
// before (one to six, letters, digits and + only, lib/tube-conditions.ts); a condition still in the field counts, so
// nothing typed is lost. Synthetic data only.
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ReceiveTube } from "@/components/receive-tube";
import { conditionPieces } from "@/lib/tube-conditions";

vi.mock("next/navigation", () => ({
  usePathname: () => "/receive", useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }), useSearchParams: () => new URLSearchParams(),
}));

const CEDAR = { id: "example-cedar", name: "Example Cedar" };
const confirmButton = () => screen.getByRole("button", { name: /^Confirm( |$)/ });
function open(receive = vi.fn()) {
  render(<ReceiveTube client={CEDAR} orders={[]} patients={[{ code: "SYN-001", days: [0], pending: 0 }]} receive={receive} today="2099-03-22" />);
  fireEvent.change(screen.getByLabelText("Label text"), { target: { value: "SYN-001" } });
  fireEvent.click(screen.getByRole("button", { name: "Use this ID" }));
  fireEvent.change(screen.getByLabelText("Day of the visit"), { target: { value: "5" } });
  return receive;
}
const field = () => screen.getByLabelText("Conditions");
const tags = () => within(screen.getByRole("list", { name: "Conditions added" })).queryAllByRole("listitem").map(item => item.firstChild!.textContent);
function add(text: string, key = "Enter") {
  fireEvent.change(field(), { target: { value: text } });
  fireEvent.keyDown(field(), { key });
}

describe("a combined condition is one piece", () => {
  it("drops the spaces around +, and splits the rest as before", () => {
    expect(conditionPieces("LTB4 + RvD4")).toEqual(["LTB4+RvD4"]);
    expect(conditionPieces(" TL0259 +LPS ")).toEqual(["TL0259+LPS"]);
    expect(conditionPieces("Vehicle TL0259, LPS_x2")).toEqual(["Vehicle", "TL0259", "LPS", "x2"]);
    expect(conditionPieces("   ")).toEqual([]);
  });
});

describe("Receive a tube: step 4 as tags", () => {
  it("adds a condition with Enter, a comma or Add, and empties the field each time", () => {
    open();
    expect(tags()).toEqual([]);
    add("Vehicle");
    expect(tags()).toEqual(["Vehicle"]);
    expect(field()).toHaveValue("");
    add("TL0259", ",");
    fireEvent.change(field(), { target: { value: "LPS" } });
    fireEvent.click(screen.getByRole("button", { name: "Add condition" }));
    expect(tags()).toEqual(["Vehicle", "TL0259", "LPS"]);
    expect(field()).toHaveValue("");
  });

  it("adds LTB4 + RvD4 as one tag, and pasted words as one tag each", () => {
    open();
    add("LTB4 + RvD4");
    expect(tags()).toEqual(["LTB4+RvD4"]);
    add("Vehicle TL0259");
    expect(tags()).toEqual(["LTB4+RvD4", "Vehicle", "TL0259"]);
  });

  it("removes a tag with its button or Backspace in the empty field, and keeps the focus in the field", () => {
    open();
    add("Vehicle"); add("TL0259"); add("LPS");
    fireEvent.click(screen.getByRole("button", { name: "Remove TL0259" }));
    expect(tags()).toEqual(["Vehicle", "LPS"]);
    expect(field()).toHaveFocus();
    fireEvent.keyDown(field(), { key: "Backspace" });
    expect(tags()).toEqual(["Vehicle"]);
    // Backspace with text in the field edits the text, it does not remove a tag.
    fireEvent.change(field(), { target: { value: "L" } });
    fireEvent.keyDown(field(), { key: "Backspace" });
    expect(tags()).toEqual(["Vehicle"]);
  });

  it("keeps a condition that is not valid in the field with its reason, and adds nothing", () => {
    open();
    add("LTB4-RvD4");
    expect(tags()).toEqual([]);
    expect(field()).toHaveValue("LTB4-RvD4");
    expect(screen.getByRole("alert")).toHaveTextContent("The condition LTB4-RvD4 must be letters, digits and + only.");
    expect(confirmButton()).toBeDisabled();
    for (const name of ["A", "B", "C", "D", "E", "F"]) add(name);
    add("G");
    expect(tags()).toEqual(["A", "B", "C", "D", "E", "F"]);
    expect(screen.getByRole("alert")).toHaveTextContent("Six conditions at most.");
  });

  it("Enter adds, it never confirms; Confirm sends the tags and a condition still in the field", async () => {
    const receive = open(vi.fn().mockResolvedValue({ ok: false, message: "Synthetic refusal." }));
    expect(confirmButton()).toBeDisabled();
    add("Vehicle");
    expect(receive).not.toHaveBeenCalled();
    expect(confirmButton()).toBeEnabled();
    fireEvent.change(field(), { target: { value: "TL0259 + LPS" } });
    expect(screen.getByText("Conditions", { selector: "span" }).nextSibling).toHaveTextContent("Vehicle TL0259+LPS");
    fireEvent.click(confirmButton());
    await waitFor(() => expect(receive).toHaveBeenCalledWith(expect.objectContaining({ conditions: ["Vehicle", "TL0259+LPS"] })));
  });
});
