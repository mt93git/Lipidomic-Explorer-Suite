// "Receive a study tube" (0045): a tube label with the patient ID only goes to the confirm step's day picker (the label's
// day, else empty with "Use suggested: <the patient's next day>", or Day pending), and Confirm creates the patient and the
// visit in this browser's demo store; the "In this study" panel and "Last recorded" follow. Synthetic data only.
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { cookies } from "next/headers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { receiveTubeAction } from "@/app/(workspace)/studies/[code]/receive/actions";
import ReceiveTubePage from "@/app/(workspace)/studies/[code]/receive/page";
import StudyPage from "@/app/(workspace)/studies/[code]/page";
import { ReceiveTube } from "@/components/receive-tube";
import { getStudyIntake } from "@/lib/data/study-intake";
import { demoSession } from "@/lib/demo";
import { getEnvironment } from "@/lib/environment";
import { getAppSession } from "@/lib/session";
import { suggestDay, usualGap } from "@/lib/study-intake";

vi.mock("next/headers", () => ({ cookies: vi.fn(), headers: vi.fn() }));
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

function readLabel(text: string) {
  fireEvent.change(screen.getByLabelText("Label text"), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Use this ID" }));
}
const side = () => screen.getByRole("heading", { name: /patients?$/ }).closest("section")!;
const patientDays = (code: string) => within(side()).getByText(code).nextSibling;

describe("day suggestion", () => {
  it("is the last visit day plus the study's usual gap, or empty", () => {
    const patients = [{ code: "SYN-001", days: [0, 7, 14], pending: 0 }, { code: "SYN-002", days: [0, 7], pending: 1 }, { code: "SYN-003", days: [], pending: 1 }];
    expect(usualGap(patients)).toBe(7);
    expect(suggestDay("syn-001", patients, 7).day).toBe(21);
    expect(suggestDay("SYN-003", patients, 7).day).toBeNull();
    expect(suggestDay("Yale-012", patients, 7)).toMatchObject({ day: null, note: expect.stringMatching(/new patient/i) });
    expect(usualGap([{ code: "A-1", days: [3], pending: 0 }])).toBeNull();
  });
});

describe("receive a tube (demo store)", () => {
  it("ID only → day picker → Confirm creates the patient and its visit; Day pending makes a visit without a day", async () => {
    const intake = (await getStudyIntake("STD001"))!;
    expect(intake.usualGap).toBe(7);
    render(<ReceiveTube study="STD001" title="Synthetic follow-up study" orders={intake.orders} patients={intake.patients} receive={receiveTubeAction} />);
    expect(screen.getByLabelText("Arrived with order")).toHaveValue("ORD057");

    // A known patient: the day field starts empty, the suggestion (last day 14 + gap 7) is one click away, and Confirm
    // waits for a day or Day pending.
    readLabel("SYN-001");
    expect(screen.getByText("Patient SYN-001")).toBeVisible();
    expect(screen.getByLabelText("Study day")).toHaveValue(null);
    expect(screen.getByRole("button", { name: "Confirm" })).toBeDisabled();
    expect(screen.getByText("(last visit 14 + usual gap 7)")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Use suggested: 21" }));
    expect(screen.getByLabelText("Study day")).toHaveValue(21);
    expect(screen.getByRole("button", { name: "Confirm" })).toBeEnabled();
    fireEvent.change(screen.getByLabelText("Study day"), { target: { value: "" } });
    expect(screen.getByRole("button", { name: "Confirm" })).toBeDisabled();
    fireEvent.click(screen.getByLabelText(/Day pending/));
    expect(screen.getByRole("button", { name: "Confirm" })).toBeEnabled();
    fireEvent.click(screen.getByLabelText(/Day pending/));
    fireEvent.change(screen.getByLabelText("Study day"), { target: { value: "21" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(await screen.findByText("Last recorded: SYN-001 · day 21")).toBeVisible();

    // A new patient: no suggestion; Day pending.
    readLabel("Yale-012");
    expect(screen.getByLabelText("Study day")).toHaveValue(null);
    expect(screen.queryByRole("button", { name: /Use suggested/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Confirm" })).toBeDisabled();
    fireEvent.click(screen.getByLabelText(/Day pending/));
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(await screen.findByText("Last recorded: Yale-012 · day pending")).toBeVisible();

    const after = (await getStudyIntake("STD001"))!;
    expect(after.patients.find(patient => patient.code === "SYN-001")?.days).toEqual([0, 7, 14, 21]);
    expect(after.patients.find(patient => patient.code === "Yale-012")).toEqual({ code: "Yale-012", days: [], pending: 1 });
  });

  it("shows a known patient with its stored spelling, and keeps a new one as typed (dashes and spaces normalised)", async () => {
    const intake = (await getStudyIntake("STD001"))!;
    render(<ReceiveTube study="STD001" title="Synthetic follow-up study" orders={intake.orders} patients={intake.patients} receive={receiveTubeAction} />);
    readLabel("syn-002");
    expect(screen.getByText("Patient SYN-002")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Change ID" }));
    readLabel("SYN 099");
    expect(screen.getByText("Patient SYN-099")).toBeVisible();
    fireEvent.click(screen.getByLabelText(/Day pending/));
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(await screen.findByText("Last recorded: SYN-099 · day pending")).toBeVisible();
    expect((await getStudyIntake("STD001"))!.patients.map(patient => patient.code)).toContain("SYN-099");
  });

  it("clears the last tube's line as soon as the next label is read, and shows it as one line above the label field", async () => {
    const intake = (await getStudyIntake("STD001"))!;
    render(<ReceiveTube study="STD001" title="Synthetic follow-up study" orders={intake.orders} patients={intake.patients} receive={receiveTubeAction} />);
    readLabel("Yale-012");
    fireEvent.click(screen.getByLabelText(/Day pending/));
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    const last = await screen.findByText("Last recorded: Yale-012 · day pending");
    expect(last).toHaveAttribute("role", "status");
    expect(last.compareDocumentPosition(screen.getByLabelText("Label text")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    readLabel("SYN-002");
    expect(screen.getByRole("button", { name: "Confirm" })).toBeVisible();
    expect(screen.queryByText(/Last recorded/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Change ID" }));
    expect(screen.queryByText(/Last recorded/)).not.toBeInTheDocument();
  });

  it("refreshes the In this study panel after every Confirm, Day pending included", async () => {
    const intake = (await getStudyIntake("STD001"))!;
    render(<ReceiveTube study="STD001" title="Synthetic follow-up study" orders={intake.orders} patients={intake.patients} receive={receiveTubeAction} />);
    expect(within(side()).getByRole("heading")).toHaveTextContent("4 patients");
    expect(side()).toHaveTextContent("Usual gap between visits: 7 days.");
    readLabel("syn-002");
    fireEvent.click(screen.getByLabelText(/Day pending/));
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    await screen.findByText("Last recorded: SYN-002 · day pending");
    expect(patientDays("SYN-002")).toHaveTextContent(/^Days 0, 7, 14 · 1 pending$/);
    expect(side()).toHaveTextContent("Usual gap between visits: 7 days · 1 visit with day pending.");
    readLabel("Yale-012");
    fireEvent.click(screen.getByLabelText(/Day pending/));
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    await screen.findByText("Last recorded: Yale-012 · day pending");
    expect(within(side()).getByRole("heading")).toHaveTextContent("5 patients");
    expect(patientDays("Yale-012")).toHaveTextContent(/^1 visit, day pending$/);
    expect(side()).toHaveTextContent("2 visits with day pending");
  });

  it("refuses what is not a patient ID before reaching the store", async () => {
    expect(await receiveTubeAction({ study: "STD001", order: null, patient: "2026-01-05", day: 1 })).toMatchObject({ ok: false });
    expect(await receiveTubeAction({ study: "STD001", order: "ORD047", patient: "Yale-012", day: 1 })).toEqual({ ok: false, error: "Order ORD047 is not in study STD001." });
    await waitFor(async () => expect((await getStudyIntake("STD001"))!.patients.some(patient => patient.code === "Yale-012")).toBe(false));
  });
});

describe("study page", () => {
  it("links to Receive a study tube and the Clinical workbook of the study", async () => {
    render(await StudyPage({ params: Promise.resolve({ code: "STD001" }) }));
    expect(screen.getByRole("link", { name: "Receive a study tube" })).toHaveAttribute("href", "/studies/STD001/receive");
    expect(screen.getByRole("link", { name: "Clinical workbook" })).toHaveAttribute("href", "/studies/STD001/clinical");
  });
});

describe("Photo (optional)", () => {
  it("is shown only when the server has a vision model (a local URL or an OpenAI key, and a model); what it read goes to the same confirm step", async () => {
    const takePhoto = async (env: Record<string, string>) => {
      for (const name of ["LABEL_VISION_URL", "LABEL_VISION_API_KEY", "LABEL_VISION_MODEL"]) vi.stubEnv(name, env[name] ?? "");
      const view = render(await ReceiveTubePage({ params: Promise.resolve({ code: "STD001" }) }));
      expect(screen.getByRole("heading", { name: "Receive a study tube" })).toBeVisible();
      const shown = screen.queryByRole("button", { name: "Photo (optional)" }) !== null;
      view.unmount();
      return shown;
    };
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await takePhoto({})).toBe(false);
    expect(await takePhoto({ LABEL_VISION_API_KEY: "fake" })).toBe(false); // no model
    expect(await takePhoto({ LABEL_VISION_URL: "http://127.0.0.1:9/v1/chat/completions" })).toBe(false); // no model
    expect(await takePhoto({ LABEL_VISION_URL: "http://127.0.0.1:9/v1/chat/completions", LABEL_VISION_MODEL: "synthetic-vision" })).toBe(true);
    expect(await takePhoto({ LABEL_VISION_API_KEY: "fake", LABEL_VISION_MODEL: "synthetic-vision" })).toBe(true);
    vi.unstubAllEnvs();

    const readPhoto = vi.fn().mockResolvedValue({ text: "Yale-012" });
    render(<ReceiveTube study="STD001" title="Synthetic follow-up study" orders={[]} patients={[]} receive={vi.fn()} readPhoto={readPhoto} />);
    fireEvent.change(screen.getByLabelText("Label photo"), { target: { files: [new File([new Uint8Array([1, 2, 3])], "label.jpg", { type: "image/jpeg" })] } });
    expect(await screen.findByText("Patient Yale-012")).toBeVisible();
    expect(screen.getByLabelText("Study day")).toBeVisible();
    expect((readPhoto.mock.calls[0][0] as FormData).get("image")).toBeInstanceOf(File);
  });
});
