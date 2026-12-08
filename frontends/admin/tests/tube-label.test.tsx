// Print a tube's label (asked for by the people receiving tubes; project owner, 2026-12-04): "Print label" in the
// finished state of Receive a tube and on each tube of the patient page open /receive/label?visit=<id> in a new tab,
// one label per page with the code as a person types it back into Receive a tube, the reception date and the client's
// short code, and nothing else of the patient. The browser's print dialog only: no printer software, no barcode
// generator (the app has none). Demo mode through the real session (cookies), plus the live read over a fake
// PostgREST. Synthetic data only.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { typeConditions } from "./helpers/conditions";

const { jar, live } = vi.hoisted(() => ({ jar: new Map<string, string>(), live: { on: false } }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => jar.has(name) ? { name, value: jar.get(name) } : undefined, set: (name: string, value: string) => { jar.set(name, value); }, getAll: () => [] }),
  headers: async () => new Headers(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => { throw new Error(`redirect:${url}`); },
  notFound: () => { throw new Error("not-found"); },
  usePathname: () => "/receive/label", useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }), useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/environment", () => ({ getEnvironment: () => live.on ? { mock: false, url: "https://example.test", anonKey: "anon-example" } : { mock: true, url: "", anonKey: "" } }));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/app/(workspace)/patients/[pseudonym]/actions", () => ({ setAtlasAction: vi.fn(), setVisitRequestAction: vi.fn(), setVisitReceivedOnAction: vi.fn(),
  requestLipidomicsAction: vi.fn(), saveAtlasExclusionAction: vi.fn(), saveTubeCommentAction: vi.fn() }));
vi.mock("@/app/(workspace)/receive/actions", () => ({ receiveTubeAction: vi.fn(), readLabelPhotoAction: vi.fn() }));
vi.mock("@/lib/action-redirect", () => ({ redirectAfterAction: async (url: string) => { throw new Error(`redirect:${url}`); } }));

const { createAdminClient } = await import("@/lib/supabase/server");
const { default: LabelPage } = await import("@/app/(workspace)/receive/label/page");
const { default: PatientPage } = await import("@/app/(workspace)/patients/[pseudonym]/page");
const { LabelSheet } = await import("@/app/(workspace)/receive/label/label-sheet");
const { LABEL_SIZES, LABEL_SIZE_KEY, MIN_CODE_PT, MIN_READABLE_PT, fitCode, innerMm, lineEm, tubeLabelText, PT_PER_MM } = await import("@/app/(workspace)/receive/label/label-layout");
const { getTubeLabel } = await import("@/lib/data/studies");
const { readDemoStudies, writeDemoStudies } = await import("@/lib/data/demo-store");
const { viewCookie } = await import("@/lib/auth-cookies");
const { seedDemoStudies } = await import("@/lib/study");
const { readSampleLabel } = await import("@/lib/sample-label");
const { ReceiveTube } = await import("@/components/receive-tube");
const { PatientTimeline } = await import("@/components/patient-timeline");
const { demoPatientOverview, demoStudyPool } = await import("@/lib/study-view");
const { fakePostgrest } = await import("./helpers/fake-postgrest");

beforeEach(() => {
  vi.clearAllMocks();
  jar.clear();
  live.on = false;
  localStorage.clear();
});

const read = (path: string) => readFileSync(resolve(__dirname, "../src", path), "utf8");
// A synthetic patient of Example Cedar (CL-002 in Clients) with every field the label must never show.
const SECRET = { comment: "Synthetic comment never on a label", token: "ZZTOKEN-SYNTH-0001", diagnosis: "Synthetic diagnosis Q", category: "Synthetic category Q", careLevel: "Synthetic care level Q" };
async function addPatient() {
  const state = (await readDemoStudies()) ?? seedDemoStudies();
  const patient = { id: "label-p1", clientId: "example-cedar", code: "SYN-701", status: "complete" as const, diseaseCategory: SECRET.category, diagnosis: SECRET.diagnosis,
    age: 47, sex: "female" as const, hospitalized: true, careLevel: SECRET.careLevel, diedInHospital: false, daysToDischarge: 12 };
  const visits = [
    { id: "label-v5", patientId: patient.id, day: 5, label: "BL", receivedOn: "2099-02-03", requestedFor: ["behaviour_atlas"], tubeToken: SECRET.token, tubeIssue: "2099-02-03",
      comment: SECRET.comment, commentBy: "example-staff", commentAt: "2099-02-03T15:00:00.000Z", collectionTime: "08:15" },
    { id: "label-vp", patientId: patient.id, day: null, label: null, receivedOn: "2099-02-10", requestedFor: [] },
  ];
  await writeDemoStudies({ ...state, patients: [...state.patients, patient], visits: [...state.visits, ...visits] });
}
const labelPage = async (search: Record<string, string | string[]>) => render(await LabelPage({ searchParams: Promise.resolve(search) }));

describe("/receive/label: the label of the tube asked for, and nothing else of the patient", () => {
  it("prints the code with its day, then the reception date and the client's short code", async () => {
    await addPatient();
    const { container } = await labelPage({ visit: "label-v5" });
    const label = screen.getByRole("figure", { name: "Tube label SYN-701-D5" });
    expect(within(label).getByTestId("label-code")).toHaveTextContent(/^SYN-701-D5$/);
    expect(within(label).getByTestId("label-meta")).toHaveTextContent(/^2099-02-03 · CL-002$/);
    expect(label.textContent).toBe("SYN-701-D5" + "2099-02-03 · CL-002");
    // Nothing else of the patient anywhere on the page: no comment, no Atlas token, no clinical field, no client name.
    const page = container.textContent ?? "";
    for (const text of [...Object.values(SECRET), "female", "47", "08:15", "BL", "Example Cedar", "Diagnosis", "Comment", "Atlas"]) expect(page).not.toContain(text);
    expect(screen.getByRole("button", { name: "Print" })).toBeVisible();
    expect(screen.getByText("Choose the label printer and 'Actual size' in the print dialog.")).toBeVisible();
  });

  it("a tube with a pending day prints the code alone", async () => {
    await addPatient();
    await labelPage({ visit: "label-vp" });
    const label = screen.getByRole("figure", { name: "Tube label SYN-701" });
    expect(within(label).getByTestId("label-code")).toHaveTextContent(/^SYN-701$/);
    expect(within(label).getByTestId("label-meta")).toHaveTextContent(/^2099-02-10 · CL-002$/);
  });

  it("the printed code is what Receive a tube reads back: the same patient and day", () => {
    for (const [code, day] of [["SYN-001", 5], ["P-31", 0], ["Donor-24", 365], ["Yale-003", null], ["SYN-001", 14]] as const) {
      const reading = readSampleLabel(tubeLabelText(code, day)).label;
      expect(reading, `${code} ${day}`).toMatchObject({ patient: code, ...(day === null ? {} : { day }) });
      if (day === null) expect(reading?.day).toBeUndefined();
    }
    expect(tubeLabelText("SYN-001", 5)).toBe("SYN-001-D5");
    expect(tubeLabelText("SYN-001", null)).toBe("SYN-001");
  });

  // Review of the label (2026-12-04): the database (visit.day BETWEEN -99999 AND 99999, admin.receive_tube), Receive
  // a tube's day field (-?\d{1,5}) and its action (|day| <= 99999) all accept a day before baseline, and the label
  // prints it "D-5". The reader takes the minus right after a final D as the day's sign, and only there.
  it("a negative day survives the round trip: D-5 at the end of a label is day -5", () => {
    for (const [code, day] of [["P-31", -5], ["P-31", 0], ["P-31", 5], ["SYN-001", -5], ["SYN-001", 0], ["SYN-001", 5], ["Donor-24", -365]] as const) {
      expect(readSampleLabel(tubeLabelText(code, day)).label, `${code} ${day}`).toMatchObject({ patient: code, day });
    }
    expect(tubeLabelText("P-31", -5)).toBe("P-31-D-5");
    expect(readSampleLabel("P-31-D5").label).toMatchObject({ patient: "P-31", day: 5 });
    expect(readSampleLabel("p31 d-5").label).toMatchObject({ patient: "P-31", day: -5 });
    // A code that merely contains a hyphen does not change.
    for (const [text, patient] of [["Yale-003", "Yale-003"], ["SYN-001", "SYN-001"], ["D-5", "Donor-5"], ["P-31", "P-31"]] as const) {
      const label = readSampleLabel(text).label;
      expect(label, text).toMatchObject({ patient });
      expect(label?.day, text).toBeUndefined();
    }
    // Not at the end (a tube number follows): read as before.
    expect(readSampleLabel("P-31-D-5-T2").label).toMatchObject({ patient: "P-31", day: 5, tube: 2 });
  });
});

describe("/receive/label: the patient page's guard", () => {
  it("a client-zone user gets what the patient page gives them", async () => {
    await addPatient();
    jar.set(viewCookie, "client");
    const patient = await PatientPage({ params: Promise.resolve({ pseudonym: "SYN-701" }), searchParams: Promise.resolve({ client: "example-cedar" }) }).catch((error: Error) => error.message);
    const label = await LabelPage({ searchParams: Promise.resolve({ visit: "label-v5" }) }).catch((error: Error) => error.message);
    expect(patient).toMatch(/^redirect:/);
    expect(label).toBe(patient);
  });

  it("an unknown visit, or none, is not found", async () => {
    await addPatient();
    for (const visit of [undefined, "", "label-nowhere", ["label-nowhere", "label-v5"]]) {
      await expect(LabelPage({ searchParams: Promise.resolve(visit === undefined ? {} : { visit }) }), String(visit)).rejects.toThrow("not-found");
    }
  });

  describe("live", () => {
    const A = "00000000-0000-4000-8000-00000000000a";
    const B = "00000000-0000-4000-8000-00000000000b";
    const id = (n: number) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;
    function liveDb() {
      const db = fakePostgrest({
        client: [{ id: A, code: "CL-007", name: "Example client with a long synthetic name" }, { id: B, code: "CL-008", name: "Example B" }],
        patient: [
          { id: "p1", client_id: A, code: "SYN-010", status: "complete", diagnosis: SECRET.diagnosis, archived_at: null },
          { id: "p2", client_id: A, code: "SYN-099", status: "pending_clinical", archived_at: "2099-01-01T00:00:00Z" },
          { id: "p3", client_id: B, code: "SYN-001", status: "pending_clinical", archived_at: null },
        ],
        visit: [
          { id: id(1), client_id: A, patient_id: "p1", day: 14, received_on: "2099-01-15", tube_token: SECRET.token, archived_at: null },
          { id: id(2), client_id: A, patient_id: "p1", day: null, received_on: null, archived_at: null },
          { id: id(3), client_id: A, patient_id: "p1", day: 7, received_on: "2099-01-08", archived_at: "2099-01-09T00:00:00Z" },
          { id: id(4), client_id: A, patient_id: "p2", day: 0, received_on: "2099-01-01", archived_at: null },
          { id: id(5), client_id: B, patient_id: "p3", day: 0, received_on: "2099-01-01", archived_at: null },
        ],
        visit_comment: [{ visit_id: id(1), comment: SECRET.comment, comment_by: "u1", comment_at: "2099-01-15T12:00:00Z" }],
        // Step 4 (0065): the tube's conditions.
        visit_condition: [{ visit_id: id(1), conditions: ["Vehicle", "TL0259"], set_by: "u1", set_at: "2099-01-15T12:00:00Z" }],
      }, {}, { embeds: true });
      vi.mocked(createAdminClient).mockResolvedValue({ schema: () => db } as never);
    }
    const clients = [{ id: A, name: "Example client with a long synthetic name" }];

    it("reads the tube's code, day, reception date and the client's short code, and nothing else", async () => {
      live.on = true;
      liveDb();
      expect(await getTubeLabel(clients, id(1))).toEqual({ patient: "SYN-010", day: 14, receivedOn: "2099-01-15", clientCode: "CL-007", conditions: ["Vehicle", "TL0259"] });
      expect(await getTubeLabel(clients, id(2))).toEqual({ patient: "SYN-010", day: null, receivedOn: null, clientCode: "CL-007", conditions: [] });
    });

    it("an archived visit, an archived patient's visit, another client's visit or an unknown id is not found", async () => {
      live.on = true;
      liveDb();
      for (const visit of [id(3), id(4), id(5), id(99), "not-a-uuid"]) expect(await getTubeLabel(clients, visit), visit).toBeNull();
    });

    // Review of the label: one projected read by visit id (the visit, its patient's code, its client's short code),
    // never the client's roster, so PostgREST's row cap cannot hide the tube, and every answer costs the same read.
    it("one read by visit id: a patient beyond the API's row cap gets its label, and not found costs the same", async () => {
      live.on = true;
      const patients = Array.from({ length: 5 }, (_, n) => ({ id: `cap-p${n}`, client_id: A, code: `SYN-${300 + n}`, status: "complete", archived_at: null }));
      const db = fakePostgrest({
        client: [{ id: A, code: "CL-007", name: "Example A" }, { id: B, code: "CL-008", name: "Example B" }],
        patient: [...patients, { id: "cap-old", client_id: A, code: "SYN-399", status: "complete", archived_at: "2099-01-01T00:00:00Z" }, { id: "cap-b", client_id: B, code: "SYN-001", status: "complete", archived_at: null }],
        visit: [
          ...patients.map((patient, n) => ({ id: id(10 + n), client_id: A, patient_id: patient.id, day: n - 1, received_on: `2099-01-1${n}`, archived_at: null })),
          { id: id(20), client_id: A, patient_id: "cap-p4", day: 9, received_on: "2099-01-20", archived_at: "2099-01-21T00:00:00Z" },
          { id: id(21), client_id: A, patient_id: "cap-old", day: 0, received_on: "2099-01-01", archived_at: null },
          { id: id(22), client_id: B, patient_id: "cap-b", day: 0, received_on: "2099-01-01", archived_at: null },
        ],
      }, {}, { maxRows: 2, embeds: true });
      const from = vi.spyOn(db, "from");
      vi.mocked(createAdminClient).mockResolvedValue({ schema: () => db } as never);
      expect(await getTubeLabel(clients, id(14))).toEqual({ patient: "SYN-304", day: 3, receivedOn: "2099-01-14", clientCode: "CL-007", conditions: [] });
      expect(await getTubeLabel(clients, id(10))).toEqual({ patient: "SYN-300", day: -1, receivedOn: "2099-01-10", clientCode: "CL-007", conditions: [] });
      for (const visit of [id(14), id(20), id(21), id(22), id(99)]) {
        from.mockClear();
        await getTubeLabel(clients, visit);
        // Step 4 (0065): the tube's conditions are read by the same visit id beside it, found or not.
        expect(from.mock.calls.map(([table]) => table), visit).toEqual(["visit", "visit_condition"]);
      }
    });
  });
});

describe("label size", () => {
  const style = () => [...document.querySelectorAll("style")].map(item => item.textContent).join("\n");
  const sheet = () => render(<LabelSheet code="SYN-001-D5" receivedOn="2099-01-15" clientCode="CL-001"/>);

  it("offers the five sizes, 57 x 32 mm by default, and sets the printed page to the size chosen with no margin", async () => {
    sheet();
    const choice = screen.getByLabelText("Label size");
    expect(within(choice).getAllByRole("option").map(option => option.textContent)).toEqual(["57 × 32 mm", "89 × 28 mm", "89 × 36 mm", "54 × 25 mm", "25 × 25 mm"]);
    await waitFor(() => expect(choice).toHaveValue("57x32"));
    expect(style()).toMatch(/@page \{ size: 57mm 32mm; margin: 0; \}/);
    const label = screen.getByRole("figure", { name: "Tube label SYN-001-D5" });
    expect(label.style.width).toBe("57mm");
    expect(label.style.height).toBe("32mm");
    fireEvent.change(choice, { target: { value: "25x25" } });
    expect(style()).toMatch(/@page \{ size: 25mm 25mm; margin: 0; \}/);
    expect(style()).not.toMatch(/57mm 32mm/);
    expect(label.style.width).toBe("25mm");
    expect(label.style.height).toBe("25mm");
  });

  it("is remembered in this browser", async () => {
    const first = sheet();
    fireEvent.change(screen.getByLabelText("Label size"), { target: { value: "89x36" } });
    expect(localStorage.getItem(LABEL_SIZE_KEY)).toBe("89x36");
    first.unmount();
    sheet();
    await waitFor(() => expect(screen.getByLabelText("Label size")).toHaveValue("89x36"));
    expect(style()).toMatch(/@page \{ size: 89mm 36mm; margin: 0; \}/);
  });

  it("an unknown remembered size falls back to 57 x 32", async () => {
    localStorage.setItem(LABEL_SIZE_KEY, "100x100");
    sheet();
    await waitFor(() => expect(style()).toMatch(/@page \{ size: 57mm 32mm; margin: 0; \}/));
    expect(screen.getByLabelText("Label size")).toHaveValue("57x32");
  });
});

describe("long codes fit", () => {
  // The width a line of bold monospace takes at a font size, against the label's width inside its 2 mm padding.
  const widthMm = (line: string, pt: number) => lineEm(line) * pt / PT_PER_MM;
  it("a usual code stays on one line, large, on every size", () => {
    for (const size of LABEL_SIZES) {
      const fit = fitCode("SYN-001-D5", size);
      expect(fit.lines, size.id).toEqual(["SYN-001-D5"]);
      expect(fit.pt).toBeGreaterThanOrEqual(MIN_CODE_PT);
      expect(widthMm("SYN-001-D5", fit.pt)).toBeLessThanOrEqual(innerMm(size).width);
    }
  });
  it("a long code shrinks on one line down to 8 pt, and only below that wraps at the last hyphen, never mid-token", () => {
    const long = "SYNTHETICSTUDY-000123-D365";
    const wide = fitCode(long, LABEL_SIZES[1]);
    expect(wide.lines).toEqual([long]);
    expect(wide.pt).toBeGreaterThanOrEqual(MIN_CODE_PT);
    const short = "SYN-000123-D365";
    const small = fitCode(short, LABEL_SIZES.find(size => size.id === "25x25")!);
    expect(small.lines).toEqual(["SYN-000123-", "D365"]);
    expect(small.lines.join("")).toBe(short);
    expect(small.pt).toBeGreaterThanOrEqual(MIN_READABLE_PT);
    expect(small.fits).toBe(true);
    for (const line of small.lines) expect(widthMm(line, small.pt)).toBeLessThanOrEqual(21);
  });
  it("the label wraps only where the fit says: one block per line, no wrapping inside a line", () => {
    render(<LabelSheet code="SYN-000123-D365" receivedOn="2099-01-15" clientCode="CL-001"/>);
    fireEvent.change(screen.getByLabelText("Label size"), { target: { value: "25x25" } });
    const code = screen.getByTestId("label-code");
    expect([...code.children].map(line => line.textContent)).toEqual(["SYN-000123-", "D365"]);
    expect(code.textContent).toBe("SYN-000123-D365");
    const css = read("app/(workspace)/receive/label/label.module.css");
    expect(css).toMatch(/\.line \{[^}]*white-space: nowrap;/);
  });
});

// Review of the label: a label that cannot be read is not printed. Below 6 pt (after the one wrap) the size is refused
// in place of the preview and Print is disabled for it; nothing is ever clipped.
describe("a code that does not fit", () => {
  const widthMm = (line: string, pt: number) => lineEm(line) * pt / PT_PER_MM;
  const tiny = LABEL_SIZES.find(size => size.id === "25x25")!;
  it("is refused below 6 pt after the one wrap, on that size only", () => {
    const long = "SYNTHETICSTUDY-000123-D365";
    const fit = fitCode(long, tiny);
    expect(fit.fits).toBe(false);
    expect(fit.pt).toBeLessThan(MIN_READABLE_PT);
    expect(MIN_READABLE_PT).toBe(6);
    expect(fitCode(long, LABEL_SIZES[1]).fits).toBe(true);
    expect(fitCode("SYN-001-D5", tiny).fits).toBe(true);
  });

  it("counts any character outside printable ASCII as a full em, so a wide code never overflows", () => {
    expect(lineEm("SYN-1")).toBeCloseTo(5 * 0.62);
    expect(lineEm("ＳＹＮ-1")).toBeCloseTo(3 + 2 * 0.62);
    expect(lineEm("Sé")).toBeCloseTo(0.62 + 1);
    for (const size of LABEL_SIZES) {
      const fit = fitCode("ＳＹＮ-００１", size);
      if (!fit.fits) continue;
      for (const line of fit.lines) expect(widthMm(line, fit.pt), size.id).toBeLessThanOrEqual(innerMm(size).width);
    }
    const wide = "患者患者患者患者患者患者-患者患者患者患者患者患者"; // 13 em on a line once wrapped: under 6 pt on 25 x 25 mm
    expect(fitCode(wide, tiny).fits).toBe(false);
  });

  it("shows why in place of the preview and disables Print for that size", async () => {
    render(<LabelSheet code="SYNTHETICSTUDY-000123-D365" receivedOn="2099-01-15" clientCode="CL-001"/>);
    expect(screen.getByRole("figure", { name: "Tube label SYNTHETICSTUDY-000123-D365" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Print" })).toBeEnabled();
    fireEvent.change(screen.getByLabelText("Label size"), { target: { value: "25x25" } });
    expect(screen.getByText("This code does not fit a 25 x 25 mm label. Choose a larger size.")).toBeVisible();
    expect(screen.queryByRole("figure")).toBeNull();
    expect(screen.queryByTestId("label-code")).toBeNull();
    expect(screen.getByRole("button", { name: "Print" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Label size"), { target: { value: "89x28" } });
    expect(screen.queryByText(/does not fit/)).toBeNull();
    expect(screen.getByRole("button", { name: "Print" })).toBeEnabled();
  });
});

describe("print: one label per page, always light, no app chrome", () => {
  it("the page sits on .paper and its CSS hides the chrome, the notice and the tools on paper", async () => {
    await addPatient();
    const { container } = await labelPage({ visit: "label-v5" });
    expect(container.querySelector(".paper")).not.toBeNull();
    const css = read("app/(workspace)/receive/label/label.module.css");
    const print = css.slice(css.indexOf("@media print"));
    for (const chrome of ["topbar", "sidebar", "skip-link", "example-banner", "update-notice"]) expect(print).toContain(`:global(.${chrome})`);
    expect(print).toMatch(/\.tools[^{]*\{ display: none !important; \}|\.tools \{ display: none !important; \}/);
    expect(css).toMatch(/\.label \{[^}]*padding: 2mm;/);
    expect(css).toMatch(/\.label \{[^}]*box-sizing: border-box;/);
    // Colours only through tokens.
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(|\b(black|white)\b(?!-)/i);
  });
});

describe("Print label buttons", () => {
  it("Receive a tube's finished state: a secondary link to that tube's label in a new tab; Receive the next tube stays the only filled button", async () => {
    const receive = vi.fn().mockResolvedValue({ ok: true, message: "SYN-001 · day 21", tube: { patient: "SYN-001", day: 21, patientCreated: false, visitCreated: true, visitId: "v-1",
      receivedOn: "2099-03-22", token: null, issue: null, requestedFor: [], readBack: true, storedCode: "SYN-001" } });
    render(<ReceiveTube client={{ id: "example-cedar", name: "Example Cedar" }} orders={[]} patients={[{ code: "SYN-001", days: [0], pending: 0 }]} receive={receive} today="2099-03-22" />);
    fireEvent.change(screen.getByLabelText("Label text"), { target: { value: "SYN-001" } });
    fireEvent.click(screen.getByRole("button", { name: "Use this ID" }));
    typeConditions();
    fireEvent.change(screen.getByLabelText("Day of the visit"), { target: { value: "21" } });
    fireEvent.click(screen.getByRole("button", { name: /^Confirm( |$)/ }));
    const done = (await screen.findByRole("heading", { name: "Tube saved" })).closest("section")!;
    const print = within(done).getByRole("link", { name: "Print label of SYN-001 day 21" });
    expect(print).toHaveTextContent(/^Print label$/);
    expect(print).toHaveAttribute("href", "/receive/label?visit=v-1");
    expect(print).toHaveAttribute("target", "_blank");
    expect(print.getAttribute("rel")?.split(" ")).toContain("noopener");
    expect(print).toHaveClass("button", "secondary");
    expect(done.querySelectorAll(".button:not(.secondary)")).toHaveLength(1);
    expect(within(done).getByRole("link", { name: "Open SYN-001" })).toBeVisible();
  });

  it("Receive a tube: a tube with a pending day is named by its reception date", async () => {
    const receive = vi.fn().mockResolvedValue({ ok: true, message: "SYN-001 · day pending", tube: { patient: "SYN-001", day: null, patientCreated: false, visitCreated: true, visitId: "v-2",
      receivedOn: "2099-03-01", token: null, issue: null, requestedFor: [], readBack: true, storedCode: "SYN-001" } });
    render(<ReceiveTube client={{ id: "example-cedar", name: "Example Cedar" }} orders={[]} patients={[{ code: "SYN-001", days: [0], pending: 0 }]} receive={receive} today="2099-03-01" />);
    fireEvent.change(screen.getByLabelText("Label text"), { target: { value: "SYN-001" } });
    fireEvent.click(screen.getByRole("button", { name: "Use this ID" }));
    typeConditions();
    fireEvent.change(screen.getByLabelText("Day of the visit"), { target: { value: "21" } });
    fireEvent.click(screen.getByRole("button", { name: /^Confirm( |$)/ }));
    const done = (await screen.findByRole("heading", { name: "Tube saved" })).closest("section")!;
    const print = within(done).getByRole("link", { name: "Print label of SYN-001, received 2099-03-01" });
    expect(print).toHaveTextContent(/^Print label$/);
    expect(print).toHaveAttribute("href", "/receive/label?visit=v-2");
  });

  it("the patient page: a quiet Print label on each tube, outside Edit, for that tube", () => {
    const seeded = demoPatientOverview(seedDemoStudies(), { id: "example-cedar", name: "Example Cedar" }, "SYN-002", demoStudyPool())!;
    const extra = [{ id: "label-pending", patientId: seeded.patient.id, day: null, label: null, receivedOn: "2099-03-01", requestedFor: [] },
      { id: "label-before", patientId: seeded.patient.id, day: -5, label: null, receivedOn: "2099-02-20", requestedFor: [] }];
    const overview = { ...seeded, visits: [...seeded.visits, ...extra] };
    render(<PatientTimeline overview={overview} />);
    expect(overview.visits.some(visit => visit.day !== null)).toBe(true);
    for (const visit of overview.visits) {
      const tube = document.getElementById(`visit-${visit.id}`)!;
      const print = within(tube).getAllByRole("link").filter(link => link.textContent === "Print label");
      expect(print).toHaveLength(1);
      expect(print[0]).toHaveAccessibleName(visit.day === null ? `Print label of SYN-002, received ${visit.receivedOn}` : `Print label of SYN-002 day ${visit.day}`);
      expect(print[0]).toHaveAttribute("href", `/receive/label?visit=${encodeURIComponent(visit.id)}`);
      expect(print[0]).toHaveAttribute("target", "_blank");
      expect(print[0].getAttribute("rel")?.split(" ")).toContain("noopener");
      // Step 3 of the prototype plan: a quiet link on the tube's row of actions, not a button.
      expect(print[0]).not.toHaveClass("button");
      expect(print[0].closest("details")).toBeNull();
      expect(print[0]).toBeVisible();
    }
  });
});
