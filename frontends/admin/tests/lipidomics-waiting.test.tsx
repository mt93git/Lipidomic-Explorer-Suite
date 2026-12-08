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

const { createAdminClient } = await import("@/lib/supabase/server");
const { listLipidomicsWithoutSample } = await import("@/lib/data/lipidomics-requests");
const { LipidomicsWaitingList } = await import("@/components/lipidomics-waiting");
import { lipidomicsWithoutSample, type RequestedTube } from "@/lib/lipidomics-requests";

const clients = [{ id: "c-1", name: "Example Cedar" }, { id: "c-2", name: "Example Larch" }];
const tube = (id: string, patientId: string, requestedFor: string[], requestedAt: string | null, day: number | null = 0): RequestedTube =>
  ({ id, patientId, day, receivedOn: "2099-03-01", requestedFor, requestedAt });
const patients = [{ id: "p-1", clientId: "c-1", code: "P001" }, { id: "p-2", clientId: "c-2", code: "P002" }];

describe("lipidomicsWithoutSample", () => {
  it("keeps the tubes requested for Lipidomics with no live sample, oldest request first", () => {
    const rows = lipidomicsWithoutSample([
      tube("v-late", "p-1", ["lipidomics"], "2099-03-05T10:00:00Z", 7),
      tube("v-early", "p-2", ["behaviour_atlas", "lipidomics"], "2099-03-02T10:00:00Z"),
      tube("v-sampled", "p-1", ["lipidomics"], "2099-03-01T10:00:00Z"),
      tube("v-atlas", "p-1", ["behaviour_atlas"], null),
      tube("v-gone", "p-archived", ["lipidomics"], "2099-03-01T09:00:00Z"),
      tube("v-untimed", "p-1", ["lipidomics"], null, 14),
    ], patients, new Set(["v-sampled"]), clients);
    expect(rows.map(row => [row.visitId, row.patient, row.clientName, row.day])).toEqual([
      ["v-early", "P002", "Example Larch", 0], ["v-late", "P001", "Example Cedar", 7], ["v-untimed", "P001", "Example Cedar", 14],
    ]);
  });
});

describe("listLipidomicsWithoutSample (live)", () => {
  type Row = Record<string, unknown>;
  let tables: Record<string, Row[]>;
  beforeEach(() => {
    env.mock = false;
    tables = {
      visit: [
        { id: "v-1", patient_id: "p-1", day: 0, received_on: "2099-03-01", requested_for: ["lipidomics"], lipidomics_requested_at: "2099-03-02T15:00:00Z", archived_at: null },
        { id: "v-2", patient_id: "p-1", day: 7, received_on: "2099-03-08", requested_for: ["lipidomics"], lipidomics_requested_at: "2099-03-09T15:00:00Z", archived_at: null },
        { id: "v-3", patient_id: "p-2", day: 0, received_on: null, requested_for: ["behaviour_atlas", "lipidomics"], lipidomics_requested_at: "2099-03-03T15:00:00Z", archived_at: null },
        { id: "v-4", patient_id: "p-2", day: 7, received_on: "2099-03-08", requested_for: ["behaviour_atlas"], lipidomics_requested_at: null, archived_at: null },
        { id: "v-5", patient_id: "p-2", day: 14, received_on: "2099-03-15", requested_for: ["lipidomics"], lipidomics_requested_at: "2099-03-16T15:00:00Z", archived_at: "2099-03-20T10:00:00Z" },
        { id: "v-6", patient_id: "p-3", day: 0, received_on: "2099-03-01", requested_for: ["lipidomics"], lipidomics_requested_at: "2099-03-02T15:00:00Z", archived_at: null },
      ],
      sample: [
        { id: "s-1", visit_id: "v-1", archived_at: null },                    // v-1 has a live sample: not listed
        { id: "s-2", visit_id: "v-2", archived_at: "2099-03-10T10:00:00Z" },  // v-2's only sample is archived: listed
      ],
      patient: [
        { id: "p-1", client_id: "c-1", code: "P001", archived_at: null },
        { id: "p-2", client_id: "c-2", code: "P002", archived_at: null },
        { id: "p-3", client_id: "c-1", code: "P003", archived_at: "2099-03-05T10:00:00Z" }, // archived patient: not listed
      ],
    };
    vi.mocked(createAdminClient).mockResolvedValue({ schema: () => fakePostgrest(tables, {}, { maxRows: 2 }) } as never);
  });

  it("lists live requested tubes of live patients without a live sample, reading page by page with the user's client", async () => {
    const rows = await listLipidomicsWithoutSample(clients);
    expect(rows.map(row => [row.visitId, row.patient, row.clientId, row.day, row.receivedOn, row.requestedAt])).toEqual([
      ["v-3", "P002", "c-2", 0, null, "2099-03-03T15:00:00Z"],
      ["v-2", "P001", "c-1", 7, "2099-03-08", "2099-03-09T15:00:00Z"],
    ]);
  });

  it("nothing requested: an empty list, without reading samples or patients", async () => {
    tables.visit = tables.visit.map(row => ({ ...row, requested_for: ["behaviour_atlas"] }));
    tables.sample = [];
    expect(await listLipidomicsWithoutSample(clients)).toEqual([]);
  });

  it("without a session it refuses rather than read anything", async () => {
    vi.mocked(createAdminClient).mockResolvedValue(null as never);
    await expect(listLipidomicsWithoutSample(clients)).rejects.toThrow("Your session is not available");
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
  });

  it("says so when every request has a sample, and when the list could not be read", () => {
    const { unmount } = render(<LipidomicsWaitingList rows={[]} />);
    expect(screen.getByText("Every tube requested for Lipidomics has a sample.")).toBeInTheDocument();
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
