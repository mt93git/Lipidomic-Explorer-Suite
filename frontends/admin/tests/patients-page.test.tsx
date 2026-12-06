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
    expect(clients.items.map(item => [item.label, item.href])).toEqual([["Clients", "/clients"], ["Patients", "/patients"], ["Studies", "/studies"], ["People", "/people"]]);
    for (const role of ["Client admin", "Requester", "Viewer"]) {
      expect(sidebarNavigation("client", role).groups.flatMap(group => group.items).some(item => item.href === "/patients")).toBe(false);
    }
  });
});

// Step 3 of the plan to close the distance with the prototype (approved 2026-12-04): one list for every client in scope,
// a search over code, client, type and clinical status always in view, client filter chips, and the columns Code, Type,
// Client, Tubes (one chip per day), Last received and Clinical (a pill with an icon and a word).
const list = () => screen.getByRole("table", { name: "Patients" });
const bodyRows = () => within(list()).queryAllByRole("row").slice(1);
const codes = () => bodyRows().map(row => within(row).getByRole("link").textContent);
const search = () => screen.getByRole("searchbox", { name: "Search patients" });

describe("/patients", () => {
  it("one client in scope: its patients with the patient page link, type, client, tubes as day chips, last received and clinical status", async () => {
    // The client's patients in the order Receive a tube knows them.
    const sidePanel = (await getClientIntake({ id: "example-cedar", name: "Example Cedar" })).patients.map(patient => patient.code);
    expect(sidePanel.length).toBe(4);

    await patientsPage({ client: "example-cedar" });
    expect(screen.getByRole("heading", { level: 1, name: "Patients" })).toBeVisible();
    expect(within(list()).getAllByRole("columnheader").map(head => head.textContent)).toEqual(["Code", "Type", "Client", "Tubes", "Last received", "Clinical"]);
    expect(codes()).toEqual(sidePanel);
    const first = within(bodyRows()[0]).getAllByRole("cell");
    expect(within(first[0]).getByRole("link")).toHaveAttribute("href", `/patients/${sidePanel[0]}?client=example-cedar`);
    expect(first[1]).toHaveTextContent("Patient");
    expect(first[2]).toHaveTextContent("Example Cedar");
    expect(within(first[3]).getAllByText(/^D\d+$/).map(chip => chip.textContent)).toEqual(["D0", "D7", "D14"]);
    expect(first[4].textContent).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    // The patient page's own status line, as a pill.
    const page = render(await PatientPage({ params: Promise.resolve({ pseudonym: sidePanel[0]! }), searchParams: Promise.resolve({ client: "example-cedar" }) }));
    const status = within(screen.getByRole("region", { name: "Clinical data" })).getByText("Status").nextElementSibling?.textContent;
    page.unmount();
    expect(first[5].querySelector(".status-pill")).toHaveTextContent(status!);
    expect(screen.getByText("4 of 4")).toBeVisible();
    // One client: no client chips.
    expect(screen.queryByRole("group", { name: "Filter by client" })).toBeNull();
  });

  it("All clients: one list, by client in the Clients order then by code, with client chips that narrow it", async () => {
    await addPatients("example-atlas", 2, "SYN-A");
    await patientsPage();
    expect(codes()).toEqual(["SYN-A-01", "SYN-A-02", "SYN-001", "SYN-002", "SYN-003", "SYN-004"]);
    expect(within(bodyRows()[0]).getAllByRole("cell")[2]).toHaveTextContent("Example Atlas");
    expect(within(bodyRows()[1]).getByText("Complete")).toBeVisible();
    expect(within(bodyRows()[0]).getByText("Pending clinical")).toBeVisible();
    expect(within(bodyRows()[0]).getAllByRole("cell")[4]).toHaveTextContent("2099-01-08");
    const chips = screen.getByRole("group", { name: "Filter by client" });
    fireEvent.click(within(chips).getByRole("button", { name: /^Example Atlas/ }));
    expect(within(chips).getByRole("button", { name: /^Example Atlas/ })).toHaveAttribute("aria-pressed", "true");
    expect(codes()).toEqual(["SYN-A-01", "SYN-A-02"]);
    expect(screen.getByText("2 of 6")).toBeVisible();
    fireEvent.click(within(chips).getByRole("button", { name: /^All clients/ }));
    expect(codes()).toHaveLength(6);
  });

  it("the search is always in view and matches code, client, type and status, ignoring case; it says when nothing is left", async () => {
    await addPatients("example-atlas", 2, "SYN-A");
    await patientsPage();
    fireEvent.change(search(), { target: { value: "syn-a-0" } });
    expect(codes()).toEqual(["SYN-A-01", "SYN-A-02"]);
    fireEvent.change(search(), { target: { value: "cedar" } });
    expect(codes()).toEqual(["SYN-001", "SYN-002", "SYN-003", "SYN-004"]);
    fireEvent.change(search(), { target: { value: "complete" } });
    expect(codes()).toEqual(["SYN-A-02"]);
    fireEvent.change(search(), { target: { value: "nothing-like-this" } });
    expect(screen.getByText("No patient matches.")).toBeVisible();
    expect(bodyRows()).toHaveLength(0);
    fireEvent.change(search(), { target: { value: "" } });
    expect(codes()).toHaveLength(6);
  });

  it("a donor reads as a donor", async () => {
    await addPatients("example-harbor", 1, "Donor");
    await patientsPage({ client: "example-harbor" });
    expect(within(bodyRows()[0]).getAllByRole("cell")[1]).toHaveTextContent("Donor");
    fireEvent.change(search(), { target: { value: "donor" } });
    expect(codes()).toEqual(["Donor-01"]);
  });

  it("the heading counts what is in view and offers Receive a tube as the page's one filled button", async () => {
    await addPatients("example-atlas", 2, "SYN-A");
    await patientsPage();
    expect(screen.getByText("6 patients and donors · 2 clients")).toBeVisible();
    const receive = screen.getByRole("link", { name: "Receive a tube" });
    expect(receive).toHaveClass("button");
    expect(receive).not.toHaveClass("secondary");
    expect(receive).toHaveAttribute("href", "/receive");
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
    expect(screen.queryByRole("table", { name: "Patients" })).toBeNull();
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

  it("patient codes wrap anywhere in the table, and the list has no inline style", async () => {
    await addPatients("example-harbor", 1, "SYN-LONG-CODE-WITHOUT-ANY-SPACE-THAT-WOULD-WIDEN-THE-PAGE");
    const { container } = await patientsPage({ client: "example-harbor" });
    const cell = screen.getByRole("link", { name: /^SYN-LONG-CODE/ }).closest("td")!;
    expect(cell).toHaveClass(directory.code);
    expect(container.querySelectorAll("[style]")).toHaveLength(0);
  });

  it("on a phone each patient is a two-line row: code and status, then type, client, last received and tubes", async () => {
    await patientsPage({ client: "example-cedar" });
    expect(within(bodyRows()[0]).getAllByRole("cell")[0].querySelector(`.${directory.rowMeta}`)?.textContent).toMatch(/^Patient · Example Cedar · last \d{4}-\d{2}-\d{2}$/);
    const css = readFileSync(resolve(process.cwd(), "src/components/directory.module.css"), "utf8");
    const phone = css.slice(css.indexOf("/* Patients on a phone"));
    expect(phone).toMatch(/\.roster tbody tr \{[^}]*display: grid;[^}]*grid-template-areas: "code status" "code tubes";/);
    expect(phone).toMatch(/\.rowMeta \{ display: block;/);
  });

  // Short cross-review of PR 146 (2026-12-04).
  it("the search ignores accents and finds the same person written another way (P-31 finds P-031)", async () => {
    const state = (await readDemoStudies()) ?? seedDemoStudies();
    await writeDemoStudies({ ...state, patients: [...state.patients, { id: "x-031", clientId: "example-harbor", code: "P-031", status: "pending_clinical", diseaseCategory: null }], visits: state.visits });
    await patientsPage({ client: "example-harbor" });
    fireEvent.change(search(), { target: { value: "P-31" } });
    expect(codes()).toEqual(["P-031"]);
    fireEvent.change(search(), { target: { value: "hárbor" } });
    expect(codes()).toEqual(["P-031"]);
  });

  it("client chips show their counts, and the count of what is shown is announced", async () => {
    await addPatients("example-atlas", 2, "SYN-A");
    await patientsPage();
    const chips = screen.getByRole("group", { name: "Filter by client" });
    expect(within(chips).getAllByRole("button").map(chip => chip.textContent)).toEqual(["All clients 6", "Example Atlas 2", "Example Cedar 4"]);
    expect(screen.getByText("6 of 6").closest("[aria-live]")).toHaveAttribute("aria-live", "polite");
  });

  it("a long result is drawn a page at a time, with the full count and a way to show more", async () => {
    await addPatients("example-harbor", 130, "SYN-H");
    await patientsPage({ client: "example-harbor" });
    expect(bodyRows()).toHaveLength(100);
    expect(screen.getByText("100 of 130 shown")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Show 30 more" }));
    expect(bodyRows()).toHaveLength(130);
  });

  it("an empty list has one Receive a tube, the page's button", async () => {
    await patientsPage({ client: "example-meridian" });
    expect(screen.getAllByRole("link", { name: "Receive a tube" })).toHaveLength(1);
  });

  it("on a phone the column names stay for screen readers and the tube chips wrap within their column", () => {
    const css = readFileSync(resolve(process.cwd(), "src/components/directory.module.css"), "utf8");
    const phone = css.slice(css.indexOf("/* Patients on a phone"));
    expect(phone).not.toMatch(/\.roster table thead \{ display: none; \}/);
    expect(phone).toMatch(/\.roster table thead \{[^}]*clip: rect\(0 0 0 0\);/);
    expect(phone).toMatch(/\.roster tbody td:nth-child\(4\) \{[^}]*max-width: 55%;/);
    expect(phone).not.toMatch(/flex-wrap: nowrap/);
  });

  it("a long list keeps its size: the table scrolls inside a box of fixed height and its column names stay in view", async () => {
    await addPatients("example-harbor", 45, "SYN-H");
    await patientsPage({ client: "example-harbor" });
    expect(list().parentElement).toHaveClass(directory.rosterScroll);
    expect(bodyRows()).toHaveLength(45);
    const css = readFileSync(resolve(process.cwd(), "src/components/directory.module.css"), "utf8");
    expect(css).toMatch(/\n\.rosterScroll \{[^}]*max-height: min\(65vh, 620px\);[^}]*overflow: auto;/);
    expect(css).toMatch(/\n\.rosterScroll thead th \{[^}]*position: sticky;[^}]*top: 0;/);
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

  it("client page: one filled button, New order; the panels' own buttons are secondary", async () => {
    // P3 of the visual proposal (2026-12-04): the sweep found New order, Turn Nexo access on, Save source and Save details
    // all filled on this page. Step 5: the same on each tab.
    for (const [tab, name] of [[undefined, /Turn Nexo access/], ["clinical", /Save source|Set source/], ["people", null], ["settings", /Save details/]] as const) {
      const { container, unmount } = render(await ClientPage({ params: Promise.resolve({ id: "example-cedar" }), searchParams: Promise.resolve(tab ? { tab } : {}) }));
      const filled = [...container.querySelectorAll(".button")].filter(element => !element.classList.contains("secondary") && !element.classList.contains("subtle"));
      expect(filled.map(element => element.textContent), tab ?? "overview").toEqual(["New order"]);
      if (name) expect(screen.getByRole("button", { name })).toHaveClass("secondary");
      unmount();
    }
  });

  it("client page: the codes wrap anywhere, so a long code cannot widen the page at 390 px", async () => {
    render(await ClientPage({ params: Promise.resolve({ id: "example-cedar" }), searchParams: Promise.resolve({}) }));
    const codes = within(screen.getByRole("list", { name: "Latest patients" })).getAllByRole("listitem");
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
    expect(within(within(panel).getByRole("list", { name: "Latest patients" })).getAllByRole("listitem").map(item => item.querySelector(".mono")?.textContent)).toEqual(codes);
    expect(within(panel).queryAllByRole("link")).toHaveLength(0);
    one.unmount();

    const meridian = (await clients.getClient("example-meridian"))!;
    vi.spyOn(clients, "getClient").mockResolvedValueOnce({ ...meridian, archivedAt: "2099-01-01T00:00:00Z" });
    render(await ClientPage({ params: Promise.resolve({ id: "example-meridian" }), searchParams: Promise.resolve({}) }));
    const empty = screen.getByRole("region", { name: "Patients" });
    expect(within(empty).getByText("No patients.")).toBeVisible();
    expect(within(empty).queryAllByRole("link")).toHaveLength(0);
  });

  // Step 5 of the prototype plan: the latest five (by last tube received), then See all.
  it("client page: five codes at most", async () => {
    await addPatients("example-harbor", 21, "SYN-H");
    render(await ClientPage({ params: Promise.resolve({ id: "example-harbor" }), searchParams: Promise.resolve({}) }));
    const panel = screen.getByRole("region", { name: "Patients" });
    expect(within(panel).getByText("21 patients")).toBeVisible();
    expect(within(panel).getAllByRole("link").map(link => link.textContent)).toEqual(
      ["SYN-H-01", "SYN-H-02", "SYN-H-03", "SYN-H-04", "SYN-H-05", "See all 21 patients"]);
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
