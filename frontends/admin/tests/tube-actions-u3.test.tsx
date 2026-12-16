// Admin UX sweep 2026-12-04, brief U3: on the patient page a tube with an Atlas request can be excluded from the Atlas
// with a reason and a note (0055; since 0075 the Atlas reads it as a warning and the token stays), and included again; under
// it, "Remove the Atlas request" stays as a quiet text button (a request made by mistake), doing what it always did. A
// tube can be requested for Lipidomics, on the patient page and at reception (a third choice under For).
// Demo store and live path behave the same. Synthetic data only.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { cookies } from "next/headers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { requestLipidomicsAction, saveAtlasExclusionAction, setVisitRequestAction } from "@/app/(workspace)/patients/[pseudonym]/actions";
import { receiveTubeAction } from "@/app/(workspace)/receive/actions";
import { PatientTimeline } from "@/components/patient-timeline";
import { ReceiveTube } from "@/components/receive-tube";
import styles from "@/components/study.module.css";
import { ALREADY_EXCLUDED, cleanNote, currentExclusion, exclusionNoteProblem, exclusionProblem, EXCLUSION_REASONS, exclusionReasonLabels, INVISIBLE_CHARACTERS, NOT_EXCLUDED, WHITESPACE_CHARACTERS } from "@/lib/atlas-exclusion";
import { requestedForLabel } from "@/lib/atlas-request";
import { getClientIntake } from "@/lib/data/study-intake";
import { getAtlasExclusionHistory, getAtlasRegistryLag, getPatientOverview, requestLipidomics, setAtlasExclusion } from "@/lib/data/studies";
import { demoSession } from "@/lib/demo";
import { getEnvironment } from "@/lib/environment";
import { getAppSession, requireWorkspace } from "@/lib/session";
import { createAdminClient } from "@/lib/supabase/server";
import { fakePostgrest } from "./helpers/fake-postgrest";
import { typeConditions } from "./helpers/conditions";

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

const CEDAR = { id: "example-cedar", name: "Example Cedar" };
const STAFF = [{ userId: "example-staff", name: "Demo Operator", kind: "lab_staff" as const }];
const page = async () => (await getPatientOverview(CEDAR, "SYN-002"))!;
const tubeOf = (heading: string) => screen.getByRole("heading", { name: heading }).closest("li")!;
// A tube's rare actions wait behind its closed More actions (2026-12-16; "Edit" before); the person opens it first.
const editOf = (day: HTMLElement) => within(day).getByText("More actions").closest("details")!;
const openEdit = (day: HTMLElement) => {
  const edit = editOf(day);
  if (!edit.open) fireEvent.click(within(edit).getByText("More actions"));
  expect(edit).toHaveAttribute("open");
  return day;
};
const redirected = (promise: Promise<unknown>) => promise.then(value => ({ value }), (error: Error) => ({ redirect: error.message.replace(/^redirect:/, "") }));

describe("A. Exclude from the Atlas, on the patient page", () => {
  it("two controls with different jobs: Exclude from the Atlas, and under it a quiet Remove the Atlas request with one line of help", async () => {
    render(<PatientTimeline overview={await page()} requesters={STAFF} />);
    const day7 = tubeOf("D7");
    const mark = within(day7).getByRole("group", { name: "Atlas exclusion of D7" });
    // Both wait behind the tube's closed Edit (P6), with its other corrections.
    expect(editOf(day7)).not.toHaveAttribute("open");
    expect(editOf(day7)).toContainElement(within(mark).getByRole("button", { name: "Exclude from the Atlas" }));
    expect(within(mark).getByRole("button", { name: "Exclude from the Atlas" })).not.toBeVisible();
    expect(editOf(day7)).toContainElement(within(mark).getByRole("button", { name: "Remove the Atlas request" }));
    openEdit(day7);
    const exclude = within(mark).getByRole("button", { name: "Exclude from the Atlas" });
    expect(exclude).toBeVisible();
    expect(exclude).toHaveClass("button", "secondary");
    // The quiet one: a text button (never a filled or outlined one), right under Exclude, described by its one line.
    const remove = within(mark).getByRole("button", { name: "Remove the Atlas request" });
    expect(remove).toHaveClass("link-button");
    expect(remove).not.toHaveClass("button");
    expect(remove).toHaveAccessibleDescription("Only if the request was made by mistake and no file was recorded with this token.");
    expect(exclude.compareDocumentPosition(remove) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(day7).getAllByRole("button", { name: "Remove the Atlas request" })).toHaveLength(1);
    // A tube without an Atlas request has nothing to exclude or remove; it can still be requested for the Atlas.
    const day14 = openEdit(tubeOf("D14"));
    expect(within(day14).queryByRole("button", { name: "Exclude from the Atlas" })).toBeNull();
    expect(within(day14).queryByRole("button", { name: "Remove the Atlas request" })).toBeNull();
    expect(within(day14).getByRole("button", { name: "Request for the Atlas" })).toBeEnabled();
  });

  it("Remove the Atlas request does exactly what it did: set_visit_atlas_request off, the token stays, the removal is shown", async () => {
    render(<PatientTimeline overview={await page()} requesters={STAFF} />);
    const remove = within(openEdit(tubeOf("D7"))).getByRole("button", { name: "Remove the Atlas request" });
    const form = remove.closest("form")!;
    expect(form).toHaveAccessibleName("Atlas request of D7");
    const visit = (await page()).visits.find(item => item.day === 7)!.id;
    const sent = new FormData(form);
    expect(Object.fromEntries(sent)).toEqual({ client: CEDAR.id, patient: "SYN-002", visit, on: "false" });
    expect(await redirected(setVisitRequestAction({}, sent))).toEqual({ redirect: `/patients/SYN-002?client=example-cedar#visit-${visit}` });
    const stored = (await page()).visits.find(item => item.day === 7)!;
    expect(stored.requestedFor ?? []).not.toContain("behaviour_atlas");
    expect(stored).toMatchObject({ tubeToken: "T-B2C4D", requestClearedAt: expect.any(String) });
  });

  it("one filled button per state, and the quiet button steps aside while the exclusion is being written", async () => {
    render(<PatientTimeline overview={await page()} requesters={STAFF} />);
    const day7 = openEdit(tubeOf("D7"));
    const filled = () => within(day7).queryAllByRole("button").filter(button => button.classList.contains("button")
      && !button.classList.contains("secondary") && !button.classList.contains("subtle"));
    expect(filled()).toHaveLength(0);
    fireEvent.click(within(day7).getByRole("button", { name: "Exclude from the Atlas" }));
    expect(within(day7).queryByRole("button", { name: "Remove the Atlas request" })).toBeNull();
    expect(filled().map(button => button.textContent)).toEqual(["Continue"]);
    // Focus follows each step: the first reason, the question to confirm, back to the first reason, then the button.
    await waitFor(() => expect(within(day7).getByLabelText("Sample not usable")).toHaveFocus());
    fireEvent.click(within(day7).getByLabelText("Other"));
    fireEvent.change(within(day7).getByLabelText("Note"), { target: { value: "A synthetic note" } });
    fireEvent.click(within(day7).getByRole("button", { name: "Continue" }));
    expect(filled().map(button => button.textContent)).toEqual(["Exclude"]);
    await waitFor(() => expect(within(day7).getByText(/^Exclude D7 from the Atlas\?/)).toHaveFocus());
    fireEvent.click(within(day7).getByRole("button", { name: "Back" }));
    await waitFor(() => expect(within(day7).getByLabelText("Sample not usable")).toHaveFocus());
    fireEvent.click(within(day7).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(within(day7).getByRole("button", { name: "Exclude from the Atlas" })).toHaveFocus());
    expect(within(day7).getByRole("button", { name: "Remove the Atlas request" })).toBeEnabled();
  });

  it("asks for a reason from the list and a note of 10 characters before anything, then a second step to confirm", async () => {
    const save = vi.fn().mockResolvedValue({ ok: true, seq: 1, excluded: true, reason: "sample_not_usable", note: "Clotted on arrival", by: "example-staff", at: "2099-03-09T15:00:00Z" });
    render(<PatientTimeline overview={await page()} requesters={STAFF} saveExclusion={save} />);
    const day7 = openEdit(tubeOf("D7"));
    fireEvent.click(within(day7).getByRole("button", { name: "Exclude from the Atlas" }));
    const reasons = within(day7).getByRole("radiogroup", { name: "Reason" });
    expect(within(reasons).getAllByRole("radio").map(radio => radio.closest("label")!.textContent))
      .toEqual(["Sample not usable", "Wrong tube or label", "Protocol not followed", "Withdrawn", "Other"]);
    const note = within(day7).getByLabelText("Note");
    expect(note).toHaveAccessibleDescription("At least 10 characters. No names, record numbers or email addresses.");
    // Round 2 (ASTR1): showing the note in the Atlas is a choice, off until ticked.
    expect(within(day7).getByLabelText("Show this note in the Atlas")).not.toBeChecked();
    // Nothing chosen: the reason first.
    fireEvent.click(within(day7).getByRole("button", { name: "Continue" }));
    expect(within(day7).getByRole("alert")).toHaveTextContent("Choose a reason from the list");
    fireEvent.click(within(reasons).getByLabelText("Sample not usable"));
    fireEvent.change(note, { target: { value: "too short" } });
    fireEvent.click(within(day7).getByRole("button", { name: "Continue" }));
    expect(within(day7).getByRole("alert")).toHaveTextContent("Write a note of at least 10 characters");
    // A record-number-like note is refused without repeating it.
    fireEvent.change(note, { target: { value: "chart 1234567 on tube" } });
    fireEvent.click(within(day7).getByRole("button", { name: "Continue" }));
    expect(within(day7).getByRole("alert")).toHaveTextContent("A note must not contain a medical record number");
    expect(within(day7).getByRole("alert")).not.toHaveTextContent("1234567");
    expect(save).not.toHaveBeenCalled();
    fireEvent.change(note, { target: { value: "  Clotted on arrival  " } });
    fireEvent.click(within(day7).getByRole("button", { name: "Continue" }));
    // Step 2: what will happen, one filled button; Back keeps what was typed.
    const confirm = within(day7).getByRole("group", { name: "Confirm the exclusion of D7" });
    expect(confirm).toHaveTextContent("Exclude D7 from the Atlas? Reason: Sample not usable. The token stays; the Atlas shows the reason (the note stays in the Admin) as a warning on this tube and does not exclude it by itself.");
    expect(within(confirm).getByRole("button", { name: "Exclude" })).not.toHaveClass("secondary");
    fireEvent.click(within(confirm).getByRole("button", { name: "Back" }));
    expect(within(day7).getByLabelText("Note")).toHaveValue("  Clotted on arrival  ");
    fireEvent.click(within(day7).getByRole("button", { name: "Continue" }));
    expect(save).not.toHaveBeenCalled();
    fireEvent.click(within(day7).getByRole("button", { name: "Exclude" }));
    const visit = (await page()).visits.find(item => item.day === 7)!.id;
    expect(save).toHaveBeenCalledWith({ client: CEDAR.id, patient: "SYN-002", visit, excluded: true, reason: "sample_not_usable", note: "  Clotted on arrival  ", noteForAtlas: false });
    // The result, with focus on it: the reason, the note, who and when, and Include again.
    const shown = await within(day7).findByText("Excluded from the Atlas: Sample not usable");
    await waitFor(() => expect(shown).toHaveFocus());
    const mark = within(day7).getByRole("group", { name: "Atlas exclusion of D7" });
    expect(mark).toHaveTextContent("Clotted on arrival");
    expect(mark).toHaveTextContent(/Demo Operator · /);
    expect(within(mark).getByRole("button", { name: "Include again" })).toBeEnabled();
    expect(within(day7).queryByRole("button", { name: "Exclude from the Atlas" })).toBeNull();
  });

  it("stores the exclusion in the demo, keeps the token and request, and Include again asks for a note and keeps both", async () => {
    render(<PatientTimeline overview={await page()} requesters={STAFF} />);
    const day7 = openEdit(tubeOf("D7"));
    fireEvent.click(within(day7).getByRole("button", { name: "Exclude from the Atlas" }));
    fireEvent.click(within(day7).getByLabelText("Wrong tube or label"));
    fireEvent.change(within(day7).getByLabelText("Note"), { target: { value: "Label of another draw" } });
    fireEvent.click(within(day7).getByRole("button", { name: "Continue" }));
    fireEvent.click(within(day7).getByRole("button", { name: "Exclude" }));
    expect(await within(day7).findByText("Excluded from the Atlas: Wrong tube or label")).toBeVisible();

    const stored = (await page()).visits.find(item => item.day === 7)!;
    expect(stored).toMatchObject({ tubeToken: "T-B2C4D", requestedFor: ["behaviour_atlas"],
      atlasExclusions: [{ seq: 1, excluded: true, reason: "wrong_tube_or_label", note: "Label of another draw", by: "example-staff", at: expect.any(String) }] });

    fireEvent.click(within(day7).getByRole("button", { name: "Include again" }));
    expect(within(day7).queryByRole("radiogroup", { name: "Reason" })).toBeNull();
    fireEvent.change(within(day7).getByLabelText("Note"), { target: { value: "short" } });
    fireEvent.click(within(day7).getByRole("button", { name: "Continue" }));
    expect(within(day7).getByRole("alert")).toHaveTextContent("Write a note of at least 10 characters");
    fireEvent.change(within(day7).getByLabelText("Note"), { target: { value: "Label checked: right draw" } });
    fireEvent.click(within(day7).getByRole("button", { name: "Continue" }));
    const confirm = within(day7).getByRole("group", { name: "Confirm the inclusion of D7" });
    expect(confirm).toHaveTextContent("Include D7 in the Atlas again?");
    fireEvent.click(within(confirm).getByRole("button", { name: "Include again" }));
    const back = await within(day7).findByText("Included again");
    await waitFor(() => expect(back).toHaveFocus());
    expect(within(day7).getByRole("button", { name: "Exclude from the Atlas" })).toBeEnabled();

    const again = (await page()).visits.find(item => item.day === 7)!;
    expect(again.atlasExclusions!.map(item => [item.seq, item.excluded, item.reason, item.note])).toEqual([
      [1, true, "wrong_tube_or_label", "Label of another draw"], [2, false, null, "Label checked: right draw"]]);
  });

  it("the page shows a stored exclusion on its next read, and the history of earlier marks", async () => {
    const base = await page();
    const visits = base.visits.map(visit => visit.day !== 7 ? visit : { ...visit, atlasExclusions: [
      { seq: 1, excluded: true, reason: "withdrawn" as const, note: "Consent withdrawn (synthetic)", by: "example-staff", at: "2099-03-09T15:00:00Z" },
      { seq: 2, excluded: false, reason: null, note: "Consent restored (synthetic)", by: "example-gone", at: "2099-03-10T15:00:00Z" },
      { seq: 3, excluded: true, reason: "other" as const, note: "Synthetic other reason", by: "example-staff", at: "2099-03-11T15:00:00Z" },
    ] });
    render(<PatientTimeline overview={{ ...base, visits }} requesters={STAFF} />);
    const mark = within(tubeOf("D7")).getByRole("group", { name: "Atlas exclusion of D7" });
    expect(mark).toHaveTextContent("Excluded from the Atlas: Other");
    expect(mark).toHaveTextContent("Synthetic other reason");
    const history = within(mark).getByRole("list", { name: "Earlier Atlas marks of D7" });
    // P6: what a person reads stays in view with the tube's Edit closed: the mark in words in the notice panel (a warning
    // while excluded), right after the Atlas token, and Earlier marks as a disclosure under it, outside Edit.
    const edit = editOf(tubeOf("D7"));
    expect(edit).not.toHaveAttribute("open");
    const state = within(mark).getByText("Excluded from the Atlas: Other");
    expect(state).toBeVisible();
    expect(state.parentElement).toHaveClass("notice", "warning");
    expect(edit).not.toContainElement(state);
    expect(edit).not.toContainElement(history);
    const token = within(tubeOf("D7")).getByRole("group", { name: "File name for T-B2C4D" });
    expect(token.compareDocumentPosition(state) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(mark).getByText("Earlier marks").closest("details")).not.toBe(edit);
    expect(within(history).getAllByRole("listitem").map(item => item.textContent)).toEqual([
      expect.stringMatching(/^Included again: Consent restored \(synthetic\) · Someone no longer listed · /),
      expect.stringMatching(/^Excluded: Withdrawn · Consent withdrawn \(synthetic\) · Demo Operator · /),
    ]);
  });

  it("the action refuses what the database refuses, for this patient's tube only", async () => {
    const visit = (await page()).visits.find(item => item.day === 7)!.id;
    const day14 = (await page()).visits.find(item => item.day === 14)!.id;
    const input = { client: CEDAR.id, patient: "SYN-002", visit, excluded: true, reason: "other", note: "A synthetic note" };
    expect(await saveAtlasExclusionAction({ ...input, reason: "lost" })).toEqual({ ok: false, error: "Choose a reason from the list" });
    expect(await saveAtlasExclusionAction({ ...input, note: "123456789" })).toEqual({ ok: false, error: "Write a note of at least 10 characters" });
    expect(await saveAtlasExclusionAction({ ...input, note: "MRN 1234567 on it" })).toEqual({ ok: false, error: "A note must not contain a medical record number" });
    // "Not excluded" and "already excluded" come with the stored marks, read again, for the panel to show.
    expect(await saveAtlasExclusionAction({ ...input, excluded: false, reason: null })).toEqual({ ok: false, error: "This tube is not excluded from the Atlas", history: [] });
    expect(await saveAtlasExclusionAction({ ...input, visit: day14 })).toEqual({ ok: false, error: "Only a tube requested for the Atlas can be excluded from it" });
    expect(await saveAtlasExclusionAction({ ...input, patient: "SYN-001" })).toEqual({ ok: false, error: "That visit is not a visit of this patient." });
    expect(await saveAtlasExclusionAction({ ...input, client: "not-a-client" })).toEqual({ ok: false, error: "That visit is not valid." });
    expect(await saveAtlasExclusionAction(input)).toMatchObject({ ok: true, excluded: true, reason: "other", note: "A synthetic note", by: "example-staff" });
    expect(await saveAtlasExclusionAction(input)).toEqual({ ok: false, error: "This tube is already excluded from the Atlas",
      history: [{ seq: 1, excluded: true, reason: "other", note: "A synthetic note", by: "example-staff", at: expect.any(String), noteForAtlas: false }] });
  });

  it("the reasons and the note rule are the database's, word for word", () => {
    expect(EXCLUSION_REASONS).toEqual(["sample_not_usable", "wrong_tube_or_label", "protocol_not_followed", "withdrawn", "other"]);
    expect(EXCLUSION_REASONS.map(reason => exclusionReasonLabels[reason])).toEqual(["Sample not usable", "Wrong tube or label", "Protocol not followed", "Withdrawn", "Other"]);
    expect(exclusionNoteProblem("   123456789   ")).toBe("Write a note of at least 10 characters");
    expect(exclusionNoteProblem("x".repeat(281))).toBe("A note is 280 characters at most");
    expect(exclusionNoteProblem("chart 123-45-67 here")).toBe("A note must not contain a medical record number");
    expect(exclusionNoteProblem("1234567890")).toBe("A note must not contain a medical record number");
    expect(exclusionNoteProblem("Ten chars!")).toBeNull();
  });
});

// Review fixes (2026-12-04). Synthetic data only.
// 1. The browser's note rule, and the same cases as db/admin/test/tube_exclusion_lipidomics.test.js with the same verdicts.
const RECORD_NUMBER_NOTES = [
  "ref 1​2​3​4​5​6​7 on it", "joined 1⁠2⁠3⁠4⁠5⁠6⁠7 here",
  "chart 1­2­3­4­5­6­7 seen", "id 1﻿234567 on the cap", "tag 1‍2‌3‎4‪5᠎6؜7 x",
  "star 1★2★3★4★5★6★7 on it", "nbsp 123 4567 split", "ideo 123　4567 split",
  "tab 123\t4567 split", "bell 123\u00074567 rung", "zw ٠​١​٢​٣​٤​٥​٦ end",
];
const SHORT_NOTES = ["\t".repeat(12), " ".repeat(12), "　".repeat(12), "​".repeat(30), "\t  ​".repeat(8),
  "short​​​​​​", "a" + " ".repeat(20) + "b", "nine char" + "⁠".repeat(5), "\u0007".repeat(12)];
const ACCEPTED_NOTES = ["lot 1a2b3c4d5e6f7 fine", "lot 1中2中3中4中5中6中7 fine", "lot 1é2é3é4é5é6é7 fine", "only 123456 six digits"];

// A promise the test settles by hand (an answer that arrives later).
function later<T>() {
  let settle!: (value: T) => void;
  const promise = new Promise<T>(done => { settle = done; });
  return { promise, settle };
}
// The panel's live region (aria-live polite, as the comment's "Saved").
const status = (panel: HTMLElement) => {
  const region = panel.querySelector("[data-exclusion-status]")!;
  expect(region).toHaveAttribute("aria-live", "polite");
  return region;
};
const MARK = { seq: 1, excluded: true, reason: "other" as const, note: "A synthetic note", by: "example-staff", at: "2099-03-09T15:00:00Z" };
async function toConfirm(day: HTMLElement) {
  openEdit(day);
  fireEvent.click(within(day).getByRole("button", { name: "Exclude from the Atlas" }));
  fireEvent.click(within(day).getByLabelText("Other"));
  fireEvent.change(within(day).getByLabelText("Note"), { target: { value: "A synthetic note" } });
  fireEvent.click(within(day).getByRole("button", { name: "Continue" }));
  return within(day).getByRole("button", { name: "Exclude" });
}

describe("A2. Review fixes of the exclusion", () => {
  it("1. cleans the note as the database does: its two lists are Unicode's whitespace and invisible characters", () => {
    const invisible = new RegExp(`^[${INVISIBLE_CHARACTERS}]$`, "u");
    const whitespace = new RegExp(`^[${WHITESPACE_CHARACTERS}]$`, "u");
    for (let code = 0; code <= 0x10ffff; code++) {
      if (code >= 0xd800 && code <= 0xdfff) continue;
      const char = String.fromCodePoint(code);
      const space = /\p{White_Space}/u.test(char);
      if (whitespace.test(char) !== space) throw new Error(`whitespace list wrong at U+${code.toString(16)}`);
      if (invisible.test(char) !== (!space && /[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/u.test(char))) throw new Error(`invisible list wrong at U+${code.toString(16)}`);
    }
    expect(cleanNote("  Clotted\t\ton​  arrival⁠  ")).toBe("Clotted on arrival");
    for (const note of SHORT_NOTES) expect(exclusionNoteProblem(note), JSON.stringify(note)).toBe("Write a note of at least 10 characters");
    expect(exclusionNoteProblem("x".repeat(140) + " ".repeat(10) + "y".repeat(140))).toBe("A note is 280 characters at most");
    // Real characters are counted, as the database's char_length does (an emoji is one).
    expect(exclusionNoteProblem("x".repeat(280) + "​".repeat(10))).toBeNull();
    expect(exclusionNoteProblem("\u{1F9EA}".repeat(280))).toBeNull();
    for (const note of RECORD_NUMBER_NOTES) expect(exclusionNoteProblem(note), JSON.stringify(note)).toBe("A note must not contain a medical record number");
    for (const note of ACCEPTED_NOTES) expect(exclusionNoteProblem(note), note).toBeNull();
  });

  it("1. the demo stores the cleaned note, as the database does", async () => {
    const visit = (await page()).visits.find(item => item.day === 7)!.id;
    expect(await saveAtlasExclusionAction({ client: CEDAR.id, patient: "SYN-002", visit, excluded: true, reason: "other", note: "  Clotted\t\ton​  arrival⁠  " }))
      .toMatchObject({ ok: true, note: "Clotted on arrival" });
    expect(await saveAtlasExclusionAction({ client: CEDAR.id, patient: "SYN-002", visit, excluded: false, reason: null, note: "​".repeat(30) }))
      .toEqual({ ok: false, error: "Write a note of at least 10 characters" });
  });

  it("3. a second Confirm before the answer sends nothing", async () => {
    const answer = later<unknown>();
    const save = vi.fn().mockReturnValue(answer.promise);
    render(<PatientTimeline overview={await page()} requesters={STAFF} saveExclusion={save} />);
    const day7 = tubeOf("D7");
    const confirm = await toConfirm(day7);
    // Two clicks in the same task, before React renders again.
    act(() => { confirm.click(); confirm.click(); });
    fireEvent.click(confirm);
    expect(save).toHaveBeenCalledTimes(1);
    await act(async () => { answer.settle({ ok: true, ...MARK }); });
    expect(await within(day7).findByText("Excluded from the Atlas: Other")).toBeVisible();
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("3. 'already excluded' or 'not excluded' shows the stored mark with the editor closed, never a draft of the opposite action", async () => {
    const stored = [MARK, { ...MARK, seq: 2, excluded: false, reason: null, note: "Synthetic second note" }, { ...MARK, seq: 3, note: "Excluded elsewhere (synthetic)" }];
    const save = vi.fn().mockResolvedValue({ ok: false, error: ALREADY_EXCLUDED, history: stored });
    render(<PatientTimeline overview={await page()} requesters={STAFF} saveExclusion={save} />);
    const day7 = tubeOf("D7");
    fireEvent.click(await toConfirm(day7));
    const mark = within(day7).getByRole("group", { name: "Atlas exclusion of D7" });
    await waitFor(() => expect(mark).toHaveTextContent("Excluded from the Atlas: Other"));
    expect(mark).toHaveTextContent("Excluded elsewhere (synthetic)");
    expect(status(mark)).toHaveTextContent("This tube is already excluded from the Atlas");
    expect(within(day7).queryByLabelText("Note")).toBeNull();
    expect(within(day7).queryByRole("group", { name: /^Confirm the/ })).toBeNull();
    expect(within(day7).queryByRole("alert")).toBeNull();
    expect(within(mark).getByRole("button", { name: "Include again" })).toBeEnabled();

    // The other way: Include again answered "not excluded" (someone included it first).
    save.mockResolvedValueOnce({ ok: false, error: NOT_EXCLUDED, history: [...stored, { ...MARK, seq: 4, excluded: false, reason: null, note: "Included elsewhere (synthetic)" }] });
    fireEvent.click(within(mark).getByRole("button", { name: "Include again" }));
    fireEvent.change(within(day7).getByLabelText("Note"), { target: { value: "Label checked: right draw" } });
    fireEvent.click(within(day7).getByRole("button", { name: "Continue" }));
    fireEvent.click(within(day7).getByRole("button", { name: "Include again" }));
    await waitFor(() => expect(mark).toHaveTextContent("Included elsewhere (synthetic)"));
    expect(status(mark)).toHaveTextContent("This tube is not excluded from the Atlas");
    expect(within(day7).queryByLabelText("Note")).toBeNull();
    expect(within(mark).getByRole("button", { name: "Exclude from the Atlas" })).toBeEnabled();
  });

  it("4. a late answer does not steal focus: moved to the result only when focus is still in the tube's panel, otherwise announced", async () => {
    const answers = [later<unknown>(), later<unknown>(), later<unknown>()];
    const save = vi.fn().mockReturnValueOnce(answers[0].promise).mockReturnValueOnce(answers[1].promise).mockReturnValueOnce(answers[2].promise);
    render(<PatientTimeline overview={await page()} requesters={STAFF} saveExclusion={save} />);
    const day7 = tubeOf("D7");
    const elsewhere = within(openEdit(tubeOf("D14"))).getByRole("button", { name: "Request for the Atlas" });
    const mark = within(day7).getByRole("group", { name: "Atlas exclusion of D7" });

    // A failed save while the person is elsewhere: focus stays, the refusal is announced (role alert).
    fireEvent.click(await toConfirm(day7));
    act(() => elsewhere.focus());
    await act(async () => { answers[0].settle({ ok: false, error: "This tube is archived: it cannot change" }); });
    expect(elsewhere).toHaveFocus();
    expect(within(day7).getByRole("alert")).toHaveTextContent("This tube is archived: it cannot change");

    // A save while the person is elsewhere: focus stays, the outcome is announced in the panel's live region.
    fireEvent.click(within(day7).getByRole("button", { name: "Continue" }));
    fireEvent.click(within(day7).getByRole("button", { name: "Exclude" }));
    act(() => elsewhere.focus());
    await act(async () => { answers[1].settle({ ok: true, ...MARK }); });
    expect(within(mark).getByText("Excluded from the Atlas: Other")).toBeVisible();
    expect(elsewhere).toHaveFocus();
    expect(status(mark)).toHaveTextContent("D7: Excluded from the Atlas: Other");

    // Focus still in the panel (on the confirm button): it moves to the result.
    fireEvent.click(within(mark).getByRole("button", { name: "Include again" }));
    fireEvent.change(within(day7).getByLabelText("Note"), { target: { value: "Label checked: right draw" } });
    fireEvent.click(within(day7).getByRole("button", { name: "Continue" }));
    const include = within(day7).getByRole("button", { name: "Include again" });
    act(() => include.focus());
    fireEvent.click(include);
    expect(include).toHaveFocus();
    await act(async () => { answers[2].settle({ ok: true, ...MARK, seq: 2, excluded: false, reason: null, note: "Label checked: right draw" }); });
    await waitFor(() => expect(within(day7).getByText("Included again")).toHaveFocus());
  });

  it("7. the mark and its controls take colours only from the tokens (dark theme) and keep 44 px targets", () => {
    const css = readFileSync(resolve(process.cwd(), "src/components/study.module.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const u3 = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(match => /\.(exclusion|quietAction)/.test(match[1]));
    expect(u3.length).toBeGreaterThan(5);
    for (const [, selector, body] of u3) expect(body, selector).not.toMatch(/#[0-9a-f]{3,8}\b|rgb|hsl|\b(white|black)\b/i);
    expect(css).toMatch(/\n\.exclusionHistory > summary \{[^}]*min-height: 44px;/);
  });

  it("6. the request rows and the requesters' names wrap at 390 px", async () => {
    const base = await page();
    const long = "Synthetic-requester-with-a-very-long-unbroken-name-that-would-widen-the-page";
    const visits = base.visits.map(visit => visit.day !== 7 ? visit : { ...visit, requestedBy: "example-long", partnerRecipient: long,
      requestedFor: ["behaviour_atlas", "lipidomics", "partner_centre"], lipidomicsRequestedBy: "example-long", lipidomicsRequestedAt: "2099-03-09T15:00:00Z" });
    render(<PatientTimeline overview={{ ...base, visits }} requesters={[...STAFF, { userId: "example-long", name: long, kind: "lab_staff" }]} />);
    const requests = within(tubeOf("D7")).getByLabelText("Reception of D7");
    for (const name of ["Lipidomics", "Partner centre"]) expect(within(tubeOf("D7")).getByRole("group", { name: `${name} of D7` })).toHaveTextContent(long);
    for (const term of ["Asked by"]) {
      const line = within(requests).getByText(term).parentElement!;
      expect(line.querySelector("dd"), term).toHaveClass(styles.wrap);
    }
    const css = readFileSync(resolve(process.cwd(), "src/components/study.module.css"), "utf8");
    expect(css).toMatch(/\n\.wrap \{ overflow-wrap: anywhere; min-width: 0; \}/);
    expect(css).toMatch(/\n\.rowValue \{ min-width: 0; overflow-wrap: anywhere; \}/);
    expect(css).toMatch(/\n\.requests div \{[^}]*min-width: 0;/);
  });
});

describe("B. Request for Lipidomics", () => {
  it("a tube not requested offers Request for Lipidomics; the request shows in its row with who and when", async () => {
    const view = render(<PatientTimeline overview={await page()} requesters={STAFF} />);
    const day14 = tubeOf("D14");
    const form = within(day14).getByRole("form", { name: "Lipidomics request of D14" });
    // In view, in the tube's Lipidomics row (2026-12-16).
    expect(within(day14).getByRole("group", { name: "Lipidomics of D14" })).toContainElement(form);
    expect(form).toBeVisible();
    expect(within(form).getByRole("button", { name: "Request for Lipidomics" })).toHaveClass("button", "secondary");
    view.unmount();

    const visit = (await page()).visits.find(item => item.day === 14)!.id;
    const form14 = new FormData();
    form14.set("client", CEDAR.id); form14.set("patient", "SYN-002"); form14.set("visit", visit);
    expect(await redirected(requestLipidomicsAction({}, form14))).toEqual({ redirect: `/patients/SYN-002?client=example-cedar#visit-${visit}` });
    const stored = (await page()).visits.find(item => item.day === 14)!;
    expect(stored).toMatchObject({ requestedFor: ["lipidomics"], lipidomicsRequestedBy: "example-staff", lipidomicsRequestedAt: expect.any(String) });
    expect(stored.tubeToken).toBeUndefined();
    // Asking again changes nothing: the first who and when stay.
    await redirected(requestLipidomicsAction({}, form14));
    expect((await page()).visits.find(item => item.day === 14)).toMatchObject({ lipidomicsRequestedAt: stored.lipidomicsRequestedAt });

    render(<PatientTimeline overview={await page()} requesters={STAFF} />);
    const shown = tubeOf("D14");
    expect(within(shown).getByRole("group", { name: "Lipidomics of D14" })).toHaveTextContent(/Requested Demo Operator · /);
    expect(within(shown).queryByRole("button", { name: "Request for Lipidomics" })).toBeNull();
  });

  it("the action refuses another patient's tube or another client", async () => {
    const visit = (await page()).visits.find(item => item.day === 14)!.id;
    const form = new FormData();
    form.set("client", CEDAR.id); form.set("patient", "SYN-001"); form.set("visit", visit);
    expect(await requestLipidomicsAction({}, form)).toEqual({ error: "That visit is not a visit of this patient." });
    form.set("client", "not-a-client");
    expect(await requestLipidomicsAction({}, form)).toEqual({ error: "That visit is not valid." });
  });

  it("Receive a tube offers Lipidomics as the third choice under For, and it is stored with the receiver", async () => {
    const intake = await getClientIntake(CEDAR);
    render(<ReceiveTube client={CEDAR} orders={[]} patients={intake.patients} draws={intake.draws} receive={receiveTubeAction} requesters={STAFF} />);
    const group = screen.getByRole("group", { name: "What the tube is for" });
    expect(within(group).getAllByRole("checkbox").map(box => box.closest("label")!.textContent)).toEqual(["Behaviour Atlas", "Partner centre", "Lipidomics"]);
    fireEvent.click(within(group).getByLabelText("Lipidomics"));
    fireEvent.change(screen.getByLabelText("Label text"), { target: { value: "P-95" } });
    fireEvent.click(screen.getByRole("button", { name: "Use this ID" }));
    typeConditions();
    fireEvent.click(screen.getByLabelText(/Day pending/));
    fireEvent.click(screen.getByRole("button", { name: /^Confirm( |$)/ }));
    const done = (await screen.findByRole("heading", { name: "Tube saved" })).closest("section")!;
    expect(done).toHaveTextContent("Requested forLipidomics");
    expect((await getPatientOverview(CEDAR, "P-95"))!.visits[0]).toMatchObject({ requestedFor: ["lipidomics"], lipidomicsRequestedBy: "example-staff" });
  });

  it("the folded Order and request line names Lipidomics and still submits it once folded again", async () => {
    const receive = vi.fn().mockResolvedValue({ ok: true, message: "P-96 · day pending", tube: { patient: "P-96", day: null, patientCreated: true, visitCreated: true,
      visitId: "v-96", receivedOn: "2099-03-22", token: null, issue: null, requestedFor: ["lipidomics"], readBack: true, storedCode: "P-96" } });
    render(<ReceiveTube client={CEDAR} orders={[]} patients={[]} receive={receive} today="2099-03-22" />);
    const fold = screen.getByText("Order and request").closest("details")!;
    const line = fold.querySelector("summary")!;
    // Change opens the block; Lipidomics is its third choice under For.
    fireEvent.click(within(line).getByText("Order and request"));
    expect(fold).toHaveAttribute("open");
    fireEvent.click(within(fold).getByRole("checkbox", { name: "Lipidomics" }));
    // Folded again: the one line says it, and the request goes with Confirm.
    fireEvent.click(within(line).getByText("Order and request"));
    expect(fold).not.toHaveAttribute("open");
    expect(within(line).getByText("No order · For Lipidomics · Received today")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Label text"), { target: { value: "P-96" } });
    fireEvent.click(screen.getByRole("button", { name: "Use this ID" }));
    typeConditions();
    fireEvent.click(screen.getByLabelText(/Day pending/));
    fireEvent.click(screen.getByRole("button", { name: /^Confirm( |$)/ }));
    await waitFor(() => expect(receive).toHaveBeenCalledTimes(1));
    expect(receive.mock.calls[0][0]).toMatchObject({ client: CEDAR.id, patient: "P-96", day: null, requestedFor: ["lipidomics"], partnerRecipient: null });
    expect(fold).not.toHaveAttribute("open");
    expect(await screen.findByRole("heading", { name: "Tube saved" })).toBeInTheDocument();
  });

  it("is named Lipidomics after the others in Requested for", () => {
    expect(requestedForLabel(["behaviour_atlas", "lipidomics", "partner_centre"], "Synthetic centre")).toBe("Behaviour Atlas · Partner centre (Synthetic centre) · Lipidomics");
  });
});

describe("live path", () => {
  const V1 = "10000000-0000-4000-8000-000000000001", V2 = "10000000-0000-4000-8000-000000000002";
  type Mark = { id: string; visit_id: string; seq: number; excluded: boolean; reason: string | null; note: string; created_by: string; created_at: string; note_for_atlas?: boolean };
  const live = (extra: Mark[] = [], maxRows?: number) => {
    vi.mocked(getEnvironment).mockReturnValue({ mock: false, url: "https://example.test", anonKey: "synthetic" });
    const rpc = vi.fn().mockResolvedValue({ data: null, error: null });
    const tables = fakePostgrest({
      patient: [{ id: "p-1", client_id: "c-1", code: "SYN-001", archived_at: null, status: "pending_clinical" }, { id: "p-2", client_id: "c-1", code: "SYN-002", archived_at: null }],
      visit: [{ id: V1, patient_id: "p-1", client_id: "c-1", day: 0, label: null, order_id: null, archived_at: null, requested_for: ["behaviour_atlas", "lipidomics"],
        tube_token: "T-B2C4D", tube_issue: "00000000-0000-4000-8000-000000000051", lipidomics_requested_by: "u-1", lipidomics_requested_at: "2099-03-01T15:00:00Z" },
      { id: V2, patient_id: "p-2", client_id: "c-1", archived_at: null }],
      visit_atlas_exclusion: [
        { id: "x-2", visit_id: V1, seq: 2, excluded: false, reason: null, note: "Synthetic second note", created_by: "u-2", created_at: "2099-03-03T15:00:00Z" },
        { id: "x-1", visit_id: V1, seq: 1, excluded: true, reason: "withdrawn", note: "Synthetic first note", created_by: "u-1", created_at: "2099-03-02T15:00:00Z" },
        ...extra,
      ],
      sample: [], order: [], study: [], sample_destination: [],
    }, {}, { maxRows });
    vi.mocked(createAdminClient).mockResolvedValue({ schema: () => ({ rpc, from: tables.from }) } as never);
    return { rpc };
  };

  it("reads the Lipidomics who and when and each tube's exclusion history, oldest first", async () => {
    live();
    const overview = (await getPatientOverview({ id: "c-1", name: "Synthetic client" }, "SYN-001"))!;
    expect(overview.visits[0]).toMatchObject({ requestedFor: ["behaviour_atlas", "lipidomics"], lipidomicsRequestedBy: "u-1", lipidomicsRequestedAt: "2099-03-01T15:00:00Z",
      atlasExclusions: [
        { seq: 1, excluded: true, reason: "withdrawn", note: "Synthetic first note", by: "u-1", at: "2099-03-02T15:00:00Z" },
        { seq: 2, excluded: false, reason: null, note: "Synthetic second note", by: "u-2", at: "2099-03-03T15:00:00Z" },
      ] });
  });

  it("ASTR1: reads whether each mark's note is sent to the Atlas (note_for_atlas)", async () => {
    live([{ id: "x-3", visit_id: V1, seq: 3, excluded: true, reason: "other", note: "Synthetic third note", created_by: "u-1", created_at: "2099-03-04T15:00:00Z", note_for_atlas: false },
      { id: "x-4", visit_id: V1, seq: 4, excluded: false, reason: null, note: "Synthetic fourth note", created_by: "u-1", created_at: "2099-03-05T15:00:00Z", note_for_atlas: false },
      { id: "x-5", visit_id: V1, seq: 5, excluded: true, reason: "other", note: "Synthetic fifth note", created_by: "u-1", created_at: "2099-03-06T15:00:00Z", note_for_atlas: true }]);
    const history = (await getPatientOverview({ id: "c-1", name: "Synthetic client" }, "SYN-001"))!.visits[0].atlasExclusions!;
    expect(history.slice(2).map(item => [item.seq, item.noteForAtlas])).toEqual([[3, false], [4, false], [5, true]]);
  });

  it("ASTR7: reads the current revision and the first one the Atlas has not read (admin.atlas_registry_lag)", async () => {
    const { rpc } = live();
    rpc.mockResolvedValueOnce({ data: { revision: 4102444800500, first_pending: 4102444800100 }, error: null });
    expect(await getAtlasRegistryLag(4102444800000)).toEqual({ revision: 4102444800500, firstPending: 4102444800100 });
    expect(rpc).toHaveBeenLastCalledWith("atlas_registry_lag", { p_read: 4102444800000 });
    rpc.mockResolvedValueOnce({ data: { revision: "4102444800500", first_pending: null }, error: null });
    expect(await getAtlasRegistryLag(null)).toEqual({ revision: 4102444800500, firstPending: null });
    expect(rpc).toHaveBeenLastCalledWith("atlas_registry_lag", { p_read: null });
    rpc.mockResolvedValueOnce({ data: { revision: 4102444800500, first_pending: "soon" }, error: null });
    expect(await getAtlasRegistryLag(4102444800000)).toEqual({ revision: 4102444800500, firstPending: null });
    rpc.mockResolvedValueOnce({ data: null, error: { code: "42501", message: "Only lab staff read the Atlas registry revision" } });
    expect(await getAtlasRegistryLag(4102444800000)).toBeNull();
    rpc.mockResolvedValueOnce({ data: { revision: -1, first_pending: null }, error: null });
    expect(await getAtlasRegistryLag(4102444800000)).toBeNull();
  });

  it("5. reads the history page by page in seq order: more rows than one answer holds cannot hide the latest mark", async () => {
    // Seq 3 to 1005 (PostgREST answers 1000 rows at most, its default max-rows), written latest first, with clocks
    // that run backwards: neither the insertion order nor created_at decides the current mark.
    const LAST = 1005;
    const extra = Array.from({ length: LAST - 2 }, (_, i) => LAST - i).map(seq => ({ id: `x-${seq}`, visit_id: V1, seq, excluded: seq % 2 === 1,
      reason: seq % 2 === 1 ? "other" : null, note: `Synthetic note ${seq}`, created_by: "u-1", created_at: new Date(Date.UTC(2099, 0, 1) - seq * 60_000).toISOString() }));
    live(extra, 1000);
    const all = Array.from({ length: LAST }, (_, i) => i + 1);
    const overview = (await getPatientOverview({ id: "c-1", name: "Synthetic client" }, "SYN-001"))!;
    const history = overview.visits[0].atlasExclusions!;
    expect(history.map(item => item.seq)).toEqual(all);
    expect(currentExclusion(history)).toMatchObject({ seq: LAST, excluded: true, note: `Synthetic note ${LAST}` });
    // The re-read after "already excluded" pages the same way.
    expect((await getAtlasExclusionHistory("c-1", "SYN-001", V1)).map(item => item.seq)).toEqual(all);
    // The current mark is the highest seq, whatever the order of the list.
    expect(currentExclusion([...history].reverse())).toMatchObject({ seq: LAST });
  });

  it("3. the action answers 'already excluded' with the stored marks, read again", async () => {
    const { rpc } = live();
    vi.mocked(getAppSession).mockResolvedValue({ ...demoSession, clients: [...demoSession.clients, { ...demoSession.clients[0], id: "c-1" }] });
    rpc.mockResolvedValueOnce({ data: null, error: { code: "55000", message: "This tube is already excluded from the Atlas" } });
    expect(await saveAtlasExclusionAction({ client: "c-1", patient: "SYN-001", visit: V1, excluded: true, reason: "other", note: "A synthetic note" })).toEqual({
      ok: false, error: "This tube is already excluded from the Atlas", history: [
        { seq: 1, excluded: true, reason: "withdrawn", note: "Synthetic first note", by: "u-1", at: "2099-03-02T15:00:00Z" },
        { seq: 2, excluded: false, reason: null, note: "Synthetic second note", by: "u-2", at: "2099-03-03T15:00:00Z" },
      ] });
  });

  it("calls set_visit_atlas_exclusion and request_visit_lipidomics for the page's own tube, and passes on the refusal", async () => {
    const { rpc } = live();
    rpc.mockResolvedValueOnce({ data: { seq: 3, excluded: true, reason: "other", note: "A synthetic note", created_by: "u-1", created_at: "2099-03-04T15:00:00Z" }, error: null });
    expect(await setAtlasExclusion("c-1", "syn-001", V1, { excluded: true, reason: "other", note: " A synthetic note " }, "ignored-live"))
      .toEqual({ seq: 3, excluded: true, reason: "other", note: "A synthetic note", by: "u-1", at: "2099-03-04T15:00:00Z", noteForAtlas: false });
    expect(rpc).toHaveBeenCalledWith("set_visit_atlas_exclusion", { p_visit_id: V1, p_excluded: true, p_reason: "other", p_note: " A synthetic note ", p_note_for_atlas: false });
    // Round 2 (ASTR1): only the person's explicit choice asks the database to show the note.
    rpc.mockResolvedValueOnce({ data: { seq: 4, excluded: true, reason: "other", note: "A synthetic note", created_by: "u-1", created_at: "2099-03-05T15:00:00Z", note_for_atlas: true }, error: null });
    expect(await setAtlasExclusion("c-1", "SYN-001", V1, { excluded: true, reason: "other", note: "A synthetic note", noteForAtlas: true }, "u-1"))
      .toMatchObject({ seq: 4, noteForAtlas: true });
    expect(rpc).toHaveBeenLastCalledWith("set_visit_atlas_exclusion", { p_visit_id: V1, p_excluded: true, p_reason: "other", p_note: "A synthetic note", p_note_for_atlas: true });
    rpc.mockResolvedValueOnce({ data: null, error: { code: "55000", message: "This tube is already excluded from the Atlas" } });
    await expect(setAtlasExclusion("c-1", "SYN-001", V1, { excluded: true, reason: "other", note: "A synthetic note" }, "u-1")).rejects.toThrow("This tube is already excluded from the Atlas");
    await requestLipidomics("c-1", "SYN-001", V1, "ignored-live");
    expect(rpc).toHaveBeenLastCalledWith("request_visit_lipidomics", { p_visit_id: V1 });
    rpc.mockClear();
    await expect(setAtlasExclusion("c-1", "SYN-001", V2, { excluded: true, reason: "other", note: "A synthetic note" }, "u-1")).rejects.toThrow("That visit is not a visit of this patient.");
    await expect(requestLipidomics("c-1", "SYN-001", V2, "u-1")).rejects.toThrow("That visit is not a visit of this patient.");
    await expect(setAtlasExclusion("c-1", "SYN-001", V1, { excluded: true, reason: "other", note: "short" }, "u-1")).rejects.toThrow("Write a note of at least 10 characters");
    expect(rpc).not.toHaveBeenCalled();
  });
});

// Review of 0075, ASTR1 (0076): an exclusion's note is now shown to the Atlas, so a note with an email address is refused
// here as the database refuses it (admin.looks_like_email_address), word for word, without repeating the note.
describe("ASTR1: a note never carries an email address", () => {
  it("refuses an address (also with a full-width @) and keeps an @ that is not one", () => {
    for (const note of ["Ask someone@example.test about it", "Ask someone＠example.test about it", "mail:a.b@lab.example.test"]) {
      expect(exclusionNoteProblem(note), note).toBe("A note must not contain an email address");
    }
    for (const note of ["Stored @ 4C for two days", "Two tubes @4C overnight", "Ratio 2@3 is fine here"]) expect(exclusionNoteProblem(note), note).toBeNull();
  });
});

// ASTR1 (0076): a mark written before 0076 keeps its note in the Admin (note_for_atlas false): the Atlas gets the reason
// and the time only, and the page says so under that mark; a mark written for the Atlas says nothing more.
describe("ASTR1: the page says when the Atlas does not get the note", () => {
  const INTERNAL = "The Atlas gets the reason and the time, not this note: it stays in the Admin.";
  it("under an old exclusion, and not under one written for the Atlas", async () => {
    const base = await page();
    const withMarks = (noteForAtlas: boolean) => ({ ...base, visits: base.visits.map(visit => visit.day !== 7 ? visit : { ...visit, atlasExclusions: [
      { seq: 1, excluded: true, reason: "other" as const, note: "Synthetic lab-only note", by: "example-staff", at: "2099-03-09T15:00:00Z", noteForAtlas },
    ] }) });
    const view = render(<PatientTimeline overview={withMarks(false)} requesters={STAFF} />);
    expect(within(tubeOf("D7")).getByRole("group", { name: "Atlas exclusion of D7" })).toHaveTextContent(INTERNAL);
    view.unmount();
    render(<PatientTimeline overview={withMarks(true)} requesters={STAFF} />);
    expect(within(tubeOf("D7")).getByRole("group", { name: "Atlas exclusion of D7" })).not.toHaveTextContent(INTERNAL);
  });
});

// Round 2 (0077, ASTR1): the note reaches the Atlas only when the person ticks "Show this note in the Atlas"; an older
// Admin's call never publishes it, and an inclusion's note is never for the Atlas.
describe("ASTR1 round 2: showing the note in the Atlas is an explicit choice", () => {
  it("ticked: the confirmation says the Atlas shows the note and the call asks for it; the saved mark says nothing more", async () => {
    const save = vi.fn().mockResolvedValue({ ok: true, seq: 1, excluded: true, reason: "other", note: "Synthetic public note", by: "example-staff", at: "2099-03-09T15:00:00Z", noteForAtlas: true });
    render(<PatientTimeline overview={await page()} requesters={STAFF} saveExclusion={save} />);
    const day7 = openEdit(tubeOf("D7"));
    fireEvent.click(within(day7).getByRole("button", { name: "Exclude from the Atlas" }));
    fireEvent.click(within(day7).getByLabelText("Other"));
    fireEvent.change(within(day7).getByLabelText("Note"), { target: { value: "Synthetic public note" } });
    fireEvent.click(within(day7).getByLabelText("Show this note in the Atlas"));
    fireEvent.click(within(day7).getByRole("button", { name: "Continue" }));
    expect(within(day7).getByRole("group", { name: "Confirm the exclusion of D7" })).toHaveTextContent("the Atlas shows the reason and the note as a warning on this tube");
    fireEvent.click(within(day7).getByRole("button", { name: "Exclude" }));
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ excluded: true, noteForAtlas: true }));
    const mark = await within(day7).findByRole("group", { name: "Atlas exclusion of D7" });
    await within(mark).findByText("Excluded from the Atlas: Other");
    expect(mark).not.toHaveTextContent("The Atlas gets the reason and the time, not this note");
  });

  it("not ticked: the saved mark says its note stays in the Admin; the demo keeps the choice; an inclusion never publishes", async () => {
    const save = vi.fn().mockResolvedValue({ ok: true, seq: 1, excluded: true, reason: "other", note: "Synthetic lab note", by: "example-staff", at: "2099-03-09T15:00:00Z", noteForAtlas: false });
    render(<PatientTimeline overview={await page()} requesters={STAFF} saveExclusion={save} />);
    const day7 = openEdit(tubeOf("D7"));
    fireEvent.click(within(day7).getByRole("button", { name: "Exclude from the Atlas" }));
    fireEvent.click(within(day7).getByLabelText("Other"));
    fireEvent.change(within(day7).getByLabelText("Note"), { target: { value: "Synthetic lab note" } });
    fireEvent.click(within(day7).getByRole("button", { name: "Continue" }));
    fireEvent.click(within(day7).getByRole("button", { name: "Exclude" }));
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ excluded: true, noteForAtlas: false }));
    const mark = await within(day7).findByRole("group", { name: "Atlas exclusion of D7" });
    await waitFor(() => expect(mark).toHaveTextContent("The Atlas gets the reason and the time, not this note: it stays in the Admin."));
    expect(exclusionProblem({ excluded: false, reason: null, note: "Synthetic inclusion note", noteForAtlas: true })).toBe("The note of an inclusion stays in the Admin");
  });
});
