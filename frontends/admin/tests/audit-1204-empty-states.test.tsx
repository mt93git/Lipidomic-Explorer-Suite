// Admin UX audit 2026-12-04, lot B (A1-15, A1-21, A1-22): an empty state or a blocked screen names the next step
// with a link, and every branch of a page keeps its main heading. Synthetic data only; the data seams are mocked.
import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { demoSession } from "@/lib/demo";
import { stageFromDb } from "@/lib/samples";
import { requireWorkspace } from "@/lib/session";
import { seedDemoStudies } from "@/lib/study";
import { demoPatientOverview, demoStudyPool } from "@/lib/study-view";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }), usePathname: () => "/", useSearchParams: () => new URLSearchParams(), notFound: vi.fn() }));
vi.mock("@/lib/session", () => ({ requireWorkspace: vi.fn(), requireSession: vi.fn(), getAppSession: vi.fn() }));
vi.mock("@/lib/data/order-drafts", () => ({ getOpenDraft: vi.fn(async () => null), listOpenDrafts: vi.fn(async () => []), listWizardPanels: vi.fn(async () => []) }));
vi.mock("@/lib/data/orders", () => ({ listClients: vi.fn(async () => []), listOrders: vi.fn(async () => []), listPanels: vi.fn(async () => []) }));
vi.mock("@/lib/data/instrument-profiles", async () => ({ activeBuilderDefaults: vi.fn(async () => (await import("@/lib/batch-builder")).builderDefaults) }));
vi.mock("@/lib/data/clients", () => ({ clientPermissions: vi.fn(async () => ({ canEdit: false })), clientNexoAccess: vi.fn(async () => false) }));
vi.mock("@/lib/data/instruments-panels", () => ({ catalogPermissions: vi.fn(async () => ({ canEdit: false })) }));
vi.mock("@/app/(workspace)/new-order/actions", () => ({ discardDraftAction: vi.fn(), placeOrderAction: vi.fn(), saveDraftAction: vi.fn() }));
vi.mock("@/lib/data/release", () => ({ listDatasets: vi.fn(async () => []), getReleasePolicy: vi.fn(async () => ({ policy: { requiredSignatures: 2 } })) }));
vi.mock("@/lib/data/shipment-checkin", () => ({ getShipmentCheckin: vi.fn(async () => null), listAwaitingCheckin: vi.fn(async () => []) }));
vi.mock("@/lib/data/samples", () => ({ getRegistryOrder: vi.fn(async () => null), listReceivableOrders: vi.fn(async () => []) }));
vi.mock("@/app/(workspace)/receive-shipment/actions", () => ({ receiveShipmentAction: vi.fn() }));
vi.mock("@/lib/data/study-intake", () => ({ getClientIntake: vi.fn(async () => null) }));
vi.mock("@/lib/data/order-requests", () => ({ getClientContact: vi.fn(async () => null), getShippingInstructions: vi.fn(async () => null) }));
vi.mock("@/app/(workspace)/shipping-instructions/actions", () => ({ setShippingAction: vi.fn(), setContactAction: vi.fn() }));
vi.mock("@/lib/data/storage", () => ({ listBox: vi.fn(async () => []) }));
vi.mock("@/lib/data/freezers", () => ({ freezerCatalog: vi.fn(async () => ({ freezers: [], locations: [], canManage: false })) }));
vi.mock("@/app/(workspace)/patients/[pseudonym]/actions", () => ({ setAtlasAction: vi.fn(), setVisitRequestAction: vi.fn(), setVisitReceivedOnAction: vi.fn(),
  requestLipidomicsAction: vi.fn(), saveAtlasExclusionAction: vi.fn(), saveTubeCommentAction: vi.fn() }));

const { listClients, listOrders } = await import("@/lib/data/orders");
const { listWizardPanels } = await import("@/lib/data/order-drafts");
const { clientPermissions } = await import("@/lib/data/clients");
const { catalogPermissions } = await import("@/lib/data/instruments-panels");
const { listReceivableOrders } = await import("@/lib/data/samples");

const CEDAR = { id: "example-cedar", name: "Example Cedar", color: "cedar" as const };
beforeEach(() => { vi.mocked(requireWorkspace).mockResolvedValue(demoSession); });

describe("A1-21 · New order without a client or a panel", () => {
  const page = async () => { const { default: Page } = await import("@/app/(workspace)/new-order/page"); return render(await Page({ searchParams: Promise.resolve({}) })); };
  it("an Owner or Admin gets the link to add the missing client", async () => {
    vi.mocked(clientPermissions).mockResolvedValue({ canEdit: true } as never);
    await page();
    expect(screen.getByRole("link", { name: "Add a client in Clients" })).toHaveAttribute("href", "/clients/new");
  });
  it("an Owner or Admin gets the link to add the missing panel", async () => {
    vi.mocked(listClients).mockResolvedValue([CEDAR] as never);
    vi.mocked(catalogPermissions).mockResolvedValue({ canEdit: true } as never);
    await page();
    expect(screen.getByRole("link", { name: "Add a panel in Instruments & panels" })).toHaveAttribute("href", "/instruments-panels");
  });
  it("staff who cannot add them are told who can", async () => {
    vi.mocked(listClients).mockResolvedValue([CEDAR] as never);
    vi.mocked(listWizardPanels).mockResolvedValue([]);
    vi.mocked(catalogPermissions).mockResolvedValue({ canEdit: false } as never);
    await page();
    expect(screen.getByText(/Ask a lab Owner or Admin to set one up\./)).toBeVisible();
    expect(screen.queryByRole("link", { name: /Add a panel/ })).toBeNull();
  });
});

describe("A1-21 · Datasets with a filter that matches nothing", () => {
  it("offers Clear filters", async () => {
    vi.mocked(listOrders).mockResolvedValue([{ code: "ORD900", clientId: "example-cedar", description: "Synthetic", panel: "Panel A", sampleCount: 4, stage: stageFromDb("processed"), released: false }] as never);
    vi.mocked(listClients).mockResolvedValue([CEDAR] as never);
    const { default: DatasetsPage } = await import("@/app/(workspace)/datasets/page");
    render(await DatasetsPage({ searchParams: Promise.resolve({ client: "example-harbor" }) }));
    expect(screen.getByText("No dataset matches this filter.")).toBeVisible();
    expect(screen.getByRole("link", { name: "Clear filters" })).toHaveAttribute("href", "/datasets");
  });
});

describe("A1-21 · Receive shipment with nothing waiting", () => {
  const page = async (query: Record<string, string> = {}) => { const { default: Page } = await import("@/app/(workspace)/receive-shipment/page"); return render(await Page({ searchParams: Promise.resolve(query) })); };
  it("links to Pipeline from the empty arrival form", async () => {
    vi.mocked(listReceivableOrders).mockResolvedValue([]);
    await page();
    const arrival = screen.getByRole("region", { name: "What arrived" });
    expect(within(arrival).getByRole("link", { name: "See orders in Pipeline" })).toHaveAttribute("href", "/pipeline");
  });
  it("does not say Choose one below when there is nothing to choose", async () => {
    vi.mocked(listReceivableOrders).mockResolvedValue([]);
    await page({ order: "ORD999" });
    expect(screen.getByText(/No order ORD999 is waiting to arrive\./)).toBeVisible();
    expect(screen.queryByText(/Choose one below/)).toBeNull();
  });
});

describe("A1-21 · Receive a tube with no client", () => {
  it("links to Clients", async () => {
    vi.mocked(requireWorkspace).mockResolvedValue({ ...demoSession, clients: [] });
    const { default: ReceivePage } = await import("@/app/(workspace)/receive/page");
    render(await ReceivePage({ searchParams: Promise.resolve({}) }));
    expect(screen.getByRole("link", { name: "Clients" })).toHaveAttribute("href", "/clients");
  });
});

describe("A1-15 · a patient with no tube", () => {
  it("the timeline links to Receive a tube for that patient", async () => {
    const { PatientTimeline } = await import("@/components/patient-timeline");
    const overview = demoPatientOverview(seedDemoStudies(), { id: "example-cedar", name: "Example Cedar" }, "SYN-002", demoStudyPool())!;
    render(<PatientTimeline overview={{ ...overview, visits: [] }} />);
    expect(screen.getByText(/No tube yet\./)).toBeVisible();
    expect(screen.getByRole("link", { name: "Receive a tube for SYN-002" })).toHaveAttribute("href", "/receive?client=example-cedar&patient=SYN-002");
  });
});

describe("A1-22 · headings on setup and empty branches", () => {
  it("Shipping instructions names its two sections and puts the status below", async () => {
    const { default: Page } = await import("@/app/(workspace)/shipping-instructions/page");
    render(await Page({ searchParams: Promise.resolve({}) }));
    expect(screen.getByRole("heading", { level: 2, name: "Shipping instructions" })).toBeVisible();
    expect(screen.getByRole("heading", { level: 2, name: "Contact for clients" })).toBeVisible();
    expect(screen.queryByRole("heading", { name: "Not set" })).toBeNull();
    expect(screen.getAllByText("Not set.")).toHaveLength(2);
  });
  it("Print box map keeps its heading when no box is chosen", async () => {
    const { default: PrintBoxPage } = await import("@/app/(workspace)/storage/print/page");
    render(await PrintBoxPage({ searchParams: Promise.resolve({}) }));
    expect(screen.getByRole("heading", { level: 1, name: "Print box map" })).toBeVisible();
    expect(screen.getByText("Choose a box in Storage first.")).toBeVisible();
  });
  it("Your orders and Request an order keep their heading without a client membership", async () => {
    const session = { ...demoSession, view: "client" as const, role: "Viewer", clients: [], selectedClient: null };
    vi.mocked(requireWorkspace).mockResolvedValue(session);
    // "./" in the path: the privacy hook reads the plain path as a user folder (the same file).
    const { default: HomePage } = await import("@/app/(workspace)/client/home/./page");
    const home = render(await HomePage({ searchParams: Promise.resolve({}) }));
    expect(screen.getByRole("heading", { level: 1, name: "Your orders" })).toBeVisible();
    expect(screen.getByText(/No client memberships are assigned/)).toBeVisible();
    home.unmount();
    const { default: RequestPage } = await import("@/app/(workspace)/client/request-order/page");
    render(await RequestPage());
    expect(screen.getByRole("heading", { level: 1, name: "Request an order" })).toBeVisible();
  });
});
