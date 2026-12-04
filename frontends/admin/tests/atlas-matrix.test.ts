import { describe, expect, it } from "vitest";
import { atlasSkipMessage, atlasSkipReason, atlasSkips, decodeAtlasSkips, encodeAtlasSkips, goesToAtlasByMatrix } from "@/lib/atlas-matrix";

describe("goesToAtlasByMatrix", () => {
  it.each([
    ["Neutrophils (live)", true], ["live neutrophils", true], ["neutrophils live", true],
    ["live PMN", true], ["  LIVE   PMNs ", true], ["Live-neutrophils", true],
    ["neutrophils", false], ["PMN", false], ["plasma", false], ["live monocytes", false],
    ["non-live neutrophils", false], ["plasma with live neutrophils", false], ["", false], [null, false],
  ])("classifies %s as %s", (matrix, expected) => {
    expect(goesToAtlasByMatrix(matrix)).toBe(expected);
  });
});

// 0051: auto_mark_atlas_samples returns {marked, skipped: [{sample_id, reason}]}; the registry says why each live
// neutrophil sample's visit was not requested for the Atlas. Synthetic sample codes only.
describe("why the automatic path did not request the Atlas", () => {
  const codes = new Map([["x-1", "ORD061-S001"], ["x-2", "ORD061-S002"], ["x-3", "ORD061-S003"], ["x-4", "ORD061-S004"]]);
  const skipped = [
    { sample_id: "x-3", reason: "The patient code is not an Atlas bridge code" },
    { sample_id: "x-1", reason: "The patient code is not an Atlas bridge code" },
    { sample_id: "x-2", reason: "Enter a valid reception date before requesting the Atlas" },
    { sample_id: "x-4", reason: "The Atlas visit day must be between 0 and 999" },
    { sample_id: "x-9", reason: "The patient code is not an Atlas bridge code" }, // not one of the order's samples
  ];

  it("names each sample with the database's reason", () => {
    expect(atlasSkips(skipped, codes)).toEqual([
      { sampleCode: "ORD061-S001", reason: "code" }, { sampleCode: "ORD061-S002", reason: "date" },
      { sampleCode: "ORD061-S003", reason: "code" }, { sampleCode: "ORD061-S004", reason: "day" },
    ]);
    expect(atlasSkipReason("something new")).toBe("other");
  });

  it("travels in the registry's address and comes back the same, refusing anything else", () => {
    const skips = atlasSkips(skipped, codes);
    const param = encodeAtlasSkips(skips);
    expect(param).toBe("code.ORD061-S001,date.ORD061-S002,code.ORD061-S003,day.ORD061-S004");
    expect(decodeAtlasSkips(param)).toEqual(skips);
    expect(decodeAtlasSkips("code.ORD061-S001,bogus.ORD061-S002,code.<script>,other.ORD061-S005")).toEqual([
      { sampleCode: "ORD061-S001", reason: "code" }, { sampleCode: "ORD061-S005", reason: "other" },
    ]);
    expect(decodeAtlasSkips(undefined)).toEqual([]);
    expect(decodeAtlasSkips(["code.ORD061-S001"])).toEqual([]);
  });

  it("keeps at most 50 samples in the address and says how many more there were", () => {
    const many = Array.from({ length: 53 }, (_, i) => ({ sampleCode: `ORD061-S${String(i + 1).padStart(3, "0")}`, reason: "code" as const }));
    const decoded = decodeAtlasSkips(encodeAtlasSkips(many));
    expect(decoded).toHaveLength(51);
    expect(decoded[50]).toEqual({ sampleCode: null, reason: "more", count: 3 });
    expect(atlasSkipMessage(decoded)).toMatch(/and 3 more$/);
  });

  // Review A14: 50 samples refused for their code and the 51st for its date: the date's reason must survive the limit.
  it("keeps every distinct reason in the address, however many samples come before it", () => {
    const code = (i: number) => `ORD061-S${String(i).padStart(3, "0")}`;
    const many = [
      ...Array.from({ length: 50 }, (_, i) => ({ sampleCode: code(i + 1), reason: "code" as const })),
      { sampleCode: code(51), reason: "date" as const }, { sampleCode: code(52), reason: "day" as const }, { sampleCode: code(53), reason: "other" as const },
    ];
    const decoded = decodeAtlasSkips(encodeAtlasSkips(many));
    expect(decoded).toHaveLength(51);
    expect(decoded.filter(line => line.sampleCode !== null).map(line => line.reason).filter((reason, i, all) => all.indexOf(reason) === i).sort()).toEqual(["code", "date", "day", "other"]);
    const message = atlasSkipMessage(decoded)!;
    expect(message).toMatch(/^53 live neutrophil samples not requested for the Atlas: /);
    expect(message).toContain("the visit has no reception date (ORD061-S051)");
    expect(message).toContain("the visit day is not between 0 and 999 (ORD061-S052)");
    expect(message).toContain("the database refused the request (ORD061-S053)");
    expect(message).toMatch(/and 3 more$/);
  });

  it("says why, grouped by reason, or nothing when every sample was requested", () => {
    expect(atlasSkipMessage([])).toBeNull();
    expect(atlasSkipMessage(atlasSkips(skipped, codes))).toBe(
      "4 live neutrophil samples not requested for the Atlas: the patient code is not an Atlas bridge code (ORD061-S001, ORD061-S003); "
      + "the visit has no reception date (ORD061-S002); the visit day is not between 0 and 999 (ORD061-S004)");
    expect(atlasSkipMessage([{ sampleCode: "ORD061-S005", reason: "other" }])).toBe(
      "1 live neutrophil sample not requested for the Atlas: the database refused the request (ORD061-S005)");
  });
});
