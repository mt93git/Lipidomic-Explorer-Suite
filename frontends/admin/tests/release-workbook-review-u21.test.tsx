// A3-17, revisión u21 (2026-12-06): el libro que se deja en Files for the client es el de análisis de esa versión
// (Abundance + Metadata, su digest), una versión retirada o sustituida deja de verse y descargarse, la regla de Nexo es la
// del portal (con la URL de Nexo), la versión vigente es una sola, y la copia espera como mucho unos 10 s. En modo demo
// con la sesión real (cookies), por las acciones de Release. Solo datos sintéticos.
import ExcelJS from "exceljs";
import { render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { jar, env } = vi.hoisted(() => ({ jar: new Map<string, string>(), env: { current: { mock: true, adminMock: true, url: "", anonKey: "" } } }));
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => jar.has(name) ? { name, value: jar.get(name) } : undefined, set: (name: string, value: string) => { jar.set(name, value); }, getAll: () => [] }),
  headers: async () => new Headers(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => { throw new Error(`redirect:${url}`); },
  notFound: () => { throw new Error("not-found"); },
  usePathname: () => "/", useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }), useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/environment", () => ({ getEnvironment: () => env.current }));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/data/checked-workbook", () => ({ recordCheckedWorkbook: vi.fn(async () => undefined) }));
vi.mock("@/lib/action-redirect", () => ({ redirectAfterAction: async (url: string) => { throw new Error(`redirect:${url}`); } }));
// El alta real, envuelta solo para poder hacerla fallar o colgarse una vez (hallazgos 5 y 6).
vi.mock("@/lib/data/deliverables", async importOriginal => {
  const real = await importOriginal<typeof import("@/lib/data/deliverables")>();
  return { ...real, addDeliverable: vi.fn(real.addDeliverable), retireDeliverable: vi.fn(real.retireDeliverable) };
});

const { default: ReleaseDatasetPage } = await import("@/app/(workspace)/release/[id]/page");
const { releaseDatasetAction, supersedeDatasetAction, withdrawDatasetAction } = await import("@/app/(workspace)/release/actions");
const { buildDataset, getDataset, shareReleasedWorkbook, signDataset } = await import("@/lib/data/release");
const { addDeliverable, confirmDeliverable, deliverableDownload, listClientDeliverables, listOrderDeliverables, retireDeliverable, setDeliverableVisibility } = await import("@/lib/data/deliverables");
const { checkUpload, downloadDecision } = await import("@/lib/deliverables");
const { readDemoWorkbook } = await import("@/lib/data/demo-store");
const { setClientMembersPrepare, setClientNexoAccess } = await import("@/lib/data/clients");

const WAITING = "The analysis workbook is in Files for the client, waiting for your confirmation.";
const MISSING = "The analysis workbook could not be added to Files for the client. Add it by hand.";
const saved = { gate: process.env.NEXT_PUBLIC_NEXO_CLIENT_ACCESS, url: process.env.NEXT_PUBLIC_NEXO_URL };
const restore = (name: string, value: string | undefined) => { if (value === undefined) delete process.env[name]; else process.env[name] = value; };
beforeEach(() => {
  vi.clearAllMocks(); jar.clear(); env.current = { mock: true, adminMock: true, url: "", anonKey: "" };
  delete process.env.NEXT_PUBLIC_NEXO_CLIENT_ACCESS; delete process.env.NEXT_PUBLIC_NEXO_URL; document.body.innerHTML = "";
});
afterEach(() => { vi.useRealTimers(); restore("NEXT_PUBLIC_NEXO_CLIENT_ACCESS", saved.gate); restore("NEXT_PUBLIC_NEXO_URL", saved.url); });

async function signed(orderCode: string) {
  const built = await buildDataset({ orderId: orderCode });
  for (const actorId of ["example-reviewer-a", "example-reviewer-b"]) await signDataset({ datasetId: built.datasetId, role: "approved", note: null, actorId });
  return built;
}
const releaseForm = (datasetId: string) => { const form = new FormData(); form.set("datasetId", datasetId); form.set("actor", "example-reviewer-b"); return form; };
async function release(orderCode: string) {
  const built = await signed(orderCode);
  await expect(releaseDatasetAction({}, releaseForm(built.datasetId))).rejects.toThrow(`redirect:/release/${built.datasetId}?released=1`);
  return built;
}
async function page(id: string, query: Record<string, string> = {}) {
  document.body.innerHTML = "";
  return render(await ReleaseDatasetPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve(query) }));
}
const releasedNotice = (version = 1) => screen.getByText(new RegExp(`Dataset v${version} released\\.`)).closest("p")!;
const client = (clientId: string) => ({ view: "client" as const, clients: [{ id: clientId, name: "Example client", color: "atlas" }] });
async function shown(orderCode: string, version: number) {
  const item = (await listOrderDeliverables(orderCode)).items.find(file => file.datasetVersion === version && !file.retiredAt)!;
  await confirmDeliverable(item.id);
  await setDeliverableVisibility(item.id, true);
  return item.id;
}

describe("A3-17 review u21, finding 2: the deliverable is the version's stored analysis workbook", () => {
  it("adds the analysis file (Abundance and Metadata only, its digest), never the full staff workbook", async () => {
    const built = await release("ORD048");
    const { dataset } = (await getDataset(built.datasetId))!;
    const [item] = (await listOrderDeliverables("ORD048")).items;
    expect(item).toMatchObject({ title: "Analysis workbook, dataset v1", fileName: "ORD048_analysis_v1.xlsx", sha256: dataset.analysis.sha256, sizeBytes: dataset.analysis.sizeBytes, datasetVersion: 1 });
    expect(item.sha256).not.toBe(dataset.full.sha256);
    const download = await deliverableDownload(item.id);
    if (!("bytes" in download)) throw new Error(`download refused: ${download.status}`);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(Buffer.from(download.bytes) as never);
    expect(book.worksheets.map(sheet => sheet.name)).toEqual(["Abundance", "Metadata"]);
    // La página cuenta el estado con el digest del archivo de análisis.
    await page(built.datasetId);
    expect(screen.getByText(WAITING)).toBeVisible();
  });
});

describe("A3-17 review u21, finding 3: a pulled version's workbook stops being visible and downloadable", () => {
  it("withdrawing a version retires its confirmed and shown workbook (list and download)", async () => {
    const built = await release("ORD048");
    const id = await shown("ORD048", 1);
    expect((await listClientDeliverables("ORD048", ["example-atlas"])).map(item => item.id)).toEqual([id]);
    const form = new FormData();
    form.set("datasetId", built.datasetId); form.set("reason", "Synthetic metadata fix"); form.set("actor", "example-reviewer-a");
    await expect(withdrawDatasetAction({}, form)).rejects.toThrow(`redirect:/release/${built.datasetId}?withdrawn=1`);
    expect(await listClientDeliverables("ORD048", ["example-atlas"])).toEqual([]);
    const stored = (await listOrderDeliverables("ORD048")).items.find(item => item.id === id)!;
    expect(stored.retiredAt).not.toBeNull();
    expect(stored.retiredReason).toBe("Dataset v1 was withdrawn.");
    expect(downloadDecision(client("example-atlas"), stored)).toEqual({ ok: false, status: 404 });
    await page(built.datasetId);
    expect(screen.queryByRole("link", { name: "Files for the client →" })).toBeNull();
  });

  it("releasing a newer version retires the older version's shown workbook; marking it superseded keeps it retired", async () => {
    const v1 = await release("ORD053");
    const old = await shown("ORD053", 1);
    expect((await listClientDeliverables("ORD053", ["example-harbor"])).map(item => item.id)).toEqual([old]);
    const v2 = await release("ORD053");
    expect(await listClientDeliverables("ORD053", ["example-harbor"])).toEqual([]);
    const files = (await listOrderDeliverables("ORD053")).items;
    expect(files.find(item => item.id === old)).toMatchObject({ retiredReason: "Dataset v1 was replaced by v2." });
    expect(files.filter(item => !item.retiredAt).map(item => item.datasetVersion)).toEqual([2]);
    const form = new FormData();
    form.set("datasetId", v1.datasetId); form.set("newDatasetId", v2.datasetId); form.set("actor", "example-reviewer-a");
    await expect(supersedeDatasetAction({}, form)).rejects.toThrow(`redirect:/release/${v1.datasetId}?superseded=1`);
    expect(await listClientDeliverables("ORD053", ["example-harbor"])).toEqual([]);
    // La v2 sigue esperando su confirmación; ningún otro archivo cambió.
    expect((await listOrderDeliverables("ORD053")).items.filter(item => !item.retiredAt).map(item => [item.datasetVersion, item.visibleToClient])).toEqual([[2, false]]);
  });

  it("a workbook that could not be retired is named on the pulled version's page, with the link to Files", async () => {
    const built = await release("ORD048");
    await shown("ORD048", 1);
    vi.mocked(retireDeliverable).mockRejectedValueOnce(new Error("synthetic refusal"));
    const form = new FormData();
    form.set("datasetId", built.datasetId); form.set("reason", "Synthetic metadata fix"); form.set("actor", "example-reviewer-a");
    await expect(withdrawDatasetAction({}, form)).rejects.toThrow(`redirect:/release/${built.datasetId}?withdrawn=1`);
    expect((await getDataset(built.datasetId))!.dataset.status).toBe("withdrawn");
    await page(built.datasetId, { withdrawn: "1" });
    const notice = screen.getByText("The analysis workbook of this version is still in Files for the client. Retire it there.");
    expect(within(notice).getByRole("link", { name: "Files for the client →" })).toHaveAttribute("href", "/orders/ORD048#deliverables");
  });

  it("an order file is never retired by a withdrawal", async () => {
    const built = await signed("ORD048");
    const csv = new TextEncoder().encode("lipid,value\nPC 34:1,1\n");
    const upload = checkUpload({ title: "Synthetic order note", kind: "table", fileName: "order-note.csv", bytes: csv, visible: true });
    if (!upload.ok) throw new Error(upload.problem);
    expect(await addDeliverable("ORD048", upload.value)).toBe("added-visible");
    await expect(releaseDatasetAction({}, releaseForm(built.datasetId))).rejects.toThrow("redirect:");
    const form = new FormData();
    form.set("datasetId", built.datasetId); form.set("reason", "Synthetic metadata fix"); form.set("actor", "example-reviewer-a");
    await expect(withdrawDatasetAction({}, form)).rejects.toThrow("redirect:");
    expect((await listClientDeliverables("ORD048", ["example-atlas"])).map(item => item.title)).toEqual(["Synthetic order note"]);
  });
});

describe("A3-17 review u21, finding 4: the client's Nexo rule is the portal's, Nexo URL included", () => {
  it("with the client gate and the client's switch on but no Nexo URL, the workbook is still added and the banner never says Nexo", async () => {
    process.env.NEXT_PUBLIC_NEXO_CLIENT_ACCESS = "1";
    await setClientNexoAccess({ clientId: "example-atlas", enabled: true, actorId: "example-owner" });
    const built = await release("ORD048");
    expect((await listOrderDeliverables("ORD048")).items.map(item => item.title)).toEqual(["Analysis workbook, dataset v1"]);
    await page(built.datasetId, { released: "1" });
    expect(releasedNotice()).toHaveTextContent(WAITING);
    expect(releasedNotice()).not.toHaveTextContent("can open it in Nexo");
  });

  it("with the Nexo URL set too, nothing is added and the banner says the client can open it in Nexo", async () => {
    process.env.NEXT_PUBLIC_NEXO_CLIENT_ACCESS = "1";
    process.env.NEXT_PUBLIC_NEXO_URL = "https://nexo.example.test";
    await setClientNexoAccess({ clientId: "example-atlas", enabled: true, actorId: "example-owner" });
    // W4d (F1): its members prepare in Nexo themselves; with that off the banner adds that the lab prepares it first.
    await setClientMembersPrepare({ clientId: "example-atlas", enabled: true, actorId: "example-owner" });
    const built = await release("ORD048");
    expect((await listOrderDeliverables("ORD048")).items).toEqual([]);
    await page(built.datasetId, { released: "1" });
    expect(releasedNotice()).toHaveTextContent("ORD048 is now Released; the client can open it in Nexo.");
  });
});

describe("A3-17 review u21, finding 5: the automatic copy names its own version", () => {
  it("a copy that runs after a newer version was released still adds to its own version, never refused as stale", async () => {
    vi.mocked(addDeliverable).mockResolvedValueOnce("failed");
    const v1 = await release("ORD053");
    expect((await listOrderDeliverables("ORD053")).items).toEqual([]);
    await release("ORD053");
    expect(await shareReleasedWorkbook(v1.datasetId)).toBe("added");
    const files = (await listOrderDeliverables("ORD053")).items.filter(item => !item.retiredAt);
    expect(files.map(item => [item.datasetVersion, item.visibleToClient, item.confirmedAt])).toEqual([[1, false, null], [2, false, null]]);
  });
});

describe("A3-17 review u21, finding 6: a bounded copy and an honest duplicate", () => {
  it("a stalled copy holds the release response about 10 s at most; the page then reads the real Files rows", async () => {
    const built = await signed("ORD048");
    vi.mocked(addDeliverable).mockImplementationOnce(() => new Promise(() => {}));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let settled = false;
    const outcome = releaseDatasetAction({}, releaseForm(built.datasetId)).catch((error: Error) => { settled = true; return error.message; });
    await vi.advanceTimersByTimeAsync(9_000);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(await outcome).toBe(`redirect:/release/${built.datasetId}?released=1`);
    vi.useRealTimers();
    expect((await getDataset(built.datasetId))!.dataset.status).toBe("released");
    await page(built.datasetId, { released: "1" });
    expect(releasedNotice()).toHaveTextContent(MISSING);
    expect(within(releasedNotice()).getByRole("link", { name: "Files for the client →" })).toHaveAttribute("href", "/orders/ORD048#deliverables");
  });

  it("the same bytes already added as an order file are not this version's workbook: the copy reports a failure", async () => {
    const built = await signed("ORD048");
    const { dataset } = (await getDataset(built.datasetId))!;
    const bytes = readDemoWorkbook(dataset.analysis.sha256);
    expect(bytes).toBeDefined();
    const upload = checkUpload({ title: "Synthetic order file", kind: "table", fileName: "ORD048_analysis_v1.xlsx", bytes: new Uint8Array(bytes!), visible: false });
    if (!upload.ok) throw new Error(upload.problem);
    expect(await addDeliverable("ORD048", upload.value)).toBe("added");
    await expect(releaseDatasetAction({}, releaseForm(built.datasetId))).rejects.toThrow("redirect:");
    expect(await shareReleasedWorkbook(built.datasetId)).toBe("failed");
    await page(built.datasetId, { released: "1" });
    expect(releasedNotice()).toHaveTextContent(MISSING);
  });
});
