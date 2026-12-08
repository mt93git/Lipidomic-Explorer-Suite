// Risk 17 (2026-12-08): the Pipeline's lab-only list "Requested for Lipidomics, no sample yet": a tube whose
// requested_for holds 'lipidomics' and that no live admin.sample comes from. Live reads go through the signed-in lab
// person's own client (a fake PostgREST here); no service key, no client role. Synthetic data only.
import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakePostgrest } from "./helpers/fake-postgrest";

const { env, jar } = vi.hoisted(() => ({ env: { mock: false }, jar: new Map<string, string>() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => jar.has(name) ? { name, value: jar.get(name) } : undefined, set: (name: string, value: string) => { jar.set(name, value); }, getAll: () => [] }),
  headers: async () => new Headers(),
}));
vi.mock("@/lib/environment", () => ({ getEnvironment: () => ({ mock: env.mock, url: "https://example.test", anonKey: "example" }) }));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: vi.fn(() => { throw new Error("the list must not use the service key"); }) }));
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new Error(`redirect:${url}`); }, notFound: () => { throw new Error("notFound"); } }));
vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("@/lib/supabase/memberships", () => ({ identityFromDatabase: vi.fn() }));

const { createAdminClient } = await import("@/lib/supabase/server");
const { listLipidomicsWithoutSample } = await import("@/lib/data/lipidomics-requests");
const { LipidomicsWaitingList, NEVER_AUTO, NOT_LINKED } = await import("@/components/lipidomics-waiting");
const { identityFromDatabase } = await import("@/lib/supabase/memberships");
const { default: PipelinePage } = await import("@/app/(workspace)/pipeline/page");
import { lipidomicsWithoutSample, type RequestedTube } from "@/lib/lipidomics-requests";

const clients = [{ id: "c-1", name: "Example Cedar" }, { id: "c-2", name: "Example Larch" }];
const tube = (id: string, patientId: string, requestedFor: string[], requestedAt: string | null, day: number | null = 0): RequestedTube =>
  ({ id, patientId, day, receivedOn: "2099-03-01", requestedFor, requestedAt });
const patients = [{ id: "p-1", clientId: "c-1", code: "P001" }, { id: "p-2", clientId: "c-2", code: "P002" }];

describe("lipidomicsWithoutSample", () => {
  it("keeps the tubes requested for Lipidomics with no live sample, of active clients only (ASTR9), oldest request first", () => {
    const rows = lipidomicsWithoutSample([
      tube("v-late", "p-1", ["lipidomics"], "2099-03-05T10:00:00Z", 7),
      tube("v-early", "p-2", ["behaviour_atlas", "lipidomics"], "2099-03-02T10:00:00Z"),
      tube("v-sampled", "p-1", ["lipidomics"], "2099-03-01T10:00:00Z"),
      tube("v-atlas", "p-1", ["behaviour_atlas"], null),
      tube("v-gone", "p-archived", ["lipidomics"], "2099-03-01T09:00:00Z"),
      tube("v-untimed", "p-1", ["lipidomics"], null, 14),
      tube("v-archived-client", "p-9", ["lipidomics"], "2099-03-01T08:00:00Z"),
    ], [...patients, { id: "p-9", clientId: "c-archived", code: "P009" }], new Set(["v-sampled"]), clients);
    expect(rows.map(row => [row.visitId, row.patient, row.clientName, row.day])).toEqual([
      ["v-early", "P002", "Example Larch", 0], ["v-late", "P001", "Example Cedar", 7], ["v-untimed", "P001", "Example Cedar", 14],
    ]);
  });
});

describe("listLipidomicsWithoutSample (live)", () => {
  type Row = Record<string, unknown>;
  let tables: Record<string, Row[]>;
  let calls: [string, string, unknown[]][];
  // The fake PostgREST (it applies every filter it receives, max 2 rows a page), recording each builder call by table.
  const recorded = (fake: ReturnType<typeof fakePostgrest>) => ({
    from: (table: string) => {
      const query = fake.from(table);
      const proxy: unknown = new Proxy(query, { get(target, prop, receiver) {
        const value = Reflect.get(target, prop, receiver);
        if (typeof value !== "function" || prop === "then") return value;
        return (...args: unknown[]) => { calls.push([table, String(prop), args]); const result = value.apply(target, args); return result === target ? proxy : result; };
      } });
      return proxy;
    },
  });
  // Each distinct call (readPaged repeats the same query for every page).
  const readsOf = (table: string, method: string) => [...new Set(calls.filter(([name, step]) => name === table && step === method).map(([, , args]) => JSON.stringify(args)))].map(text => JSON.parse(text) as unknown[]);
  beforeEach(() => {
    env.mock = false;
    calls = [];
    tables = {
      visit: [
        { id: "v-1", client_id: "c-1", patient_id: "p-1", day: 0, received_on: "2099-03-01", requested_for: ["lipidomics"], lipidomics_requested_at: "2099-03-02T15:00:00Z", archived_at: null },
        { id: "v-2", client_id: "c-1", patient_id: "p-1", day: 7, received_on: "2099-03-08", requested_for: ["lipidomics"], lipidomics_requested_at: "2099-03-09T15:00:00Z", archived_at: null },
        { id: "v-3", client_id: "c-2", patient_id: "p-2", day: 0, received_on: null, requested_for: ["behaviour_atlas", "lipidomics"], lipidomics_requested_at: "2099-03-03T15:00:00Z", archived_at: null },
        { id: "v-4", client_id: "c-2", patient_id: "p-2", day: 7, received_on: "2099-03-08", requested_for: ["behaviour_atlas"], lipidomics_requested_at: null, archived_at: null },
        { id: "v-5", client_id: "c-2", patient_id: "p-2", day: 14, received_on: "2099-03-15", requested_for: ["lipidomics"], lipidomics_requested_at: "2099-03-16T15:00:00Z", archived_at: "2099-03-20T10:00:00Z" },
        { id: "v-6", client_id: "c-1", patient_id: "p-3", day: 0, received_on: "2099-03-01", requested_for: ["lipidomics"], lipidomics_requested_at: "2099-03-02T15:00:00Z", archived_at: null },
        { id: "v-7", client_id: "c-3", patient_id: "p-4", day: 0, received_on: "2099-03-01", requested_for: ["lipidomics"], lipidomics_requested_at: "2099-03-01T15:00:00Z", archived_at: null },
      ],
      sample: [
        { id: "s-1", visit_id: "v-1", archived_at: null },                    // v-1 has a live sample: not listed
        { id: "s-2", visit_id: "v-2", archived_at: "2099-03-10T10:00:00Z" },  // v-2's only sample is archived: listed
      ],
      patient: [
        { id: "p-1", client_id: "c-1", code: "P001", archived_at: null },
        { id: "p-2", client_id: "c-2", code: "P002", archived_at: null },
        { id: "p-3", client_id: "c-1", code: "P003", archived_at: "2099-03-05T10:00:00Z" }, // archived patient: not listed
        { id: "p-4", client_id: "c-3", code: "P004", archived_at: null },                   // patient of an archived client (c-3 is not in `clients`)
      ],
    };
    vi.mocked(createAdminClient).mockResolvedValue({ schema: () => recorded(fakePostgrest(tables, {}, { maxRows: 2 })) } as never);
  });

  it("lists live requested tubes of live patients of active clients without a live sample, reading page by page with the user's client", async () => {
    const rows = await listLipidomicsWithoutSample(clients);
    expect(rows.map(row => [row.visitId, row.patient, row.clientId, row.day, row.receivedOn, row.requestedAt])).toEqual([
      ["v-3", "P002", "c-2", 0, null, "2099-03-03T15:00:00Z"],
      ["v-2", "P001", "c-1", 7, "2099-03-08", "2099-03-09T15:00:00Z"],
    ]);
  });

  it("reads only the live Lipidomics visits of active clients, and checks samples only for those of live patients (ASTR8, ASTR9)", async () => {
    await listLipidomicsWithoutSample(clients);
    expect(readsOf("visit", "contains")).toEqual([["requested_for", ["lipidomics"]]]);
    expect(readsOf("visit", "is")).toEqual([["archived_at", null]]);
    expect(readsOf("visit", "in")).toEqual([["client_id", ["c-1", "c-2"]]]);
    // v-4 (not requested), v-5 (archived), v-6 (archived patient) and v-7 (archived client) are never sample-checked.
    expect(readsOf("sample", "in").flatMap(([, ids]) => ids as string[]).sort()).toEqual(["v-1", "v-2", "v-3"]);
  });

  it("an archived client's tube is not listed (its patient page answers 404) (ASTR9)", async () => {
    const rows = await listLipidomicsWithoutSample([...clients]);
    expect(rows.some(row => row.visitId === "v-7")).toBe(false);
  });

  it("nothing requested: an empty list, without reading samples or patients", async () => {
    tables.visit = tables.visit.map(row => ({ ...row, requested_for: ["behaviour_atlas"] }));
    tables.sample = [];
    expect(await listLipidomicsWithoutSample(clients)).toEqual([]);
    expect(calls.filter(([table]) => table !== "visit")).toEqual([]);
  });
});

describe("the Pipeline entry (ASTR12)", () => {
  const reads: string[] = [];
  const signedIn = () => ({
    auth: {
      getUser: async () => ({ data: { user: { id: "u-rowan" } }, error: null }),
      mfa: { getAuthenticatorAssuranceLevel: async () => ({ data: { currentLevel: "aal1", nextLevel: "aal1" }, error: null }) },
    },
    schema: () => ({ from: (table: string) => { reads.push(table); return fakePostgrest({ client: [{ id: "c-1", name: "Example Cedar", archived_at: null }] }).from(table); }, rpc: async (fn: string) => { reads.push(`rpc:${fn}`); return { data: null, error: null }; } }),
  });
  beforeEach(() => {
    env.mock = false;
    reads.length = 0;
    jar.clear();
    vi.mocked(createAdminClient).mockImplementation(async () => signedIn() as never);
  });

  it("a signed-in client member (live session, client role) is sent to the client home before anything is read", async () => {
    vi.mocked(identityFromDatabase).mockResolvedValue({ labRole: null, session: {
      userId: "u-rowan", displayName: "Rowan", role: "Requester", view: "client", mock: false,
      clients: [{ id: "c-1", name: "Example Cedar", color: "shared", role: "Requester" }], selectedClient: null,
    } } as never);
    await expect(PipelinePage({ searchParams: Promise.resolve({}) })).rejects.toThrow("redirect:/client/home");
    expect(reads).toEqual([]);
  });

  it("a lab member reaches the list: the visits are read with their own client", async () => {
    vi.mocked(identityFromDatabase).mockResolvedValue({ labRole: "operator", session: {
      userId: "u-lab", displayName: "Lab Operator", role: "Operator", view: "staff", mock: false, clients: [], selectedClient: null,
    } } as never);
    await PipelinePage({ searchParams: Promise.resolve({}) });
    expect(reads).toEqual(expect.arrayContaining(["client", "visit"]));
  });
});

describe("the list on the Pipeline", () => {
  it("shows patient, client, day, reception date and a link to the patient page", () => {
    render(<LipidomicsWaitingList rows={[{ visitId: "v-3", clientId: "c-2", clientName: "Example Larch", patient: "P002", day: 7, receivedOn: "2099-03-08", requestedAt: "2099-03-09T15:00:00Z" }]} />);
    const table = screen.getByRole("table", { name: "Requested for Lipidomics, no sample yet" });
    const [, row] = within(table).getAllByRole("row");
    expect(within(row).getByRole("link", { name: "P002" })).toHaveAttribute("href", expect.stringContaining("/patients/P002?client=c-2"));
    expect(row).toHaveTextContent("Example Larch");
    expect(row).toHaveTextContent("D7");
    expect(row).toHaveTextContent("8 Mar 2099");
    expect(row).toHaveTextContent("Mar 9, 2099");
    expect(row).toHaveTextContent(NOT_LINKED);
    expect(row).not.toHaveTextContent(NEVER_AUTO);
    expect(screen.queryByText(/Register a sample from each/)).toBeNull();
  });

  it("a donor's tube without a day says it never links automatically (ASTR10)", () => {
    render(<LipidomicsWaitingList rows={[{ visitId: "v-9", clientId: "c-2", clientName: "Example Larch", patient: "Donor-07", day: null, receivedOn: "2099-03-08", requestedAt: null }]} />);
    const [, row] = within(screen.getByRole("table")).getAllByRole("row");
    expect(row).toHaveTextContent(NOT_LINKED);
    expect(row).toHaveTextContent(NEVER_AUTO);
    expect(screen.getByText(/links to its tube by itself when its order is in a study/)).toBeInTheDocument();
  });

  it("says so when every request has a sample, and when the list could not be read", () => {
    const { unmount } = render(<LipidomicsWaitingList rows={[]} />);
    expect(screen.getByText("Every tube requested for Lipidomics has a linked sample.")).toBeInTheDocument();
    unmount();
    render(<LipidomicsWaitingList rows={null} />);
    expect(screen.getByRole("alert")).toHaveTextContent("This list could not be read.");
  });

  it("demo: reads this browser's demo studies; a tube requested for Lipidomics with no sample is listed", async () => {
    env.mock = true;
    const { readDemoStudies, writeDemoStudies } = await import("@/lib/data/demo-store");
    const { seedDemoStudies } = await import("@/lib/study");
    const state = (await readDemoStudies()) ?? seedDemoStudies();
    const sampled = new Set(Object.values(state.sampleVisit));
    const linked = state.visits.find(visit => sampled.has(visit.id))!;
    const free = { id: "demo-visit-without-sample", patientId: linked.patientId, day: 28, label: null, receivedOn: "2099-03-29" };
    const asked = { requestedFor: ["lipidomics"], lipidomicsRequestedAt: "2099-03-02T15:00:00Z" };
    await writeDemoStudies({ ...state, visits: [...state.visits.map(visit => visit.id === linked.id ? { ...visit, ...asked } : visit), { ...free, ...asked }] });
    const rows = await listLipidomicsWithoutSample([{ id: state.patients[0].clientId, name: "Example Client" }]);
    expect(rows.map(row => [row.visitId, row.day, row.receivedOn])).toEqual([["demo-visit-without-sample", 28, "2099-03-29"]]);
  });
});
