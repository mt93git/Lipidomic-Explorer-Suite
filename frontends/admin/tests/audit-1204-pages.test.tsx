// Lote A de las auditorías UX del 2026-12-04, lado de las páginas: el enlace al paciente desde la búsqueda abre el paciente
// (A3-06), un índice de Studies (A1-08) y migas de las páginas de detalle que siguen el menú (A1-16, A3-11). Modo demo con
// la sesión real (cookies), más la lectura en vivo de estudios sobre un PostgREST falso. Solo datos sintéticos.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen, within } from "@testing-library/react";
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
vi.mock("@/lib/data/atlas-status", () => ({ readAtlasStatus: vi.fn(() => ({ readable: false })) }));
vi.mock("@/app/(workspace)/patients/[pseudonym]/actions", () => ({ setAtlasAction: vi.fn(), setVisitRequestAction: vi.fn(), setVisitReceivedOnAction: vi.fn(),
  requestLipidomicsAction: vi.fn(), saveAtlasExclusionAction: vi.fn() }));
vi.mock("@/lib/action-redirect", () => ({ redirectAfterAction: async (url: string) => { throw new Error(`redirect:${url}`); } }));

const { createAdminClient } = await import("@/lib/supabase/server");
const { default: PatientsPage } = await import("@/app/(workspace)/patients/page");
const { default: PatientPage } = await import("@/app/(workspace)/patients/[pseudonym]/page");
const { default: StudiesPage } = await import("@/app/(workspace)/studies/page");
const { default: StudyPage } = await import("@/app/(workspace)/studies/[code]/page");
const { listStudies } = await import("@/lib/data/studies");
const { readDemoStudies, writeDemoStudies } = await import("@/lib/data/demo-store");
const { seedDemoStudies } = await import("@/lib/study");
const { fakePostgrest } = await import("./helpers/fake-postgrest");

beforeEach(() => { vi.clearAllMocks(); jar.clear(); live.on = false; });

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
const outcome = (promise: Promise<unknown>) => promise.then(() => "rendered", (error: Error) => error.message);
const patientsPage = (search: Record<string, string>) => PatientsPage({ searchParams: Promise.resolve(search) });
const eyebrow = () => document.querySelector(".page-heading .eyebrow") as HTMLElement;
async function addPatient(clientId: string, code: string) {
  const state = (await readDemoStudies()) ?? seedDemoStudies();
  await writeDemoStudies({ ...state, patients: [...state.patients, { id: `${clientId}-${code}`, clientId, code, status: "pending_clinical", diseaseCategory: null }] });
}

describe("A3-06: a patient code from the search", () => {
  it("opens the one patient with that code, whatever its case", async () => {
    expect(await outcome(patientsPage({ q: "SYN-001" }))).toBe("redirect:/patients/SYN-001?client=example-cedar");
    expect(await outcome(patientsPage({ q: " syn-002 " }))).toBe("redirect:/patients/SYN-002?client=example-cedar");
  });
  it("lists every client's patient with that code when more than one client has it, the search already filled in", async () => {
    await addPatient("example-atlas", "SYN-001");
    render(await patientsPage({ q: "SYN-001" }));
    expect(screen.getByRole("searchbox", { name: "Search patients" })).toHaveValue("SYN-001");
    const rows = within(screen.getByRole("table", { name: "Patients" })).getAllByRole("row").slice(1);
    expect(rows.map(row => within(row).getAllByRole("cell")[2].textContent)).toEqual(["Example Atlas", "Example Cedar"]);
  });
  it("a part of a code filters the list instead", async () => {
    render(await patientsPage({ q: "SYN-00" }));
    expect(screen.getByRole("searchbox", { name: "Search patients" })).toHaveValue("SYN-00");
    expect(within(screen.getByRole("table", { name: "Patients" })).getAllByRole("row")).toHaveLength(5);
  });
});

describe("A1-08: Studies", () => {
  it("lists the studies of the clients in scope, each opening its study", async () => {
    render(await StudiesPage());
    expect(screen.getByRole("heading", { level: 1, name: "Studies" })).toBeVisible();
    const table = screen.getByRole("table", { name: "Studies" });
    expect(within(table).getAllByRole("columnheader").map(head => head.textContent)).toEqual(["Study", "Title", "Client"]);
    const rows = within(table).getAllByRole("row").slice(1).map(row => within(row).getAllByRole("cell").map(cell => cell.textContent));
    expect(rows).toEqual([["STD001", "Synthetic follow-up study", "Example Cedar"], ["STD002", "Synthetic monocyte study", "Example Cedar"]]);
    expect(within(table).getByRole("link", { name: "STD001" })).toHaveAttribute("href", "/studies/STD001");
  });
  it("live: reads the studies that are not archived, by code, through the user's token", async () => {
    live.on = true;
    const db = fakePostgrest({ study: [
      { id: "s2", client_id: "c1", code: "STD002", title: "Second", archived_at: null },
      { id: "s1", client_id: "c1", code: "STD001", title: "First", archived_at: null },
      { id: "s3", client_id: "c1", code: "STD003", title: "Archived", archived_at: "2099-01-01T00:00:00Z" },
    ] });
    vi.mocked(createAdminClient).mockResolvedValue({ schema: () => db } as never);
    expect((await listStudies()).map(study => [study.code, study.title, study.clientId])).toEqual([["STD001", "First", "c1"], ["STD002", "Second", "c1"]]);
  });
  it("a study's trail goes back to Studies", async () => {
    render(await StudyPage({ params: Promise.resolve({ code: "STD001" }) }));
    expect(eyebrow()).toHaveTextContent("Clients / Studies / STD001");
    expect(within(eyebrow()).getByRole("link", { name: "Studies" })).toHaveAttribute("href", "/studies");
    expect(within(eyebrow()).queryByRole("link", { name: /Pipeline/ })).not.toBeInTheDocument();
  });
});

describe("A1-16 and A3-11: trails that follow the menu", () => {
  it("a patient's trail goes to Patients and to its client's patients", async () => {
    render(await PatientPage({ params: Promise.resolve({ pseudonym: "SYN-001" }), searchParams: Promise.resolve({ client: "example-cedar" }) }));
    expect(eyebrow()).toHaveTextContent("Patients / Example Cedar / Patient");
    expect(within(eyebrow()).getByRole("link", { name: "Patients" })).toHaveAttribute("href", "/patients");
    expect(within(eyebrow()).getByRole("link", { name: "Example Cedar" })).toHaveAttribute("href", "/patients?client=example-cedar");
  });
  it("sample, batch, batch builder and release policy trails name their menu home, not Pipeline", () => {
    const sample = read("src/app/(workspace)/samples/[code]/page.tsx");
    expect(sample).toContain(`<div className="eyebrow">Lab work / {order ? <Link href={\`/sample-registry?order=\${order.code}\`}>Sample registry</Link> : <Link href="/sample-registry">Sample registry</Link>} / Sample</div>`);
    expect(read("src/app/(workspace)/batch-run/[name]/page.tsx")).toContain(`<div className="eyebrow">Lab work / <Link href="/batch-run">Batch run</Link> / {batch.name}</div>`);
    expect(read("src/app/(workspace)/batch-builder/page.tsx")).toContain(`<div className="eyebrow">Lab work / <Link href="/batch-run">Batch run</Link> / Batch builder</div>`);
    expect(read("src/app/(workspace)/release-policy/page.tsx")).toContain(`<div className="eyebrow">Lab work / <Link href="/release">Release</Link> / Release policy</div>`);
  });
  it("Settings and Clients pages name their group as the menu does", () => {
    expect(read("src/app/(workspace)/instruments-panels/page.tsx")).toContain(`<div className="eyebrow">Settings / Instruments &amp; panels</div>`);
    expect(read("src/app/(workspace)/audit-log/page.tsx")).toContain(`<div className="eyebrow">Settings / Audit log</div>`);
    expect(read("src/app/(workspace)/people/page.tsx")).toContain(`<div className="eyebrow">Clients</div><h1>People</h1>`);
    expect(read("src/app/(workspace)/roles-permissions/page.tsx")).toContain(`<div className="eyebrow">Clients / <Link href="/people">People</Link></div><h1>Roles &amp; permissions</h1>`);
  });
});
