// The order matcher (lib/release.ts registryEntryFor; second review of 2026-12-05, finding 4): a SCIEX injection is
// paired with its registered sample by the immutable sample code first (the name is the code, or ends in _<code>), and
// by FullName only when exactly one sample has it; never the first of several. Synthetic data only.
import { describe, expect, it } from "vitest";
import { matchSamples, registryEntryFor, type RegistryEntry } from "@/lib/release";

const entry = (code: string, fullName: string): RegistryEntry =>
  ({ code, full_name: fullName, group1_term: null, group2_term: null, replicate_term: null, patient_term: null, time_point_term: null });

describe("registryEntryFor: code first, a FullName only when unique", () => {
  it("an exact sample code wins over an earlier sample whose FullName spells it", () => {
    const registry = [entry("ORD048-S001", "ORD048-S002"), entry("ORD048-S002", "Trt_1")];
    expect(registryEntryFor("ORD048-S002", registry)?.code).toBe("ORD048-S002");
    expect(registryEntryFor("B2026-031_007_ORD048-S002", registry)?.code).toBe("ORD048-S002");
  });
  it("a FullName pairs only when one sample has it; two samples sharing it pair nothing (the build refuses the injection)", () => {
    expect(registryEntryFor("Ctrl_1", [entry("ORD048-S001", "Ctrl_1"), entry("ORD048-S002", "Trt_1")])?.code).toBe("ORD048-S001");
    const shared = [entry("ORD048-S001", "Ctrl_1"), entry("ORD048-S002", "Ctrl_1")];
    expect(registryEntryFor("Ctrl_1", shared)).toBeUndefined();
    expect(matchSamples(["Ctrl_1"], shared).unmatched).toEqual(["Ctrl_1"]);
  });
  it("two sample codes the name could end in pair nothing either", () => {
    expect(registryEntryFor("B_1_X-S1", [entry("X-S1", "a"), entry("1_X-S1", "b")])).toBeUndefined();
  });
});
