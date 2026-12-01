import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { OrderStudyLine } from "@/components/order-study";
import type { Study } from "@/lib/study";

vi.mock("@/app/(workspace)/orders/[code]/actions", () => ({ addToStudyAction: vi.fn() }));

const study: Study = { id: "example-study-1", clientId: "example-cedar", code: "STD001", title: "Synthetic follow-up study" };

describe("order page: the order's follow-up study", () => {
  it("an order outside a study reads Study: none and offers Add to study (the client's studies or a new one)", () => {
    render(<OrderStudyLine code="ORD047" value={{ study: null, choices: [study], linked: { samples: 0, visits: 0 } }} />);
    const line = screen.getByRole("group", { name: "Study" });
    expect(line).toHaveTextContent("Study: none · Add to study");
    const form = within(line).getByRole("form", { name: "Add to study" });
    expect(within(form).getByRole("option", { name: "STD001 · Synthetic follow-up study" })).toBeInTheDocument();
    expect(within(form).getByLabelText("Or a new study")).toHaveAttribute("name", "title");
    expect(within(form).getByRole("button", { name: "Add to study" })).toBeInTheDocument();
  });

  it("an order in a study shows its code, title and the samples linked to visits", () => {
    render(<OrderStudyLine code="ORD044" value={{ study, choices: [study], linked: { samples: 16, visits: 8 } }} />);
    const line = screen.getByRole("group", { name: "Study" });
    expect(line).toHaveTextContent("Study: STD001 · Synthetic follow-up study");
    expect(line).toHaveTextContent("16 samples linked to 8 visits");
    expect(within(line).getByRole("link", { name: "STD001" })).toHaveAttribute("href", "/studies/STD001");
    expect(within(line).queryByRole("form")).toBeNull();
    expect(line).toHaveTextContent("No sample of this order goes to the Atlas yet");
  });

  it("offers to copy the Atlas codes of the order's samples going to the Atlas", () => {
    render(<OrderStudyLine code="ORD044" value={{ study, choices: [study], linked: { samples: 16, visits: 8 } }} atlas={["SYN-001-D0", "SYN-002-D7"]} />);
    const line = screen.getByRole("group", { name: "Study" });
    expect(within(line).getByRole("button", { name: "Copy Atlas codes" })).toBeInTheDocument();
    expect(line).toHaveTextContent("SYN-001-D0, SYN-002-D7");
  });
});
