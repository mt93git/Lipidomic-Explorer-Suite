// The latest reception date of each patient on the Patients list (step 3 of the prototype plan): the newest non-null
// date wins wherever it is read, ties give that date, and a patient with no dated tube has none.
import { describe, expect, it } from "vitest";
import { rosterPatients } from "@/lib/study-intake";

describe("lastReceived", () => {
  it("takes the newest non-null reception date of the patient's tubes", () => {
    const patients = [{ id: "a", code: "P-1", status: "complete" as const }, { id: "b", code: "P-2", status: "pending_clinical" as const }, { id: "c", code: "P-3", status: "pending_clinical" as const }];
    const visits = [
      { patientId: "a", day: 0, receivedOn: "2099-01-02" }, { patientId: "a", day: 7, receivedOn: null }, { patientId: "a", day: 14, receivedOn: "2099-03-04" },
      { patientId: "b", day: 0, receivedOn: "2099-02-02" }, { patientId: "b", day: 7, receivedOn: "2099-02-02" },
      { patientId: "c", day: 0, receivedOn: null },
    ];
    expect(rosterPatients(patients, visits).map(patient => [patient.code, patient.lastReceived])).toEqual([["P-1", "2099-03-04"], ["P-2", "2099-02-02"], ["P-3", null]]);
  });
});
