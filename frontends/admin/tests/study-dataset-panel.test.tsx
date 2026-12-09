// The study page's "Study dataset" panel (0048): the versions list, and "Publish version N+1" enabled only when an
// order dataset was released since the latest version, saying which orders it adds. Demo mode: STD001 shows v1
// (ORD044) and publishes v2 (adds ORD057). Synthetic data only.
import { render, screen, within } from "@testing-library/react";
import ExcelJS from "exceljs";
import { cookies } from "next/headers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { publishStudyDatasetAction } from "@/app/(workspace)/studies/[code]/actions";
import { StudyDatasetPanel } from "@/components/study-dataset-panel";
import { getStudyDatasets, readStudyDatasetWorkbook } from "@/lib/data/study-datasets";
import { demoSession } from "@/lib/demo";
import { getEnvironment } from "@/lib/environment";
import { getAppSession, requireWorkspace } from "@/lib/session";
import { planNextVersion, type OrderDatasetRef, type StudyDatasetVersion } from "@/lib/study-dataset";

vi.mock("next/headers", () => ({ cookies: vi.fn(), headers: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/environment", () => ({ getEnvironment: vi.fn() }));
vi.mock("@/lib/session", () => ({ getAppSession: vi.fn(), requireWorkspace: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/action-redirect", () => ({ redirectAfterAction: async (url: string) => { throw new Error(`redirect:${url}`); } }));

const jar = new Map<string, string>();
beforeEach(() => {
  vi.clearAllMocks(); jar.clear();
  vi.mocked(getEnvironment).mockReturnValue({ mock: true, url: "", anonKey: "" });
  vi.mocked(getAppSession).mockResolvedValue(demoSession);
  vi.mocked(requireWorkspace).mockResolvedValue(demoSession);
  vi.mocked(cookies).mockResolvedValue({ get: (name: string) => jar.has(name) ? { value: jar.get(name) } : undefined, set: (name: string, value: string) => jar.set(name, value) } as never);
});

const ref = (orderCode: string, version = 1): OrderDatasetRef => ({ id: `ds-${orderCode}-v${version}`, orderCode, version, releasedAt: "2026-11-20T15:00:00Z" });
const published = (version: number, sources: OrderDatasetRef[], status: StudyDatasetVersion["status"] = "released"): StudyDatasetVersion =>
  ({ id: `sd-v${version}`, version, status, releasedAt: "2026-11-21T15:00:00Z", releasedBy: "Demo Operator", sha256: "a".repeat(64), sources, samples: 4, lipids: 10 });

describe("publish rule", () => {
  it("enables Publish only when a released order dataset is not in the latest version, and says what it adds", () => {
    expect(planNextVersion([], [])).toMatchObject({ version: 1, enabled: false, reason: "No order of this study has a released dataset yet." });
    expect(planNextVersion([ref("ORD044")], [])).toMatchObject({ version: 1, enabled: true, reason: "v1 adds ORD044 v1." });
    const v1 = published(1, [ref("ORD044")]);
    expect(planNextVersion([ref("ORD044")], [v1])).toMatchObject({ version: 2, enabled: false, reason: "Nothing new since v1: every released order dataset of this study is in it." });
    const v2 = planNextVersion([ref("ORD057"), ref("ORD044")], [v1]);
    expect(v2).toMatchObject({ version: 2, enabled: true, reason: "v2 adds ORD057 v1; it keeps every sample of v1." });
    expect(v2.adds.map(item => item.orderCode)).toEqual(["ORD057"]);
    expect(v2.sources.map(item => item.orderCode)).toEqual(["ORD044", "ORD057"]);
    // A newer dataset of an order already in: it replaces that order's source, and the plan says so.
    const newer = planNextVersion([ref("ORD044", 2)], [v1]);
    expect(newer).toMatchObject({ enabled: true, reason: "v2 replaces ORD044 v1 with ORD044 v2; it keeps every sample of v1." });
    expect(newer.updates).toEqual([{ from: ref("ORD044"), to: ref("ORD044", 2) }]);
    // An order of the latest version without a released dataset now: a version only adds, so nothing may be published.
    expect(planNextVersion([ref("ORD057")], [v1])).toMatchObject({ enabled: false, reason: expect.stringMatching(/^v1 holds ORD044, which has no released dataset now/) });
    // A withdrawn version is not the base: the next one is compared with the latest released one.
    expect(planNextVersion([ref("ORD044")], [v1, published(2, [ref("ORD044"), ref("ORD057")], "withdrawn")])).toMatchObject({ version: 3, enabled: false });
  });
  // 0058: a version published before pseudonyms is not opened for the client; the lab republishes its same sources.
  it("a latest version built without pseudonyms may be published again from the same sources, and says why", () => {
    const old = { ...published(1, [ref("ORD044")]), pseudonymised: false };
    expect(planNextVersion([ref("ORD044")], [old])).toMatchObject({
      version: 2, enabled: true, reason: "v2 publishes the order datasets of v1 again with client pseudonyms (PX-01, PX-02 ...): v1 was built before them, so the client does not open it.",
    });
    const fresh = { ...published(2, [ref("ORD044")]), pseudonymised: true };
    expect(planNextVersion([ref("ORD044")], [old, fresh])).toMatchObject({ version: 3, enabled: false, reason: "Nothing new since v2: every released order dataset of this study is in it." });
  });
});

async function workbookRows(bytes: Buffer) {
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(bytes as unknown as Parameters<typeof book.xlsx.load>[0]);
  const rows = (name: string) => {
    const sheet = book.getWorksheet(name)!;
    const width = sheet.getRow(1).cellCount;
    const out: unknown[][] = [];
    sheet.eachRow(row => { out.push(Array.from({ length: width }, (_, i) => row.getCell(i + 1).value ?? null)); });
    return out;
  };
  return { names: book.worksheets.map(sheet => sheet.name), rows };
}

// Every cell of every sheet carrying a patient code of the demo client (SYN-001..004), any case, as Sheet!A1.
async function cellsWithCodes(bytes: Buffer) {
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(bytes as unknown as Parameters<typeof book.xlsx.load>[0]);
  const found: string[] = [];
  book.eachSheet(sheet => sheet.eachRow(row => row.eachCell(cell => {
    if (/syn-00\d/i.test(JSON.stringify(cell.value ?? ""))) found.push(`${sheet.name}!${cell.address}`);
  })));
  return found;
}

describe("Study dataset panel (demo STD001)", () => {
  it("shows v1 (ORD044) with Open in Nexo and Download, and Publish version 2 that adds ORD057", async () => {
    const view = (await getStudyDatasets("STD001"))!;
    render(<StudyDatasetPanel view={view} nexoUrl="https://nexo.example.test" />);
    expect(screen.getByRole("heading", { name: "Study dataset" })).toBeVisible();
    const v1 = screen.getByTestId("study-dataset-v1");
    expect(v1).toHaveTextContent(/^v1.*by Demo Reviewer A.*ORD044 v116/);
    expect(within(v1).getByRole("link", { name: "Open in Nexo" })).toHaveAttribute("href", "https://nexo.example.test/?dataset=example-study-dataset-std001-v1");
    expect(within(v1).getByRole("link", { name: "Download" })).toHaveAttribute("href", expect.stringMatching(/\/studies\/STD001\/dataset\/1$/));
    expect(screen.getByRole("button", { name: "Publish version 2" })).toBeEnabled();
    expect(screen.getByTestId("study-dataset-plan")).toHaveTextContent("v2 adds ORD057 v1; it keeps every sample of v1.");
  });

  it("on a phone the versions table scrolls inside its own focusable region, with a hint and the version pinned", async () => {
    // At 390 px the region is the positioned scroll box (.grid-scroll) that also holds the visually hidden Actions
    // header, so nothing in the table widens the page.
    render(<StudyDatasetPanel view={(await getStudyDatasets("STD001"))!} nexoUrl="https://nexo.example.test" />);
    const region = screen.getByRole("region", { name: "STD001 study dataset versions (scrolls)" });
    expect(region).toHaveClass("grid-scroll");
    expect(region).toHaveAttribute("tabindex", "0");
    expect(region.parentElement).toHaveClass("grid-frame");
    const table = within(region).getByRole("table", { name: "STD001 study dataset versions" });
    expect(within(table).getByRole("columnheader", { name: "Actions" })).toBeInTheDocument();
    expect(within(table).getByRole("columnheader", { name: "Version" })).toHaveClass("pinned");
    expect(within(screen.getByTestId("study-dataset-v1")).getAllByRole("cell")[0]).toHaveClass("pinned");
    expect(region.parentElement!.querySelector(".grid-hint")).toHaveTextContent("↔ 4 more columns · Version stays pinned");
  });

  it("publishing v2 records it with who published it; the workbook holds both orders with PatientTerm (pseudonym)/TimePointTerm; then nothing is new", async () => {
    const form = new FormData();
    form.set("code", "STD001");
    await expect(publishStudyDatasetAction({}, form)).rejects.toThrow("redirect:/studies/STD001?published=2#study-dataset-title");
    const view = (await getStudyDatasets("STD001"))!;
    expect(view.versions.map(item => [item.version, item.sources.map(source => source.orderCode), item.samples, item.releasedBy]))
      .toEqual([[1, ["ORD044"], 16, "Demo Reviewer A"], [2, ["ORD044", "ORD057"], 24, "Demo Operator"]]);
    expect(view.plan).toMatchObject({ version: 3, enabled: false });
    const panel = render(<StudyDatasetPanel view={view} nexoUrl="https://nexo.example.test" />);
    expect(screen.getByTestId("study-dataset-v2")).toHaveTextContent(/ORD044 v1, ORD057 v124/);
    expect(screen.getByRole("button", { name: "Publish version 3" })).toBeDisabled();
    panel.unmount();
    // A second publish is refused with the reason.
    expect(await publishStudyDatasetAction({}, form)).toEqual({ error: "Nothing new since v2: every released order dataset of this study is in it." });

    const file = (await readStudyDatasetWorkbook("STD001", 2))!;
    expect(file.fileName).toBe("STD001_study_dataset_v2.xlsx");
    const { names, rows } = await workbookRows(file.bytes);
    expect(names).toEqual(["Abundance", "Metadata", "Internal_Standards", "QC_Injections", "Provenance"]);
    const metadata = rows("Metadata");
    // W4c round 2: the study carries its sources' QC decisions (none excluded in the demo's examples).
    expect(metadata[0]).toEqual(["FullName", "Group1Term", "Group2Term", "ReplicateTerm", "PatientTerm", "TimePointTerm", "qc_excluded", "qc_exclusion_reason"]);
    expect(metadata).toHaveLength(25);
    expect(metadata.slice(1).every(row => row[6] === false)).toBe(true);
    // 0058: PatientTerm is the patient's pseudonym in STD001 (SYN-001 → PX-01 ... SYN-004 → PX-04), the day as it is.
    const byName = Object.fromEntries(metadata.slice(1).map(row => [row[0], [row[4], row[5]]]));
    expect(byName["ORD044-S001_plasma"]).toEqual(["PX-01", "D0"]);
    expect(byName["ORD044-S016_neutrophils"]).toEqual(["PX-04", "D7"]);
    expect(byName["ORD057-S003_plasma"]).toEqual(["PX-02", "D14"]);
    // No cell of any sheet carries a patient code of the client.
    expect(await cellsWithCodes(file.bytes)).toEqual([]);
    // v1 (rebuilt from its sources) names the same people the same way: SYN-001 is PX-01 in both versions.
    const v1 = await workbookRows((await readStudyDatasetWorkbook("STD001", 1))!.bytes);
    expect(v1.rows("Metadata").slice(1).find(row => row[0] === "ORD044-S001_plasma")?.slice(4, 6)).toEqual(["PX-01", "D0"]);
    const provenance = Object.fromEntries(rows("Provenance").slice(1).map(([key, value]) => [key, value]));
    expect(JSON.parse(String(provenance.study_sources)).map((item: { orderCode: string }) => item.orderCode)).toEqual(["ORD044", "ORD057"]);
    // Batch: Admin's batch when the order has one (ORD057 ran in B2026-032), else the order code.
    const samples = JSON.parse(String(provenance.study_samples)) as { SourceOrder: string; Batch: string }[];
    expect([...new Set(samples.map(item => `${item.SourceOrder}:${item.Batch}`))]).toEqual(["ORD044:ORD044", "ORD057:B2026-032"]);
  });

  it("a lab member who is not a writer sees the versions and the reason, but no Publish button", async () => {
    vi.mocked(requireWorkspace).mockResolvedValue({ ...demoSession, role: "Member" } as never);
    const view = (await getStudyDatasets("STD001"))!;
    expect(view.canPublish).toBe(false);
    render(<StudyDatasetPanel view={view} nexoUrl="https://nexo.example.test" />);
    expect(screen.queryByRole("button", { name: /Publish version/ })).not.toBeInTheDocument();
    expect(screen.getByText(/Only a lab Owner, Admin or Operator can publish/)).toHaveTextContent("v2 adds ORD057 v1");
    // A study without released order datasets: nothing to publish yet.
    vi.mocked(requireWorkspace).mockResolvedValue(demoSession);
    expect((await getStudyDatasets("STD002"))!.plan).toMatchObject({ version: 1, enabled: false });
  });
});
