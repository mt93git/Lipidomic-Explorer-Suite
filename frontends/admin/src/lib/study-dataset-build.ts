import "server-only";
import ExcelJS from "exceljs";
import { buildDatasetV1, internalStandardKit, METADATA_COLUMNS, type Analyte, type ClassifiedSciex, type SampleMetadata } from "@lipidomic/admin-ingest";
import { DATASET_SHEETS, digest } from "./release-build";
import { timePointOf } from "./study-dataset";

// The study dataset build (0048). From the released order workbooks a study version combines, ONE workbook in the
// dataset v1 format Nexo's API already reads (frontends/nexo-api/datasets.R api_dataset_read), written by the same
// writer as every order dataset (@lipidomic/admin-ingest buildDatasetV1). Cells are copied, never transformed:
// - Abundance and Internal_Standards: the union of rows (first seen first), every source's sample columns; a row a
//   source did not measure is empty for its samples.
// - Metadata: exactly the six columns Nexo accepts. Group1/Group2/Replicate as the source wrote them; PatientTerm = the
//   patient pseudonym of the sample's visit and TimePointTerm = D<day> (Nexo maps them to PatientNumber and TimePoint),
//   both empty for a sample without a visit, TimePointTerm empty while the visit's day is pending. A seventh column
//   would make Nexo refuse the workbook, so Batch and SourceOrder go to Provenance (study_samples).
// - QC_Injections: every source's QC columns, named <order>/<name> (orders reuse QC names).
// - Provenance: dataset_format 1; dataset_version "<study> v<N>"; source_txt_sha256 is the digest of study_sources'
//   text (the sources' own TXT digests are in their workbooks); study_code, study_version, study_sources, study_samples.

export type StudySourceSample = { code: string; fullName: string; patient: string | null; day: number | null; batch: string | null };
export type StudySource = {
  datasetId: string; orderCode: string; version: number; sha256: string; bytes: Buffer;
  // The order's registered samples with their visit (patient pseudonym, day) and Admin's batch code, if any.
  samples: StudySourceSample[];
  // The order dataset this one replaces since the previous study version (a newer version of the same order).
  replaces?: { datasetId: string; version: number } | null;
};
export type StudySampleRow = { FullName: string; SampleCode: string | null; SourceOrder: string; Batch: string; PatientNumber: string; TimePoint: string };
export type StudyBuild = { bytes: Buffer; sha256: string; sizeBytes: number; samples: number; lipids: number; rows: StudySampleRow[]; blockers: string[] };

type Cell = string | number | null;
type Parsed = {
  headers: string[]; lipids: Analyte[]; standards: Analyte[]; qc: { names: string[]; types: string[]; rows: Analyte[] };
  metadata: Map<string, Record<string, Cell>>; provenance: Record<string, Cell>;
};

function plain(value: ExcelJS.CellValue): Cell {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number" || typeof value === "string") return value;
  if (typeof value === "object" && "result" in value) return plain(value.result as ExcelJS.CellValue);
  if (typeof value === "object" && "richText" in value) return value.richText.map(part => part.text).join("");
  return String(value);
}
function sheetRows(book: ExcelJS.Workbook, name: string): Cell[][] {
  const rows: Cell[][] = [];
  const sheet = book.getWorksheet(name)!;
  const width = sheet.getRow(1).cellCount;
  sheet.eachRow({ includeEmpty: false }, row => { rows.push(Array.from({ length: width }, (_, i) => plain(row.getCell(i + 1).value))); });
  return rows;
}
function matrix(rows: Cell[][], label: string): { columns: string[]; rows: Analyte[] } {
  const [header = [], ...body] = rows;
  return {
    columns: header.slice(1).map(String),
    rows: body.filter(row => row[0] !== null).map(([name, ...values]) => ({
      name: String(name),
      values: values.map(value => {
        if (value === null || typeof value === "number") return value;
        throw new Error(`${label}: "${String(name)}" holds a value that is not a number.`);
      }),
    })),
  };
}

async function readSource(source: StudySource): Promise<Parsed> {
  const label = `${source.orderCode} v${source.version}`;
  if (digest(source.bytes) !== source.sha256) throw new Error(`The stored workbook of ${label} does not match its recorded SHA-256; nothing was built.`);
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(source.bytes as unknown as Parameters<typeof book.xlsx.load>[0]);
  const names = book.worksheets.map(sheet => sheet.name);
  if (names.join("|") !== DATASET_SHEETS.join("|")) throw new Error(`${label} is not a dataset v1 workbook (sheets ${names.join(", ")}).`);
  const provenance = Object.fromEntries(sheetRows(book, "Provenance").slice(1).map(([key, value]) => [String(key), value]));
  if (String(provenance.dataset_format) !== "1") throw new Error(`${label} does not state dataset_format 1.`);
  const abundance = matrix(sheetRows(book, "Abundance"), label);
  const standards = matrix(sheetRows(book, "Internal_Standards"), label);
  const qc = matrix(sheetRows(book, "QC_Injections"), label);
  const [metaHeader = [], ...metaRows] = sheetRows(book, "Metadata");
  if (metaHeader.join("|") !== METADATA_COLUMNS.join("|")) throw new Error(`${label}: the Metadata sheet does not have the six dataset v1 columns.`);
  const metadata = new Map(metaRows.map(row => [String(row[0]), Object.fromEntries(METADATA_COLUMNS.map((column, i) => [column, row[i] ?? null]))]));
  const qcTypes = JSON.parse(String(provenance.qc_injection_types ?? "[]")) as { name: string; type: string }[];
  return {
    headers: abundance.columns, lipids: abundance.rows, standards: standards.rows, metadata, provenance,
    qc: { names: qc.columns, types: qc.columns.map(name => qcTypes.find(item => item.name === name)?.type ?? "Quality Control"), rows: qc.rows },
  };
}

// Rows by name across sources, each row's values laid over every source's columns (empty where a source lacks it).
function union(parts: { rows: Analyte[]; width: number }[]): Analyte[] {
  const order: string[] = [];
  const byName = new Map<string, (number | null)[]>();
  const total = parts.reduce((sum, part) => sum + part.width, 0);
  let offset = 0;
  for (const part of parts) {
    for (const row of part.rows) {
      if (!byName.has(row.name)) { byName.set(row.name, Array(total).fill(null)); order.push(row.name); }
      row.values.forEach((value, i) => { byName.get(row.name)![offset + i] = value; });
    }
    offset += part.width;
  }
  return order.map(name => ({ name, values: byName.get(name)! }));
}

const parse = <T,>(text: Cell, fallback: T): T => { try { return text === null ? fallback : JSON.parse(String(text)) as T; } catch { return fallback; } };
const shown = (items: string[]) => items.slice(0, 5).join(", ") + (items.length > 5 ? ` and ${items.length - 5} more` : "");

// Nexo's API (and Team) refuse a design column that is empty for some samples only. What would be refused, worded for
// the lab: the empty samples, by sample code.
function blockersOf(rows: StudySampleRow[], metas: Record<string, Cell>[]): string[] {
  const blank = (value: Cell) => value === null || String(value).trim() === "";
  const names: Record<string, [string, string]> = {
    Group1Term: ["Group1Term", "fill it in the order's sample registry and release the order dataset again"],
    Group2Term: ["Group2Term", "fill it in the order's sample registry and release the order dataset again"],
    ReplicateTerm: ["ReplicateTerm", "fill it in the order's sample registry and release the order dataset again"],
    PatientTerm: ["Patient", "link these samples to a visit first"],
    TimePointTerm: ["Day", "give these samples a visit with a known day first"],
  };
  return Object.entries(names).flatMap(([column, [label, fix]]) => {
    const empty = rows.filter((_, i) => blank(metas[i][column]));
    if (!empty.length || empty.length === rows.length) return [];
    const more = empty.length > 5 ? " The full list is under Patients and days above." : "";
    return [`${label} is missing for ${empty.length} of ${rows.length} samples (${shown(empty.map(row => row.SampleCode ?? row.FullName))}). Nexo cannot open a study dataset where only some samples have a ${label.toLowerCase()}: ${fix}.${more}`];
  });
}

export async function buildStudyWorkbook(input: { studyCode: string; version: number; sources: StudySource[] }): Promise<StudyBuild> {
  if (!input.sources.length) throw new Error(`${input.studyCode} has no released order dataset to combine.`);
  const parsed = await Promise.all(input.sources.map(readSource));
  const owner = new Map<string, string>();
  const rows: StudySampleRow[] = [];
  const metas: Record<string, Cell>[] = []; // each row's six Metadata cells
  parsed.forEach((book, s) => {
    const source = input.sources[s];
    const mapping = parse<{ sampleName: string; header: string }[]>(book.provenance.sample_header_mapping, []);
    for (const header of book.headers) {
      if (owner.has(header)) throw new Error(`The sample column "${header}" is in both ${owner.get(header)} and ${source.orderCode}; the study dataset needs unique sample names. Nothing was built.`);
      owner.set(header, source.orderCode);
      const sampleName = mapping.find(item => item.header === header)?.sampleName ?? header;
      // The registry rule of matchSamples (lib/release.ts): the sample code, the FullName, or an injection name ending in the code.
      const sample = source.samples.find(item => item.code === sampleName || item.fullName === sampleName || item.fullName === header || sampleName.endsWith(`_${item.code}`)) ?? null;
      metas.push({ ...(book.metadata.get(header) ?? {}), PatientTerm: sample?.patient ?? null, TimePointTerm: timePointOf(sample?.day) || null });
      rows.push({
        FullName: header, SampleCode: sample?.code ?? null, SourceOrder: source.orderCode, Batch: sample?.batch ?? source.orderCode,
        PatientNumber: sample?.patient ?? "", TimePoint: timePointOf(sample?.day),
      });
    }
  });

  const lipids = union(parsed.map(book => ({ rows: book.lipids, width: book.headers.length })));
  const standards = union(parsed.map(book => ({ rows: book.standards, width: book.headers.length })));
  const qcNames = parsed.flatMap((book, s) => book.qc.names.map(name => `${input.sources[s].orderCode}/${name}`));
  const qcTypes = parsed.flatMap(book => book.qc.types);
  const classified = {
    samples: rows.map(row => ({ name: row.FullName, type: "Unknown" })),
    lipids,
    internalStandards: standards.map(row => ({ ...row, kit: internalStandardKit(row.name) ?? "other" })),
    qcInjections: { samples: qcNames.map((name, i) => ({ name, type: qcTypes[i] })), analytes: union(parsed.map(book => ({ rows: book.qc.rows, width: book.qc.names.length }))) },
    droppedRows: [...new Set(parsed.flatMap(book => parse<string[]>(book.provenance.exclusions, [])))],
    rules: { dropList: [...new Set(parsed.flatMap(book => parse<{ dropList?: string[] }>(book.provenance.filters, {}).dropList ?? []))] },
    counts: {} as ClassifiedSciex["counts"], // not written by the writer
  } satisfies ClassifiedSciex;
  const metadata: SampleMetadata[] = rows.map((row, i) => ({
    sampleName: row.FullName, FullName: row.FullName, Group1Term: metas[i].Group1Term, Group2Term: metas[i].Group2Term,
    ReplicateTerm: metas[i].ReplicateTerm, PatientTerm: metas[i].PatientTerm, TimePointTerm: metas[i].TimePointTerm,
  }));
  const studySources = JSON.stringify(input.sources.map((source, s) => ({
    orderCode: source.orderCode, datasetId: source.datasetId, version: source.version, sha256: source.sha256,
    samples: parsed[s].headers.length, replaces: source.replaces ?? null,
  })));
  const distinct = (key: string) => [...new Set(parsed.map(book => book.provenance[key]).filter(value => value !== null && value !== "not provided").map(String))].join("; ") || undefined;
  const bytes = await buildDatasetV1(classified, {
    headerMode: "sampleName", metadata,
    provenance: {
      sourceText: studySources, datasetVersion: `${input.studyCode} v${input.version}`,
      sciexOsVersion: distinct("sciex_os_version"), processingMethod: distinct("processing_method"),
      extra: [
        ["study_code", input.studyCode], ["study_version", input.version], ["study_sources", studySources],
        ["study_samples", JSON.stringify(rows)],
      ],
    },
  });
  return {
    bytes, sha256: digest(bytes), sizeBytes: bytes.byteLength, samples: rows.length, lipids: lipids.length, rows, blockers: blockersOf(rows, metas),
  };
}
