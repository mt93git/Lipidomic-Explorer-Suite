// Admin UX audit 2026-12-04, lot B (A1-11, A1-13): the four tables that stack on a phone keep their column headings
// for assistive tech (hidden from sight, not removed, with the table roles written out so a block layout does not drop
// them), and wide tables sit in a labelled, focusable scroll frame like the registry's. Synthetic data only.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { demoSession } from "@/lib/demo";
import { stageFromDb } from "@/lib/samples";
import { requireWorkspace } from "@/lib/session";
import { inScrollFrame, keepsTableRoles } from "./table-a11y";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }), usePathname: () => "/", useSearchParams: () => new URLSearchParams() }));
vi.mock("@/lib/session", () => ({ requireWorkspace: vi.fn() }));
vi.mock("@/lib/data/orders", () => ({ listClients: vi.fn(async () => []), listOrders: vi.fn(async () => []) }));
vi.mock("@/lib/data/release", () => ({ listDatasets: vi.fn(async () => []), getReleasePolicy: vi.fn(async () => ({ policy: { requiredSignatures: 2 } })) }));
vi.mock("@/app/(workspace)/notifications/actions", () => ({ setNotificationAction: vi.fn(), setRuleAction: vi.fn() }));
vi.mock("@/lib/data/notifications", () => ({
  myNotificationSwitches: vi.fn(async () => []), notificationMatrix: vi.fn(async () => []), mayReadNotificationLog: () => true, mayEditNotificationRules: () => false, LOG_ROWS: 50,
  recentNotificationLog: vi.fn(async () => [{ id: "l-1", at: "2099-03-22T10:00:00Z", kind: "batch_acquired", email: "person@example.invalid", subject: "Synthetic", status: "skipped", error: null, reference: "ORD900" }]),
}));

const { listOrders } = await import("@/lib/data/orders");
const read = (path: string) => readFileSync(resolve(__dirname, "../src", path), "utf8");
const STACKED = ["app/(workspace)/storage/storage.module.css", "app/(workspace)/release/release.module.css", "app/(workspace)/notifications/notifications.module.css", "app/(workspace)/qc-review/qc-review.module.css"];

beforeEach(() => { vi.mocked(requireWorkspace).mockResolvedValue(demoSession); });

describe("A1-11 · stacked phone tables keep their headings", () => {
  it.each(STACKED)("%s hides the header row from sight only", path => {
    const css = read(path);
    expect(css).not.toMatch(/thead \{ display: none; \}/);
    expect(css).toMatch(/thead \{ position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect\(0 0 0 0\); clip-path: inset\(50%\); white-space: nowrap; \}/);
  });
  it("Recent sends writes out its table roles", async () => {
    const { default: NotificationsPage } = await import("@/app/(workspace)/notifications/page");
    render(await NotificationsPage({ searchParams: Promise.resolve({}) }));
    keepsTableRoles(screen.getByRole("table", { name: "Recent sends" }));
  });
});

describe("A1-13 · wide tables in a labelled, focusable scroll frame", () => {
  it("Dataset versions", async () => {
    vi.mocked(listOrders).mockResolvedValue([{ code: "ORD900", clientId: "example-cedar", description: "Synthetic", panel: "Panel A", sampleCount: 4, stage: stageFromDb("processed"), released: false }] as never);
    const { default: DatasetsPage } = await import("@/app/(workspace)/datasets/page");
    render(await DatasetsPage({ searchParams: Promise.resolve({}) }));
    inScrollFrame(screen.getByRole("table", { name: "Dataset versions" }), "Dataset versions (scrolls)");
  });
  it("Workbook conflicts", async () => {
    const { ClinicalImport } = await import("@/components/clinical-import");
    const preview = vi.fn().mockResolvedValue({ ok: true, sha256: "a".repeat(64), preview: {
      patientsUpdated: 1, visitsDated: 0, timesSet: 0, complete: 0, unknownPatients: [], ignoredColumns: [], dateColumns: [], skippedRows: [], rows: [],
      conflicts: [{ patient: "SYN-001", field: "age", values: ["41", "42"], message: "Two different values in the workbook" }],
    } });
    render(<ClinicalImport client="example-cedar" preview={preview} apply={vi.fn()} />);
    fireEvent.submit(screen.getByRole("form", { name: "Clinical workbook" }));
    const table = await screen.findByRole("table", { name: "Conflicts" });
    inScrollFrame(table, "Workbook conflicts (scrolls)");
    expect(within(table).getAllByRole("columnheader").map(cell => cell.textContent)).toEqual(["Patient", "Field", "Values", "Why"]);
  });
});
