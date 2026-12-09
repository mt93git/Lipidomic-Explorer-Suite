// 0069 (campaign "sample sync risks", W2, risk 12): "Correct" next to each clinical field on the patient page, for a lab
// Owner or Admin, through admin.correct_patient_clinical (the value read as the workbook parser reads a cell, a required
// reason kept in the audit log with the old and the new value; the status recomputed). Synthetic data only.
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PatientTimeline } from "@/components/patient-timeline";
import { correctionReasonProblem, readCorrection } from "@/lib/clinical-sheet";
import { getAppSession } from "@/lib/session";
import { seedDemoStudies } from "@/lib/study";
import { demoPatientOverview, demoStudyPool } from "@/lib/study-view";

vi.mock("next/headers", () => ({ headers: vi.fn(async () => new Headers()), cookies: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new Error(`redirect:${url}`); } }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/session", () => ({ getAppSession: vi.fn() }));
vi.mock("@/lib/data/studies", () => ({ correctPatientClinical: vi.fn(async () => undefined) }));

const owner = { view: "staff", role: "Owner", userId: "u-1", clients: [{ id: "example-cedar", name: "Example Cedar" }] };
beforeEach(() => { vi.clearAllMocks(); vi.mocked(getAppSession).mockResolvedValue(owner as never); });
const REASON = "Synthetic: the hospital record was rechecked";
const form = (extra: Record<string, string>) => {
  const data = new FormData();
  data.set("client", "example-cedar"); data.set("patient", "SYN-002"); data.set("field", "age"); data.set("value", "47"); data.set("reason", REASON);
  for (const [name, value] of Object.entries(extra)) data.set(name, value);
  return data;
};

describe("the value and the reason", () => {
  it("read as the workbook parser reads a cell; an empty value clears the field", () => {
    expect(readCorrection("age", "47")).toEqual({ ok: true, value: 47 });
    expect(readCorrection("age", "")).toEqual({ ok: true, value: null });
    expect(readCorrection("sex", "F")).toEqual({ ok: true, value: "female" });
    expect(readCorrection("hospitalized", "yes")).toEqual({ ok: true, value: true });
    expect(readCorrection("days_to_discharge", "12")).toEqual({ ok: true, value: 12 });
    expect(readCorrection("age", "about forty")).toMatchObject({ ok: false });
    expect(readCorrection("code", "SYN-9")).toEqual({ ok: false, error: "Only a clinical field can be corrected here." });
    expect(correctionReasonProblem("   ")).toBe("Say why the value is corrected.");
    expect(correctionReasonProblem("x".repeat(501))).toBe("The reason is 500 characters at most.");
    expect(correctionReasonProblem(REASON)).toBeNull();
  });
});

describe("the action", () => {
  it("passes THIS patient of THIS client, the field, the value and the reason, then goes back to the clinical data", async () => {
    const { correctClinicalAction } = await import("@/app/(workspace)/patients/[pseudonym]/actions");
    const { correctPatientClinical } = await import("@/lib/data/studies");
    await expect(correctClinicalAction({}, form({}))).rejects.toThrow(/redirect:.*\/patients\/SYN-002\?client=example-cedar#patient-facts/);
    expect(correctPatientClinical).toHaveBeenCalledWith("example-cedar", "SYN-002", "age", "47", REASON);
  });

  it("refuses an Operator, another client, and says the store's refusal", async () => {
    const { correctClinicalAction } = await import("@/app/(workspace)/patients/[pseudonym]/actions");
    const { correctPatientClinical } = await import("@/lib/data/studies");
    const { DataError } = await import("@/lib/samples");
    vi.mocked(getAppSession).mockResolvedValueOnce({ ...owner, role: "Operator" } as never);
    expect(await correctClinicalAction({}, form({}))).toEqual({ error: "Only a lab Owner or Admin can correct clinical data." });
    expect(await correctClinicalAction({}, form({ client: "another-client" }))).toEqual({ error: "That patient is not valid." });
    expect(correctPatientClinical).not.toHaveBeenCalled();
    vi.mocked(correctPatientClinical).mockRejectedValueOnce(new DataError("This is already the stored value"));
    expect(await correctClinicalAction({}, form({}))).toEqual({ error: "This is already the stored value" });
  });
});

describe("the patient page", () => {
  const CEDAR = { id: "example-cedar", name: "Example Cedar" };
  const overview = demoPatientOverview(seedDemoStudies(), CEDAR, "syn-002", demoStudyPool())!;

  it("shows Correct next to each of the eight clinical fields for a lab Owner or Admin only", async () => {
    const { unmount } = render(<PatientTimeline overview={overview} />);
    expect(screen.queryAllByText("Correct")).toHaveLength(0);
    unmount();
    render(<PatientTimeline overview={overview} canCorrect />);
    expect(screen.getAllByText("Correct")).toHaveLength(8);
    const age = screen.getByText("Age").closest(".fact-row") as HTMLElement;
    fireEvent.click(within(age).getByText("Correct"));
    const correction = await within(age).findByRole("form", { name: "Correct Age" });
    expect(within(correction).getByLabelText("Reason")).toBeRequired();
    expect(within(correction).getByRole("button", { name: "Save correction" })).toBeEnabled();
    expect(correction.querySelector("input[name=field]")).toHaveValue("age");
    expect(correction.querySelector("input[name=patient]")).toHaveValue("SYN-002");
  });

  it("offers sex and the yes/no fields as a list, with Not known to clear them", async () => {
    render(<PatientTimeline overview={overview} canCorrect />);
    const sex = screen.getByText("Sex").closest(".fact-row") as HTMLElement;
    fireEvent.click(within(sex).getByText("Correct"));
    expect((await within(sex).findAllByRole("option")).map(option => option.textContent)).toEqual(["Female", "Male", "Other", "Not known"]);
  });
});
