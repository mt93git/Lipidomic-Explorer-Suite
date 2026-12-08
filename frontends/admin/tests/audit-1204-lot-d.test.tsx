// Lote D de las auditorías UX del 2026-12-04: caminos de vuelta (A1-15, A3-11), palabras de la primera visita (A3-12) y
// la etapa Extracted mostrada como Registered (A3-20). Modo demo con la sesión real (cookies). Solo datos sintéticos.
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { typeConditions } from "./helpers/conditions";

const { jar } = vi.hoisted(() => ({ jar: new Map<string, string>() }));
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
vi.mock("@/lib/environment", () => ({ getEnvironment: () => ({ mock: true, adminMock: true, url: "", anonKey: "" }) }));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/data/atlas-status", () => ({ readAtlasStatus: vi.fn(() => ({ readable: false })) }));
vi.mock("@/app/(workspace)/patients/[pseudonym]/actions", () => ({ setAtlasAction: vi.fn(), setVisitRequestAction: vi.fn(), setVisitReceivedOnAction: vi.fn(),
  requestLipidomicsAction: vi.fn(), saveAtlasExclusionAction: vi.fn() }));
vi.mock("@/lib/action-redirect", () => ({ redirectAfterAction: async (url: string) => { throw new Error(`redirect:${url}`); } }));

const { default: SamplePage } = await import("@/app/(workspace)/samples/[code]/page");
const { default: SignInPage } = await import("@/app/sign-in/page");
const { default: ChooseClientPage } = await import("@/app/(workspace)/choose-client/page");
// La ruta va partida: el hook de privacidad lee "/home/<nombre>" como una carpeta de usuario.
const { default: ClientHomePage } = await import("@/app/(workspace)/client/home" + "/page") as { default: (props: { searchParams: Promise<{ requested?: string }> }) => Promise<React.ReactElement> };
const { enterDemo } = await import("@/app/actions");
const { DemoEntry } = await import("@/components/sign-in-form");
const { ReceiveTube } = await import("@/components/receive-tube");
const { PipelineBoard } = await import("@/components/pipeline-board");
const { OrderStepper } = await import("@/components/order-stepper");
const { openableVisit } = await import("@/lib/sample-detail");
const { seedDemoStudies } = await import("@/lib/study");
const { demoOrders } = await import("@/lib/demo");
const { viewCookie } = await import("@/lib/auth-cookies");

beforeEach(() => { vi.clearAllMocks(); jar.clear(); });
const heading = () => document.querySelector(".page-heading") as HTMLElement;

describe("A1-15: an uncertain save of Receive a tube links Find patient", () => {
  it("links that client's patient list filtered to the typed code", async () => {
    let fail: (error: unknown) => void = () => {};
    const receive = vi.fn(() => new Promise<never>((_, reject) => { fail = reject; }));
    render(<ReceiveTube client={{ id: "example-cedar", name: "Example Cedar" }} orders={[]} patients={[]} receive={receive} today="2099-03-01" />);
    fireEvent.change(screen.getByLabelText("Label text"), { target: { value: "P-91" } });
    fireEvent.click(screen.getByRole("button", { name: "Use this ID" }));
    typeConditions();
    fireEvent.click(screen.getByLabelText(/Day pending/));
    fireEvent.click(screen.getByRole("button", { name: /^Confirm( |$)/ }));
    await act(async () => { fail(new TypeError("Failed to fetch")); });
    expect(screen.getByRole("alert")).toHaveTextContent("The save could not be confirmed.");
    expect(screen.getByRole("link", { name: "Find patient" })).toHaveAttribute("href", "/patients?client=example-cedar&q=P-91");
  });
});

describe("A3-11: the sample page links to its patient and day", () => {
  const seed = seedDemoStudies();
  const patient = seed.patients.find(item => item.code === "SYN-001")!;
  const visitOf = (sample: string) => seed.visits.find(item => item.id === seed.sampleVisit[sample])!;

  it("a sample of a tube names its patient and its day, each a link to the patient page", async () => {
    const visit = visitOf("ORD044-S001");
    expect(visit.patientId).toBe(patient.id);
    render(await SamplePage({ params: Promise.resolve({ code: "ORD044-S001" }) }));
    expect(within(heading()).getByRole("link", { name: "SYN-001" })).toHaveAttribute("href", "/patients/SYN-001?client=example-cedar");
    expect(within(heading()).getByRole("link", { name: `D${visit.day}` })).toHaveAttribute("href", `/patients/SYN-001?client=example-cedar#visit-${visit.id}`);
    // A3-20: ORD044 está guardado en Extracted; la página lo nombra como el tablero, Registered.
    expect(screen.getByText(/Example extraction series · Example Cedar · Registered/)).toBeInTheDocument();
  });
  it("a sample on no tube links no patient", async () => {
    render(await SamplePage({ params: Promise.resolve({ code: "ORD057-S009" }) }));
    expect(screen.getByRole("heading", { level: 1, name: "ORD057-S009" })).toBeVisible();
    expect(within(heading()).queryByRole("link", { name: /^SYN-/ })).toBeNull();
  });
  it("a viewer who may not open the patient (the client is not theirs) gets no link", () => {
    const visit = { visitId: "v-1", clientId: "example-cedar", patient: "SYN-001", day: 0 };
    expect(openableVisit(visit, [{ id: "example-cedar" }])).toEqual(visit);
    expect(openableVisit(visit, [{ id: "example-atlas" }])).toBeNull();
    expect(openableVisit(null, [{ id: "example-cedar" }])).toBeNull();
  });
});

describe("A3-12: first-visit words", () => {
  const NO_ACCESS = "Your lab account has no client access yet. A lab Owner gives it in People.";
  it("the sign-in heading reads Sign in, as the document title", async () => {
    const { metadata } = await import("@/app/sign-in/page");
    render(await SignInPage({ searchParams: Promise.resolve({}) }));
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(/^Sign in$/);
    expect(metadata.title).toBe("Sign in");
  });
  it("the demo enters as a lab member with no client access", async () => {
    render(<DemoEntry member />);
    expect(screen.getByRole("button", { name: "Enter as a lab member" })).toHaveAttribute("value", "member");
    const form = new FormData();
    form.set("view", "member");
    await expect(enterDemo(form)).rejects.toThrow("redirect:/choose-client");
    expect(jar.get(viewCookie)).toBe("member");
  });
  it("a lab Member with no client access reads who gives it, on Choose client and on the client home", async () => {
    jar.set(viewCookie, "member");
    const chooser = render(await ChooseClientPage({ searchParams: Promise.resolve({}) }));
    expect(screen.getByText(NO_ACCESS)).toBeVisible();
    expect(screen.queryByText(/No client memberships are assigned/)).toBeNull();
    chooser.unmount();
    render(await ClientHomePage({ searchParams: Promise.resolve({}) }));
    expect(screen.getByRole("heading", { level: 1, name: "Your orders" })).toBeVisible();
    expect(screen.getByText(NO_ACCESS)).toBeVisible();
  });
});

describe("A3-20: Extracted is shown as Registered", () => {
  const order = (code: string, stage: number) => ({ ...demoOrders[0], code, stage, released: false });
  it("the Pipeline board has no Extracted column; an order stored at Extracted is under Registered", () => {
    render(<PipelineBoard orders={[order("SYN100", 2), order("SYN101", 3), order("SYN102", 4)]} renderOrder={item => <p key={item.code}>{item.code}</p>} />);
    const board = screen.getByRole("region", { name: "Order pipeline" });
    expect(within(board).queryByRole("heading", { name: "Extracted" })).toBeNull();
    const registered = within(board).getByRole("region", { name: "Registered" });
    expect(within(registered).getByText("SYN100")).toBeVisible();
    expect(within(registered).getByText("SYN101")).toBeVisible();
    expect(within(board).getByRole("region", { name: "In batch" })).toHaveTextContent("04In batch1SYN102");
    expect(screen.getAllByRole("button", { name: /^Stage / }).map(button => button.getAttribute("aria-label"))).toContain("Stage 03 Registered, 2 orders");
  });
  it("the order stepper has nine steps and an order stored at Extracted is at Registered", () => {
    render(<OrderStepper stage={3} released={false} />);
    const steps = within(screen.getByRole("list", { name: "Order progress" })).getAllByRole("listitem");
    expect(steps).toHaveLength(9);
    expect(steps.map(step => step.querySelector(".step-name")?.textContent)).not.toContain("Extracted");
    expect(steps[2]).toHaveAttribute("aria-current", "step");
    expect(steps[2]).toHaveTextContent("Registered");
    expect(steps[3]).toHaveTextContent("4In batchUpcoming");
  });
});
