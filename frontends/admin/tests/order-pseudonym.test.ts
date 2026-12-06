// Client pseudonyms in published ORDER datasets (0058; project owner's decision 2026-12-05, "Sí, también pedidos"):
// PatientTerm is the person's pseudonym in its client (PX-01 ...), the same one the client's study workbooks use;
// FullName, TimePointTerm and every other column stay as registered. Built here by the release writer from synthetic
// SCIEX text, with an in-memory admin.assign_client_pseudonyms per client. Synthetic data only.
import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { matchSamples } from "@/lib/release";
import { buildDatasetFiles, digest } from "@/lib/release-build";
import {
  assignClientPseudonyms, orderPseudonymRequest, personOf, pseudonymsFrom, termKeyOf, withPseudonyms, type OrderRegistryEntry, type PseudonymRequest,
} from "@/lib/pseudonym";
import { buildStudyWorkbook, type StudySource } from "@/lib/study-dataset-build";

// admin.client_pseudonym in memory: one numbering per client, patients in registration order (pat-1, pat-2 ...).
function clientStore() {
  const numbers: Record<string, Record<string, number>> = {};
  return {
    assign: (client: string, request: PseudonymRequest) => {
      numbers[client] = assignClientPseudonyms(numbers[client] ?? {}, request, id => Number(id.replace(/\D/g, "")));
      return pseudonymsFrom(numbers[client], [...request.patientIds.map(id => `patient:${id}`), ...request.termKeys.map(key => `term:${key}`)]);
    },
    numbers: (client: string) => numbers[client] ?? {},
  };
}

type Sample = { code: string; fullName: string; patientTerm: string | null; timePoint: string | null; patientId?: string | null };
// One order's dataset, as data/release.ts builds it: match, ask the people's pseudonyms, rewrite PatientTerm, build.
async function orderDataset(orderCode: string, client: string, samples: Sample[], store: ReturnType<typeof clientStore>) {
  const names = samples.map((sample, i) => `B2026-9${orderCode.slice(-2)}_00${i + 1}_${sample.code}`);
  const rows = ["PC 16:0_18:1", "SM 18:1;O2/16:0"].map((lipid, l) => `${lipid}\t${[...names.map((_, i) => 100 * (l + 1) + i), 777].join("\t")}`);
  const text = `Sample Name\t${[...names, "PQC_1"].join("\t")}\nSample Type\t${[...names.map(() => "Unknown"), "Quality Control"].join("\t")}\n${rows.join("\n")}\n`;
  const registry: OrderRegistryEntry[] = samples.map(sample => ({
    code: sample.code, full_name: sample.fullName, group1_term: "plasma", group2_term: null, replicate_term: null,
    patient_term: sample.patientTerm, time_point_term: sample.timePoint, patient_id: sample.patientId ?? null,
  }));
  const pseudonyms = store.assign(client, orderPseudonymRequest(names, registry));
  const match = matchSamples(names, withPseudonyms(names, registry, pseudonyms));
  const built = await buildDatasetFiles({ sourceText: text, metadata: match.metadata, headerMode: match.headerMode, datasetVersion: "1", sampleCodes: match.sampleCodes });
  return { bytes: built.full.bytes, analysis: built.analysis.bytes };
}
async function metadata(bytes: Buffer) {
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(bytes as unknown as Parameters<typeof book.xlsx.load>[0]);
  const sheet = book.getWorksheet("Metadata")!;
  const out: Record<string, unknown>[] = [];
  const header = (sheet.getRow(1).values as unknown[]).slice(1) as string[];
  sheet.eachRow((row, n) => { if (n > 1) out.push(Object.fromEntries(header.map((name, i) => [name, row.getCell(i + 1).value ?? null]))); });
  return { header, rows: out };
}
const by = (rows: Record<string, unknown>[]) => Object.fromEntries(rows.map(row => [String(row.FullName), String(row.PatientTerm ?? "")]));

// The client's samples: two people followed over time (written by the client three ways), one sample without a patient.
const ORDER_A: Sample[] = [
  { code: "ORD911-S001", fullName: "P-31_D0_plasma", patientTerm: "P-31", timePoint: "D0" },
  { code: "ORD911-S002", fullName: "P-31_D7_plasma", patientTerm: "p31", timePoint: "D7" },
  { code: "ORD911-S003", fullName: "P-031 day 14", patientTerm: "P-031", timePoint: "D14" },
  { code: "ORD911-S004", fullName: "Mouse_Liver_A", patientTerm: "Mouse A", timePoint: "D0" },
  { code: "ORD911-S005", fullName: "Pool_plasma", patientTerm: null, timePoint: null },
  { code: "ORD911-S006", fullName: "Ctrl_plasma", patientTerm: "NA", timePoint: "NA" },
];

describe("order datasets carry client pseudonyms", () => {
  it("PatientTerm holds no patient term (the Metadata sheet scanned); FullName and the time point stay as the client wrote them", async () => {
    const store = clientStore();
    const { bytes, analysis } = await orderDataset("ORD911", "client-a", ORDER_A, store);
    for (const file of [bytes, analysis]) {
      const { header, rows } = await metadata(file);
      expect(header).toEqual(["FullName", "Group1Term", "Group2Term", "ReplicateTerm", "PatientTerm", "TimePointTerm"]);
      const terms = rows.map(row => row.PatientTerm);
      // Only pseudonyms, NA as written, or empty: no term the client wrote (P-31, p31, P-031, Mouse A).
      expect(terms).toEqual(["PX-01", "PX-01", "PX-01", "PX-02", null, "NA"]);
      for (const term of ["P-31", "p31", "P-031", "Mouse A"]) expect(terms.map(value => String(value ?? "").toLowerCase())).not.toContain(term.toLowerCase());
      // FullName (the client's own sample name, its column header) and TimePointTerm untouched, even when the name holds the term.
      expect(rows.map(row => row.FullName)).toEqual(ORDER_A.map(sample => sample.fullName));
      expect(rows.map(row => row.TimePointTerm ?? null)).toEqual(["D0", "D7", "D14", "D0", null, "NA"]);
      expect(rows.map(row => row.Group1Term)).toEqual(Array(6).fill("plasma"));
    }
    expect(store.numbers("client-a")).toEqual({ "term:patient:31": 1, "term:mouse a": 2 });
  });

  it("\"P-31\", \"p31\" and \"P-031\" are one person; an empty or NA term is no person", () => {
    expect(["P-31", "p31", "P-031", " Patient 31 "].map(termKeyOf)).toEqual(Array(4).fill("patient:31"));
    expect(["Yale-012", "yale 012", "YALE_012"].map(termKeyOf)).toEqual(Array(3).fill("yale-012"));
    expect(termKeyOf("Mouse A")).toBe("mouse a");
    expect([null, "", "  ", "NA", "n/a"].map(termKeyOf)).toEqual([null, null, null, null, null]);
    expect(personOf({ patient_term: "P-31", patient_id: "pat-9" })).toBe("patient:pat-9"); // a visit wins over the term
  });

  it("a sample with a visit carries its patient's pseudonym, the one the client's study workbook gives it; another order of the same client reuses them", async () => {
    const store = clientStore();
    // Order 1: SYN-001 is the lab's patient pat-1 (its samples have a visit, the client wrote "Subject 1" / "subj-1").
    const first = await orderDataset("ORD921", "client-a", [
      { code: "ORD921-S001", fullName: "S1_baseline", patientTerm: "Subject 1", timePoint: "D0", patientId: "pat-1" },
      { code: "ORD921-S002", fullName: "S1_week1", patientTerm: "subj-1", timePoint: "D7", patientId: "pat-1" },
      { code: "ORD921-S003", fullName: "Donor_7", patientTerm: "D-7", timePoint: "D0" },
    ], store);
    expect(by((await metadata(first.bytes)).rows)).toEqual({ S1_baseline: "PX-01", S1_week1: "PX-01", Donor_7: "PX-02" });

    // The client's study workbook (patients only, through the same per-client numbering): pat-1 is PX-01 there too.
    const source = await studySource(first.bytes);
    const study = await buildStudyWorkbook({
      studyCode: "STD921", version: 1, sources: [source], patientCodes: ["SYN-001"],
      pseudonyms: async ids => { const got = store.assign("client-a", { patientIds: ids, termKeys: [] }); return new Map(ids.map(id => [id, got.get(`patient:${id}`)!])); },
    });
    const studyRows = (await metadata(study.bytes)).rows;
    expect(studyRows.map(row => [row.FullName, row.PatientTerm ?? null])).toEqual([["S1_baseline", "PX-01"], ["S1_week1", "PX-01"], ["Donor_7", null]]);

    // Order 2 of the same client: pat-1 again, the donor written another way, and a new person: PX-01, PX-02, then PX-03.
    const second = await orderDataset("ORD922", "client-a", [
      { code: "ORD922-S001", fullName: "S1_month1", patientTerm: "Subject 1", timePoint: "D30", patientId: "pat-1" },
      { code: "ORD922-S002", fullName: "Donor_7_again", patientTerm: "donor 07", timePoint: "D30" },
      { code: "ORD922-S003", fullName: "New_person", patientTerm: "P-40", timePoint: "D0" },
    ], store);
    expect(by((await metadata(second.bytes)).rows)).toEqual({ S1_month1: "PX-01", Donor_7_again: "PX-02", New_person: "PX-03" });
    expect(store.numbers("client-a")).toEqual({ "patient:pat-1": 1, "term:donor:7": 2, "term:patient:40": 3 });
  });

  it("a sample whose PatientTerm the client left empty stays empty, even with a visit (Nexo refuses a partly blank PatientTerm)", async () => {
    const store = clientStore();
    const built = await orderDataset("ORD925", "client-a", [
      { code: "ORD925-S001", fullName: "Linked_no_term", patientTerm: null, timePoint: null, patientId: "pat-1" },
      { code: "ORD925-S002", fullName: "Linked_NA", patientTerm: "NA", timePoint: null, patientId: "pat-1" },
      { code: "ORD925-S003", fullName: "Plain", patientTerm: " ", timePoint: null },
    ], store);
    expect((await metadata(built.bytes)).rows.map(row => row.PatientTerm ?? null)).toEqual([null, "NA", " "]); // as registered
    expect(store.numbers("client-a")).toEqual({});
  });

  it("two clients number independently: the same term is PX-01 in each", async () => {
    const store = clientStore();
    const a = await orderDataset("ORD931", "client-a", [{ code: "ORD931-S001", fullName: "A_1", patientTerm: "P-1", timePoint: "D0" }, { code: "ORD931-S002", fullName: "A_2", patientTerm: "P-2", timePoint: "D0" }], store);
    const b = await orderDataset("ORD932", "client-b", [{ code: "ORD932-S001", fullName: "B_1", patientTerm: "P-2", timePoint: "D0" }], store);
    expect(by((await metadata(a.bytes)).rows)).toEqual({ A_1: "PX-01", A_2: "PX-02" });
    expect(by((await metadata(b.bytes)).rows)).toEqual({ B_1: "PX-01" });
  });

  it("asks only for the people of the samples the export holds; refuses a term too long to key and a person left without a pseudonym", () => {
    const registry: OrderRegistryEntry[] = [
      { code: "ORD941-S001", full_name: "One", group1_term: null, group2_term: null, replicate_term: null, patient_term: "P-1", time_point_term: null },
      { code: "ORD941-S002", full_name: "Two", group1_term: null, group2_term: null, replicate_term: null, patient_term: "P-2", time_point_term: null, patient_id: "pat-2" },
      { code: "ORD941-S003", full_name: "Not run", group1_term: null, group2_term: null, replicate_term: null, patient_term: "P-3", time_point_term: null },
    ];
    const names = ["B_001_ORD941-S001", "B_002_ORD941-S002"];
    // 0059 (Review 7): the visit-linked sample's own term goes with its patient.
    expect(orderPseudonymRequest(names, registry)).toEqual({ patientIds: ["pat-2"], termKeys: ["patient:1"], patientTerms: [["pat-2", "patient:2"]] });
    // The sample not in the export goes nowhere; with its people named, the registry carries pseudonyms only.
    const named = withPseudonyms(names, registry, new Map([["term:patient:1", "PX-04"], ["patient:pat-2", "PX-05"]]));
    expect(named.map(entry => [entry.code, entry.patient_term, "patient_id" in entry])).toEqual([["ORD941-S001", "PX-04", false], ["ORD941-S002", "PX-05", false], ["ORD941-S003", null, false]]);
    expect(() => withPseudonyms(names, registry, new Map([["term:patient:1", "PX-04"]]))).toThrow(/1 sample\(s\) have no pseudonym \(ORD941-S002\)/);
    const long = [{ ...registry[0], patient_term: `Subject ${"x".repeat(220)}` }];
    expect(() => orderPseudonymRequest(["ORD941-S001"], long)).toThrow(/PatientTerm of ORD941-S001 is longer than 200 characters/);
  });
});

// The released order workbook as a study source: its samples with their visit (pat-1 for the first two, none for the donor).
async function studySource(bytes: Buffer): Promise<StudySource> {
  return {
    datasetId: "dataset-ord921-v1", orderCode: "ORD921", version: 1, sha256: digest(bytes), bytes,
    samples: [
      { code: "ORD921-S001", fullName: "S1_baseline", patientId: "pat-1", day: 0, batch: null },
      { code: "ORD921-S002", fullName: "S1_week1", patientId: "pat-1", day: 7, batch: null },
      { code: "ORD921-S003", fullName: "Donor_7", patientId: null, day: null, batch: null },
    ],
  };
}

// Second review of 2026-12-05, finding 5 (as admin.assign_client_pseudonyms links them, 0058): a client's term and a
// visit-linked patient whose code has the same person key are one person with one pseudonym, whichever came first.
describe("one person, one pseudonym: a term and a patient with the same person key", () => {
  const codes: Record<string, string> = { "pat-31": "P-31", "pat-40": "P-40", "pat-dup": "P-031" };
  const keyOf = (id: string) => codes[id] ? termKeyOf(codes[id]) : null;
  const rank = (id: string) => Object.keys(codes).indexOf(id);
  it("term first, then the patient: the patient takes the term's number", () => {
    let numbers = assignClientPseudonyms({}, { patientIds: [], termKeys: ["patient:31"] }, rank, [], keyOf);
    expect(numbers).toEqual({ "term:patient:31": 1 });
    numbers = assignClientPseudonyms(numbers, { patientIds: ["pat-31"], termKeys: [] }, rank, [], keyOf);
    expect(numbers).toEqual({ "term:patient:31": 1, "patient:pat-31": 1 });
  });
  it("patient first, then the term: the term takes the patient's number; both in one request share one", () => {
    let numbers = assignClientPseudonyms({}, { patientIds: ["pat-40"], termKeys: [] }, rank, [], keyOf);
    expect(numbers).toEqual({ "patient:pat-40": 1, "term:patient:40": 1 });
    numbers = assignClientPseudonyms(numbers, { patientIds: [], termKeys: ["patient:40"] }, rank, [], keyOf);
    expect(numbers).toEqual({ "patient:pat-40": 1, "term:patient:40": 1 });
    expect(assignClientPseudonyms({}, { patientIds: ["pat-31"], termKeys: ["patient:31"] }, rank, [], keyOf)).toEqual({ "patient:pat-31": 1, "term:patient:31": 1 });
  });
  it("a second patient with the same key (a duplicate code) gets its own number; the term stays with the first", () => {
    const numbers = assignClientPseudonyms({}, { patientIds: ["pat-31", "pat-dup"], termKeys: ["patient:31"] }, rank, [], keyOf);
    expect(numbers).toEqual({ "patient:pat-31": 1, "term:patient:31": 1, "patient:pat-dup": 2 });
  });
});

// Review 7 (docs/admin/nexo-client-enable-checklist.md; 0059 admin.assign_client_pseudonyms): when a visit links a sample to
// a patient, the sample's own patient term goes into allocation with it, so one person never gets a second pseudonym.
describe("one person, one pseudonym: a visit links a term already numbered to a patient with another code", () => {
  const codes: Record<string, string> = { "pat-yale": "Yale-012", "pat-other": "Yale-099", "pat-50": "P-50" };
  const keyOf = (id: string) => codes[id] ? termKeyOf(codes[id]) : null;
  const rank = (id: string) => Object.keys(codes).indexOf(id);
  it("asks with each visit-linked sample's own term", () => {
    const registry: OrderRegistryEntry[] = [
      { code: "ORD951-S001", full_name: "One", group1_term: null, group2_term: null, replicate_term: null, patient_term: "P-31", time_point_term: null, patient_id: "pat-yale" },
      { code: "ORD951-S002", full_name: "Two", group1_term: null, group2_term: null, replicate_term: null, patient_term: "p031", time_point_term: null, patient_id: "pat-yale" },
      { code: "ORD951-S003", full_name: "Three", group1_term: null, group2_term: null, replicate_term: null, patient_term: "Mouse A", time_point_term: null },
    ];
    expect(orderPseudonymRequest(["ORD951-S001", "ORD951-S002", "ORD951-S003"], registry))
      .toEqual({ patientIds: ["pat-yale"], termKeys: ["mouse a"], patientTerms: [["pat-yale", "patient:31"]] });
  });
  it("the term first (a term-only order), then the visit: the patient reuses the term's number", () => {
    let numbers = assignClientPseudonyms({}, { patientIds: [], termKeys: ["patient:31"] }, rank, [], keyOf);
    numbers = assignClientPseudonyms(numbers, { patientIds: ["pat-yale"], termKeys: [], patientTerms: [["pat-yale", "patient:31"]] }, rank, [], keyOf);
    expect(numbers["patient:pat-yale"]).toBe(1);
    expect(Math.max(...Object.values(numbers))).toBe(1);
  });
  it("the patient and the term numbered apart, or the term another patient's: refused, nothing changes", () => {
    const apart = { "patient:pat-yale": 1, "term:yale-012": 1, "term:patient:44": 2 };
    expect(() => assignClientPseudonyms(apart, { patientIds: ["pat-yale"], termKeys: [], patientTerms: [["pat-yale", "patient:44"]] }, rank, [], keyOf))
      .toThrow(/two pseudonyms.*PX-01.*PX-02/);
    const other = { "patient:pat-50": 3, "term:patient:50": 3 };
    expect(() => assignClientPseudonyms(other, { patientIds: ["pat-other"], termKeys: [], patientTerms: [["pat-other", "patient:50"]] }, rank, [], keyOf))
      .toThrow(/two pseudonyms.*another person/);
  });
  // Review 7 follow-up (0059): inside one request, a visit-linked sample's unnumbered term is the patient's before any
  // term-only entry is numbered.
  it("one request: a linked and an unlinked sample with the same unnumbered term share the patient's number; two patients with that term are refused", () => {
    const numbers = assignClientPseudonyms({}, { patientIds: ["pat-yale"], termKeys: ["patient:31"], patientTerms: [["pat-yale", "patient:31"]] }, rank, [], keyOf);
    expect(numbers["term:patient:31"]).toBe(numbers["patient:pat-yale"]);
    expect(Math.max(...Object.values(numbers))).toBe(1);
    expect(() => assignClientPseudonyms({}, { patientIds: ["pat-yale", "pat-other"], termKeys: ["patient:60"], patientTerms: [["pat-yale", "patient:60"], ["pat-other", "patient:60"]] }, rank, [], keyOf))
      .toThrow(/two pseudonyms.*another person/);
  });
});
