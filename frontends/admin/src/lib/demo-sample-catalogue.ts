// The demo's sample catalogue (ASTR11, 2026-12-08): this browser's registered samples, then the synthetic studies'
// samples (STD001 and STD002: ORD044-S001…) that nobody registered here, as the sample page and the study pages see
// them. The batch builder lists and saves from this same catalogue, so a fresh demo offers the seeded samples, and the
// one marked for the Behaviour Atlas (ORD044-S001) shows its warning. Pure; synthetic data only.
import { demoSession } from "./demo";
import type { DemoSample, DemoState } from "./samples-demo";
import { demoStudyDrawsWithoutDay, demoStudySamples } from "./study";

const seeded = () => [...Object.values(demoStudySamples).flat(), ...demoStudyDrawsWithoutDay];
type Seeded = ReturnType<typeof seeded>[number];

const toDemoSample = (item: Seeded): DemoSample => ({
  id: item.code, code: item.code, orderCode: item.code.split("-")[0], shipmentId: null, sampleNumber: item.sampleNumber,
  full_name: `Sample_${String(item.sampleNumber).padStart(3, "0")}`, client_sample_id: null, group1_term: null, group2_term: null, replicate_term: null,
  patient_term: item.patient_term, time_point_term: item.time_point_term, matrix: item.matrix, volume_ul: null,
  createdAt: "2099-03-01T15:00:00.000Z", registeredBy: demoSession.displayName,
});

// One sample of the example studies, by code (registered in no browser).
export function exampleStudySample(code: string): DemoSample | undefined {
  const item = seeded().find(sample => sample.code === code);
  return item && toDemoSample(item);
}

// Every demo sample: the registered ones first; a seeded code registered in this browser is the registered one.
export function demoSampleCatalogue(state: Pick<DemoState, "samples">): DemoSample[] {
  const registered = new Set(state.samples.map(item => item.code));
  return [...state.samples, ...seeded().filter(item => !registered.has(item.code)).map(toDemoSample)];
}
