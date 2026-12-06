import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { OrderDetail } from "@/components/order-detail";
import type { Client, Order } from "@/lib/models";
import { applyFilters, emptyFilters } from "@/lib/pipeline-filters";

// A3-20 (auditoría 2026-12-04): Extracted se muestra como Registered también en el detalle del pedido y en el filtro Stage.
const client: Client = { id: "client-cedar", name: "Cedar Lab", color: "cedar" };
const order = (code: string, stage: number): Order => ({
  code, clientId: client.id, description: "Synthetic study", stage, sampleCount: 2, completedSamples: 0, sampleType: "Plasma", panel: "Panel A",
  due: "", received: "2026-11-02", owner: "Unassigned", gates: [{ label: "Checked", status: "ok" }], history: [],
});

describe("A3-20: no screen names the Extracted stage", () => {
  for (const stage of [2, 3]) {
    it(`an order stored at stage ${stage} is ready for In batch, not for Extracted`, () => {
      render(<OrderDetail order={order("ORD900", stage)} client={client} audience="staff" example={false} />);
      expect(screen.getByRole("heading", { level: 2, name: "Ready for in batch?" })).toBeVisible();
      expect(screen.queryByText(/extracted/i)).toBeNull();
    });
  }
  it("the Registered stage filter also keeps an order stored as Extracted", () => {
    const shown = applyFilters([order("ORD901", 2), order("ORD902", 3), order("ORD903", 4)], { ...emptyFilters, stages: [2] });
    expect(shown.map(item => item.code)).toEqual(["ORD901", "ORD902"]);
  });
});
