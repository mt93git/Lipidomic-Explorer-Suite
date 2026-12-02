// "Receive a tube" (0045, 0047): a client's tube label with the patient ID only goes to the confirm step's day picker (the
// label's day, else empty with "Use suggested: <the patient's next day>", or Day pending), and Confirm creates the
// client's patient and the tube (visit) in this browser's demo store, with no study; the client's patients panel and
// "Last recorded" follow. Synthetic data only.
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { cookies } from "next/headers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readLabelPhotoAction, receiveTubeAction } from "@/app/(workspace)/receive/actions";
import ReceiveTubeRedirect from "@/app/(workspace)/studies/[code]/receive/page";
import StudyPage from "@/app/(workspace)/studies/[code]/page";
import { ReceiveTube } from "@/components/receive-tube";
import { ReceiveTubePanel } from "@/components/receive-tube-panel";
import { getAtlasMovieCounts } from "@/lib/data/atlas-movies";
import { getClientIntake } from "@/lib/data/study-intake";
import { demoSession } from "@/lib/demo";
import { getEnvironment } from "@/lib/environment";
import { getAppSession, requireWorkspace } from "@/lib/session";
import { suggestDay, usualGap } from "@/lib/study-intake";

vi.mock("next/headers", () => ({ cookies: vi.fn(), headers: vi.fn() }));
vi.mock("@/lib/environment", () => ({ getEnvironment: vi.fn() }));
vi.mock("@/lib/data/atlas-movies", () => ({ getAtlasMovieCounts: vi.fn() }));
vi.mock("@/lib/session", () => ({ getAppSession: vi.fn(), requireWorkspace: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: vi.fn() }));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("not-found"); }, redirect: (url: string) => { throw new Error(`redirect:${url}`); } }));
vi.mock("@/lib/action-redirect", () => ({ redirectAfterAction: async (url: string) => { throw new Error(`redirect:${url}`); } }));

const jar = new Map<string, string>();
beforeEach(() => {
  vi.clearAllMocks(); jar.clear();
  vi.mocked(getEnvironment).mockReturnValue({ mock: true, url: "", anonKey: "" });
  vi.mocked(getAppSession).mockResolvedValue(demoSession);
  vi.mocked(requireWorkspace).mockResolvedValue(demoSession);
  vi.mocked(cookies).mockResolvedValue({ get: (name: string) => jar.has(name) ? { value: jar.get(name) } : undefined, set: (name: string, value: string) => jar.set(name, value) } as never);
});

function readLabel(text: string) {
  fireEvent.change(screen.getByLabelText("Label text"), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Use this ID" }));
}
const side = () => screen.getByRole("heading", { name: /patients?$/ }).closest("section")!;
const patientDays = (code: string) => within(side()).getByText(code).closest("div")!.querySelector("dd");
const CEDAR = { id: "example-cedar", name: "Example Cedar" };
const intakeOf = () => getClientIntake(CEDAR);

describe("day suggestion", () => {
  it("is the last visit day plus the client's usual gap, or empty", () => {
    const patients = [{ code: "SYN-001", days: [0, 7, 14], pending: 0 }, { code: "SYN-002", days: [0, 7], pending: 1 }, { code: "SYN-003", days: [], pending: 1 }];
    expect(usualGap(patients)).toBe(7);
    expect(suggestDay("syn-001", patients, 7).day).toBe(21);
    expect(suggestDay("SYN-003", patients, 7).day).toBeNull();
    expect(suggestDay("Yale-012", patients, 7)).toMatchObject({ day: null, note: expect.stringMatching(/new patient/i) });
    expect(usualGap([{ code: "A-1", days: [3], pending: 0 }])).toBeNull();
  });
});

describe("receive a tube (demo store)", () => {
  it("client's tube, no study: ID only → day picker → Confirm creates the patient and its tube; Day pending makes one without a day", async () => {
    const intake = (await intakeOf());
    expect(intake.usualGap).toBe(7);
    render(<ReceiveTube client={CEDAR} orders={intake.orders} patients={intake.patients} receive={receiveTubeAction} />);
    expect(screen.queryByLabelText(/study/i, { selector: "select" })).not.toBeInTheDocument(); // no study step
    expect(screen.getByLabelText("Arrived with order")).toHaveValue(""); // optional: any order of the client
    expect(intake.orders.map(order => order.code)).toEqual(expect.arrayContaining(["ORD044", "ORD047", "ORD057"]));

    // A known patient: the day field starts empty, the suggestion (last day 14 + gap 7) is one click away, and Confirm
    // waits for a day or Day pending.
    readLabel("SYN-001");
    expect(screen.getByText("Patient SYN-001")).toBeVisible();
    expect(screen.getByLabelText("Day of the visit")).toHaveValue(null);
    expect(screen.getByRole("button", { name: "Confirm" })).toBeDisabled();
    expect(screen.getByText("(last visit 14 + usual gap 7)")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Use suggested: 21" }));
    expect(screen.getByLabelText("Day of the visit")).toHaveValue(21);
    expect(screen.getByRole("button", { name: "Confirm" })).toBeEnabled();
    fireEvent.change(screen.getByLabelText("Day of the visit"), { target: { value: "" } });
    expect(screen.getByRole("button", { name: "Confirm" })).toBeDisabled();
    fireEvent.click(screen.getByLabelText(/Day pending/));
    expect(screen.getByRole("button", { name: "Confirm" })).toBeEnabled();
    fireEvent.click(screen.getByLabelText(/Day pending/));
    fireEvent.change(screen.getByLabelText("Day of the visit"), { target: { value: "21" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(await screen.findByText("Last recorded: SYN-001 · day 21")).toBeVisible();

    // A new patient: no suggestion; Day pending.
    readLabel("Yale-012");
    expect(screen.getByLabelText("Day of the visit")).toHaveValue(null);
    expect(screen.queryByRole("button", { name: /Use suggested/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Confirm" })).toBeDisabled();
    fireEvent.click(screen.getByLabelText(/Day pending/));
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(await screen.findByText("Last recorded: Yale-012 · day pending")).toBeVisible();

    const after = (await intakeOf());
    expect(after.patients.find(patient => patient.code === "SYN-001")?.days).toEqual([0, 7, 14, 21]);
    expect(after.patients.find(patient => patient.code === "Yale-012")).toEqual({ code: "Yale-012", days: [], pending: 1 });
  });

  it("shows a known patient with its stored spelling, and keeps a new one as typed (dashes and spaces normalised)", async () => {
    const intake = (await intakeOf());
    render(<ReceiveTube client={CEDAR} orders={intake.orders} patients={intake.patients} receive={receiveTubeAction} />);
    readLabel("syn-002");
    expect(screen.getByText("Patient SYN-002")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Change ID" }));
    readLabel("SYN 099");
    expect(screen.getByText("Patient SYN-099")).toBeVisible();
    fireEvent.click(screen.getByLabelText(/Day pending/));
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(await screen.findByText("Last recorded: SYN-099 · day pending")).toBeVisible();
    expect((await intakeOf()).patients.map(patient => patient.code)).toContain("SYN-099");
  });

  it("clears the last tube's line as soon as the next label is read, and shows it as one line above the label field", async () => {
    const intake = (await intakeOf());
    render(<ReceiveTube client={CEDAR} orders={intake.orders} patients={intake.patients} receive={receiveTubeAction} />);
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

  it("refreshes the client's patients panel after every Confirm, Day pending included", async () => {
    const intake = (await intakeOf());
    render(<ReceiveTube client={CEDAR} orders={intake.orders} patients={intake.patients} receive={receiveTubeAction} />);
    expect(within(side()).getByRole("heading")).toHaveTextContent("4 patients");
    expect(side()).toHaveTextContent("Usual gap between visits: 7 days.");
    readLabel("syn-002");
    fireEvent.click(screen.getByLabelText(/Day pending/));
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    await screen.findByText("Last recorded: SYN-002 · day pending");
    expect(patientDays("SYN-002")).toHaveTextContent(/^Days 0, 7, 14 · 4 tubes · 1 day pending$/);
    expect(side()).toHaveTextContent("Usual gap between visits: 7 days · 1 tube with day pending.");
    readLabel("Yale-012");
    fireEvent.click(screen.getByLabelText(/Day pending/));
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    await screen.findByText("Last recorded: Yale-012 · day pending");
    expect(within(side()).getByRole("heading")).toHaveTextContent("5 patients");
    expect(patientDays("Yale-012")).toHaveTextContent(/^1 tube · 1 day pending$/);
    expect(side()).toHaveTextContent("2 tubes with day pending");
  });

  it("the side panel counts each patient's tubes beside their days", async () => {
    const intake = (await intakeOf());
    render(<ReceiveTube client={CEDAR} orders={intake.orders} patients={intake.patients} receive={receiveTubeAction} />);
    expect(patientDays("SYN-003")).toHaveTextContent(/^Days 0, 7, 14 · 3 tubes$/);
    readLabel("SYN-003");
    fireEvent.click(screen.getByRole("button", { name: "Use suggested: 21" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    await screen.findByText("Last recorded: SYN-003 · day 21");
    expect(patientDays("SYN-003")).toHaveTextContent(/^Days 0, 7, 14, 21 · 4 tubes$/);
  });

  it("refuses what is not a patient ID before reaching the store", async () => {
    expect(await receiveTubeAction({ client: "example-cedar", order: null, patient: "2026-01-05", day: 1 })).toMatchObject({ ok: false });
    expect(await receiveTubeAction({ client: "example-cedar", order: "ORD041", patient: "Yale-012", day: 1 })).toEqual({ ok: false, error: "Order ORD041 is not an order of this client." });
    expect(await receiveTubeAction({ client: "not-a-client", order: null, patient: "Yale-012", day: 1 })).toEqual({ ok: false, error: "Choose the client first." });
    await waitFor(async () => expect((await intakeOf()).patients.some(patient => patient.code === "Yale-012")).toBe(false));
  });
});

describe("study page", () => {
  it("links to Receive a tube and the Clinical workbook of the study's client; the old study address redirects", async () => {
    render(await StudyPage({ params: Promise.resolve({ code: "STD001" }) }));
    expect(screen.getByRole("link", { name: "Receive a tube" })).toHaveAttribute("href", "/receive?client=example-cedar");
    expect(screen.getByRole("link", { name: "Clinical workbook" })).toHaveAttribute("href", "/clients/example-cedar/clinical");
    await expect(ReceiveTubeRedirect({ params: Promise.resolve({ code: "STD002" }) })).rejects.toThrow("redirect:/receive?client=example-cedar");
    await expect(ReceiveTubeRedirect({ params: Promise.resolve({ code: "STD999" }) })).rejects.toThrow("not-found");
  });

  it("filters to marked Atlas codes and reads only their movie counts", async () => {
    vi.mocked(getAtlasMovieCounts).mockReturnValueOnce({ "SYN-001-D0": 2, "SYN-002-D7": 1 });
    render(await StudyPage({ params: Promise.resolve({ code: "STD001" }), searchParams: Promise.resolve({ atlas: "1" }) }));
    expect(screen.getByRole("link", { name: "Atlas" })).toHaveAttribute("aria-current", "page");
    expect(getAtlasMovieCounts).toHaveBeenCalledWith(["SYN-001-D0", "SYN-002-D7"]);
    const codes = screen.getByRole("list", { name: "Atlas codes" });
    expect(within(codes).getAllByRole("listitem").map(item => item.textContent)).toEqual(["SYN-001-D0 · 2 movies", "SYN-002-D7 · 1 movie"]);
    expect(screen.queryByRole("table", { name: "Coverage" })).toBeNull();
  });
});

describe("Photo (optional)", () => {
  it("is shown only when the server has a vision model (a local URL or an OpenAI key, and a model); what it read goes to the same confirm step", async () => {
    const intake = await intakeOf();
    const takePhoto = async (env: Record<string, string>, mock = false) => {
      for (const name of ["LABEL_VISION_URL", "LABEL_VISION_API_KEY", "LABEL_VISION_MODEL"]) vi.stubEnv(name, env[name] ?? "");
      vi.mocked(getEnvironment).mockReturnValue({ mock, url: "", anonKey: "" });
      const view = render(<ReceiveTubePanel intake={intake} />);
      expect(screen.getByRole("heading", { name: "Tube label" })).toBeVisible();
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
    vi.mocked(getEnvironment).mockReturnValue({ mock: true, url: "", anonKey: "" });

    const readPhoto = vi.fn().mockResolvedValue({ text: "Yale-012" });
    render(<ReceiveTube client={CEDAR} orders={[]} patients={[]} receive={vi.fn()} readPhoto={readPhoto} />);
    fireEvent.change(screen.getByLabelText("Label photo"), { target: { files: [new File([new Uint8Array([1, 2, 3])], "label.jpg", { type: "image/jpeg" })] } });
    expect(await screen.findByText("Patient Yale-012")).toBeVisible();
    expect(screen.getByLabelText("Day of the visit")).toBeVisible();
    expect((readPhoto.mock.calls[0][0] as FormData).get("image")).toBeInstanceOf(File);
  });

  it("the demo shows it without a vision model and reads every photo as an example ID, sending it nowhere", async () => {
    for (const name of ["LABEL_VISION_URL", "LABEL_VISION_API_KEY", "LABEL_VISION_MODEL"]) vi.stubEnv(name, "");
    const fetch = vi.spyOn(globalThis, "fetch");
    render(<ReceiveTubePanel intake={await intakeOf()} />);
    expect(screen.getByRole("button", { name: "Use this ID" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Photo (optional)" })).toBeVisible();
    const form = new FormData();
    form.set("image", new File([new Uint8Array([1, 2, 3])], "label.jpg", { type: "image/jpeg" }));
    expect(await readLabelPhotoAction(form)).toEqual({ text: "SYN-001" });
    expect(fetch).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
  });
});
