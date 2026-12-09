// 0069 (campaign "sample sync risks", W2, risk 6): one live patient per code up to the leading zeros of its number.
// Yale-099 beside a stored Yale-99 of the same client is refused by the database (hint person_zero_variant, the stored
// code in its detail); the data layer, the action and Receive a tube offer "Use Yale-99", never a second person.
// Synthetic data only.
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { receiveTubeAction } from "@/app/(workspace)/receive/actions";
import { ReceiveTube } from "@/components/receive-tube";
import { receiveTube } from "@/lib/data/study-intake";
import { demoSession } from "@/lib/demo";
import { getEnvironment } from "@/lib/environment";
import { patientCodeKey } from "@/lib/sample-label";
import { getAppSession, requireWorkspace } from "@/lib/session";
import { seedDemoStudies } from "@/lib/study";
import { receiveTubeInDemo, ZeroVariantError, type TubeResult } from "@/lib/study-intake";
import { createAdminClient } from "@/lib/supabase/server";
import { fakePostgrest } from "./helpers/fake-postgrest";
import { typeConditions } from "./helpers/conditions";

vi.mock("next/headers", () => ({ cookies: vi.fn(), headers: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/environment", () => ({ getEnvironment: vi.fn() }));
vi.mock("@/lib/session", () => ({ getAppSession: vi.fn(), requireWorkspace: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/action-redirect", () => ({ redirectAfterAction: async (url: string) => { throw new Error(`redirect:${url}`); } }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getEnvironment).mockReturnValue({ mock: false, url: "https://example.test", anonKey: "synthetic" });
  vi.mocked(getAppSession).mockResolvedValue(demoSession);
  vi.mocked(requireWorkspace).mockResolvedValue(demoSession);
});

const CEDAR = { id: "example-cedar", name: "Example Cedar" };
const REFUSAL = "Patient Yale-99 is already recorded for this client (Yale-099 differs only by leading zeros): use Yale-99. Nothing was recorded.";
function liveRefusing() {
  const tables = fakePostgrest({ patient: [{ id: "p-1", client_id: "example-cedar", code: "Yale-99", archived_at: null }] });
  const rpc = vi.fn(async () => ({ data: null, error: { code: "23505", hint: "person_zero_variant", details: "Yale-99", message: REFUSAL } }));
  vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ rpc, from: tables.from }) } as never);
  return rpc;
}

describe("the key (admin.patient_code_key)", () => {
  it("folds case and the trailing number's leading zeros only", () => {
    expect(patientCodeKey("Yale-099")).toBe("yale-99");
    expect(patientCodeKey(" yale-99 ")).toBe("yale-99");
    expect(patientCodeKey("Yale-100")).toBe("yale-100");
    expect(patientCodeKey("Yale-000")).toBe("yale-0");
    expect(patientCodeKey("P31D05")).toBe("p31d5");
  });
});

describe("the data layer and the action", () => {
  it("a zero-variant refusal names the stored code; the action hands it to the page", async () => {
    const rpc = liveRefusing();
    const refused = await receiveTube("example-cedar", { patient: "Yale-099", day: 3, orderCode: null }).catch(error => error);
    expect(refused).toBeInstanceOf(ZeroVariantError);
    expect(refused.existing).toBe("Yale-99");
    expect(refused.message).toBe(REFUSAL);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(await receiveTubeAction({ client: "example-cedar", order: null, patient: "Yale-099", day: 3 }))
      .toEqual({ ok: false, error: REFUSAL, existing: "Yale-99" });
  });

  it("the demo refuses the same way, and another client's Yale-099 is a new person", () => {
    const state = seedDemoStudies();
    const withYale = receiveTubeInDemo(state, "example-cedar", { patient: "Yale-99", day: 0, orderCode: null }, () => "synthetic-1").state;
    let refused: unknown;
    try { receiveTubeInDemo(withYale, "example-cedar", { patient: "Yale-099", day: 3, orderCode: null }, () => "synthetic-2"); } catch (error) { refused = error; }
    expect(refused).toBeInstanceOf(ZeroVariantError);
    expect((refused as ZeroVariantError).existing).toBe("Yale-99");
    expect(receiveTubeInDemo(withYale, "example-atlas", { patient: "Yale-099", day: 3, orderCode: null }, () => "synthetic-3").result.patientCreated).toBe(true);
  });
});

describe("Receive a tube", () => {
  const tube = (extra: Partial<TubeResult> = {}): TubeResult => ({ patient: "Yale-99", day: null, patientCreated: false, visitCreated: true, visitId: "v-1",
    receivedOn: "2099-03-22", token: null, issue: null, requestedFor: [], readBack: true, storedCode: "Yale-99", ...extra });

  it("offers Use Yale-99, which sends the same tube again for the stored patient (never create-only)", async () => {
    const receive = vi.fn()
      .mockResolvedValueOnce({ ok: false, error: REFUSAL, existing: "Yale-99" })
      .mockResolvedValue({ ok: true, message: "Yale-99 · day pending", tube: tube() });
    render(<ReceiveTube client={CEDAR} orders={[]} patients={[{ code: "Yale-99", days: [], pending: 0 }]} draws={[]} receive={receive} today="2099-03-22" />);
    fireEvent.change(screen.getByLabelText("Label text"), { target: { value: "Yale-099" } });
    fireEvent.click(screen.getByRole("button", { name: "Use this ID" }));
    typeConditions();
    fireEvent.click(screen.getByLabelText(/Day pending/));
    fireEvent.click(screen.getByRole("button", { name: /^Confirm( |$)/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent(REFUSAL);
    fireEvent.click(await screen.findByRole("button", { name: "Use Yale-99" }));
    await screen.findByRole("heading", { name: "Tube saved" });
    expect(receive).toHaveBeenCalledTimes(2);
    expect(receive.mock.calls[0][0]).toMatchObject({ patient: "Yale-099", day: null });
    expect(receive.mock.calls[1][0]).toMatchObject({ patient: "Yale-99", day: null });
    expect(receive.mock.calls[1][0]).not.toHaveProperty("createOnly");
    expect(receive.mock.calls[1][0]).not.toHaveProperty("chosen");
  });
});
