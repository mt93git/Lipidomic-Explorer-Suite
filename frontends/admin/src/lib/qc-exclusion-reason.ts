import ExcelJS from "exceljs";
import { METADATA_COLUMNS, QC_METADATA_COLUMNS } from "@lipidomic/admin-ingest";
const DATASET_SHEETS = ["Abundance", "Metadata", "Internal_Standards", "QC_Injections", "Provenance"];
import { isQcPublicLabel } from "./qc-public-reason";

// W4c (risk 25): the lab's QC exclusions reach the client in the frozen workbook (Metadata qc_excluded /
// qc_exclusion_reason). Since the review's ASTR1 (0080) the reason written is a label of the closed list (qc-public-reason.ts),
// never the lab's free text, which no screening could make safe. This reader checks a stored workbook before it is signed
// (and the build checks its own bytes before uploading them). Round 2 (ASTR13): the workbook is checked as Nexo reads it
// (frontends/nexo-api/datasets.R), not by its header alone:
// - the five dataset v1 sheets in order, Provenance dataset_format 1;
// - Abundance: Lipid, then unique nonblank sample columns; Internal_Standards with the same columns;
// - Metadata: the six dataset v1 columns and the two QC columns (a six-column workbook was built before W4c: it holds no
//   decisions and is refused, build it again), exactly one row per Abundance sample column, no other row;
// - each row's qc_excluded is TRUE or FALSE; TRUE carries a label of the list, FALSE no reason.

type Cell = string | number | boolean | null;
function plain(value: ExcelJS.CellValue): Cell {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number" || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "object" && "result" in value) return plain(value.result as ExcelJS.CellValue);
  if (typeof value === "object" && "richText" in value) return value.richText.map(part => part.text).join("");
  return String(value);
}
const parseJson = (text: unknown): unknown => { try { return JSON.parse(String(text ?? "")); } catch { return undefined; } };
const listed = (items: string[]) => items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
const SIX = METADATA_COLUMNS.join("|");
const EIGHT = [...METADATA_COLUMNS, ...QC_METADATA_COLUMNS].join("|");

// What is wrong with a stored workbook's QC decisions (null: nothing). Each bad row is named by its sample code when
// the workbook's Provenance records it (sample_codes through sample_header_mapping), else by its FullName.
export async function storedWorkbookQcProblem(bytes: Buffer | Uint8Array | null | undefined): Promise<string | null> {
  if (!bytes || !bytes.length) return "its stored workbook is missing.";
  const book = new ExcelJS.Workbook();
  try {
    await book.xlsx.load(bytes as unknown as Parameters<typeof book.xlsx.load>[0]);
  } catch {
    return "its stored workbook cannot be read.";
  }
  const names = book.worksheets.map(sheet => sheet.name);
  if (!names.includes("Metadata")) return "its stored workbook has no Metadata sheet.";
  if (names.join("|") !== DATASET_SHEETS.join("|")) return `its stored workbook does not have the dataset v1 sheets (${DATASET_SHEETS.join(", ")}) in this order.`;
  const headerOf = (sheet: ExcelJS.Worksheet) => {
    const header = ((sheet.getRow(1).values ?? []) as ExcelJS.CellValue[]).slice(1).map(value => String(plain(value) ?? ""));
    while (header.length && !header.at(-1)) header.pop();
    return header;
  };
  const metadata = book.getWorksheet("Metadata")!;
  const header = headerOf(metadata);
  if (header.join("|") === SIX) return "it was built before the lab's QC decisions were written into its workbook.";
  if (header.join("|") !== EIGHT) return "its Metadata sheet does not have the dataset v1 columns.";
  const abundance = headerOf(book.getWorksheet("Abundance")!);
  const samples = abundance.slice(1);
  if (abundance[0] !== "Lipid" || !samples.length || samples.some(name => !name.trim()) || new Set(samples).size !== samples.length) {
    return "its Abundance sheet does not start with Lipid followed by unique, nonblank sample columns.";
  }
  if (headerOf(book.getWorksheet("Internal_Standards")!).join("|") !== abundance.join("|")) return "its Internal_Standards sheet does not have the Abundance sample columns.";
  const format = new Map<string, Cell>();
  book.getWorksheet("Provenance")!.eachRow((row, r) => { if (r > 1) format.set(String(plain(row.getCell(1).value)), plain(row.getCell(2).value)); });
  if (String(format.get("dataset_format") ?? "") !== "1") return "its Provenance does not state dataset_format 1.";
  const rowNames: string[] = [];
  metadata.eachRow((row, r) => { if (r > 1) rowNames.push(String(plain(row.getCell(1).value) ?? "")); });
  const twice = [...new Set(rowNames.filter((name, i) => rowNames.indexOf(name) !== i))];
  const missing = samples.filter(name => !rowNames.includes(name)), extra = rowNames.filter(name => !samples.includes(name));
  if (twice.length || missing.length || extra.length) {
    return `its Metadata sheet does not hold exactly one row for each Abundance sample column (${[
      twice.length ? `twice: ${listed(twice.slice(0, 5))}` : "", missing.length ? `missing: ${listed(missing.slice(0, 5))}` : "", extra.length ? `not in Abundance: ${listed(extra.slice(0, 5))}` : "",
    ].filter(Boolean).join("; ")}).`;
  }
  const provenance = new Map<string, Cell>();
  book.getWorksheet("Provenance")?.eachRow((row, r) => { if (r > 1) provenance.set(String(plain(row.getCell(1).value)), plain(row.getCell(2).value)); });
  const mapping = parseJson(provenance.get("sample_header_mapping")) as { sampleName: string; header: string }[] | undefined;
  const codes = parseJson(provenance.get("sample_codes")) as { sampleName: string; sampleCode: string }[] | undefined;
  const codeOf = new Map<string, string>();
  for (const item of Array.isArray(codes) ? codes : []) {
    codeOf.set(String((Array.isArray(mapping) ? mapping.find(entry => entry.sampleName === item.sampleName)?.header : undefined) ?? item.sampleName), item.sampleCode);
  }
  const bad: string[] = [];
  metadata.eachRow((row, r) => {
    if (r === 1) return;
    const flag = plain(row.getCell(7).value), reason = plain(row.getCell(8).value);
    const text = reason === null ? "" : String(reason).trim();
    const fine = (flag === true && isQcPublicLabel(text)) || (flag === false && !text);
    if (!fine) {
      const fullName = String(plain(row.getCell(1).value) ?? `row ${r}`);
      bad.push(codeOf.get(fullName) ?? fullName);
    }
  });
  if (!bad.length) return null;
  return `the QC decision of ${listed(bad)} is not TRUE with a reason from the list or FALSE without one: only reasons from the list reach the client.`;
}
