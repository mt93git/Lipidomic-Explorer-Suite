// A3-17 (auditoría UX del 2026-12-04, lote E): cuando el cliente no puede abrir Nexo, publicar una versión deja su libro
// de análisis en los archivos del pedido, oculto y sin confirmar; el aviso y la página de la versión lo dicen y enlazan a
// Files for the client. En modo demo con la sesión real (cookies), por la acción de Release. Solo datos sintéticos.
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

const { default: ReleaseDatasetPage } = await import("@/app/(workspace)/release/[id]/page");
const { releaseDatasetAction } = await import("@/app/(workspace)/release/actions");
const { buildDataset, getDataset, shareReleasedWorkbook, signDataset, withdrawDataset } = await import("@/lib/data/release");
const { confirmDeliverable, listClientDeliverables, listOrderDeliverables, setDeliverableVisibility } = await import("@/lib/data/deliverables");
const { setClientMembersPrepare, setClientNexoAccess } = await import("@/lib/data/clients");

const WAITING = "The analysis workbook is in Files for the client, waiting for your confirmation.";
const MISSING = "The analysis workbook could not be added to Files for the client. Add it by hand.";
const nexoGate = process.env.NEXT_PUBLIC_NEXO_CLIENT_ACCESS;
const nexoUrl = process.env.NEXT_PUBLIC_NEXO_URL;
beforeEach(() => { vi.clearAllMocks(); jar.clear(); env.current = { mock: true, adminMock: true, url: "", anonKey: "" }; delete process.env.NEXT_PUBLIC_NEXO_CLIENT_ACCESS; delete process.env.NEXT_PUBLIC_NEXO_URL; document.body.innerHTML = ""; });
afterEach(() => {
  if (nexoGate === undefined) delete process.env.NEXT_PUBLIC_NEXO_CLIENT_ACCESS; else process.env.NEXT_PUBLIC_NEXO_CLIENT_ACCESS = nexoGate;
  if (nexoUrl === undefined) delete process.env.NEXT_PUBLIC_NEXO_URL; else process.env.NEXT_PUBLIC_NEXO_URL = nexoUrl;
});

// Construye, firman los dos revisores de ejemplo y se publica por la acción de la página (como el botón Release).
async function release(orderCode: string) {
  const built = await buildDataset({ orderId: orderCode });
  for (const actorId of ["example-reviewer-a", "example-reviewer-b"]) await signDataset({ datasetId: built.datasetId, role: "approved", note: null, actorId });
  const form = new FormData();
  form.set("datasetId", built.datasetId);
  form.set("actor", "example-reviewer-b");
  await expect(releaseDatasetAction({}, form)).rejects.toThrow(`redirect:/release/${built.datasetId}?released=1`);
  return built;
}
async function page(id: string, query: Record<string, string> = {}) {
  document.body.innerHTML = "";
  return render(await ReleaseDatasetPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve(query) }));
}
const filesLink = () => screen.queryByRole("link", { name: "Files for the client →" });

describe("A3-17: the released workbook waits in Files for the client when the client cannot open Nexo", () => {
  it("adds the version's workbook to the order's files, hidden and unconfirmed; the notice and the page link to it", async () => {
    const built = await release("ORD048");
    const { dataset } = (await getDataset(built.datasetId))!;
    expect(dataset.status).toBe("released");
    const { items } = await listOrderDeliverables("ORD048");
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      title: "Analysis workbook, dataset v1", kind: "table", fileName: "ORD048_analysis_v1.xlsx", sha256: dataset.analysis.sha256, datasetVersion: 1,
      visibleToClient: false, confirmedAt: null, retiredAt: null,
    });
    // El cliente no ve nada hasta que alguien del lab lo confirma y lo muestra.
    expect(await listClientDeliverables("ORD048", ["example-atlas"])).toEqual([]);

    await page(built.datasetId, { released: "1" });
    const notice = screen.getByText(/Dataset v1 released\./).closest("p")!;
    expect(notice).toHaveTextContent(WAITING);
    expect(notice).not.toHaveTextContent("can open it in Nexo");
    const link = within(notice).getByRole("link", { name: "Files for the client →" });
    expect(link).toHaveAttribute("href", "/orders/ORD048#deliverables");
    expect(link).toHaveClass("button");
    expect(link).not.toHaveClass("secondary");

    // La página de la versión publicada lo sigue diciendo mientras espera.
    await page(built.datasetId);
    expect(screen.getByText(WAITING)).toBeVisible();
    expect(filesLink()).toHaveAttribute("href", "/orders/ORD048#deliverables");

    // Con los controles de siempre (0059): confirmado y visible, el cliente lo ve y la página deja de pedirlo.
    await confirmDeliverable(items[0].id);
    await setDeliverableVisibility(items[0].id, true);
    expect((await listClientDeliverables("ORD048", ["example-atlas"])).map(item => item.title)).toEqual(["Analysis workbook, dataset v1"]);
    await page(built.datasetId);
    expect(screen.queryByText(WAITING)).toBeNull();
    expect(filesLink()).toBeNull();
  });

  // Revisión u21 (hallazgo 3): publicar la v2 retira el libro de la v1 (ya no es la vigente).
  it("a second run, a later version and a withdrawn version make no duplicate and never show a file by themselves", async () => {
    const v1 = await release("ORD053");
    expect(await shareReleasedWorkbook(v1.datasetId)).toBe("added"); // otra vez: la regla de duplicados de siempre
    expect((await listOrderDeliverables("ORD053")).items).toHaveLength(1);

    const v2 = await release("ORD053");
    const files = (await listOrderDeliverables("ORD053")).items;
    expect(files.map(item => [item.title, item.datasetVersion, item.visibleToClient, item.confirmedAt, Boolean(item.retiredAt)])).toEqual([
      ["Analysis workbook, dataset v2", 2, false, null, false], ["Analysis workbook, dataset v1", 1, false, null, true],
    ]);

    await withdrawDataset({ datasetId: v1.datasetId, reason: "Synthetic metadata fix", actorId: "example-reviewer-a" });
    expect((await listOrderDeliverables("ORD053")).items.find(item => item.datasetVersion === 1)).toMatchObject({ visibleToClient: false, confirmedAt: null, retiredReason: "Dataset v1 was replaced by v2." });
    expect(await listClientDeliverables("ORD053", ["example-harbor"])).toEqual([]);
    await page(v1.datasetId);
    expect(screen.queryByText(WAITING)).toBeNull();
    await page(v2.datasetId);
    expect(screen.getByText(WAITING)).toBeVisible();
  });

  // Revisión u21 (hallazgo 4): la regla del portal, con la URL de Nexo.
  it("when the client can open Nexo (Nexo URL, environment and the client's switch), nothing changes", async () => {
    process.env.NEXT_PUBLIC_NEXO_CLIENT_ACCESS = "1";
    process.env.NEXT_PUBLIC_NEXO_URL = "https://nexo.example.test";
    await setClientNexoAccess({ clientId: "example-atlas", enabled: true, actorId: "example-owner" });
    // W4d (F1): its members prepare in Nexo themselves; with that off the banner adds that the lab prepares it first.
    await setClientMembersPrepare({ clientId: "example-atlas", enabled: true, actorId: "example-owner" });
    const built = await release("ORD048");
    expect((await listOrderDeliverables("ORD048")).items).toEqual([]);
    await page(built.datasetId, { released: "1" });
    expect(screen.getByText(/Dataset v1 released\./).closest("p")).toHaveTextContent("ORD048 is now Released; the client can open it in Nexo.");
    expect(screen.queryByText(WAITING)).toBeNull();
    expect(filesLink()).toBeNull();
  });

  it("the switch alone is not enough: with the environment closed to clients the workbook is added", async () => {
    await setClientNexoAccess({ clientId: "example-atlas", enabled: true, actorId: "example-owner" });
    await release("ORD048");
    expect((await listOrderDeliverables("ORD048")).items.map(item => item.title)).toEqual(["Analysis workbook, dataset v1"]);
  });

  it("a failed add never undoes the release: the notice says so and links to add it by hand (demo ORD056)", async () => {
    const built = await release("ORD056");
    expect((await getDataset(built.datasetId))!.dataset.status).toBe("released");
    expect((await listOrderDeliverables("ORD056")).items).toEqual([]);
    await page(built.datasetId, { released: "1" });
    const notice = screen.getByText(/Dataset v1 released\./).closest("p")!;
    expect(notice).toHaveTextContent(MISSING);
    expect(notice).not.toHaveTextContent("can open it in Nexo");
    expect(within(notice).getByRole("link", { name: "Files for the client →" })).toHaveAttribute("href", "/orders/ORD056#deliverables");
  });
});
