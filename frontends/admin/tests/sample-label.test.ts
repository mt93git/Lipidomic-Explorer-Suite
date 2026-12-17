import { describe, expect, it } from "vitest";
import { formatSampleLabel, parsePatientId, parseSampleLabel, personDisplay, readSampleLabel } from "@/lib/sample-label";

describe("sample label reader", () => {
  it.each([
    ["Yale-003-D5", "Yale-003", 5, undefined],
    ["YALE 003 D5", "YALE-003", 5, undefined],
    ["Yale-003 Day 5", "Yale-003", 5, undefined],
    ["  yale_003-day-05\r\n", "yale-003", 5, undefined],
    ["Yale003D5", "Yale-003", 5, undefined],
    ["Yale–003–D0", "Yale-003", 0, undefined],
    ["Yale-003-D5-T2", "Yale-003", 5, 2],
    ["YALE 003 DAY 12 tube 4", "YALE-003", 12, 4],
    ["Yale-003-D5 #3", "Yale-003", 5, 3],
    // The tubes carry only the patient ID: the day is optional. The letters keep the case typed (SYN-002 stays SYN-002).
    ["Yale-012", "Yale-012", undefined, undefined],
    ["YALE012", "YALE-012", undefined, undefined],
    [" yale 012\n", "yale-012", undefined, undefined],
    ["SYN-002", "SYN-002", undefined, undefined],
    ["Yale-12345", "Yale-12345", undefined, undefined],
    ["Yale-012-T2", "Yale-012", undefined, 2],
  ])("reads %j as %s day %s", (text, patient, day, tube) => {
    expect(parseSampleLabel(text)).toEqual({ patient, raw: text, ...(day === undefined ? {} : { day }), ...(tube === undefined ? {} : { tube }) });
  });

  // The Behaviour Atlas reads a patient ID with ^([A-Za-z]+)-?(\d+) and an optional -D(\d+): every ID it reads must give
  // the same patient (prefix and number as written) and day here.
  it("agrees with the Behaviour Atlas pattern on every ID it reads", () => {
    const atlas = /^([A-Za-z]+)-?(\d+)(?:-D(\d+))?$/;
    for (const id of ["Yale-012", "Yale012", "yale-7", "YALE-0003", "Yale-012-D5", "Yale012-D14", "Ab-1-D0", "Site-123456"]) {
      const [, prefix, number, day] = atlas.exec(id)!;
      const read = parseSampleLabel(id);
      expect(read?.patient.toLowerCase(), id).toBe(`${prefix}-${number}`.toLowerCase());
      expect(read?.day, id).toBe(day === undefined ? undefined : Number(day));
    }
  });

  it.each([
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
    expect(formatSampleLabel({ patient: "Yale-003", day: 5, raw: "x" })).toBe("Yale-003 · Day 5");
    expect(formatSampleLabel({ patient: "Yale-003", day: 5, tube: 2, raw: "x" })).toBe("Yale-003 · Day 5 · Tube 2");
    expect(formatSampleLabel({ patient: "Yale-012", raw: "x" })).toBe("Yale-012");
    expect(formatSampleLabel({ patient: "Yale-012", day: null })).toBe("Yale-012");
    expect(formatSampleLabel({ patient: "Donor-24", day: 5, raw: "x" })).toBe("D-24 · Day 5");
    expect(formatSampleLabel({ patient: "P-31", raw: "x" })).toBe("P-31");
    expect(parsePatientId("YALE 003")).toEqual({ patient: "Yale-003" });
    expect(parsePatientId("SYN 002", { keepCase: true })).toEqual({ patient: "SYN-002" });
    expect(parsePatientId("Yale-003-D5")).toEqual({ patient: "Yale-003", day: 5 });
    expect(parsePatientId("Yale 003 notes")).toBeNull();
  });
});

// The project owner, 2026-12-17: a person is shown as P-<n> or D-<n>, never with the words "Patient" or "Donor"
// before it. The STORED code of a donor stays "Donor-<n>": the Atlas bridge refuses the single letter D on purpose
// (migrations 0051 and 0064), so only what is shown changes.
describe("how a person is shown", () => {
  it("shows a donor as D-<n> and leaves every other code as it is stored", () => {
    expect(personDisplay("Donor-24")).toBe("D-24");
    expect(personDisplay("Donor-7")).toBe("D-7");
    expect(personDisplay("P-31")).toBe("P-31");
    expect(personDisplay("Yale-003")).toBe("Yale-003");
    expect(personDisplay("SYN-002")).toBe("SYN-002");
  });

  it("shows a legacy donor spelling the same way, without renaming it", () => {
    expect(personDisplay("D-7")).toBe("D-7");
    expect(personDisplay("Donor_008")).toBe("D-8");
    expect(personDisplay("donor 9")).toBe("D-9");
    expect(personDisplay("P-031")).toBe("P-31");
  });

  it("leaves text that is not a person's code untouched", () => {
    expect(personDisplay("")).toBe("");
    expect(personDisplay("mouse a")).toBe("mouse a");
  });
});
