// @vitest-environment node
// readPaged (data/study-intake.ts; second review of 2026-12-05, finding 8): page by page until an empty page, and a
// backend that answers the same non-empty page again (by the rows' stable keys) fails loudly instead of growing the
// result for ever. Synthetic rows only.
import { describe, expect, it, vi } from "vitest";
import { readPaged } from "@/lib/data/study-intake";

vi.mock("next/headers", () => ({ cookies: vi.fn() }));

type Row = { id: string; n: number };
const rows = (from: number, to: number): Row[] => Array.from({ length: to - from }, (_, i) => ({ id: `r${from + i}`, n: from + i }));
// A query whose range() answers `page(from, to)`; counts the calls.
function query(page: (from: number, to: number) => Row[]) {
  const calls: [number, number][] = [];
  return { calls, make: () => ({ range: async (from: number, to: number) => { calls.push([from, to]); return { data: page(from, to), error: null }; } }) };
}

describe("readPaged", () => {
  it("reads past a server cap shorter than the page asked, until an empty page", async () => {
    const all = rows(0, 5);
    const q = query((from) => all.slice(from, from + 2)); // the server answers 2 rows at most
    expect((await readPaged<Row>(q.make)).map(row => row.id)).toEqual(["r0", "r1", "r2", "r3", "r4"]);
    expect(q.calls.map(([from]) => from)).toEqual([0, 2, 4, 5]);
  });
  it("fails loudly when the backend answers the same non-empty page twice", async () => {
    const q = query(() => rows(0, 2)); // ignores the range
    await expect(readPaged<Row>(q.make)).rejects.toThrow(/same page twice/);
    expect(q.calls.length).toBe(2);
  });
  it("also when a later page repeats an earlier one (rows without an id compare by their content)", async () => {
    const pages = [[{ code: "a" }, { code: "b" }], [{ code: "c" }], [{ code: "a" }, { code: "b" }]];
    let i = 0;
    const make = () => ({ range: async () => ({ data: pages[Math.min(i++, pages.length - 1)], error: null }) });
    await expect(readPaged<{ code: string }>(make)).rejects.toThrow(/same page twice/);
  });
});
