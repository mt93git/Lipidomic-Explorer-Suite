import ExcelJS from "exceljs";
import { pseudonymNumberIn } from "./pseudonym";
import { personKey, personKeysIn } from "./sample-label";

// The pre-attestation identifier check shared by the order dataset build (data/release.ts buildDataset) and the study
// workbook build (study-dataset-build.ts), deferred Review 1 of docs/admin/nexo-client-enable-checklist.md. Before the
// server records a workbook as checked (admin.record_checked_workbook), every client-readable text cell of the built
// workbook is read for the client's patient codes (admin.patient.code) AND its own patient terms (admin.sample.patient_term),
// as the lab compares people (sample-label.ts personKey / personKeysIn: P-031, Patient-31 and p31 are one person; P-3 is
// not P-31; a number alone, empty or NA is no person). A hit holds the build, naming sheet, column and sample.
//
// Read: every sheet name; every header cell; every text cell of Metadata (Group1Term, Group2Term, ReplicateTerm,
// TimePointTerm, PatientTerm and any other column) and of the matrix sheets; every Provenance key and value (JSON values
// string by string, each with the field it is under). Each exception holds only in its own field (0059 Review 1
// follow-up); everywhere else a code or term is a hit even when it is also a FullName, looks like a pseudonym or a day:
// - the FullName field (the client's own sample name): Metadata FullName, a sample column header of the matrix sheets
//   and a Provenance FullName / header / sampleName that is one of those FullNames. The agreed FullName behaviour stays:
//   an order dataset carries it as registered, and the study build checks it against patient codes in its own check
//   (study-dataset-build.ts codeBlockers), as before;
// - the patient field (Metadata PatientTerm, Provenance PatientTerm / PatientNumber): a pseudonym (PX-01 ...) is not
//   read there (the build writes it; its collision with a code or term is its own check, pseudonym.ts
//   pseudonymCollisions, rechecked by admin.record_checked_workbook); anything else there is read;
// - the day field (Metadata TimePointTerm, Provenance TimePointTerm / TimePoint): a text that is only a day label ("D7",
//   "Day 14") is a day, not a donor (the label reader reads "D7" alone as Donor-7); anything else there is read;
// - the lipid names (column A of Abundance, Internal_Standards and QC_Injections below the header): instrument component
//   names, not free text (as the study check never read them), and numbers;
// - the order's generated sample codes (<order>-S<nnn>), removed from a text before it is read.
// A code or term is found in any spelling the lab treats as the same person (personKeysIn), and a free-form term (one
// that is not letters and a number, such as "mouse alpha") also inside a longer text, between word boundaries, under the
// same normalisation (NFKC, dashes, spaces, case): "pool mouse alpha 2" carries it, "mouse alphabet" does not.
// The full workbook is read: the analysis and companion files are its sheets split in two, so nothing else goes out.

export type Cell = string | number | null;
export type IdentifierHit = { sheet: string; column: string; sample: string | null };

const isNA = (value: string) => /^n\/?a$/i.test(value.trim());
// The person keys of codes or terms (a number alone, empty or NA is no person).
export const keysOf = (texts: Iterable<string | null | undefined>) => new Set([...texts].flatMap(text => {
  if (!text?.trim() || isNA(text)) return [];
  const key = personKey(text.normalize("NFKC"));
  return key && !/^\d+$/.test(key) ? [key] : [];
}));
// The normalisation a free-form term is compared under: NFKC, any dash as "-", runs of spaces as one, lower case.
const folded = (text: string) => text.normalize("NFKC").replace(/[\u2010-\u2015\u2212]/g, "-").replace(/\s+/g, " ").trim().toLowerCase();
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// The free-form keys (not one person's kind and number, the personKey shape kind:number; a free-form code may itself
// contain a colon, such as "Site: Cedar") as one word-bounded pattern, once per set of keys.
const freeForms = new WeakMap<Set<string>, RegExp | null>();
function freeFormPattern(keys: Set<string>): RegExp | null {
  if (!freeForms.has(keys)) {
    const terms = [...new Set([...keys].filter(key => !/^[a-z]+:\d+$/.test(key)).map(folded).filter(Boolean))].sort((a, b) => b.length - a.length);
    freeForms.set(keys, terms.length ? new RegExp(`(?<![\\p{L}\\p{N}])(?:${terms.map(escape).join("|")})(?![\\p{L}\\p{N}])`, "u") : null);
  }
  return freeForms.get(keys)!;
}
export function carriesCode(value: Cell | undefined, keys: Set<string>, sampleCodes: RegExp | null): boolean {
  if (value === null || value === undefined || typeof value === "number" || !keys.size) return false;
  const text = String(value).normalize("NFKC").replace(sampleCodes ?? /$^/, " ");
  if (personKeysIn(text).some(key => keys.has(key))) return true;
  return freeFormPattern(keys)?.test(folded(text)) ?? false;
}
export const sampleCodePattern = (orderCodes: string[]) =>
  orderCodes.length ? new RegExp(`(?<![\\p{L}\\p{N}])(?:${orderCodes.map(escape).join("|")})-S\\d+(?![\\p{L}\\p{N}])`, "giu") : null;

function plain(value: ExcelJS.CellValue): Cell {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number" || typeof value === "string") return value;
  if (typeof value === "object" && "result" in value) return plain(value.result as ExcelJS.CellValue);
  if (typeof value === "object" && "richText" in value) return value.richText.map(part => part.text).join("");
  return String(value);
}
const DAY = /^(?:d|day)[\s._-]*\d{1,5}$/i;
// The field a text is in, for its one exception (null: none).
type Field = "FullName" | "PatientTerm" | "TimePoint" | null;
const METADATA_FIELDS: Record<string, Field> = { FullName: "FullName", PatientTerm: "PatientTerm", TimePointTerm: "TimePoint" };
const PROVENANCE_FIELDS: Record<string, Field> = {
  FullName: "FullName", header: "FullName", sampleName: "FullName", PatientTerm: "PatientTerm", PatientNumber: "PatientTerm", TimePointTerm: "TimePoint", TimePoint: "TimePoint",
};
const MATRIX_SHEETS = new Set(["Abundance", "Internal_Standards", "QC_Injections"]);
const parseJson = (text: string): unknown => { try { return JSON.parse(text); } catch { return undefined; } };
// Every string of a JSON value with the field it is under (an object's key; an array keeps its parent's).
const strings = (value: unknown, field: Field = null): [string, Field][] =>
  typeof value === "string" ? [[value, field]] : Array.isArray(value) ? value.flatMap(item => strings(item, field))
    : value && typeof value === "object" ? Object.entries(value).flatMap(([key, item]) => strings(item, PROVENANCE_FIELDS[key] ?? null)) : [];

// Where the built workbook carries one of `texts` (the client's patient codes and patient terms). orderCodes: the orders
// whose generated sample codes are removed before reading (the order's own; a study's sources).
export async function identifierHits(bytes: Buffer, input: { texts: Iterable<string | null | undefined>; orderCodes: string[] }): Promise<IdentifierHit[]> {
  const keys = keysOf(input.texts);
  if (!keys.size) return [];
  const sampleCodes = sampleCodePattern(input.orderCodes);
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(bytes as unknown as Parameters<typeof book.xlsx.load>[0]);
  // A text is read unless it is its own field's exception.
  const carries = (value: Cell | undefined, field: Field = null) => {
    if (value === null || value === undefined || typeof value === "number") return false;
    const text = String(value);
    if (field === "FullName" && fullNames.has(text)) return false;
    if (field === "PatientTerm" && pseudonymNumberIn(text) !== null) return false;
    if (field === "TimePoint" && DAY.test(text.trim())) return false;
    return carriesCode(value, keys, sampleCodes);
  };

  // The FullNames (not read in the FullName field: the agreed behaviour) and, for naming a sample, its code: Provenance sample_codes (order
  // builds: injection name → code; sample_header_mapping: injection name → header) or study_samples (FullName → code).
  const metadata = book.getWorksheet("Metadata");
  const header = metadata ? (metadata.getRow(1).values as ExcelJS.CellValue[]).slice(1).map(value => String(plain(value) ?? "")) : [];
  const fullNameAt = header.indexOf("FullName") + 1;
  const fullNames = new Set<string>();
  metadata?.eachRow((row, r) => { const name = plain(row.getCell(fullNameAt).value); if (r > 1 && fullNameAt && name !== null) fullNames.add(String(name)); });
  book.getWorksheet("Abundance")?.getRow(1).eachCell((cell, c) => { const name = plain(cell.value); if (c > 1 && name !== null) fullNames.add(String(name)); });
  const provenance = new Map<string, Cell>();
  book.getWorksheet("Provenance")?.eachRow((row, r) => { if (r > 1) provenance.set(String(plain(row.getCell(1).value)), plain(row.getCell(2).value)); });
  const codeOf = new Map<string, string>();
  const mapping = parseJson(String(provenance.get("sample_header_mapping") ?? "")) as { sampleName: string; header: string }[] | undefined;
  const codes = parseJson(String(provenance.get("sample_codes") ?? "")) as { sampleName: string; sampleCode: string }[] | undefined;
  for (const item of Array.isArray(codes) ? codes : []) {
    const head = (Array.isArray(mapping) ? mapping.find(entry => entry.sampleName === item.sampleName)?.header : undefined) ?? item.sampleName;
    codeOf.set(String(head), item.sampleCode);
  }
  const study = parseJson(String(provenance.get("study_samples") ?? "")) as { FullName: string; SampleCode: string | null }[] | undefined;
  for (const item of Array.isArray(study) ? study : []) if (item.SampleCode) codeOf.set(String(item.FullName), item.SampleCode);
  const sampleOf = (fullName: Cell) => fullName === null ? null : codeOf.get(String(fullName)) ?? String(fullName);

  const hits: IdentifierHit[] = [];
  book.eachSheet(sheet => {
    if (carriesCode(sheet.name, keys, sampleCodes)) hits.push({ sheet: sheet.name, column: "the sheet name", sample: null });
    if (sheet.name === "Metadata") {
      sheet.eachRow((row, r) => row.eachCell((cell, c) => {
        const column = header[c - 1] ?? cell.address.replace(/\d+$/, "");
        const value = plain(cell.value);
        if (r === 1) { if (carries(value)) hits.push({ sheet: sheet.name, column: `the column header ${cell.address}`, sample: null }); return; }
        if (column === "FullName") return;
        if (carries(value, METADATA_FIELDS[column] ?? null)) hits.push({ sheet: sheet.name, column, sample: sampleOf(plain(row.getCell(fullNameAt || 1).value)) });
      }));
    } else if (sheet.name === "Provenance") {
      sheet.eachRow((row, r) => {
        if (r === 1) { row.eachCell(cell => { if (carries(plain(cell.value))) hits.push({ sheet: sheet.name, column: `the column header ${cell.address}`, sample: null }); }); return; }
        const key = String(plain(row.getCell(1).value) ?? "");
        const value = plain(row.getCell(2).value);
        const json = typeof value === "string" && /^[[{]/.test(value.trim()) ? parseJson(value) : undefined;
        const texts: [Cell, Field][] = json !== undefined ? strings(json) : [[value, null]];
        if (carries(key) || texts.some(([text, field]) => carries(text, field))) hits.push({ sheet: sheet.name, column: key, sample: null });
      });
    } else {
      const matrix = MATRIX_SHEETS.has(sheet.name);
      sheet.eachRow((row, r) => row.eachCell((cell, c) => {
        if (matrix && r > 1 && c === 1) return; // a lipid name
        // A sample column header of a matrix sheet is the sample's FullName field (its exception: one of the FullNames).
        if (carries(plain(cell.value), matrix && r === 1 && c > 1 ? "FullName" : null)) hits.push({ sheet: sheet.name, column: r === 1 ? `the column header ${cell.address}` : `cell ${cell.address}`, sample: null });
      }));
    }
  });
  return hits;
}

const listed = (items: string[]) => {
  const head = items.slice(0, 5);
  const all = [...head, ...(items.length > 5 ? [`${items.length - 5} more`] : [])];
  return all.length <= 1 ? all.join("") : `${all.slice(0, -1).join(", ")} and ${all.at(-1)}`;
};
// The lab's wording of the hits (null when none): each sheet and column once, with the samples it holds them for.
// what: "An order dataset" / "A study dataset"; fix: what the lab changes, then builds again.
export function identifierProblem(hits: IdentifierHit[], what: string, fix: string): string | null {
  if (!hits.length) return null;
  const places = new Map<string, string[]>();
  for (const hit of hits) {
    const place = `${hit.sheet} ${hit.column}`;
    places.set(place, [...places.get(place) ?? [], ...(hit.sample ? [hit.sample] : [])]);
  }
  const where = listed([...places].map(([place, samples]) => samples.length ? `${place} (${listed([...new Set(samples)])})` : place));
  return `A patient code or patient term of this client is in ${where}. ${what} goes to the client with pseudonyms (PX-01, PX-02 ...), never with the client's patient codes or patient terms: ${fix}`;
}
