import { describe, expect, it } from "vitest";
import { goesToAtlasByMatrix } from "@/lib/atlas-matrix";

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
