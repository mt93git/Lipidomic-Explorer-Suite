// P2 of the sweep's proposals (the project owner, 2026-12-05: "ok hazlo"): a moment of satisfaction at the end of a
// daily task. The last signature a release needs and a batch marked acquired end in a short line beside the saved
// drawing, announced to screen readers, gone when you move on (it lives in the URL of that one page). No confetti, no
// streaks (research criteria C18, C19). Synthetic data only.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Moment } from "@/components/moment";

const read = (file: string) => readFileSync(resolve(process.cwd(), file), "utf8");

describe("P2: a moment of satisfaction", () => {
  it("is a status line beside the saved drawing", () => {
    render(<Moment title="Batch acquired.">Its orders are at Acquired.</Moment>);
    const line = screen.getByRole("status");
    expect(line).toHaveClass("notice", "success", "moment");
    expect(line).toHaveTextContent("Batch acquired. Its orders are at Acquired.");
    expect(line.querySelector('[data-spot="saved"]')).not.toBeNull();
  });
  it("ends the last signature a release needs (met), and a batch marked acquired", () => {
    const release = read("src/app/(workspace)/release/[id]/page.tsx");
    expect(release).toMatch(/if \(query\.signed && met\) return <Moment title=\{`Signature recorded on dataset v\$\{dataset\.version\}\.`\}>/);
    expect(read("src/app/(workspace)/batch-run/[name]/page.tsx")).toMatch(/\{acquired && <Moment title="Batch acquired\.">/);
  });
  it("draws the moment at 96 px beside its text (72 px on a phone), without the tick character", () => {
    const css = read("src/app/globals.css");
    expect(css).toMatch(/\n\.notice\.moment \{ display: grid; grid-template-columns: 96px minmax\(0, 1fr\);/);
    expect(css).toMatch(/\n\.notice\.success\.moment::before \{ content: none; \}/);
  });
});
