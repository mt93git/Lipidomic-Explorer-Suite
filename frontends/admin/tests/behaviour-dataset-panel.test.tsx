// The study page's behaviour block (phase P3, docs/integration/behaviour-admin.md sections 4 and 6) in the demo workspace
// (getEnvironment().mock, as ADMIN_MOCK=1): STD001 shows a signed v1 and a "not signed" v2; lab staff open both in Nexo;
// a lab Operator builds the next version and cannot sign; a lab Admin signs a built version, which then reads as signed.
// Synthetic data only.
import { render, screen, within } from "@testing-library/react";
import { cookies } from "next/headers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildBehaviourDatasetAction, signBehaviourDatasetAction } from "@/app/(workspace)/studies/[code]/actions";
import { BehaviourDatasetPanel, StudyDatasetPanel } from "@/components/study-dataset-panel";
import { getBehaviourDatasets } from "@/lib/data/behaviour-datasets";
import { demoClientSession, demoSession } from "@/lib/demo";
import { getEnvironment } from "@/lib/environment";
import { getAppSession, requireWorkspace } from "@/lib/session";

vi.mock("next/headers", () => ({ cookies: vi.fn(), headers: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/environment", () => ({ getEnvironment: vi.fn() }));
vi.mock("@/lib/session", () => ({ getAppSession: vi.fn(), requireWorkspace: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/action-redirect", () => ({ redirectAfterAction: async (url: string) => { throw new Error(`redirect:${url}`); } }));

const jar = new Map<string, string>();
const admin = { ...demoSession, role: "Admin", displayName: "Demo Reviewer B" };
const as = (session: typeof demoSession) => {
  vi.mocked(getAppSession).mockResolvedValue(session);
  vi.mocked(requireWorkspace).mockResolvedValue(session);
};
beforeEach(() => {
  vi.clearAllMocks(); jar.clear();
  vi.mocked(getEnvironment).mockReturnValue({ mock: true, url: "", anonKey: "" });
  as(demoSession);
  vi.mocked(cookies).mockResolvedValue({ get: (name: string) => jar.has(name) ? { value: jar.get(name) } : undefined, set: (name: string, value: string) => jar.set(name, value) } as never);
});
const form = (fields: Record<string, string>) => { const data = new FormData(); for (const [k, v] of Object.entries(fields)) data.set(k, v); return data; };
const NEXO = "https://nexo.example.test";

describe("the behaviour block", () => {
  it("lists the versions with their status for staff, Open in Nexo for built and released, and no Sign for an Operator", async () => {
    const view = (await getBehaviourDatasets("STD001"))!;
    expect(view.versions.map(item => [item.version, item.status])).toEqual([[1, "released"], [2, "built"]]);
    expect(view).toMatchObject({ nextVersion: 3, canBuild: true, canSign: false });
    render(<BehaviourDatasetPanel view={view} nexoUrl={NEXO} />);
    expect(screen.getByRole("heading", { name: "Behaviour dataset" })).toBeInTheDocument();
    expect(screen.getByTestId("behaviour-status-v2")).toHaveTextContent("Not signed");
    expect(screen.getByTestId("behaviour-status-v1")).toHaveTextContent(/^Signed by Demo Reviewer A/);
    for (const version of [1, 2]) {
      expect(within(screen.getByTestId(`behaviour-dataset-v${version}`)).getByRole("link", { name: "Open in Nexo" }))
        .toHaveAttribute("href", `${NEXO}/?dataset=example-behaviour-std001-v${version}`);
    }
    expect(within(screen.getByTestId("behaviour-dataset-v2")).getByText("DR004 group changed; DR013 added; DR014 added")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Sign v/ })).toBeNull();
    expect(screen.getByText(/Only an eligible release signer under the release policy can sign/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Build behaviour version 3" })).toBeInTheDocument();
  });

  it("lab notes: the Atlas group change on a released version, and the visits the latest version does not carry, for writers only", async () => {
    const view = (await getBehaviourDatasets("STD001"))!;
    expect(view.versions.map(item => item.atlasGroupChanged)).toEqual([1, null]);
    expect(view.leftOut).toEqual({ version: 2, visits: ["SYN-002 D7: eligible since this version was built; it will be in the next version"] });
    render(<BehaviourDatasetPanel view={view} nexoUrl={NEXO} />);
    expect(screen.getByTestId("behaviour-group-changed-v1")).toHaveTextContent("The Atlas group changed for 1 draw since this version; build a new version to carry it.");
    expect(screen.queryByTestId("behaviour-group-changed-v2")).toBeNull();
    expect(within(screen.getByTestId("behaviour-left-out")).getByText(/does not carry/)).toHaveTextContent("Visits of STD001 with an Atlas tube that v2 does not carry (lab only):");
    as({ ...demoSession, role: "Viewer" });
    expect((await getBehaviourDatasets("STD001"))!.leftOut).toBeNull();
  });

  it("an Operator builds v3 (not signed); an Admin signs it and it reads as signed; an Operator cannot sign", async () => {
    await expect(buildBehaviourDatasetAction({}, form({ code: "STD001" }))).rejects.toThrow("redirect:/studies/STD001?behaviour=3#behaviour-dataset-title");
    let view = (await getBehaviourDatasets("STD001"))!;
    expect(view.versions.find(item => item.version === 3)).toMatchObject({ status: "built", builtBy: "Demo Operator", releasedAt: null });
    expect(await signBehaviourDatasetAction({}, form({ code: "STD001", version: "3" }))).toEqual({ error: "Only an eligible release signer under the current release policy signs a behaviour dataset." });
    as(admin);
    await expect(signBehaviourDatasetAction({}, form({ code: "STD001", version: "3" }))).rejects.toThrow("redirect:/studies/STD001?signed=3#behaviour-dataset-title");
    view = (await getBehaviourDatasets("STD001"))!;
    expect(view.versions.find(item => item.version === 3)).toMatchObject({ status: "released", releasedBy: "Demo Reviewer B" });
    expect(await signBehaviourDatasetAction({}, form({ code: "STD001", version: "3" }))).toEqual({ error: "This version can no longer be signed." });
    render(<BehaviourDatasetPanel view={view} nexoUrl={NEXO} />);
    expect(screen.getByTestId("behaviour-status-v3")).toHaveTextContent(/^Signed by Demo Reviewer B/);
    expect(screen.getByRole("button", { name: "Sign v2" })).toBeInTheDocument();
  });

  it("a withdrawn version has no Open in Nexo; client people never reach the actions", async () => {
    const view = (await getBehaviourDatasets("STD001"))!;
    render(<BehaviourDatasetPanel view={{ ...view, versions: view.versions.map(item => item.version === 1 ? { ...item, status: "withdrawn" as const } : item) }} nexoUrl={NEXO} />);
    expect(within(screen.getByTestId("behaviour-dataset-v1")).queryByRole("link", { name: "Open in Nexo" })).toBeNull();
    expect(screen.getByTestId("behaviour-status-v1")).toHaveTextContent("Withdrawn");
    as(demoClientSession);
    await expect(buildBehaviourDatasetAction({}, form({ code: "STD001" }))).rejects.toThrow("redirect:/client/home");
    await expect(signBehaviourDatasetAction({}, form({ code: "STD001", version: "2" }))).rejects.toThrow("redirect:/client/home");
  });

  it("leaves the lipid study dataset panel as it was (its heading and text, no behaviour wording)", async () => {
    const { getStudyDatasets } = await import("@/lib/data/study-datasets");
    const view = (await getStudyDatasets("STD001"))!;
    const { container } = render(<StudyDatasetPanel view={view} nexoUrl={NEXO} />);
    expect(screen.getByRole("heading", { name: "Study dataset" })).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/behaviour|not signed/i);
  });
});
