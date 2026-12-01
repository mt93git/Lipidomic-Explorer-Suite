import { describe, expect, it } from "vitest";
import { checks, parseSciexTxt } from "@lipidomic/admin-ingest";
import { followupPatients, followupVisits, resultsForFollowup } from "../e2e/live/followup-results";

const samples = followupVisits.map((visit, i) => ({ ...visit, code: `ORD999-S${String(i + 1).padStart(3, "0")}` }));
const controls = { blanks: ["BLANK1"], pooled: ["QC1", "QC2"] };

describe("synthetic follow-up SCIEX results", () => {
  it("encodes 30 plasma visits, two planned gaps and at least 60 distinct lipids", () => {
    expect(followupPatients).toHaveLength(8);
    expect(samples).toHaveLength(30);
    expect(samples.filter(({ day }) => day === 3 || day === 7)).toHaveLength(14);
    expect(samples).not.toContainEqual(expect.objectContaining({ patient: "SYN-903", day: 3 }));
    expect(samples).not.toContainEqual(expect.objectContaining({ patient: "SYN-907", day: 7 }));
    const txt = resultsForFollowup(samples, controls);
    const [header, types, ...features] = txt.trim().split("\n").map(line => line.split("\t"));
    expect(header.slice(1)).toEqual([...samples.map(sample => sample.code), "BLANK1", "QC1", "QC2"]);
    expect(types.slice(1)).toEqual([...samples.map(() => "Unknown"), "Blank", "Quality Control", "Quality Control"]);
    expect(features.length).toBeGreaterThanOrEqual(60);
    expect(new Set(features.map(row => row[0])).size).toBe(features.length);
    expect([...new Set(features.map(row => row[0].split("(")[0]))].sort()).toEqual(["Cer", "LPC", "PC", "PE", "SM", "TAG"]);
    expect(features.every(row => row.length === header.length && row.slice(1, samples.length + 1).every(a => Number.isFinite(Number(a)) && Number(a) > 0))).toBe(true);
    const parsed = parseSciexTxt(txt);
    expect(checks(parsed, parsed.samples).filter(check => check.status === "stop")).toEqual([]);
  });

  it("is deterministic and gives the expected paired changes and patient offsets", () => {
    const txt = resultsForFollowup(samples, controls, 901);
    expect(txt).toBe(resultsForFollowup(samples, controls, 901));
    expect(txt).not.toBe(resultsForFollowup(samples, controls, 902));
    const rows = txt.trim().split("\n").slice(2).map(line => line.split("\t"));
    const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
    const change = (lipidClass: string, day: number) => mean(rows.filter(row => row[0].startsWith(`${lipidClass}(`)).flatMap(row => (
      samples.flatMap((sample, j) => {
        if (sample.day !== day) return [];
        const baseline = samples.findIndex(base => base.patient === sample.patient && base.day === 0);
        return [Math.log2(Number(row[j + 1]) / Number(row[baseline + 1]))];
      })
    )));
    for (const lipidClass of ["LPC", "Cer"]) {
      expect(change(lipidClass, 1)).toBeGreaterThan(0.15);
      expect(change(lipidClass, 3)).toBeGreaterThan(change(lipidClass, 1));
      expect(change(lipidClass, 7)).toBeGreaterThan(change(lipidClass, 3));
    }
    expect(change("TAG", 1)).toBeLessThan(-0.15);
    expect(change("TAG", 3)).toBeLessThan(change("TAG", 1));
    expect(change("TAG", 7)).toBeLessThan(change("TAG", 3));
    for (const lipidClass of ["PC", "PE", "SM"]) expect(Math.abs(change(lipidClass, 7))).toBeLessThan(0.12);
    const baselineSpread = samples.filter(sample => sample.day === 0).map(sample => {
      const column = samples.indexOf(sample) + 1;
      return mean(rows.map(row => Math.log2(Number(row[column]))));
    });
    expect(Math.max(...baselineSpread) - Math.min(...baselineSpread)).toBeGreaterThan(0.35);
  });
});
