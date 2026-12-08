import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { OrderStudyLine } from "@/components/order-study";
import { seedDemoStudies, type Study } from "@/lib/study";
import { demoOverview, demoStudyPool, orderAtlasLines } from "@/lib/study-view";

// ASTR25: the order's study line holds Link again's answer, so it uses relinkOrderAction too.
vi.mock("@/app/(workspace)/orders/[code]/actions", () => ({ addToStudyAction: vi.fn(), relinkOrderAction: vi.fn() }));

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

  it("right after Add to study, says the study was added and that no sample is linked yet", () => {
    render(<OrderStudyLine code="ORD047" value={{ study, choices: [study], linked: { samples: 0, visits: 0 } }} added />);
    expect(screen.getByRole("status")).toHaveTextContent("Study added · 0 samples linked yet");
  });

  it("offers to copy the Atlas codes of the order's samples going to the Atlas", () => {
    render(<OrderStudyLine code="ORD044" value={{ study, choices: [study], linked: { samples: 16, visits: 8 } }} atlas={[{ code: "SYN-001-D0", sample: "ORD044-S001", matrix: "plasma" }, { code: "SYN-002-D7", sample: "ORD044-S007", matrix: "plasma" }]} />);
    const line = screen.getByRole("group", { name: "Study" });
    expect(within(line).getByRole("button", { name: "Copy Atlas codes" })).toBeInTheDocument();
    expect(line).toHaveTextContent("SYN-001-D0, SYN-002-D7");
  });

  it("Copy Atlas codes copies one line per marked sample: Atlas code, sample ID and matrix, tab-separated", async () => {
    const overview = demoOverview(seedDemoStudies(), "STD001", demoStudyPool())!;
    const marked = { ...overview, samples: overview.samples.map(item => item.code === "ORD044-S002" ? { ...item, atlas: true } : item) };
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    render(<OrderStudyLine code="ORD044" value={{ study, choices: [study], linked: { samples: 16, visits: 8 } }} atlas={orderAtlasLines(marked, "ORD044")} />);
    fireEvent.click(screen.getByRole("button", { name: "Copy Atlas codes" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("SYN-001-D0\tORD044-S001\tplasma\nSYN-001-D0\tORD044-S002\tneutrophils\nSYN-002-D7\tORD044-S007\tplasma"));
    expect(await screen.findByRole("status")).toHaveTextContent("Copied 3 samples");
    Reflect.deleteProperty(navigator, "clipboard");
  });
});
