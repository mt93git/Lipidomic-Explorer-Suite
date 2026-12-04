// U1 of the 2026-12-04 UX sweep: patients reachable from the menu (/patients), from the client page and from Clients,
// for lab staff only. Demo mode through the real session (cookies), plus the live reads over a fake PostgREST.
// Synthetic data only.
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { jar, live } = vi.hoisted(() => ({ jar: new Map<string, string>(), live: { on: false } }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => jar.has(name) ? { name, value: jar.get(name) } : undefined, set: (name: string, value: string) => { jar.set(name, value); }, getAll: () => [] }),
  headers: async () => new Headers(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => { throw new Error(`redirect:${url}`); },
  notFound: () => { throw new Error("not-found"); },
  usePathname: () => "/patients", useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }), useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/environment", () => ({ getEnvironment: () => live.on ? { mock: false, url: "https://example.test", anonKey: "anon-example" } : { mock: true, url: "", anonKey: "" } }));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/app/(workspace)/patients/[pseudonym]/actions", () => ({ setAtlasAction: vi.fn(), setVisitRequestAction: vi.fn(), setVisitReceivedOnAction: vi.fn() }));
vi.mock("@/app/(workspace)/receive/actions", () => ({ receiveTubeAction: vi.fn(), readLabelPhotoAction: vi.fn() }));
vi.mock("@/lib/action-redirect", () => ({ redirectAfterAction: async (url: string) => { throw new Error(`redirect:${url}`); } }));

const { createAdminClient } = await import("@/lib/supabase/server");
const { default: PatientsPage } = await import("@/app/(workspace)/patients/page");
const { default: PatientPage } = await import("@/app/(workspace)/patients/[pseudonym]/page");
const { default: ClientsPage } = await import("@/app/(workspace)/clients/page");
const { default: ClientPage } = await import("@/app/(workspace)/clients/[id]/page");
const { default: ReceivePage } = await import("@/app/(workspace)/receive/page");
const { getClientIntake, getPatientRoster, patientCounts } = await import("@/lib/data/study-intake");
const { readDemoStudies, writeDemoStudies } = await import("@/lib/data/demo-store");
const { viewCookie } = await import("@/lib/auth-cookies");
const { sidebarNavigation } = await import("@/lib/navigation");
const { seedDemoStudies } = await import("@/lib/study");
const { statusLabel } = await import("@/lib/study-view");
const { fakePostgrest } = await import("./helpers/fake-postgrest");

beforeEach(() => {
  vi.clearAllMocks();
  jar.clear();
  live.on = false;
});

const patientsPage = async (search: Record<string, string | string[]> = {}) => render(await PatientsPage({ searchParams: Promise.resolve(search) }));
const rowsOf = (list: HTMLElement) => within(list).getAllByRole("link").map(link => link.textContent);
// Adds n synthetic patients (one dated tube each, the last one complete) to a demo client.
async function addPatients(clientId: string, n: number, prefix: string) {
  const state = (await readDemoStudies()) ?? seedDemoStudies();
  const patients = Array.from({ length: n }, (_, i) => ({ id: `${prefix}-p${i + 1}`, clientId, code: `${prefix}-${String(i + 1).padStart(2, "0")}`, status: i === n - 1 ? "complete" as const : "pending_clinical" as const, diseaseCategory: null }));
  const visits = patients.map(patient => ({ id: `${patient.id}-v`, patientId: patient.id, day: 7, label: null, receivedOn: "2099-01-08", requestedFor: [] }));
  await writeDemoStudies({ ...state, patients: [...state.patients, ...patients], visits: [...state.visits, ...visits] });
}

describe("Patients in the sidebar", () => {
  it("is a lab staff entry right after Clients; a client-zone user has none", () => {
    const clients = sidebarNavigation("staff", "Operator").groups.find(group => group.title === "CLIENTS")!;
    expect(clients.items.map(item => [item.label, item.href])).toEqual([["Clients", "/clients"], ["Patients", "/patients"]]);
    for (const role of ["Client admin", "Requester", "Viewer"]) {
      expect(sidebarNavigation("client", role).groups.flatMap(group => group.items).some(item => item.href === "/patients")).toBe(false);
    }
  });
});

describe("/patients", () => {
  it("one client in scope: its patients with the patient page link, the side panel's days and tubes, and the patient page's status", async () => {
    // What Receive a tube's side panel writes for each patient, in its order.
    const receive = render(await ReceivePage({ searchParams: Promise.resolve({ client: "example-cedar" }) }));
    const panel = within(screen.getByLabelText("Patients and their tubes"));
    const sidePanel = panel.getAllByRole("term").map(term => [term.textContent, term.nextElementSibling?.textContent]);
    receive.unmount();
    expect(sidePanel.length).toBe(4);

    await patientsPage({ client: "example-cedar" });
    expect(screen.getByRole("heading", { level: 1, name: "Patients" })).toBeVisible();
    const section = screen.getByRole("region", { name: "Example Cedar" });
    expect(within(section).getByText("4 patients")).toBeVisible();
    expect(screen.queryByRole("region", { name: "Example Atlas" })).toBeNull();
    const rows = within(section).getAllByRole("row").slice(1);
    expect(rows.map(row => within(row).getAllByRole("cell")[0].textContent)).toEqual(sidePanel.map(([code]) => code));
    for (const [index, [code, tubes]] of sidePanel.entries()) {
      const cells = within(rows[index]).getAllByRole("cell");
      expect(within(cells[0]).getByRole("link")).toHaveAttribute("href", `/patients/${code}?client=example-cedar`);
      expect(cells[1].textContent).toBe(tubes);
      // The patient page's own status line for that patient.
      const page = render(await PatientPage({ params: Promise.resolve({ pseudonym: code! }), searchParams: Promise.resolve({ client: "example-cedar" }) }));
      const status = within(screen.getByRole("region", { name: "Clinical data" })).getByText("Status").nextElementSibling?.textContent;
      page.unmount();
      expect(cells[2].textContent).toBe(status);
    }
    // Four patients: no filter field.
    expect(screen.queryByLabelText("Filter by patient code")).toBeNull();
  });

  it("All clients: one section per client with patients, in the Clients order, none for a client without", async () => {
    await addPatients("example-atlas", 2, "SYN-A");
    await patientsPage();
    const sections = screen.getAllByRole("region").map(region => document.getElementById(region.getAttribute("aria-labelledby") ?? "")?.textContent);
    expect(sections).toEqual(["Example Atlas", "Example Cedar"]);
    const atlas = screen.getByRole("region", { name: "Example Atlas" });
    expect(within(atlas).getByText("2 patients")).toBeVisible();
    expect(rowsOf(atlas)).toEqual(["SYN-A-01", "SYN-A-02"]);
    expect(within(atlas).getByRole("link", { name: "SYN-A-01" })).toHaveAttribute("href", "/patients/SYN-A-01?client=example-atlas");
    expect(within(atlas).getAllByRole("row")[2]).toHaveTextContent("Complete");
    expect(within(atlas).getAllByRole("row")[1]).toHaveTextContent("Pending clinical");
    expect(within(atlas).getAllByRole("row")[1]).toHaveTextContent("Days 7 · 1 tube");
    expect(screen.queryByRole("region", { name: "Example Meridian" })).toBeNull();
  });

  it("more than 20 patients in view: the filter narrows as you type, ignores case, and says when nothing is left", async () => {
    await addPatients("example-harbor", 21, "SYN-H");
    await patientsPage({ client: "example-harbor" });
    const section = screen.getByRole("region", { name: "Example Harbor" });
    expect(rowsOf(section)).toHaveLength(21);
    const filter = screen.getByLabelText("Filter by patient code");
    fireEvent.change(filter, { target: { value: "syn-h-1" } });
    expect(rowsOf(section)).toEqual(["SYN-H-10", "SYN-H-11", "SYN-H-12", "SYN-H-13", "SYN-H-14", "SYN-H-15", "SYN-H-16", "SYN-H-17", "SYN-H-18", "SYN-H-19"]);
    fireEvent.change(filter, { target: { value: "nothing-like-this" } });
    expect(screen.getByText("No patient matches.")).toBeVisible();
    expect(screen.queryAllByRole("row")).toHaveLength(0);
    fireEvent.change(filter, { target: { value: "" } });
    expect(screen.queryByText("No patient matches.")).toBeNull();
    expect(rowsOf(screen.getByRole("region", { name: "Example Harbor" }))).toHaveLength(21);
  });

  it("the filter counts every patient in view: All clients with 4 + 21 shows it and hides a section with no match", async () => {
    await addPatients("example-harbor", 21, "SYN-H");
    await patientsPage();
    fireEvent.change(screen.getByLabelText("Filter by patient code"), { target: { value: "syn-h-21" } });
    expect(screen.queryByRole("region", { name: "Example Cedar" })).toBeNull();
    expect(rowsOf(screen.getByRole("region", { name: "Example Harbor" }))).toEqual(["SYN-H-21"]);
  });

  it("empty: a client without patients, and no patient at all, say so and link to Receive a tube", async () => {
    const one = await patientsPage({ client: "example-meridian" });
    expect(screen.getByText("No patients yet. The first tube received creates one.")).toBeVisible();
    expect(screen.getByRole("link", { name: "Receive a tube" })).toHaveAttribute("href", "/receive?client=example-meridian");
    one.unmount();

    await writeDemoStudies({ ...seedDemoStudies(), patients: [], visits: [] });
    await patientsPage();
    expect(screen.getByText("No patients yet. The first tube received creates one.")).toBeVisible();
    expect(screen.getByRole("link", { name: "Receive a tube" })).toHaveAttribute("href", "/receive");
    expect(screen.queryAllByRole("region")).toHaveLength(0);
  });

  it("a client-zone user gets what the patient page gives them", async () => {
    jar.set(viewCookie, "client");
    const patient = await PatientPage({ params: Promise.resolve({ pseudonym: "SYN-003" }), searchParams: Promise.resolve({ client: "example-cedar" }) }).catch((error: Error) => error.message);
    const patients = await PatientsPage({ searchParams: Promise.resolve({}) }).catch((error: Error) => error.message);
    expect(patient).toMatch(/^redirect:/);
    expect(patients).toBe(patient);
  });
});

describe("Client page and Clients", () => {
  it("client page: a Patients panel with the count, the codes as links and See all", async () => {
    render(await ClientPage({ params: Promise.resolve({ id: "example-cedar" }), searchParams: Promise.resolve({}) }));
    const panel = screen.getByRole("region", { name: "Patients" });
    expect(within(panel).getByText("4 patients")).toBeVisible();
    const links = within(panel).getAllByRole("link");
    expect(links.at(-1)).toHaveTextContent("See all 4 patients");
    expect(links.at(-1)).toHaveAttribute("href", "/patients?client=example-cedar");
    expect(links.slice(0, -1).map(link => link.getAttribute("href"))).toEqual(
      (await getClientIntake({ id: "example-cedar", name: "Example Cedar" })).patients.map(patient => `/patients/${patient.code}?client=example-cedar`));
  });

  it("client page: eight codes at most", async () => {
    await addPatients("example-harbor", 21, "SYN-H");
    render(await ClientPage({ params: Promise.resolve({ id: "example-harbor" }), searchParams: Promise.resolve({}) }));
    const panel = screen.getByRole("region", { name: "Patients" });
    expect(within(panel).getByText("21 patients")).toBeVisible();
    expect(within(panel).getAllByRole("link").map(link => link.textContent)).toEqual(
      ["SYN-H-01", "SYN-H-02", "SYN-H-03", "SYN-H-04", "SYN-H-05", "SYN-H-06", "SYN-H-07", "SYN-H-08", "See all 21 patients"]);
  });

  it("client page: no patient gives the same empty state", async () => {
    render(await ClientPage({ params: Promise.resolve({ id: "example-meridian" }), searchParams: Promise.resolve({}) }));
    const panel = screen.getByRole("region", { name: "Patients" });
    expect(within(panel).getByText("No patients yet. The first tube received creates one.")).toBeVisible();
    expect(within(panel).getByRole("link", { name: "Receive a tube" })).toHaveAttribute("href", "/receive?client=example-meridian");
  });

  it("Clients: a Patients count column before Open orders", async () => {
    render(await ClientsPage({ searchParams: Promise.resolve({}) }));
    const table = screen.getByRole("table", { name: "Active clients" });
    const heads = within(table).getAllByRole("columnheader").map(cell => cell.textContent);
    expect(heads.slice(heads.indexOf("Users"))).toEqual(["Users", "Patients", "Open orders", "Released"]);
    const count = (name: string) => within(within(table).getByRole("link", { name }).closest("tr")!).getAllByRole("cell")[heads.indexOf("Patients")].textContent;
    expect(count("Example Cedar")).toBe("4");
    expect(count("Example Atlas")).toBe("0");
  });

  it("Clients: patients that cannot be counted show a dash, the list stays", async () => {
    const spy = vi.spyOn(await import("@/lib/data/study-intake"), "patientCounts");
    spy.mockRejectedValueOnce(new Error("refused"));
    render(await ClientsPage({ searchParams: Promise.resolve({}) }));
    const table = screen.getByRole("table", { name: "Active clients" });
    const heads = within(table).getAllByRole("columnheader").map(cell => cell.textContent);
    expect(within(within(table).getByRole("link", { name: "Example Cedar" }).closest("tr")!).getAllByRole("cell")[heads.indexOf("Patients")].textContent).toBe("—");
    spy.mockRestore();
  });

  it("Receive a tube: the side panel heading has a quiet See all link", async () => {
    render(await ReceivePage({ searchParams: Promise.resolve({ client: "example-cedar" }) }));
    const link = screen.getByRole("link", { name: "See all" });
    expect(link).toHaveAttribute("href", "/patients?client=example-cedar");
    expect(link).not.toHaveClass("button");
  });

  it("client page: a patient read that fails says so and leaves the rest of the page", async () => {
    const spy = vi.spyOn(await import("@/lib/data/study-intake"), "getPatientRoster");
    spy.mockRejectedValueOnce(new Error("refused"));
    render(await ClientPage({ params: Promise.resolve({ id: "example-cedar" }), searchParams: Promise.resolve({}) }));
    expect(within(screen.getByRole("region", { name: "Patients" })).getByText("Patients could not be read.")).toBeVisible();
    expect(screen.getByRole("region", { name: "Orders" })).toBeVisible();
    spy.mockRestore();
  });
});

describe("live reads", () => {
  const A = "11111111-1111-4111-8111-111111111111";
  const B = "22222222-2222-4222-8222-222222222222";
  const C = "33333333-3333-4333-8333-333333333333";
  function liveDb() {
    const db = fakePostgrest({
      patient: [
        { id: "p1", client_id: A, code: "SYN-010", status: "complete", archived_at: null },
        { id: "p2", client_id: A, code: "SYN-002", status: "pending_clinical", archived_at: null },
        { id: "p3", client_id: A, code: "SYN-099", status: "pending_clinical", archived_at: "2099-01-01T00:00:00Z" },
        { id: "p4", client_id: B, code: "SYN-001", status: "pending_clinical", archived_at: null },
      ],
      visit: [
        { patient_id: "p1", day: 14, archived_at: null }, { patient_id: "p1", day: 0, archived_at: null }, { patient_id: "p1", day: null, archived_at: null },
        { patient_id: "p2", day: 7, archived_at: "2099-01-01T00:00:00Z" },
      ],
    });
    vi.mocked(createAdminClient).mockResolvedValue({ schema: () => db } as never);
  }

  it("the roster reads each client's live patients with their tubes and status, archived ones left out", async () => {
    live.on = true;
    liveDb();
    const roster = await getPatientRoster([{ id: A, name: "Example A" }, { id: B, name: "Example B" }, { id: C, name: "Example C" }]);
    expect(roster.map(item => [item.client.name, item.patients.map(patient => [patient.code, patient.days, patient.pending, patient.status])])).toEqual([
      ["Example A", [["SYN-002", [], 0, "pending_clinical"], ["SYN-010", [14, 0], 1, "complete"]]],
      ["Example B", [["SYN-001", [], 0, "pending_clinical"]]],
      ["Example C", []],
    ]);
    expect(statusLabel(roster[0].patients[1].status)).toBe("Complete");
  });

  it("the counts are the live patients of each client", async () => {
    live.on = true;
    liveDb();
    expect(await patientCounts([A, B, C])).toEqual({ [A]: 2, [B]: 1, [C]: 0 });
  });
});
