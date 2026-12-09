// Campaign "sample sync risks", batch W4b (0072): risk 19 (archive a batch, re-queue a failed sample, held samples shown
// with their batch in the builder) and risk 27 (QC and Release say how many results files were accepted). Demo mode,
// whose rules mirror the database's. Synthetic data only.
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
vi.mock("@/lib/action-redirect", () => ({ redirectAfterAction: async (url: string) => { throw new Error(`redirect:${url}`); } }));
const { notifyBatch } = vi.hoisted(() => ({ notifyBatch: vi.fn(async () => undefined) }));
vi.mock("@/lib/data/notifications", async original => ({ ...(await original<typeof import("@/lib/data/notifications")>()), notifyBatch }));

const { readDemoState, writeDemoState } = await import("@/lib/data/demo-store");
const batches = await import("@/lib/data/batches");
const { default: BuilderPage } = await import("@/app/(workspace)/batch-builder/page");
const { default: BatchPage } = await import("@/app/(workspace)/batch-run/[name]/page");
const { archiveBatchAction, requeueSampleAction } = await import("@/app/(workspace)/batch-run/actions");
const results = await import("@/lib/data/results");
const { default: IngestResultsPage } = await import("@/app/(workspace)/ingest-results/page");
import { readFileSync } from "node:fs";
import { acceptedFilesNote } from "@/lib/qc-review";
import type { DemoSample } from "@/lib/samples-demo";

const demo = (n: number): DemoSample => ({
  id: `s-${n}`, orderCode: "ORD041", shipmentId: null, sampleNumber: n, code: `ORD041-S${String(n).padStart(3, "0")}`, createdAt: "2026-11-10T15:00:00Z", registeredBy: "Demo Operator",
  full_name: `Synthetic_${n}`, client_sample_id: null, group1_term: null, group2_term: null, replicate_term: null, patient_term: null, time_point_term: null, matrix: null, volume_ul: null,
});
const formOf = (fields: Record<string, string>) => { const form = new FormData(); for (const [k, v] of Object.entries(fields)) form.set(k, v); return form; };
const plan = async (ids: string[]) => {
  const injections = ids.map((id, n) => ({ seq: n + 1, sample_type: "Unknown" as const, sample_name: `ORD041-S00${id.slice(2)}`, sample_id: id, plate: "P1", vial: `A${n + 1}` }));
  return batches.createBatch({ panelId: "Panel A · broad lipidome", injections, rules: { rules: { blanksAtStart: 0, pooledQcEvery: 0, blankAfterQc: false, qcAtEnd: false, randomize: false, seed: "" }, minutesPerInjection: 12 } as never });
};
// This test's samples only (the demo catalogue also holds the example studies' samples).
const mine = (ids: string[]) => ids.filter(id => /^s-\d$/.test(id));
const freeIds = async () => mine((await batches.listBuilderSamples()).map(item => item.id));

beforeEach(async () => {
  jar.clear();
  await writeDemoState({ ...await readDemoState(), samples: [demo(1), demo(2), demo(3)], batches: [], results: [] });
});

describe("risk 19: held samples are shown with their batch, not hidden", () => {
  it("the builder lists a held sample under its order with 'held by <batch>' and no checkbox", async () => {
    const { name } = await plan(["s-1"]);
    const { samples, held } = await batches.listBuilderChoices();
    expect(mine(samples.map(item => item.id))).toEqual(["s-2", "s-3"]);
    expect(held).toEqual([expect.objectContaining({ id: "s-1", heldBy: name })]);
    render(await BuilderPage({ searchParams: Promise.resolve({}) }));
    const list = screen.getByRole("list", { name: "Held by a batch" });
    expect(list).toHaveTextContent(`Synthetic_1 ORD041-S001 held by ${name}`);
    expect(within(list).getByRole("link", { name })).toHaveAttribute("href", expect.stringContaining(`/batch-run/${name}`));
    expect(screen.queryByRole("checkbox", { name: /Synthetic_1/ })).toBeNull();
    expect(screen.getByRole("checkbox", { name: /Synthetic_2/ })).toBeEnabled();
  });
});

describe("risk 19: Archive batch", () => {
  it("needs a reason, releases the samples and leaves the batch list", async () => {
    const { name } = await plan(["s-1", "s-2"]);
    render(await BatchPage({ params: Promise.resolve({ name }), searchParams: Promise.resolve({}) }));
    expect(screen.getByText("Archive batch", { selector: "summary" })).toBeInTheDocument();
    expect(await archiveBatchAction({}, formOf({ name, reason: "  " }))).toEqual({ error: "Give a reason to archive the batch." });
    await expect(archiveBatchAction({}, formOf({ name, reason: "Column failed" }))).rejects.toThrow(`redirect:/batch-run?archived=${name}`);
    expect(await freeIds()).toEqual(["s-1", "s-2", "s-3"]);
    expect((await batches.listBatches()).map(item => item.name)).not.toContain(name);
    expect(await batches.getBatch(name)).toBeNull();
  });
  it("is refused once results were accepted for the batch, and not offered then", async () => {
    const { name } = await plan(["s-1"]);
    await batches.markBatchExported(name);
    await batches.markBatchAcquired(name);
    await writeDemoState({ ...await readDemoState(), results: [{ id: "r-1", orderCode: "ORD041", sha256: "a".repeat(64), acceptedAt: new Date(Date.now() + 1000).toISOString(), acceptedBy: "Demo" }] });
    expect(await archiveBatchAction({}, formOf({ name, reason: "late" }))).toEqual({ error: `Results were accepted for batch ${name}; it cannot be archived.` });
    // ASTR16 (0073): the page does not offer what the database refuses.
    render(await BatchPage({ params: Promise.resolve({ name }), searchParams: Promise.resolve({}) }));
    expect(screen.queryByText("Archive batch", { selector: "summary" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Archive batch" })).toBeNull();
  });
});

describe("risk 19: Re-queue sample", () => {
  it("offers only failed sample injections; the sample goes back to the builder and the injection stays failed", async () => {
    const { name } = await plan(["s-1", "s-2"]);
    await batches.markBatchExported(name);
    await batches.markBatchAcquired(name);
    render(await BatchPage({ params: Promise.resolve({ name }), searchParams: Promise.resolve({}) }));
    expect(screen.queryByRole("button", { name: "Re-queue sample" })).toBeNull();
    await batches.recordInjectionStatuses(name, [{ sample_name: "ORD041-S001", status: "failed" }]);
    document.body.innerHTML = "";
    render(await BatchPage({ params: Promise.resolve({ name }), searchParams: Promise.resolve({}) }));
    const select = screen.getByRole("combobox", { name: /Failed injection/ });
    expect(within(select).getAllByRole("option").map(option => option.textContent)).toEqual(["Choose a failed injection…", "001 · ORD041-S001"]);
    await expect(requeueSampleAction({}, formOf({ name, injection: "ORD041-S001" }))).rejects.toThrow(`redirect:/batch-run/${name}?requeued=1`);
    expect(await freeIds()).toEqual(["s-1", "s-3"]);
    const detail = await batches.getBatch(name);
    expect(detail!.injections.find(row => row.sample_name === "ORD041-S001")).toMatchObject({ status: "failed", requeued: true });
    expect(await requeueSampleAction({}, formOf({ name, injection: "ORD041-S001" }))).toEqual({ error: "ORD041-S001 is already re-queued." });
    expect(await requeueSampleAction({}, formOf({ name, injection: "ORD041-S002" }))).toEqual({ error: "Only a failed sample injection can be re-queued (ORD041-S002 is acquired)." });
    await expect(batches.recordInjectionStatuses(name, [{ sample_name: "ORD041-S001", status: "acquired" }])).rejects.toThrow("re-queued and is final");
  });
});

describe("risk 27: how many results files were accepted", () => {
  it("says nothing for one file and counts two or more", () => {
    expect(acceptedFilesNote(undefined)).toBe("");
    expect(acceptedFilesNote(1)).toBe("");
    expect(acceptedFilesNote(2)).toBe(" · 2 accepted files");
  });
});

describe("ASTR15 (0073): the acquired notice goes only to orders whose samples are still in the batch", () => {
  it("an order whose only sample was re-queued before acquisition is not told it was acquired", async () => {
    notifyBatch.mockClear();
    const { name } = await plan(["s-1"]);
    await batches.markBatchExported(name);
    await batches.recordInjectionStatuses(name, [{ sample_name: "ORD041-S001", status: "failed" }]);
    await batches.requeueInjection(name, "ORD041-S001");
    await batches.markBatchAcquired(name);
    expect(notifyBatch).toHaveBeenCalledWith("batch_acquired", name, []);
  });
});

describe("ASTR4 (0073): a second TXT before QC, from the Ingest results page", () => {
  // jsdom's File has no arrayBuffer(); the server reads the upload with it.
  if (!File.prototype.arrayBuffer) File.prototype.arrayBuffer = function (this: File) {
    return new Promise<ArrayBuffer>(resolve => { const reader = new FileReader(); reader.onload = () => resolve(reader.result as ArrayBuffer); reader.readAsArrayBuffer(this); });
  };
  const upload = (orderId: string) => {
    const form = new FormData();
    form.set("orderId", orderId);
    form.set("file", new File([readFileSync(`${process.cwd()}/e2e/fixtures/sciex-synthetic.txt`)], "run.txt"));
    return form;
  };
  it("after the first file is accepted the order (Processed) is still offered, and a second file supersedes nothing by hand", async () => {
    const first = await results.parseResultFile(upload("ORD041"));
    await results.acceptResultFile(first.id, "Synthetic override");
    render(await IngestResultsPage());
    expect(screen.getByRole("option", { name: /^ORD041 · processed/ })).toBeInTheDocument();
    const second = await results.parseResultFile(upload("ORD041"));
    await results.acceptResultFile(second.id, "Synthetic override");
    expect((await readDemoState()).results.filter(result => result.orderCode === "ORD041")).toHaveLength(2);
  });
});
