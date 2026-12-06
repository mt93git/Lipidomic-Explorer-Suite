// Review 1 (docs/admin/nexo-client-enable-checklist.md): one pre-attestation check, shared by the order dataset build and
// the study workbook build, of every client-readable text cell for the client's patient codes AND its own patient terms.
// Built here by the release writer from synthetic SCIEX text. Synthetic data only.
import { describe, expect, it } from "vitest";
import { matchSamples, type RegistryEntry } from "@/lib/release";
import { buildDatasetFiles } from "@/lib/release-build";
import { identifierHits, identifierProblem } from "@/lib/identifier-check";

async function orderDataset(samples: Partial<RegistryEntry>[], qc = "PQC_1") {
  const codes = samples.map((_, i) => `ORD961-S00${i + 1}`);
  const names = codes.map((code, i) => `B2026-961_00${i + 1}_${code}`);
  const text = `Sample Name\t${[...names, qc].join("\t")}\nSample Type\t${[...names.map(() => "Unknown"), "Quality Control"].join("\t")}\nPC 16:0_18:1\t${[...names.map((_, i) => 100 + i), 777].join("\t")}\n`;
  const registry: RegistryEntry[] = samples.map((sample, i) => ({
    code: codes[i], full_name: `Sample_${i + 1}`, group1_term: "plasma", group2_term: null, replicate_term: null, patient_term: `PX-0${i + 1}`, time_point_term: "D0", ...sample,
  }));
  const match = matchSamples(names, registry);
  return (await buildDatasetFiles({ sourceText: text, metadata: match.metadata, headerMode: match.headerMode, datasetVersion: "1", sampleCodes: match.sampleCodes })).full.bytes;
}
// The client's own patient terms (admin.sample.patient_term) and its patient codes (admin.patient.code).
const TEXTS = ["P-31", "Subject 9", "D-7", "Yale-012", "NA", "", null, "7"];

describe("the shared identifier check", () => {
  it("finds a term or a code in Group1Term, Group2Term, ReplicateTerm, TimePointTerm and a QC name, by sheet, column and sample", async () => {
    const bytes = await orderDataset([
      { group1_term: "subject 9 plasma" },
      { group2_term: "Patient-031" },
      { replicate_term: "yale012" },
      { time_point_term: "P31 baseline" },
    ], "PQC_Yale-012");
    const hits = await identifierHits(bytes, { texts: TEXTS, orderCodes: ["ORD961"] });
    expect(hits).toEqual(expect.arrayContaining([
      { sheet: "Metadata", column: "Group1Term", sample: "ORD961-S001" }, { sheet: "Metadata", column: "Group2Term", sample: "ORD961-S002" },
      { sheet: "Metadata", column: "ReplicateTerm", sample: "ORD961-S003" }, { sheet: "Metadata", column: "TimePointTerm", sample: "ORD961-S004" },
      { sheet: "QC_Injections", column: "the column header B1", sample: null }, { sheet: "Provenance", column: "qc_injection_types", sample: null },
    ]));
    expect(identifierProblem(hits.slice(0, 2), "An order dataset", "change it in the order's sample registry and build again.")).toBe(
      "A patient code or patient term of this client is in Metadata Group1Term (ORD961-S001) and Metadata Group2Term (ORD961-S002). An order dataset goes to the client with pseudonyms (PX-01, PX-02 ...), never with the client's patient codes or patient terms: change it in the order's sample registry and build again.");
  });

  it("keeps the agreed FullName behaviour; reads no pseudonym, day label, lipid name, number, NA or generated sample code", async () => {
    const bytes = await orderDataset([
      { full_name: "P-31_D7_plasma", time_point_term: "D7" }, // FullName as the client named it; D7 is a day, not Donor-7
      { full_name: "Yale-012 baseline", group1_term: "NA", replicate_term: "7" },
    ]);
    expect(await identifierHits(bytes, { texts: [...TEXTS, "ORD961-S001", "PX-01"], orderCodes: ["ORD961"] })).toEqual([]);
    expect(identifierProblem([], "An order dataset", "x")).toBeNull();
  });

  // Review 1 follow-up (synthetic reproductions of the review): each exception holds only in its own field.
  it("a code or term outside its own field is a hit even when it is also a FullName, looks like a pseudonym or a day", async () => {
    const bytes = await orderDataset([
      { full_name: "P-31", group1_term: "P-31" }, // the FullName's exception is the FullName's only
      { group2_term: "PX-98" }, // the client itself writes PX-98: a pseudonym's shape is PatientTerm's exception only
      { replicate_term: "D7" }, // D7 is Donor-7 (D-7) outside the day field
      { patient_term: "P-31" }, // PatientTerm takes a pseudonym only
    ]);
    const hits = await identifierHits(bytes, { texts: [...TEXTS, "PX-98"], orderCodes: ["ORD961"] });
    expect(hits).toEqual(expect.arrayContaining([
      { sheet: "Metadata", column: "Group1Term", sample: "ORD961-S001" }, { sheet: "Metadata", column: "Group2Term", sample: "ORD961-S002" },
      { sheet: "Metadata", column: "ReplicateTerm", sample: "ORD961-S003" }, { sheet: "Metadata", column: "PatientTerm", sample: "ORD961-S004" },
    ]));
    expect(hits.filter(hit => hit.column === "FullName" || hit.column === "TimePointTerm")).toEqual([]);
  });

  it("finds a free-form source term inside longer free text, at word boundaries, under the same normalisation", async () => {
    const bytes = await orderDataset([{ group1_term: "pool  Mouse Alpha 2" }, { group1_term: "mouse alphabet" }]);
    expect(await identifierHits(bytes, { texts: ["mouse alpha"], orderCodes: ["ORD961"] })).toEqual([{ sheet: "Metadata", column: "Group1Term", sample: "ORD961-S001" }]);
  });

  // Quick check of round 2 (2026-12-05): a free-form code with a colon ("Site: Cedar") was skipped by the embedded matcher,
  // which took any key with a colon for a structured person key (patient:31). Only kind:number keys are structured.
  it("finds a free-form code that contains a colon inside longer free text", async () => {
    const bytes = await orderDataset([{ group1_term: "cohort Site: Cedar plasma" }, { group1_term: "Site: Cedarwood" }]);
    expect(await identifierHits(bytes, { texts: ["Site: Cedar"], orderCodes: ["ORD961"] })).toEqual([{ sheet: "Metadata", column: "Group1Term", sample: "ORD961-S001" }]);
  });
});
