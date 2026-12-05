// P5 of the sweep's proposals (the project owner, 2026-12-05: "ok hazlo"): numbers that line up. Every table uses
// tabular figures; counts are right-aligned (research criterion C11: IBM Carbon and GOV.UK tables). Synthetic data only.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (file: string) => readFileSync(resolve(process.cwd(), file), "utf8");

describe("P5: numbers that line up", () => {
  it("every table in a page uses tabular figures, and a num cell is right-aligned", () => {
    const css = read("src/app/globals.css");
    expect(css).toMatch(/\nmain table \{ font-variant-numeric: tabular-nums; \}/);
    expect(css).toMatch(/\nth\.num, td\.num \{ text-align: right; font-variant-numeric: tabular-nums; \}/);
  });
  it("the counts the sweep found left-aligned are right-aligned: QC review, Instruments, the sequence", () => {
    const qc = read("src/app/(workspace)/qc-review/page.tsx");
    expect(qc).toMatch(/<th scope="col" className="num">Samples<\/th><th scope="col" className="num">Exclusions<\/th>/);
    expect(qc).toMatch(/<td className="num">\{order\.sampleCount\}<\/td>/);
    expect(qc).toMatch(/<td className="num">\{order\.exclusionCount \|\|/);
    const instruments = read("src/app/(workspace)/instruments-panels/page.tsx");
    expect(instruments).toMatch(/<th scope="col" className="num">Active panels<\/th>/);
    expect(instruments).toMatch(/<td className="num">\{instrument\.activePanels\}<\/td>/);
    const sequence = read("src/components/sequence-table.tsx");
    expect(sequence).toMatch(/<th scope="col" className="num">Seq<\/th>/);
    expect(sequence).toMatch(/<td className="mono num">\{row\.seq\}<\/td>/);
  });
});
