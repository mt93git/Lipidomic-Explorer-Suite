// P1 of the sweep's proposals (the project owner, 2026-12-05: "ok hazlo"): the three illustrations on four more empty
// or finished screens, one per screen, with the text under it (research criteria C13 and C14). Datasets with none
// built and with no match, the Audit log with nothing yet and with no match, Batch builder with nothing to plan, and QC
// review with nothing left ("All reviewed"). Synthetic data only.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (file: string) => readFileSync(resolve(process.cwd(), file), "utf8").replace(/\r\n/g, "\n");

describe("P1: illustrations on four more screens", () => {
  it("Datasets: the empty rack when none is built, the plate and magnifier when nothing matches", () => {
    const page = read("src/app/(workspace)/datasets/page.tsx");
    expect(page).toMatch(/<div className="empty-state"><Spot name=\{all\.length \|\| processing\.length \? "nomatch" : "empty"\} \/><p>/);
  });
  it("Audit log: the empty rack when nothing is recorded, the plate when a filter finds nothing", () => {
    expect(read("src/app/(workspace)/audit-log/page.tsx")).toMatch(/<div className="empty-state"><Spot name=\{filtered \|\| filters\.before \? "nomatch" : "empty"\} \/><p>/);
  });
  it("Batch builder: the empty rack when no sample waits for a batch", () => {
    expect(read("src/app/(workspace)/batch-builder/page.tsx")).toMatch(/\{!samples\.length \? <div className="empty-state">\n {6}<Spot name="empty" \/>/);
  });
  it("QC review: All reviewed, with the saved tube, when no order waits", () => {
    expect(read("src/app/(workspace)/qc-review/page.tsx")).toMatch(/<div className="empty-state"><Spot name="saved" \/><strong>All reviewed<\/strong><p>No order is at Processed or QC reviewed\./);
  });
});
