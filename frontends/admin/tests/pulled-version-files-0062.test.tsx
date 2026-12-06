// 0062 (revisión u21b): el demo sigue la regla de la base de datos. Un archivo unido a una versión del dataset solo lo
// ve el cliente mientras esa versión está publicada y sin archivar, aunque la retirada de la app no llegue a hacerse
// (hallazgo 1); un archivo del pedido sigue como hoy. Y el pedido del cliente en el demo dice la versión a la que apunta su
// enlace (hallazgo 4). En modo demo con la sesión real (cookies), por las acciones de Release. Solo datos sintéticos.
import { beforeEach, describe, expect, it, vi } from "vitest";

const { jar, session } = vi.hoisted(() => ({ jar: new Map<string, string>(), session: { current: null as unknown } }));
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => jar.has(name) ? { name, value: jar.get(name) } : undefined, set: (name: string, value: string) => { jar.set(name, value); }, getAll: () => [] }),
  headers: async () => new Headers(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new Error(`redirect:${url}`); }, notFound: () => { throw new Error("not-found"); } }));
vi.mock("@/lib/environment", () => ({ getEnvironment: () => ({ mock: true, adminMock: true, url: "", anonKey: "" }) }));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/data/checked-workbook", () => ({ recordCheckedWorkbook: vi.fn(async () => undefined) }));
vi.mock("@/lib/action-redirect", () => ({ redirectAfterAction: async (url: string) => { throw new Error(`redirect:${url}`); } }));
// La retirada de la app, envuelta para poder hacerla fallar (la limpieza que no llega).
vi.mock("@/lib/data/deliverables", async importOriginal => {
  const real = await importOriginal<typeof import("@/lib/data/deliverables")>();
  return { ...real, retireDeliverable: vi.fn(real.retireDeliverable) };
});
vi.mock("@/lib/session", async importOriginal => {
  const real = await importOriginal<typeof import("@/lib/session")>();
  return { ...real, getAppSession: vi.fn(async () => session.current ?? await real.getAppSession()) };
});

const { releaseDatasetAction, withdrawDatasetAction } = await import("@/app/(workspace)/release/actions");
const { buildDataset, signDataset } = await import("@/lib/data/release");
const { addDeliverable, confirmDeliverable, countClientDeliverables, deliverableDownload, listClientDeliverables, listOrderDeliverables, retireDeliverable, setDeliverableVisibility } = await import("@/lib/data/deliverables");
const { getClientOrder } = await import("@/lib/data/client-orders");
const { clientMaySee, demoVersionLive } = await import("@/lib/deliverables");

beforeEach(() => { vi.clearAllMocks(); jar.clear(); session.current = null; });

async function release(orderCode: string) {
  const built = await buildDataset({ orderId: orderCode });
  for (const actorId of ["example-reviewer-a", "example-reviewer-b"]) await signDataset({ datasetId: built.datasetId, role: "approved", note: null, actorId });
  const form = new FormData(); form.set("datasetId", built.datasetId); form.set("actor", "example-reviewer-b");
  await expect(releaseDatasetAction({}, form)).rejects.toThrow(`redirect:/release/${built.datasetId}?released=1`);
  return built;
}
async function shown(orderCode: string, version: number) {
  const item = (await listOrderDeliverables(orderCode)).items.find(file => file.datasetVersion === version && !file.retiredAt)!;
  await confirmDeliverable(item.id);
  await setDeliverableVisibility(item.id, true);
  return item.id;
}
const atlasClient = { userId: "example-client", role: "Viewer", view: "client" as const, displayName: "Example", mock: true, selectedClient: null,
  clients: [{ id: "example-atlas", name: "Example Atlas", color: "atlas" }] };

describe("0062 in the demo: a pulled version's files are never visible to the client", () => {
  it("the rule: a file on a version needs its version live; an order file does not", () => {
    const item = { visibleToClient: true, retiredAt: null, datasetVersion: 1, confirmedAt: "2026-12-06T10:00:00Z", versionPseudonymised: true } as never;
    expect(clientMaySee(item)).toBe(true);
    expect(clientMaySee({ ...(item as object), versionLive: false } as never)).toBe(false);
    expect(clientMaySee({ ...(item as object), datasetVersion: null, confirmedAt: null, versionLive: false } as never)).toBe(true);
    const datasets = [{ orderCode: "ORD048", version: 1, status: "withdrawn", archivedAt: "2026-12-06T10:00:00Z" }, { orderCode: "ORD048", version: 2, status: "released", archivedAt: null }];
    expect(demoVersionLive({ orderCode: "ORD048", datasetVersion: 1 }, datasets, { released: true })).toBe(false);
    expect(demoVersionLive({ orderCode: "ORD048", datasetVersion: 2 }, datasets, { released: true })).toBe(true);
    expect(demoVersionLive({ orderCode: "ORD048", datasetVersion: null }, datasets, { released: false })).toBe(true);
    // Una versión de ejemplo sembrada (sin registro): la del pedido publicado y no retirado.
    expect(demoVersionLive({ orderCode: "ORD040", datasetVersion: 1 }, [], { released: true })).toBe(true);
    expect(demoVersionLive({ orderCode: "ORD040", datasetVersion: 1 }, [], { released: true, retired: { version: 1, status: "withdrawn", reason: "", at: "" } })).toBe(false);
  });

  it("withdrawn while the app's retirement fails: the shown workbook leaves the client's list, count and download; the order file stays", async () => {
    const built = await release("ORD048");
    const workbook = await shown("ORD048", 1);
    const pdf = new TextEncoder().encode("%PDF-1.7\n% synthetic quote\n%%EOF\n");
    expect(await addDeliverable("ORD048", { title: "Quote", kind: "other", fileName: "quote.pdf", contentType: "application/pdf", bytes: pdf, visible: true, attach: "order", datasetId: null, checked: false })).toBe("added-visible");
    expect((await listClientDeliverables("ORD048", ["example-atlas"])).map(item => item.fileName).sort()).toEqual(["ORD048_analysis_v1.xlsx", "quote.pdf"]);

    vi.mocked(retireDeliverable).mockRejectedValue(new Error("synthetic: retirement refused"));
    const form = new FormData();
    form.set("datasetId", built.datasetId); form.set("reason", "Synthetic metadata fix"); form.set("actor", "example-reviewer-a");
    await expect(withdrawDatasetAction({}, form)).rejects.toThrow(/redirect:/);
    // La app no lo retiró: sigue visible y confirmado en la lista del lab.
    expect((await listOrderDeliverables("ORD048")).items.find(item => item.id === workbook)).toMatchObject({ retiredAt: null, visibleToClient: true });

    expect((await listClientDeliverables("ORD048", ["example-atlas"])).map(item => item.fileName)).toEqual(["quote.pdf"]);
    expect((await countClientDeliverables("example-atlas")).get("ORD048")).toBe(1);
    session.current = atlasClient;
    expect(await deliverableDownload(workbook)).toEqual({ status: 404 });
  });
});

describe("u21b finding 4: the demo client order shows the version its link points to", () => {
  it("v1 and then v2 released: the client order says v2 and links v2's dataset", async () => {
    await release("ORD053");
    const v2 = await release("ORD053");
    const order = await getClientOrder("ORD053", ["example-harbor"]);
    expect(order?.release).toMatchObject({ version: 2, datasetId: v2.datasetId });
  });
});
