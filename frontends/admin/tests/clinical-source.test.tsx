// The client's clinical metadata source (0047) on the client page: the hospital workbook read through the lab browser
// (SharePoint site and file GUID), on or off, and the last sync line. Lab Owners and Admins edit it; the site and file ID
// are checked before they reach the database (which checks them again). Demo mode: Example Cedar has one. Synthetic data only.
import { render, screen } from "@testing-library/react";
import { cookies } from "next/headers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setClinicalSourceAction } from "@/app/(workspace)/clients/actions";
import { ClinicalSourceCard } from "@/components/clinical-source-card";
import { clinicalSourceInput } from "@/lib/clinical-source";
import { getClinicalSyncState, setClinicalSource } from "@/lib/data/clinical-source";
import { demoSession } from "@/lib/demo";
import { getEnvironment } from "@/lib/environment";
import { formatLabInstant } from "@/lib/lab-time";
import { getAppSession } from "@/lib/session";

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
  vi.mocked(cookies).mockResolvedValue({ get: (name: string) => jar.has(name) ? { value: jar.get(name) } : undefined, set: (name: string, value: string) => jar.set(name, value) } as never);
});
const SITE = "https://synthetic-my.sharepoint.com/personal/synthetic_person";
const FILE = "0A1B2C3D-0000-4000-8000-0000000000AB";

describe("clinical metadata source", () => {
  it("checks the site (https, *.sharepoint.com, /personal|sites|teams/<name>) and the file GUID", () => {
    expect(clinicalSourceInput(`${SITE}/`, FILE)).toEqual({ site: SITE, fileId: FILE.toLowerCase() });
    for (const site of ["http://synthetic-my.sharepoint.com/personal/x", "https://evil.example.com/personal/x", "https://synthetic.sharepoint.com.evil.example/personal/x", `${SITE}?web=1`, ""]) {
      expect(clinicalSourceInput(site, FILE), site).toMatchObject({ error: expect.stringMatching(/SharePoint address/) });
    }
    expect(clinicalSourceInput(SITE, "x'); alert(1); ('")).toMatchObject({ error: expect.stringMatching(/GUID/) });
  });

  it("Example Cedar has one in the demo; setting another client's turns its sync on, a bad site is refused", async () => {
    expect(await getClinicalSyncState("example-cedar")).toMatchObject({ source: { enabled: true, kind: "hospital_workbook" }, checkedAt: expect.any(String) });
    expect(await getClinicalSyncState("example-atlas")).toMatchObject({ source: null, checkedAt: null });
    const form = new FormData();
    form.set("clientId", "example-atlas"); form.set("site", "https://evil.example.com/personal/x"); form.set("fileId", FILE); form.set("enabled", "on");
    expect(await setClinicalSourceAction({}, form)).toEqual({ error: expect.stringMatching(/SharePoint address/) });
    form.set("site", SITE);
    await expect(setClinicalSourceAction({}, form)).rejects.toThrow("redirect:/clients/example-atlas?source=on#clinical-source");
    const saved = await getClinicalSyncState("example-atlas");
    expect(saved.source).toMatchObject({ site: SITE, fileId: FILE.toLowerCase(), enabled: true, setBy: "Demo Operator", setAt: expect.any(String) });
    const card = render(<ClinicalSourceCard clientId="example-atlas" clientName="Example Atlas" state={saved} canEdit />);
    expect(screen.getByText("Saved").nextElementSibling).toHaveTextContent(`on ${formatLabInstant(saved.source!.setAt!)} by Demo Operator`);
    card.unmount();
    await setClinicalSource("example-atlas", { site: SITE, fileId: FILE, enabled: false });
    expect((await getClinicalSyncState("example-atlas")).source?.enabled).toBe(false);
  });

  it("the client page section: admins get the form, others the status only", async () => {
    const state = await getClinicalSyncState("example-cedar");
    const view = render(<ClinicalSourceCard clientId="example-cedar" clientName="Example Cedar" state={state} canEdit />);
    expect(screen.getByRole("heading", { name: "Clinical metadata source" })).toBeVisible();
    expect(screen.getByText(/Hospital workbook read through the lab browser/)).toBeVisible();
    expect(screen.getByTestId("clinical-source-status")).toHaveTextContent(/^Synced automatically every hour · last sync .* · no change$/);
    expect(screen.getByLabelText("Workbook site (SharePoint)")).toHaveValue(state.source!.site);
    expect(screen.getByLabelText("Workbook file ID (GUID)")).toHaveValue(state.source!.fileId);
    expect(screen.getByLabelText("Sync automatically every hour")).toBeChecked();
    expect(screen.queryByText(/^Saved$|^Set$/)).not.toBeInTheDocument(); // never saved in the app yet: no row
    expect(screen.getByRole("link", { name: /Clinical workbook: status and manual upload/ })).toHaveAttribute("href", "/clients/example-cedar/clinical");
    view.unmount();
    render(<ClinicalSourceCard clientId="example-atlas" clientName="Example Atlas" state={{ source: null, checkedAt: null, refusedSince: null, syncAppliedAt: null }} canEdit={false} />);
    expect(screen.getByTestId("clinical-source-status")).toHaveTextContent("Automatic sync: not set up yet");
    expect(screen.queryByLabelText("Workbook site (SharePoint)")).not.toBeInTheDocument();
    expect(screen.getByText("Only a lab Owner or Admin can set the clinical metadata source.")).toBeVisible();
  });
});
