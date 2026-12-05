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
// TimePointTerm and any other column) and of the matrix sheets; every Provenance key and value (JSON values string by
// string). Not read, by decision:
// - the FullName (the client's own sample name: Metadata FullName, the sample column headers, and the same strings in
//   Provenance). The agreed FullName behaviour stays: an order dataset carries it as registered, and the study build
//   checks it against patient codes in its own check (study-dataset-build.ts codeBlockers), as before;
// - PatientTerm and anything spelled as a pseudonym (PX-01 ...): the build writes them; the collision of a pseudonym with
//   a code or term is its own check (pseudonym.ts pseudonymCollisions, rechecked by admin.record_checked_workbook);
// - a text that is only a day label ("D7", "Day 14": TimePointTerm, a study's TimePoint, a group named by its day): a
//   day, not a donor (the label reader reads "D7" alone as Donor-7);
// - the lipid names (column A of Abundance, Internal_Standards and QC_Injections below the header): instrument component
//   names, not free text (as the study check never read them), and numbers;
// - the order's generated sample codes (<order>-S<nnn>), removed from a text before it is read.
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
export function carriesCode(value: Cell | undefined, keys: Set<string>, sampleCodes: RegExp | null): boolean {
  if (value === null || value === undefined || typeof value === "number" || !keys.size) return false;
  const text = String(value).normalize("NFKC").replace(sampleCodes ?? /$^/, " ");
  return personKeysIn(text).some(key => keys.has(key));
}
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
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
const MATRIX_SHEETS = new Set(["Abundance", "Internal_Standards", "QC_Injections"]);
const parseJson = (text: string): unknown => { try { return JSON.parse(text); } catch { return undefined; } };
const strings = (value: unknown): string[] =>
  typeof value === "string" ? [value] : Array.isArray(value) ? value.flatMap(strings) : value && typeof value === "object" ? Object.values(value).flatMap(strings) : [];

// Where the built workbook carries one of `texts` (the client's patient codes and patient terms). orderCodes: the orders
// whose generated sample codes are removed before reading (the order's own; a study's sources).
export async function identifierHits(bytes: Buffer, input: { texts: Iterable<string | null | undefined>; orderCodes: string[] }): Promise<IdentifierHit[]> {
  const keys = keysOf(input.texts);
  if (!keys.size) return [];
  const sampleCodes = sampleCodePattern(input.orderCodes);
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(bytes as unknown as Parameters<typeof book.xlsx.load>[0]);
  const carries = (value: Cell | undefined) => {
    if (value === null || value === undefined || typeof value === "number") return false;
    if (pseudonymNumberIn(String(value)) !== null || fullNames.has(String(value)) || DAY.test(String(value).trim())) return false;
    return carriesCode(value, keys, sampleCodes);
  };

  // The FullNames (not read: the agreed behaviour) and, for naming a sample, its code: Provenance sample_codes (order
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
        if (column === "FullName" || column === "PatientTerm") return;
        if (carries(value)) hits.push({ sheet: sheet.name, column, sample: sampleOf(plain(row.getCell(fullNameAt || 1).value)) });
      }));
    } else if (sheet.name === "Provenance") {
      sheet.eachRow((row, r) => {
        if (r === 1) { row.eachCell(cell => { if (carries(plain(cell.value))) hits.push({ sheet: sheet.name, column: `the column header ${cell.address}`, sample: null }); }); return; }
        const key = String(plain(row.getCell(1).value) ?? "");
        const value = plain(row.getCell(2).value);
        const json = typeof value === "string" && /^[[{]/.test(value.trim()) ? parseJson(value) : undefined;
        const texts = json !== undefined ? strings(json) : [value];
        if (carries(key) || texts.some(text => carries(text as Cell))) hits.push({ sheet: sheet.name, column: key, sample: null });
      });
    } else {
      const matrix = MATRIX_SHEETS.has(sheet.name);
      sheet.eachRow((row, r) => row.eachCell((cell, c) => {
        if (matrix && r > 1 && c === 1) return; // a lipid name
        if (carries(plain(cell.value))) hits.push({ sheet: sheet.name, column: r === 1 ? `the column header ${cell.address}` : `cell ${cell.address}`, sample: null });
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
