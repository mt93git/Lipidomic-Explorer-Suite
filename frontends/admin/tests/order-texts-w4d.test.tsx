// Sample sync risks, W4d: the order page's history in the lab's time (F11) and the client's withdrawal sentence with
// one closing mark (F12). Synthetic data only.
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { OrderDetail } from "@/components/order-detail";
import { ClientOrderDetail } from "@/components/client-order-detail";
import { closeSentence, type ClientOrder } from "@/lib/client-portal";
import type { Client, Order } from "@/lib/models";

vi.mock("server-only", () => ({}));

const client: Client = { id: "client-cedar", name: "Cedar Lab", color: "cedar" };
// 02:30 UTC on Nov 3 is still Nov 2 in the lab (America/New_York, EST).
const late = "2026-11-03T02:30:00Z";
const order: Order = {
  code: "ORD045", clientId: client.id, description: "Liver study", stage: 9, sampleCount: 2, completedSamples: 2, sampleType: "Plasma", panel: "Panel A",
  due: "2026-11-20", received: "2026-10-02", owner: "Unassigned", released: true,
  retired: { version: 1, status: "withdrawn", reason: "wrong sample metadata", at: late },
  gates: [{ label: "Dataset v1 built", status: "ok" }],
  history: [{ date: late, title: "Shipment received", actor: "Lab staff" }, { date: "2026-07-01T14:05:00Z", title: "Order created", actor: "Client" }],
};

describe("F11: the order history reads in the lab's time", () => {
  it("history instants in lab time with its zone, never UTC", () => {
    render(<OrderDetail order={order} client={client} example={false} />);
    const history = within(screen.getByRole("heading", { level: 2, name: "History" }).closest("section")!);
    expect(history.getByText("Nov 2, 2026, 21:30 EST")).toBeVisible();
    expect(history.getByText("Jul 1, 2026, 10:05 EDT")).toBeVisible();
    expect(history.queryByText(/UTC/)).toBeNull();
  });
  it("a withdrawal instant is the lab's day; Received and Target date (already lab days) stay as written", () => {
    render(<OrderDetail order={order} client={client} example={false} />);
    expect(screen.getByText(/Dataset v1 was withdrawn on Nov 2, 2026: wrong sample metadata\./)).toBeVisible();
    expect(screen.getByText("Oct 2, 2026")).toBeVisible();
    expect(screen.getByText("Nov 20, 2026")).toBeVisible();
  });
});

describe("F12: the client's withdrawal sentence ends once", () => {
  it("closeSentence adds a period only when the text does not already end a sentence", () => {
    expect(closeSentence("on Nov 3: wrong metadata")).toBe("on Nov 3: wrong metadata.");
    expect(closeSentence("on Nov 3: wrong metadata. ")).toBe("on Nov 3: wrong metadata.");
    expect(closeSentence("on Nov 3: is this right?")).toBe("on Nov 3: is this right?");
    expect(closeSentence("on Nov 3")).toBe("on Nov 3.");
  });
  const withdrawn = (reason: string): ClientOrder => ({
    code: "ORD040", clientId: "client-cedar", title: "Example series", stage: "released", review: "accepted", acceptedAt: "2026-10-28T14:00:00Z", declineReason: null,
    panel: "Panel A", matrix: "Plasma", billingRef: null, expectedSamples: 2, registeredSamples: 2, requestedAt: "2026-10-28T14:00:00Z", receivedAt: "2026-11-02T15:41:00Z",
    release: { version: 1, releasedAt: "2026-11-01T12:00:00Z", datasetId: null, retired: { status: "withdrawn", reason, at: "2026-11-03T12:00:00Z" } },
  });
  for (const [reason, expected] of [
    ["Wrong sample metadata.", "Dataset v1 was withdrawn on Nov 3, 2026: Wrong sample metadata. No version"],
    ["Wrong sample metadata", "Dataset v1 was withdrawn on Nov 3, 2026: Wrong sample metadata. No version"],
    ["", "Dataset v1 was withdrawn on Nov 3, 2026. No version"],
  ] as const) it(`reason ${JSON.stringify(reason)}: one period`, () => {
    const { container } = render(<ClientOrderDetail order={withdrawn(reason)} clientName="Example Cedar" example={false} />);
    expect(container.textContent).toContain(expected);
    expect(container.textContent).not.toMatch(/\.\./);
  });
});

// W4d review ASTR7: the lab's own order page ends a withdrawal reason that already closes its sentence once too.
describe("W4d review ASTR7: the lab's withdrawal sentence ends once", () => {
  for (const [reason, expected] of [
    ["Wrong sample metadata.", "Dataset v1 was withdrawn on Nov 2, 2026: Wrong sample metadata. No version"],
    ["Wrong sample metadata", "Dataset v1 was withdrawn on Nov 2, 2026: Wrong sample metadata. No version"],
    ["", "Dataset v1 was withdrawn on Nov 2, 2026. No version"],
  ] as const) it(`reason ${JSON.stringify(reason)}: one period`, () => {
    const { container } = render(<OrderDetail order={{ ...order, retired: { ...order.retired!, reason } }} client={client} example={false} />);
    expect(container.textContent).toContain(expected);
    expect(container.textContent).not.toMatch(/\.\./);
  });
});
