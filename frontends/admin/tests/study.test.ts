import { describe, expect, it } from "vitest";
import { assignVisits, demoStudySamples, emptyStudyState, seedDemoStudies, visitCounts, visitDay, visitLabel, visitLinkMessage, type StudySample } from "@/lib/study";

// The same cases as db/admin/test/followup_study.test.js (admin.visit_day, admin.visit_label): both parsers must agree.
const DAYS: [string | null, number | null, string | null][] = [
  ["D7", 7, null], ["Day 7", 7, null], ["d07", 7, null], ["day_7", 7, null], ["7", 7, null], ["D0", 0, null],
  ["D-3", -3, null], ["Day -3", -3, null], ["-3", -3, null],
  ["BL", 0, "BL"], ["T0", 0, "T0"], ["baseline", 0, "baseline"], [" Baseline ", 0, "Baseline"],
  ["Crisis", null, "Crisis"], ["T1", null, "T1"], ["W2", null, "W2"], ["", null, null], [null, null, null],
];

const sample = (n: number, patient: string | null, time: string | null): StudySample => ({ code: `ORD043-S${String(n).padStart(3, "0")}`, sampleNumber: n, patient_term: patient, time_point_term: time });
const counter = () => { let n = 0; return () => `id-${++n}`; };

describe("visit day", () => {
  it.each(DAYS)("%s gives day %s and label %s", (term, day, label) => {
    expect(visitDay(term)).toBe(day);
    expect(visitLabel(term)).toBe(label);
  });
});

describe("assigning samples to visits (demo, as admin.assign_order_visits)", () => {
  it("creates pending patients and one visit per patient and day; another matrix of the same draw shares the visit", () => {
    const base = { ...emptyStudyState(), studies: [{ id: "s-1", clientId: "c-1", code: "STD001", title: "Synthetic follow-up" }] };
    const samples = [sample(1, "Yale-001", "BL"), sample(2, "yale-001", "Day 0"), sample(3, "Yale-001", "D7"), sample(4, "Yale-002", "Crisis"), sample(5, " ", "D14")];
    const { state, report } = assignVisits(base, "c-1", samples, counter());
    expect(report).toEqual({ linked: 3, visits: 2, patientsCreated: 1, visitsCreated: 2, withoutDay: [{ sampleCode: "ORD043-S004", timePointTerm: "Crisis" }], withoutPatient: ["ORD043-S005"] });
    expect(state.patients).toEqual([{ id: "id-1", clientId: "c-1", code: "Yale-001", status: "pending_clinical", diseaseCategory: null }]);
    expect(state.visits.map(({ day, label }) => ({ day, label }))).toEqual([{ day: 0, label: "BL" }, { day: 7, label: null }]);
    expect(state.sampleVisit["ORD043-S001"]).toBe(state.sampleVisit["ORD043-S002"]);
    // Running again creates nothing new.
    expect(assignVisits(state, "c-1", samples, counter()).report).toMatchObject({ linked: 3, visits: 2, patientsCreated: 0, visitsCreated: 0 });
  });

  it("says what happened in one line", () => {
    expect(visitLinkMessage(visitCounts({ linked: 5, visits: 4, patientsCreated: 2, visitsCreated: 4, withoutDay: [{ sampleCode: "X", timePointTerm: "Crisis" }], withoutPatient: [] })))
      .toBe("5 samples linked to 4 visits · 1 without a day");
    expect(visitLinkMessage({ linked: 1, visits: 1, withoutDay: 0, withoutPatient: 2 })).toBe("1 sample linked to 1 visit · 0 without a day · 2 without a patient");
  });
});

describe("demo study", () => {
  it("is Example Cedar's 4 patients whose tubes (days 0/7/14) feed two studies: plasma and neutrophils to STD001, monocytes to STD002", () => {
    const seed = seedDemoStudies();
    expect(seed.studies.map(({ code, clientId }) => ({ code, clientId }))).toEqual([{ code: "STD001", clientId: "example-cedar" }, { code: "STD002", clientId: "example-cedar" }]);
    expect(Object.entries(seed.orderStudy)).toEqual([["ORD044", "example-study-1"], ["ORD057", "example-study-1"], ["ORD047", "example-study-2"]]);
    expect(seed.patients.map(patient => [patient.code, patient.clientId])).toEqual(["SYN-001", "SYN-002", "SYN-003", "SYN-004"].map(code => [code, "example-cedar"]));
    expect([...new Set(seed.visits.map(visit => visit.day))].sort((a, b) => (a ?? 0) - (b ?? 0))).toEqual([0, 7, 14]);
    expect(seed.visits).toHaveLength(12); // one tube per patient and day, shared by both studies
    const all = Object.values(demoStudySamples).flat();
    expect(all).toHaveLength(32);
    expect(Object.keys(seed.sampleVisit)).toHaveLength(32);
    const draw = all.filter(item => item.patient_term === "SYN-002" && item.time_point_term === "D7");
    expect(draw.map(item => item.matrix)).toEqual(["plasma", "neutrophils", "monocytes"]);
    expect(new Set(draw.map(item => seed.sampleVisit[item.code])).size).toBe(1);
    expect(seed.sources?.["example-cedar"]).toMatchObject({ enabled: true, fileId: expect.stringMatching(/^[0-9a-f-]{36}$/) });
  });
});
