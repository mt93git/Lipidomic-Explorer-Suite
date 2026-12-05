// U1 of the 2026-12-04 UX sweep: patients reachable from the menu (/patients), from the client page and from Clients,
// for lab staff only. Demo mode through the real session (cookies), plus the live reads over a fake PostgREST.
// Synthetic data only.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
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
vi.mock("@/app/(workspace)/patients/[pseudonym]/actions", () => ({ setAtlasAction: vi.fn(), setVisitRequestAction: vi.fn(), setVisitReceivedOnAction: vi.fn(),
  requestLipidomicsAction: vi.fn(), saveAtlasExclusionAction: vi.fn() }));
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
const { default: directory } = await import("@/components/directory.module.css");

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

  it("exactly 20 patients in view, split across two clients: no filter; 21 split across two clients: the filter", async () => {
    await addPatients("example-harbor", 16, "SYN-H"); // + Example Cedar's 4 = 20
    const twenty = await patientsPage();
    expect(rowsOf(screen.getByRole("region", { name: "Example Cedar" })).length + rowsOf(screen.getByRole("region", { name: "Example Harbor" })).length).toBe(20);
    expect(screen.queryByLabelText("Filter by patient code")).toBeNull();
    twenty.unmount();

    await addPatients("example-atlas", 1, "SYN-A"); // 21: 4 + 16 + 1 over three clients, the filter counts them all
    await patientsPage();
    expect(screen.getByLabelText("Filter by patient code")).toBeVisible();
  });

  it("21 patients split across two clients: the filter", async () => {
    await addPatients("example-harbor", 17, "SYN-H"); // + Example Cedar's 4 = 21
    await patientsPage();
    expect(screen.getAllByRole("region")).toHaveLength(2);
    expect(screen.getByLabelText("Filter by patient code")).toBeVisible();
  });

  it("a client id that is not one of the session's clients is not found, alone or beside a known one", async () => {
    await expect(PatientsPage({ searchParams: Promise.resolve({ client: "example-nowhere" }) })).rejects.toThrow("not-found");
    await expect(PatientsPage({ searchParams: Promise.resolve({ client: ["example-cedar", "example-nowhere"] }) })).rejects.toThrow("not-found");
    await expect(PatientsPage({ searchParams: Promise.resolve({ client: "example-cedar,example-nowhere" }) })).rejects.toThrow("not-found");
  });

  it("a client-zone user asking for /patients?client=<id> gets what the patient page gives them", async () => {
    jar.set(viewCookie, "client");
    for (const client of [undefined, "example-cedar", "example-nowhere"]) {
      const patient = await PatientPage({ params: Promise.resolve({ pseudonym: "SYN-003" }), searchParams: Promise.resolve({ client: client ?? "example-cedar" }) }).catch((error: Error) => error.message);
      const patients = await PatientsPage({ searchParams: Promise.resolve(client ? { client } : {}) }).catch((error: Error) => error.message);
      expect(patient).toMatch(/^redirect:/);
      expect(patients).toBe(patient);
    }
  });

  it("patient codes wrap anywhere in the table, and the roster has no inline style", async () => {
    await addPatients("example-harbor", 1, "SYN-LONG-CODE-WITHOUT-ANY-SPACE-THAT-WOULD-WIDEN-THE-PAGE");
    const { container } = await patientsPage({ client: "example-harbor" });
    const cell = screen.getByRole("link", { name: /^SYN-LONG-CODE/ }).closest("td")!;
    expect(cell).toHaveClass(directory.code);
    expect(container.querySelectorAll("[style]")).toHaveLength(0);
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

  it("a long list keeps its size: each client's table scrolls inside a box of fixed height and its column names stay in view", async () => {
    // P2 of the visual proposal (2026-12-04): 45 patients made a table about 1,930 px tall with no inner scroll.
    await addPatients("example-harbor", 45, "SYN-H");
    await patientsPage({ client: "example-harbor" });
    const section = screen.getByRole("region", { name: "Example Harbor" });
    const table = within(section).getByRole("table", { name: "Patients of Example Harbor" });
    expect(table.parentElement).toHaveClass(directory.rosterScroll);
    expect(within(table).getAllByRole("row")).toHaveLength(46);
    const css = readFileSync(resolve(process.cwd(), "src/components/directory.module.css"), "utf8");
    expect(css).toMatch(/\n\.rosterScroll \{[^}]*max-height: min\(65vh, 620px\);[^}]*overflow: auto;/);
    expect(css).toMatch(/\n\.rosterScroll thead th \{[^}]*position: sticky;[^}]*top: 0;/);
  });

  it("client page: one filled button, New order; the panels' own buttons are secondary", async () => {
    // P3 of the visual proposal (2026-12-04): the sweep found New order, Turn Nexo access on, Save source and Save details
    // all filled on this page.
    const { container } = render(await ClientPage({ params: Promise.resolve({ id: "example-cedar" }), searchParams: Promise.resolve({}) }));
    const filled = [...container.querySelectorAll(".button")].filter(element => !element.classList.contains("secondary") && !element.classList.contains("subtle"));
    expect(filled.map(element => element.textContent)).toEqual(["New order"]);
    for (const name of [/Save source|Set source/, /Save details/]) expect(screen.getByRole("button", { name })).toHaveClass("secondary");
  });

  it("client page: the codes wrap anywhere, so a long code cannot widen the page at 390 px", async () => {
    render(await ClientPage({ params: Promise.resolve({ id: "example-cedar" }), searchParams: Promise.resolve({}) }));
    const codes = within(screen.getByRole("list", { name: "First patients" })).getAllByRole("listitem");
    for (const code of codes) expect(code).toHaveClass(directory.code);
    const css = readFileSync(resolve(process.cwd(), "src/components/directory.module.css"), "utf8");
    expect(css).toMatch(/\n\.code \{[^}]*overflow-wrap: anywhere;/);
  });

  it("client page of an archived client: the count and the codes as plain text, no link, no Receive a tube", async () => {
    const clients = await import("@/lib/data/clients");
    const cedar = (await clients.getClient("example-cedar"))!;
    vi.spyOn(clients, "getClient").mockResolvedValueOnce({ ...cedar, archivedAt: "2099-01-01T00:00:00Z" });
    const one = render(await ClientPage({ params: Promise.resolve({ id: "example-cedar" }), searchParams: Promise.resolve({}) }));
    const panel = screen.getByRole("region", { name: "Patients" });
    expect(within(panel).getByText("4 patients")).toBeVisible();
    const codes = (await getClientIntake({ id: "example-cedar", name: "Example Cedar" })).patients.map(patient => patient.code);
    expect(within(within(panel).getByRole("list", { name: "First patients" })).getAllByRole("listitem").map(item => item.textContent)).toEqual(codes);
    expect(within(panel).queryAllByRole("link")).toHaveLength(0);
    one.unmount();

    const meridian = (await clients.getClient("example-meridian"))!;
    vi.spyOn(clients, "getClient").mockResolvedValueOnce({ ...meridian, archivedAt: "2099-01-01T00:00:00Z" });
    render(await ClientPage({ params: Promise.resolve({ id: "example-meridian" }), searchParams: Promise.resolve({}) }));
    const empty = screen.getByRole("region", { name: "Patients" });
    expect(within(empty).getByText("No patients.")).toBeVisible();
    expect(within(empty).queryAllByRole("link")).toHaveLength(0);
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

  it("Receive a tube: the side panel heading has a quiet See all patients link", async () => {
    render(await ReceivePage({ searchParams: Promise.resolve({ client: "example-cedar" }) }));
    const link = screen.getByRole("link", { name: "See all patients" });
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
        { id: "v1", client_id: A, patient_id: "p1", day: 14, archived_at: null }, { id: "v2", client_id: A, patient_id: "p1", day: 0, archived_at: null },
        { id: "v3", client_id: A, patient_id: "p1", day: null, archived_at: null },
        { id: "v4", client_id: A, patient_id: "p2", day: 7, archived_at: "2099-01-01T00:00:00Z" },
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

  // PostgREST answers 1000 rows at most (max-rows): the fake caps each answer the same way. An in() over every patient
  // id builds a URL too long for a large client: refuseIn makes the fake refuse it on the visits.
  function cappedDb(tables: Parameters<typeof fakePostgrest>[0], { refuseIn = false } = {}) {
    const db = fakePostgrest(tables, {}, { maxRows: 1000 });
    const from = db.from;
    db.from = (table: string) => {
      const query = from(table);
      if (refuseIn && table === "visit") query.in = () => { throw new Error("in() over the patient ids: the URL fails for a large client"); };
      return query;
    };
    vi.mocked(createAdminClient).mockResolvedValue({ schema: () => db } as never);
  }
  const code = (n: number) => `SYN-${String(n).padStart(4, "0")}`;
  const manyPatients = () => [
    ...Array.from({ length: 1001 }, (_, i) => ({ id: `p${String(1001 - i).padStart(4, "0")}`, client_id: A, code: code(i + 1), status: "pending_clinical", archived_at: null })),
    { id: "q1", client_id: B, code: "SYN-B", status: "pending_clinical", archived_at: null },
  ];

  it("1001 patients: every one is read, page by page, in the side panel's order", async () => {
    live.on = true;
    cappedDb({ patient: manyPatients(), visit: [] });
    const [roster] = await getPatientRoster([{ id: A, name: "Example A" }]);
    expect(roster.patients).toHaveLength(1001);
    expect(roster.patients.map(item => item.code)).toEqual(Array.from({ length: 1001 }, (_, i) => code(i + 1)));
  });

  it("a large client's visits are read by client, not by an in() over its patient ids", async () => {
    live.on = true;
    cappedDb({ patient: manyPatients(), visit: [{ id: "v1", client_id: A, patient_id: "p0001", day: 0, archived_at: null }] }, { refuseIn: true });
    const [roster] = await getPatientRoster([{ id: A, name: "Example A" }]);
    expect(roster.patients.find(item => item.code === code(1001))).toMatchObject({ days: [0], pending: 0 });
  });

  it("1001 visits: every tube is read, page by page", async () => {
    live.on = true;
    const visit = Array.from({ length: 1001 }, (_, i) => ({ id: `v${String(i).padStart(4, "0")}`, client_id: A, patient_id: i % 2 ? "p1" : "p2", day: i % 2 ? i : null, archived_at: null }));
    cappedDb({
      patient: [{ id: "p1", client_id: A, code: "SYN-001", status: "complete", archived_at: null }, { id: "p2", client_id: A, code: "SYN-002", status: "pending_clinical", archived_at: null }],
      visit: [...visit, { id: "w1", client_id: B, patient_id: "q1", day: 3, archived_at: null }],
    });
    const [roster] = await getPatientRoster([{ id: A, name: "Example A" }]);
    expect(roster.patients.map(item => [item.code, item.days.length, item.pending])).toEqual([["SYN-001", 500, 0], ["SYN-002", 0, 501]]);
  });

  it("the counts are the live patients of each client", async () => {
    live.on = true;
    liveDb();
    expect(await patientCounts([A, B, C])).toEqual({ [A]: 2, [B]: 1, [C]: 0 });
  });
});
