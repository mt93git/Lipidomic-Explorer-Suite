// Risk 30 (2026-12-08): destinations are not exclusive. A sample marked for the Behaviour Atlas can still go in a lipids
// batch; the batch builder says so next to the sample and above the save, and blocks nothing. Synthetic data only.
import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { jar } = vi.hoisted(() => ({ jar: new Map<string, string>() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => jar.has(name) ? { name, value: jar.get(name) } : undefined, set: (name: string, value: string) => { jar.set(name, value); }, getAll: () => [] }),
  headers: async () => new Headers(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/environment", () => ({ getEnvironment: () => ({ mock: true, url: "", anonKey: "" }) }));
const session = { userId: "example-staff", role: "Operator", view: "staff", displayName: "Demo lab person", mock: true, clients: [], selectedClient: null };
vi.mock("@/lib/session", () => ({ getAppSession: vi.fn(async () => session), requireWorkspace: vi.fn(async () => session) }));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: vi.fn() }));
// The demo studies (with their Atlas marks) can be made unreadable once (ASTR7).
vi.mock("@/lib/data/demo-store", async original => {
  const actual = await original<typeof import("@/lib/data/demo-store")>();
  return { ...actual, readDemoStudies: vi.fn(actual.readDemoStudies) };
});

const { readDemoState, readDemoStudies, writeDemoState, writeDemoStudies } = await import("@/lib/data/demo-store");
const { seedDemoStudies } = await import("@/lib/study");
const { default: Page } = await import("@/app/(workspace)/batch-builder/page");
import { ATLAS_NOTE, ATLAS_UNCHECKED, atlasWarning, planBatch, type BuilderSample, type BuilderValues } from "@/lib/batch-builder";
import type { DemoSample } from "@/lib/samples-demo";

const demo = (n: number): DemoSample => ({
  id: `s-${n}`, orderCode: "ORD041", shipmentId: null, sampleNumber: n, code: `ORD041-S${String(n).padStart(3, "0")}`, createdAt: "2026-11-10T15:00:00Z", registeredBy: "Demo Operator",
  full_name: `Synthetic_${n}`, client_sample_id: null, group1_term: null, group2_term: null, replicate_term: null, patient_term: null, time_point_term: null, matrix: null, volume_ul: null,
});
const page = (query: Record<string, string | string[]> = {}) => Page({ searchParams: Promise.resolve(query) });
const builder = (n: number, atlas = false): BuilderSample => ({ id: `s-${n}`, code: `ORD900-S00${n}`, fullName: `Synthetic_${n}`, orderCode: "ORD900", clientId: "c-1", clientName: "Example Client", ...(atlas ? { atlas } : {}) });
const values = (ids: string[]): BuilderValues => ({
  panelId: "p-1", sampleIds: ids, blanksAtStart: 1, pooledQcEvery: 0, blanksBetween: 0, blanksBetweenEvery: 0, blankAfterQc: false, qcAtEnd: false, randomize: false, seed: "", minutesPerInjection: 12, plateOrder: "column-major",
});

describe("atlasWarning", () => {
  const list = [builder(1), builder(2, true), builder(3, true)];
  it("names the chosen samples marked for the Atlas, one or many", () => {
    expect(atlasWarning(["s-1", "s-2"], list)).toBe("1 selected sample is also marked for the Behaviour Atlas: ORD900-S002. Saving keeps the Atlas mark; check there is enough sample for both.");
    expect(atlasWarning(["s-2", "s-3"], list)).toMatch(/^2 selected samples are also marked for the Behaviour Atlas: ORD900-S002, ORD900-S003\./);
  });
  it("says nothing when no chosen sample is marked", () => {
    expect(atlasWarning(["s-1"], list)).toBeNull();
    expect(atlasWarning([], list)).toBeNull();
  });
  it("never changes the plan: the same injections with or without the mark", () => {
    const plain = list.map(item => ({ ...item, atlas: false }));
    expect(planBatch(values(["s-1", "s-2", "s-3"]), list).injections).toEqual(planBatch(values(["s-1", "s-2", "s-3"]), plain).injections);
  });
});

describe("Batch builder page (demo)", () => {
  beforeEach(async () => {
    jar.clear();
    await writeDemoState({ ...await readDemoState(), samples: [demo(1), demo(2), demo(3)] });
    await writeDemoStudies({ ...seedDemoStudies(), atlas: ["ORD041-S002"] });
  });

  it("marks the Atlas sample in the list; it can still be picked", async () => {
    render(await page());
    const box = screen.getByRole("checkbox", { name: /Synthetic_2/ });
    expect(box).toBeEnabled();
    expect(box.closest("label")).toHaveTextContent(ATLAS_NOTE);
    expect(screen.getByRole("checkbox", { name: /Synthetic_1/ }).closest("label")).not.toHaveTextContent(ATLAS_NOTE);
    expect(screen.getAllByText(new RegExp(ATLAS_NOTE))).toHaveLength(1);
  });

  it("warns above the save when a chosen sample is marked, and still offers the save", async () => {
    render(await page({ preview: "1", panelId: "Panel A · broad lipidome", sample: ["s-1", "s-2"], blanksAtStart: "1", pooledQcEvery: "0", seed: "syn" }));
    const preview = screen.getByRole("region", { name: /injections/ });
    expect(within(preview).getByRole("status")).toHaveTextContent("1 selected sample is also marked for the Behaviour Atlas: ORD041-S002.");
    expect(within(preview).getByRole("button", { name: "Save planned batch" })).toBeEnabled();
  });

  it("no warning when the chosen samples are not marked", async () => {
    render(await page({ preview: "1", panelId: "Panel A · broad lipidome", sample: ["s-1", "s-3"], blanksAtStart: "1", pooledQcEvery: "0", seed: "syn" }));
    expect(screen.queryByText(/also marked for the Behaviour Atlas/)).toBeNull();
  });
});

describe("Batch builder page: the Atlas marks could not be read (ASTR7)", () => {
  beforeEach(async () => {
    jar.clear();
    await writeDemoState({ ...await readDemoState(), samples: [demo(1), demo(2), demo(3)] });
    await writeDemoStudies({ ...seedDemoStudies(), atlas: ["ORD041-S002"] });
  });

  it("says so above the samples and above the save; the samples are offered and the save is still there", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.mocked(readDemoStudies).mockRejectedValueOnce(new Error("synthetic unreadable store"));
    render(await page({ preview: "1", panelId: "Panel A · broad lipidome", sample: ["s-1", "s-2"], blanksAtStart: "1", pooledQcEvery: "0", seed: "syn" }));
    expect(screen.getAllByText(new RegExp(ATLAS_UNCHECKED.slice(0, 40)))).toHaveLength(2);
    expect(screen.getByRole("checkbox", { name: /Synthetic_2/ })).toBeEnabled();
    expect(screen.queryByText(new RegExp(ATLAS_NOTE))).toBeNull();
    const preview = screen.getByRole("region", { name: /injections/ });
    expect(within(preview).getByRole("status")).toHaveTextContent(ATLAS_UNCHECKED);
    expect(within(preview).getByRole("button", { name: "Save planned batch" })).toBeEnabled();
    error.mockRestore();
  });
});

describe("Batch builder page: a fresh demo (ASTR11)", () => {
  beforeEach(() => { jar.clear(); });

  it("offers the example studies' samples and flags the seeded Atlas sample ORD044-S001", async () => {
    render(await page());
    const box = screen.getByRole("checkbox", { name: /ORD044-S001/ });
    expect(box).toBeEnabled();
    expect(box.closest("label")).toHaveTextContent(ATLAS_NOTE);
    expect(screen.getByRole("checkbox", { name: /ORD044-S002/ }).closest("label")).not.toHaveTextContent(ATLAS_NOTE);
  });

  it("warns above the save when ORD044-S001 is chosen", async () => {
    render(await page({ preview: "1", panelId: "Panel A · broad lipidome", sample: ["ORD044-S001", "ORD044-S002"], blanksAtStart: "1", pooledQcEvery: "0", seed: "syn" }));
    const preview = screen.getByRole("region", { name: /injections/ });
    expect(within(preview).getByRole("status")).toHaveTextContent("1 selected sample is also marked for the Behaviour Atlas: ORD044-S001.");
  });
});
