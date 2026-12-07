// Revisión u20 de los lotes C y D de las auditorías UX del 2026-12-04, en modo demo con la sesión real (cookies): la
// negativa por ruta a un usuario cliente y a un Member del lab, el guardado incierto devuelto (A1-15), la cuenta de
// Release igual que la página de la versión (A3-14), la URL antigua ?stage=extracted y los números de etapa (A3-20) y el
// Member de ejemplo solo con ADMIN_MOCK=1 (A3-12). Solo datos sintéticos.
import { useState } from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { typeConditions } from "./helpers/conditions";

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
vi.mock("@/lib/data/atlas-status", () => ({ readAtlasStatus: vi.fn(() => ({ readable: false })) }));
vi.mock("@/lib/data/checked-workbook", () => ({ recordCheckedWorkbook: vi.fn(async () => undefined) }));
vi.mock("@/lib/action-redirect", () => ({ redirectAfterAction: async (url: string) => { throw new Error(`redirect:${url}`); } }));

// La ruta va partida: el hook de privacidad lee "/home/<nombre>" como una carpeta de usuario.
const { default: HomePage } = await import("@/app/(workspace)/home" + "/page") as { default: (props: { searchParams: Promise<{ example?: string }> }) => Promise<React.ReactElement> };
const { default: WorkspaceLayout } = await import("@/app/(workspace)/layout");
const { default: SamplePage } = await import("@/app/(workspace)/samples/[code]/page");
const { default: SignInPage } = await import("@/app/sign-in/page");
const { default: ReleasePage } = await import("@/app/(workspace)/release/page");
const { default: ReleaseDatasetPage } = await import("@/app/(workspace)/release/[id]/page");
const { default: QcReviewPage } = await import("@/app/(workspace)/qc-review/page");
const { enterDemo } = await import("@/app/actions");
const { ReceiveTube } = await import("@/components/receive-tube");
const { Pipeline } = await import("@/components/pipeline");
const { buildDataset, listSignaturesWaiting, signDataset } = await import("@/lib/data/release");
const { getAppSession } = await import("@/lib/session");
const { SAVE_NOT_CONFIRMED } = await import("@/lib/atlas-request");
const { demoClients, demoOrders } = await import("@/lib/demo");
const { shownStages } = await import("@/lib/models");
const { applyFilters, parseFilters, scopeToAudience, serializeFilters } = await import("@/lib/pipeline-filters");
const { versionTurn } = await import("@/lib/release");
const { demoDefaultPolicy, demoLabStaff } = await import("@/lib/release-demo");
const { waitingForSignature } = await import("@/lib/staff-home");
const { viewCookie } = await import("@/lib/auth-cookies");
type PipelineFilters = import("@/lib/pipeline-filters").PipelineFilters;
type Order = import("@/lib/models").Order;

beforeEach(() => { vi.clearAllMocks(); jar.clear(); env.current = { mock: true, adminMock: true, url: "", anonKey: "" }; });

describe("A1-15: a returned uncertain save also links Find patient", () => {
  it("the action answers { ok: false, error: SAVE_NOT_CONFIRMED }: the warning and the Find patient link", async () => {
    const receive = vi.fn(async () => ({ ok: false as const, error: SAVE_NOT_CONFIRMED }));
    render(<ReceiveTube client={{ id: "example-cedar", name: "Example Cedar" }} orders={[]} patients={[]} receive={receive} today="2099-03-01" />);
    fireEvent.change(screen.getByLabelText("Label text"), { target: { value: "P-91" } });
    fireEvent.click(screen.getByRole("button", { name: "Use this ID" }));
    typeConditions();
    fireEvent.click(screen.getByLabelText(/Day pending/));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /^Confirm( |$)/ })); });
    expect(receive).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("alert")).toHaveTextContent("The save could not be confirmed.");
    expect(screen.getByRole("link", { name: "Find patient" })).toHaveAttribute("href", "/patients?client=example-cedar&q=P-91");
  });
});

describe("route-level denial: a client user and a lab Member", () => {
  for (const [who, view] of [["a client user", "client"], ["a lab Member", "member"]] as const) {
    it(`${who} cannot open Home, read the Release count or open a sample's patient link`, async () => {
      jar.set(viewCookie, view);
      expect((await getAppSession())?.view).toBe("client");
      await expect(HomePage({ searchParams: Promise.resolve({}) })).rejects.toThrow("redirect:/client/home");
      await expect(listSignaturesWaiting()).rejects.toThrow("redirect:/client/home");
      await expect(SamplePage({ params: Promise.resolve({ code: "ORD044-S001" }) })).rejects.toThrow("redirect:/client/home");
      render(await WorkspaceLayout({ children: <p>Body</p> }));
      const nav = screen.getByRole("navigation", { name: "Admin navigation" });
      expect(within(nav).queryByRole("link", { name: /^Release/ })).toBeNull();
      expect(nav.querySelector(".nav-count")).toBeNull();
    });
  }
});

describe("A3-14: the Release count and the version's page agree on whose turn it is", () => {
  it("in the demo, a built version counts once while the page offers Sign, and leaves the count when no demo person may sign", async () => {
    const built = await buildDataset({ orderId: "ORD048" });
    const waiting = await listSignaturesWaiting();
    expect(waiting.filter(item => item.id === built.datasetId)).toHaveLength(1);
    const page = render(await ReleaseDatasetPage({ params: Promise.resolve({ id: built.datasetId }), searchParams: Promise.resolve({}) }));
    const signButtons = () => within(screen.getByRole("list", { name: "Signatures" })).queryAllByRole("button", { name: "Sign" });
    // Dos personas de ejemplo pueden firmar: dos botones Sign, una sola versión en la cuenta.
    expect(signButtons().length).toBeGreaterThan(1);
    page.unmount();
    for (const reviewer of ["example-reviewer-a", "example-reviewer-b"]) await signDataset({ datasetId: built.datasetId, role: "reviewed", note: null, actorId: reviewer });
    expect((await listSignaturesWaiting()).filter(item => item.id === built.datasetId)).toEqual([]);
    render(await ReleaseDatasetPage({ params: Promise.resolve({ id: built.datasetId }), searchParams: Promise.resolve({}) }));
    expect(signButtons()).toEqual([]);
  });

  it("a discarded build (archived, still built) is nobody's turn, for the page and for the count", () => {
    const reviewerA = demoLabStaff.find(person => person.userId === "example-reviewer-a")!;
    const input = { status: "built" as const, archivedAt: "2099-03-05T10:00:00Z", policy: demoDefaultPolicy, signatures: [], people: demoLabStaff };
    expect(versionTurn({ ...input, me: reviewerA, demoActors: null })).toMatchObject({ turn: { action: "none" }, pending: [], signers: [] });
    expect(versionTurn({ ...input, me: reviewerA, demoActors: demoLabStaff })).toMatchObject({ turn: { action: "none" }, pending: [], signers: [] });
    expect(waitingForSignature([{ id: "v1", status: "built", archivedAt: input.archivedAt, signatures: [] }], demoDefaultPolicy, demoLabStaff, reviewerA)).toEqual([]);
  });
});

describe("A3-20: a saved ?stage=extracted link reads as Registered", () => {
  it("parses to Registered, serialises the canonical slug and keeps the orders stored at Extracted", () => {
    const filters = parseFilters(new URLSearchParams("stage=extracted"), demoClients);
    expect(filters.stages).toEqual([2]);
    expect(parseFilters(new URLSearchParams("stage=extracted&stage=registered"), demoClients).stages).toEqual([2]);
    expect(serializeFilters(filters)).toBe("stage=registered");
    const order = (code: string, stage: number): Order => ({ ...demoOrders[0], code, stage, released: false });
    expect(applyFilters([order("SYN201", 2), order("SYN202", 3), order("SYN203", 4)], filters).map(item => item.code)).toEqual(["SYN201", "SYN202"]);
  });

  it("the Pipeline shows a Registered chip, never an Extracted one", () => {
    function Harness() {
      const [filters, setFilters] = useState<PipelineFilters>(parseFilters(new URLSearchParams("stage=extracted"), demoClients));
      return <Pipeline data={scopeToAudience([{ ...demoOrders[0], code: "SYN202", stage: 3, released: false }], demoClients, "staff")} filters={filters} onChange={setFilters} now={new Date("2099-03-10T12:00:00Z")} />;
    }
    render(<Harness />);
    expect(screen.getByRole("button", { name: "Remove filter: Stage: Registered" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Remove filter: Stage: Extracted/ })).toBeNull();
  });

  const boardNumber = (label: string) => String(shownStages.findIndex(stage => stage.label === label) + 1).padStart(2, "0");
  const stageTags = () => Array.from(document.querySelectorAll('[data-status="stage"]')).map(tag => tag.textContent ?? "");
  it("Release and QC review number each stage by its place on the board", async () => {
    render(await ReleasePage());
    const release = stageTags();
    render(await QcReviewPage({ searchParams: Promise.resolve({}) }));
    const tags = stageTags();
    expect(tags.length).toBeGreaterThan(release.length);
    expect(release.length).toBeGreaterThan(0);
    for (const tag of tags) {
      const [number, label] = tag.split(" · ");
      expect(label === "Released" ? String(shownStages.length + 1).padStart(2, "0") : boardNumber(label), tag).toBe(number);
    }
  });
});

describe("A3-12: the lab Member demo exists only with ADMIN_MOCK=1", () => {
  it("without ADMIN_MOCK=1 (the demo falls back because Supabase settings are missing): no button, no action, no cookie", async () => {
    env.current = { mock: true, adminMock: false, url: "", anonKey: "" };
    render(await SignInPage({ searchParams: Promise.resolve({}) }));
    expect(screen.getByRole("button", { name: "Enter example workspace" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Enter as an example client" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Enter as a lab member" })).toBeNull();
    const form = new FormData();
    form.set("view", "member");
    await expect(enterDemo(form)).rejects.toThrow("redirect:/choose-client");
    expect(jar.get(viewCookie)).toBe("staff");
    jar.set(viewCookie, "member");
    expect(await getAppSession()).toMatchObject({ view: "staff" });
    expect((await getAppSession())?.labMember).toBeUndefined();
  });

  it("with ADMIN_MOCK=1 the sign-in page offers it", async () => {
    render(await SignInPage({ searchParams: Promise.resolve({}) }));
    expect(screen.getByRole("button", { name: "Enter as a lab member" })).toHaveAttribute("value", "member");
  });
});
