import { describe, expect, it } from "vitest";
import { formatSampleLabel, parsePatientId, parseSampleLabel, readSampleLabel } from "@/lib/sample-label";

describe("sample label reader", () => {
  it.each([
    ["Yale-003-D5", "Yale-003", 5, undefined],
    ["YALE 003 D5", "Yale-003", 5, undefined],
    ["Yale-003 Day 5", "Yale-003", 5, undefined],
    ["  yale_003-day-05\r\n", "Yale-003", 5, undefined],
    ["Yale003D5", "Yale-003", 5, undefined],
    ["Yale–003–D0", "Yale-003", 0, undefined],
    ["Yale-003-D5-T2", "Yale-003", 5, 2],
    ["YALE 003 DAY 12 tube 4", "Yale-003", 12, 4],
    ["Yale-003-D5 #3", "Yale-003", 5, 3],
  ])("reads %j as %s day %i", (text, patient, day, tube) => {
    expect(parseSampleLabel(text)).toEqual({ patient, day, raw: text, ...(tube === undefined ? {} : { tube }) });
  });

  it.each([
    ["Yale-003", /no day/i, undefined],
    ["Yale-003-D", /day without a number/i, undefined],
    ["Yale-003-D5 extra", /after the label/i, "Yale-003"],
    ["Sample: Yale-003-D5", /inside other text/i, "Yale-003"],
    ["003-D5", /patient/i, undefined],
    ["", /empty/i, undefined],
  ])("does not guess on %j but explains the near-miss", (text, message, suggested) => {
    const read = readSampleLabel(text);
    expect(read.label).toBeNull();
    expect(read.nearMisses.length).toBeGreaterThan(0);
    expect(read.nearMisses[0].message).toMatch(message);
    expect(read.nearMisses[0].suggestion?.patient).toBe(suggested);
    expect(parseSampleLabel(text)).toBeNull();
  });

  it("formats what was read for the confirm step and maps patient IDs with or without a day", () => {
    expect(formatSampleLabel({ patient: "Yale-003", day: 5, raw: "x" })).toBe("Patient Yale-003 · Day 5");
    expect(formatSampleLabel({ patient: "Yale-003", day: 5, tube: 2, raw: "x" })).toBe("Patient Yale-003 · Day 5 · Tube 2");
    expect(parsePatientId("YALE 003")).toEqual({ patient: "Yale-003" });
    expect(parsePatientId("Yale-003-D5")).toEqual({ patient: "Yale-003", day: 5 });
    expect(parsePatientId("Yale 003 notes")).toBeNull();
  });
});
