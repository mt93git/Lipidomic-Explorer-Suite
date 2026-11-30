import { parsePatientId } from "@/lib/sample-label";

// Reads a paste from the clinicians' Excel (tab-separated, header row; patient rows "Yale-003" and sample rows
// "Yale-003-D5" mixed). Privacy by design: only the allowed fields below leave this parser, per patient pseudonym.
// Every other column (ages, dates, history, medications, counts, notes…) is dropped on purpose and only its header is
// reported, so the UI can say "7 columns ignored on purpose". A sample row maps to its patient without the day.

export type ClinicalPatient = { patient: string; disease_category: string | null };
export type ClinicalSheet = {
  patients: ClinicalPatient[];
  ignoredColumns: string[];
  conflicts: { patient: string; values: string[] }[];
  skippedRows: { row: number; reason: string }[];
  error?: string;
};

const headerKey = (header: string) => header.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const PATIENT_HEADERS = new Set(["patient id", "patient", "patientid", "subject id", "subject", "participant id", "participant", "pseudonym"]);
// The allowed fields. Adding one here is a privacy decision: it must be agreed with the clinicians first.
const ALLOWED_FIELDS = { disease_category: new Set(["disease category", "diseasecategory", "disease group", "diagnosis category", "category"]) };

// Excel copies cells with tabs, newlines or quotes inside double quotes ("" for a quote); everything else is raw.
function readTsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false, i = 0;
  const endCell = () => { row.push(cell); cell = ""; };
  while (i < text.length) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') { cell += '"'; i += 2; continue; }
      if (char === '"') quoted = false; else cell += char;
    } else if (char === '"' && cell === "") quoted = true;
    else if (char === "\t") endCell();
    else if (char === "\n" || char === "\r") { endCell(); rows.push(row); row = []; if (char === "\r" && text[i + 1] === "\n") i++; }
    else cell += char;
    i++;
  }
  if (cell !== "" || row.length) { endCell(); rows.push(row); }
  return rows;
}

const clean = (value: string | undefined) => (value ?? "").replace(/\s+/g, " ").trim();

export function parseClinicalSheet(text: string): ClinicalSheet {
  const empty: ClinicalSheet = { patients: [], ignoredColumns: [], conflicts: [], skippedRows: [] };
  const blank = (row: string[]) => !row.some(cell => clean(cell));
  const table = readTsv(text);
  const headerIndex = table.findIndex(row => !blank(row));
  const header = table[headerIndex], rows = table.slice(headerIndex + 1);
  if (headerIndex < 0) return { ...empty, error: "The paste is empty: copy the header row and the rows below it." };

  const patientColumn = header.findIndex(cell => PATIENT_HEADERS.has(headerKey(cell)));
  if (patientColumn < 0) return { ...empty, error: "No Patient ID column: the header row needs a column named Patient ID." };
  const fieldColumns = new Map<keyof typeof ALLOWED_FIELDS, number>();
  const ignoredColumns: string[] = [];
  header.forEach((cell, index) => {
    if (index === patientColumn) return;
    const field = (Object.keys(ALLOWED_FIELDS) as (keyof typeof ALLOWED_FIELDS)[]).find(name => ALLOWED_FIELDS[name].has(headerKey(cell)));
    if (field && !fieldColumns.has(field)) fieldColumns.set(field, index);
    else ignoredColumns.push(clean(cell) || `Unnamed column ${index + 1}`);
  });

  // Rows are numbered as in Excel (header = its own row). Per patient, the distinct non-empty categories in first-seen spelling (compared case-insensitively).
  const categories = new Map<string, string[]>();
  const skippedRows: ClinicalSheet["skippedRows"] = [];
  rows.forEach((row, index) => {
    if (blank(row)) return;
    const id = clean(row[patientColumn]);
    const parsed = id ? parsePatientId(id) : null;
    if (!parsed) { skippedRows.push({ row: headerIndex + index + 2, reason: id ? `Patient ID "${id}" is not a pseudonym like Yale-003` : "No Patient ID" }); return; }
    const seen = categories.get(parsed.patient) ?? [];
    categories.set(parsed.patient, seen);
    const columnIndex = fieldColumns.get("disease_category");
    const category = columnIndex === undefined ? "" : clean(row[columnIndex]);
    if (category && !seen.some(value => value.toLowerCase() === category.toLowerCase())) seen.push(category);
  });

  const conflicts = [...categories].filter(([, values]) => values.length > 1).map(([patient, values]) => ({ patient, values }));
  const patients = [...categories].map(([patient, values]) => ({ patient, disease_category: values.length === 1 ? values[0] : null }));
  return { patients, ignoredColumns, conflicts, skippedRows };
}
