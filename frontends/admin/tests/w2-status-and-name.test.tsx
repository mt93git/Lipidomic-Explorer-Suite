// 0069 (campaign "sample sync risks", W2): the sync's status line says in amber when the last good read is old (risk 14)
// or the last read stopped at the row limit (risk 23); the invitation form asks for the person's name (F10).
// Synthetic data only.
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SyncStatusLine } from "@/components/clinical-source-card";
import type { SyncState } from "@/lib/clinical-source";

vi.mock("next/headers", () => ({ cookies: vi.fn(), headers: vi.fn() }));
vi.mock("@/app/(workspace)/clients/actions", () => ({ setClinicalSourceAction: vi.fn() }));
vi.mock("@/app/invite/[token]/actions", () => ({ acceptInvitationAction: vi.fn(async () => ({})), acceptMyInvitationAction: vi.fn(async () => ({})) }));

const source = { clientId: "example-cedar", kind: "hospital_workbook" as const, site: "https://example.sharepoint.com/sites/synthetic", fileId: "0a1b2c3d-0000-4000-8000-000000000001", enabled: true, setAt: null };
const now = Date.parse("2099-03-22T12:00:00Z");

describe("the sync's status line", () => {
  it("adds the amber notes after the line, and none while the last good read is recent", () => {
    const old: SyncState = { source, checkedAt: "2099-03-22T08:00:00Z", refusedSince: null, syncAppliedAt: null, rowsTruncated: true };
    const { unmount } = render(<SyncStatusLine state={old} now={now} testId="status" />);
    const line = screen.getByTestId("status");
    expect(line).toHaveTextContent(/^Synced automatically every hour · last sync .* · no change/);
    const notes = within(line).getAllByText(/Last good read|Only the first/);
    expect(notes.map(note => note.textContent)).toEqual(["Last good read more than 2 hours ago", "Only the first 5000 rows of the workbook were read"]);
    for (const note of notes) expect(note).toHaveAttribute("data-tone", "wait");
    unmount();
    render(<SyncStatusLine state={{ ...old, checkedAt: "2099-03-22T11:30:00Z", rowsTruncated: false }} now={now} testId="status" />);
    expect(within(screen.getByTestId("status")).queryByText(/Last good read|Only the first/)).toBeNull();
  });
});

describe("the invitation form", () => {
  it("asks for the person's name, required, before the password", async () => {
    const { AcceptForm } = await import("@/app/invite/[token]/accept-form");
    render(<AcceptForm token={"a".repeat(64)} email="robin@larch.example.test" minPassword={12} />);
    const name = screen.getByLabelText("Your name");
    expect(name).toBeRequired();
    expect(name).toHaveAttribute("name", "name");
    expect(name).toHaveAttribute("maxLength", "120");
    expect(name.compareDocumentPosition(screen.getByLabelText("Password")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
