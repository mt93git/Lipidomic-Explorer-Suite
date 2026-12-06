import { describe, expect, it } from "vitest";
import { seedDemoStudies } from "@/lib/study";
import { ATLAS_PATTERN, atlasCode, markDemoAtlas } from "@/lib/study-view";

// The Behaviour Atlas code of a draw (0044): "<patient pseudonym>-D<day>", computed, never typed. Synthetic pseudonyms.
describe("Atlas code", () => {
  it("is the pseudonym, -D and the day, and matches the Atlas pattern", () => {
    expect(atlasCode("Yale-012", 5)).toEqual({ code: "Yale-012-D5", error: null });
    expect(atlasCode(" SYN-001 ", 0)).toEqual({ code: "SYN-001-D0", error: null });
    expect(ATLAS_PATTERN.test("Yale-012-D5")).toBe(true);
  });

  // Review A15: only a BRIDGE CODE gives an Atlas code (0051 refuses the request otherwise): never the donor prefix D,
  // a code without its hyphen, a record-number-like code, or a day above 999.
  it("is never presented for a code that is not a bridge code, or a day above 999", () => {
    // 0064: un donante guardado D-92 o d-92 se envía como Donor-92 (legacy-donor-atlas-label.test.tsx).
    for (const code of ["D-92", "d-92"]) expect(atlasCode(code, 7)).toEqual({ code: "Donor-92-D7", error: null });
    for (const code of ["Syn007", "ABCDEFGHIJKLM-1"]) {
      const result = atlasCode(code, 7);
      expect(result.error).toMatch(/not an Atlas bridge code/);
      expect(result.error).not.toBeNull();
    }
    expect(atlasCode("SYN-001", 1000).error).toMatch(/between 0 and 999/);
    expect(atlasCode("SYN-001", 999)).toEqual({ code: "SYN-001-D999", error: null });
  });

  it("refuses a pseudonym that is not letters then digits, and says why", () => {
    expect(atlasCode("P1_A", 7)).toEqual({ code: "P1_A-D7", error: expect.stringMatching(/pseudonym P1_A is not letters then digits/) });
    expect(atlasCode("012", 7).error).toMatch(/not letters then digits/);
    expect(atlasCode("", 7)).toEqual({ code: null, error: expect.stringMatching(/No patient pseudonym/) });
  });

  it("refuses a missing or negative day", () => {
    expect(atlasCode("SYN-001", null)).toEqual({ code: null, error: expect.stringMatching(/No study day/) });
    expect(atlasCode("SYN-001", undefined).error).toMatch(/No study day/);
    expect(atlasCode("SYN-001", -3)).toEqual({ code: "SYN-001-D-3", error: expect.stringMatching(/no days before 0/) });
  });

  it("the demo marks two samples; a sample on no visit cannot be marked, unmarking always works", () => {
    const seed = seedDemoStudies();
    expect(seed.atlas).toEqual(["ORD044-S001", "ORD044-S007"]);
    expect(markDemoAtlas(seed, "ORD057-S009", true)).toEqual({ error: expect.stringMatching(/not linked to a visit/) });
    const marked = markDemoAtlas(seed, "ORD057-S001", true);
    expect("state" in marked && marked.state.atlas).toEqual(["ORD044-S001", "ORD044-S007", "ORD057-S001"]);
    const unmarked = markDemoAtlas(seed, "ORD044-S001", false);
    expect("state" in unmarked && unmarked.state.atlas).toEqual(["ORD044-S007"]);
  });
});
