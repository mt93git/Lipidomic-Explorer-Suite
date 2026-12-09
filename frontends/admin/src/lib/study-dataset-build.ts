import "server-only";
import ExcelJS from "exceljs";
import { buildDatasetV1, internalStandardKit, METADATA_COLUMNS, QC_METADATA_COLUMNS, type Analyte, type ClassifiedSciex, type SampleMetadata } from "@lipidomic/admin-ingest";
import { DATASET_SHEETS, digest } from "./release-build";
import { identifierHits, identifierProblem, keysOf, carriesCode, sampleCodePattern } from "./identifier-check";
import { collisionProblem, patientTermsOf, pseudonymCollisions } from "./pseudonym";
import { timePointOf } from "./study-dataset";
import { QC_PUBLIC_REASONS, qcPublicReasonLabels, type QcPublicReason } from "./qc-public-reason";

// The study dataset build (0048). From the released order workbooks a study version combines, ONE workbook in the
// dataset v1 format Nexo's API already reads (frontends/nexo-api/datasets.R api_dataset_read), written by the same
// writer as every order dataset (@lipidomic/admin-ingest buildDatasetV1). Cells are copied, never transformed:
// - Abundance and Internal_Standards: the union of rows (first seen first), every source's sample columns; a row a
//   source did not measure is empty for its samples.
// - Metadata: exactly the six columns Nexo accepts. Group1/Group2/Replicate as the source wrote them; PatientTerm = the
//   client pseudonym of the sample's visit's patient (PX-01, PX-02 ...; admin.client_pseudonym, 0058: the same one every
//   published workbook of the client uses, order datasets included) and
//   TimePointTerm = D<day> (Nexo maps them to PatientNumber and TimePoint), both empty for a sample without a visit,
//   TimePointTerm empty while the visit's day is pending. A seventh column would make Nexo refuse the workbook, so
//   Batch and SourceOrder go to Provenance (study_samples).
// - The lab's patient code (Yale-012, P-31) never goes out in a study workbook (project owner's decision 2026-12-05,
//   "Seudónimo y día"): the source's PatientTerm is not copied, and a workbook in which a text that can carry a person
//   (a FullName, a group term, a batch or QC name, a free-text Provenance value) still names one of the client's
//   patients, in any spelling the lab treats as the same person, is built but held with a blocker naming the samples
//   or cells; names are never rewritten here. Each column is paired with its sample by the immutable sample code the
//   order build recorded for it (Provenance sample_codes), or the code its injection name carries; never by the FullName
//   the registry holds now (third review of 2026-12-05, finding 4).
// - QC_Injections: every source's QC columns, named <order>/<name> (orders reuse QC names).
// - Provenance: dataset_format 1; dataset_version "<study> v<N>"; source_txt_sha256 is the digest of study_sources'
//   text (the sources' own TXT digests are in their workbooks); study_code, study_version, study_sources, study_samples.

// patientTerm: the sample's own patient term as the client registered it (never written; 0059, Review 7: it goes into
// allocation with the visit's patient).
export type StudySourceSample = { code: string; fullName: string; patientId: string | null; day: number | null; batch: string | null; patientTerm?: string | null };
export type StudySource = {
  datasetId: string; orderCode: string; version: number; sha256: string; bytes: Buffer;
  // The order's registered samples with their visit (its patient's id, day) and Admin's batch code, if any.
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
  // W4c review ASTR7: each sample column's frozen QC decision (Metadata qc_excluded / qc_exclusion_reason), when the
  // source version carries them (null: a version built before W4c).
  qcDecisions: Map<string, { excluded: boolean; reason: QcPublicReason | null }> | null;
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
  // W4c: an order workbook built since carries the lab's QC decisions after the six (qc_excluded, qc_exclusion_reason).
  // Review ASTR7: the study carries each sample's decision from its source version (a reason only from the list: any
  // other text, which no version since 0080 holds, goes out as "Other"; a flag that is not TRUE/FALSE is refused).
  const withQc = metaHeader.join("|") === [...METADATA_COLUMNS, ...QC_METADATA_COLUMNS].join("|");
  if (metaHeader.join("|") !== METADATA_COLUMNS.join("|") && !withQc) {
    throw new Error(`${label}: the Metadata sheet does not have the six dataset v1 columns.`);
  }
  // Round-2 review ASTR7: exactly one Metadata row per Abundance column (as Nexo's reader, datasets.R): a missing row or
  // a FullName twice (the first excluding, the second including) is an error, never an inclusion.
  const metaNames = metaRows.map(row => String(row[0] ?? ""));
  const twice = [...new Set(metaNames.filter((name, i) => metaNames.indexOf(name) !== i))];
  const missing = abundance.columns.filter(name => !metaNames.includes(name));
  const extra = metaNames.filter(name => !abundance.columns.includes(name));
  if (twice.length || missing.length || extra.length) {
    throw new Error(`${label}: the Metadata sheet must hold exactly one row for each Abundance sample column (${[
      twice.length ? `twice: ${shown(twice)}` : "", missing.length ? `missing: ${shown(missing)}` : "", extra.length ? `not in Abundance: ${shown(extra)}` : "",
    ].filter(Boolean).join("; ")}); nothing was built.`);
  }
  const metadata = new Map(metaRows.map(row => [String(row[0]), Object.fromEntries(METADATA_COLUMNS.map((column, i) => [column, row[i] ?? null]))]));
  // Round 2: a reason is a label of the catalogue, read back as its code; anything else is refused (no version built
  // since W4c's second round can hold it), as is a flag that is not TRUE/FALSE or FALSE with a reason.
  const qcDecisions = withQc ? new Map(metaRows.map(row => {
    // plain() reads an Excel boolean as "true" / "false".
    const flag = row[6] === "true" ? true : row[6] === "false" ? false : null, reason = row[7] === null || row[7] === undefined ? "" : String(row[7]).trim();
    const code = QC_PUBLIC_REASONS.find(item => qcPublicReasonLabels[item] === reason);
    if (flag === null || (flag && !code) || (!flag && reason)) {
      throw new Error(`${label}: the QC decision of "${String(row[0])}" is not TRUE with a reason from the list or FALSE without one; nothing was built.`);
    }
    return [String(row[0]), { excluded: flag, reason: flag ? code! : null }] as const;
  })) : null;
  const qcTypes = JSON.parse(String(provenance.qc_injection_types ?? "[]")) as { name: string; type: string }[];
  return {
    headers: abundance.columns, lipids: abundance.rows, standards: standards.rows, metadata, provenance, qcDecisions,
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
// the lab: the empty samples, by sample code. Patient and day are never published blank (second review of 2026-12-05,
// finding 4): an entirely blank PatientTerm or TimePointTerm column holds the publish too, and so does any source
// column that paired with no registered sample (`unpaired`, by its column id).
function blockersOf(rows: StudySampleRow[], metas: Record<string, Cell>[], unpaired: string[] = []): string[] {
  const blank = (value: Cell) => value === null || String(value).trim() === "";
  const names: Record<string, [string, string]> = {
    Group1Term: ["Group1Term", "fill it in the order's sample registry and release the order dataset again"],
    Group2Term: ["Group2Term", "fill it in the order's sample registry and release the order dataset again"],
    ReplicateTerm: ["ReplicateTerm", "fill it in the order's sample registry and release the order dataset again"],
    PatientTerm: ["Patient", "link these samples to a visit first"],
    TimePointTerm: ["Day", "give these samples a visit with a known day first"],
  };
  const person = new Set(["PatientTerm", "TimePointTerm"]);
  const paired = unpaired.length ? [`${unpaired.length} of ${rows.length} sample columns could not be paired with one registered sample (${shown(unpaired)}): their patient and day are unknown. Release the order dataset again from its current sample registry, or restore the sample's code or FullName, before publishing.`] : [];
  return [...paired, ...Object.entries(names).flatMap(([column, [label, fix]]) => {
    const empty = rows.filter((_, i) => blank(metas[i][column]));
    if (!empty.length || (empty.length === rows.length && !person.has(column))) return [];
    const more = empty.length > 5 ? " The full list is under Patients and days above." : "";
    const why = person.has(column) ? "A study dataset is published only when every sample has a patient and a day" : `Nexo cannot open a study dataset where only some samples have a ${label.toLowerCase()}`;
    return [`${label} is missing for ${empty.length} of ${rows.length} samples (${shown(empty.map(row => row.SampleCode ?? row.FullName))}). ${why}: ${fix}.${more}`];
  })];
}

// ---------------------------------------------------------------- patient codes

// Review of 2026-12-05, findings 1 and 2, and 0059 (Review 1). A person is found as the lab finds one (sample-label.ts
// personKeysIn and personKey): any spelling the lab treats as the same person (Patient-31, P-031, P31D7, P–31 for P-31;
// D31, Donor-031 for Donor-31), never a longer number (P-3 is not P-31). The FullName against the client's patient codes,
// as before; every other client-readable cell (identifier-check.ts: sheet names, headers, Metadata, QC names, Provenance)
// against the codes and the client's own patient terms. Never a number, a lipid name, a generated sample code
// (<order>-S<nnn>, removed from the text before it is read) or a pseudonym (PatientTerm and PatientNumber, which the
// build writes). A code that is a number alone is no person and finds nothing.
// The keys and the reader are the shared identifier check's (identifier-check.ts keysOf / carriesCode).
const WHY = "A study dataset goes to the client with pseudonyms (PX-01, PX-02 ...), never with patient codes";

// Where the built workbook would carry one of the client's patient codes or patient terms, worded for the lab: the
// FullName (the sample's column header) against the patient codes, by sample, as before (the agreed FullName behaviour);
// then every other client-readable cell against codes and terms, the check the order build runs too (0059, Review 1:
// identifier-check.ts).
async function codeBlockers(bytes: Buffer, rows: StudySampleRow[], ids: string[], codes: string[], terms: (string | null)[], orderCodes: string[]): Promise<string[]> {
  const keys = keysOf(codes);
  const sampleCodes = sampleCodePattern(orderCodes);
  const hit = rows.flatMap((row, i) => carriesCode(row.FullName, keys, sampleCodes) ? [ids[i]] : []);
  const out = hit.length ? [`A patient code is in the FullName (the sample's column header) of ${hit.length} of ${rows.length} samples (${shown(hit)}). ${WHY}: it cannot be published until these FullNames are changed in the order's sample registry and the order dataset is released again.`] : [];
  const problem = identifierProblem(await identifierHits(bytes, { texts: [...codes, ...terms], orderCodes }), "A study dataset",
    "it cannot be published until those names are changed where they come from (the results file or the order's sample registry) and the order dataset is released again.");
  return problem ? [...out, problem] : out;
}

// The registered sample of a source column (third review of 2026-12-05, finding 4), by its immutable sample code only:
// the one the order build recorded for that injection (Provenance sample_codes, `recorded`). An older build without that
// record is never paired, not even by the code its injection name seems to carry (the old matcher may have chosen another
// row by FullName; quick check of 2026-12-05, finding 3), and never by the FullName the registry holds now.
// "fullName": an older build without the record (held: rebuild the order dataset first); null: not paired (held).
function pairedSample(samples: StudySourceSample[], sampleName: string, recorded: Map<string, string> | null): StudySourceSample | "fullName" | null {
  const one = (found: StudySourceSample[]) => found.length === 1 ? found[0] : null;
  if (recorded) {
    const code = recorded.get(sampleName);
    return code ? one(samples.filter(item => item.code === code)) : null;
  }
  return "fullName";
}

// input.clientTerms: every patient term of the client's samples (with patientCodes, what no pseudonym of the workbook may
// spell: the pre-attestation check, third review of 2026-12-05, finding 6).
// input.patientCodes: every patient code of the study's client (what must not appear anywhere). input.pseudonyms:
// each patient's client pseudonym, for the patients of the matched samples (admin.assign_client_pseudonyms).
export async function buildStudyWorkbook(input: {
  studyCode: string; version: number; sources: StudySource[];
  patientCodes: string[]; clientTerms?: (string | null)[]; pseudonyms: (patientIds: string[], patientTerms: [string, string][]) => Promise<Map<string, string>>;
}): Promise<StudyBuild> {
  if (!input.sources.length) throw new Error(`${input.studyCode} has no released order dataset to combine.`);
  const parsed = await Promise.all(input.sources.map(readSource));
  const owner = new Map<string, string>();
  const matched: { header: string; source: StudySource; book: Parsed; sample: StudySourceSample | null; id: string }[] = [];
  const byFullName = new Map<StudySource, string[]>(); // older sources' columns matched by FullName only
  parsed.forEach((book, s) => {
    const source = input.sources[s];
    const mapping = parse<{ sampleName: string; header: string }[]>(book.provenance.sample_header_mapping, []);
    const codes = book.provenance.sample_codes === undefined ? null : parse<{ sampleName: string; sampleCode: string }[]>(book.provenance.sample_codes, []);
    const recorded = codes && new Map(codes.map(item => [item.sampleName, item.sampleCode]));
    book.headers.forEach((header, column) => {
      if (owner.has(header)) throw new Error(`The sample column "${header}" is in both ${owner.get(header)} and ${source.orderCode}; the study dataset needs unique sample names. Nothing was built.`);
      owner.set(header, source.orderCode);
      const sampleName = mapping.find(item => item.header === header)?.sampleName ?? header;
      const paired = pairedSample(source.samples, sampleName, recorded);
      if (paired === "fullName") byFullName.set(source, [...byFullName.get(source) ?? [], header]);
      const sample = paired === "fullName" ? null : paired;
      matched.push({ header, source, book, sample, id: sample?.code ?? `${source.orderCode} sample column ${column + 1}` });
    });
  });
  const patientIds = [...new Set(matched.flatMap(item => item.sample?.patientId ? [item.sample.patientId] : []))];
  // 0059 (Review 7): each linked sample's own term goes with its patient.
  const patientTerms = patientTermsOf(matched.flatMap(item => item.sample ? [{ patientId: item.sample.patientId, term: item.sample.patientTerm }] : []));
  const pseudonyms = patientIds.length ? await input.pseudonyms(patientIds, patientTerms) : new Map<string, string>();
  const missing = patientIds.filter(id => !pseudonyms.get(id));
  if (missing.length) throw new Error(`${missing.length} patient(s) of ${input.studyCode} have no pseudonym; nothing was built.`);
  const rows: StudySampleRow[] = [];
  const metas: Record<string, Cell>[] = []; // each row's six Metadata cells
  for (const { header, source, book, sample } of matched) {
    const pseudonym = sample?.patientId ? pseudonyms.get(sample.patientId)! : null;
    metas.push({ ...(book.metadata.get(header) ?? {}), PatientTerm: pseudonym, TimePointTerm: timePointOf(sample?.day) || null });
    rows.push({
      FullName: header, SampleCode: sample?.code ?? null, SourceOrder: source.orderCode, Batch: sample?.batch ?? source.orderCode,
      PatientNumber: pseudonym ?? "", TimePoint: timePointOf(sample?.day),
    });
  }

  const lipids = union(parsed.map(book => ({ rows: book.lipids, width: book.headers.length })));
  const standards = union(parsed.map(book => ({ rows: book.standards, width: book.headers.length })));
  const qcNames = parsed.flatMap((book, s) => book.qc.names.map(name => `${input.sources[s].orderCode}/${name}`));
  const qcTypes = parsed.flatMap(book => book.qc.types);
  const classified = {
    samples: rows.map(row => ({ name: row.FullName, type: "Unknown" })),
    lipids,
    internalStandards: standards.map(row => ({ ...row, kit: internalStandardKit(row.name) ?? "other" })),
    qcInjections: { samples: qcNames.map((name, i) => ({ name, type: qcTypes[i] })), analytes: union(parsed.map(book => ({ rows: book.qc.rows, width: book.qc.names.length }))) },
    // The sources' dropped lipid rows: Provenance dropped_rows (W4c), or exclusions in a version built before.
    droppedRows: [...new Set(parsed.flatMap(book => parse<string[]>(book.provenance.dropped_rows ?? book.provenance.exclusions, [])))],
    rules: { dropList: [...new Set(parsed.flatMap(book => parse<{ dropList?: string[] }>(book.provenance.filters, {}).dropList ?? []))] },
    counts: {} as ClassifiedSciex["counts"], // not written by the writer
  } satisfies ClassifiedSciex;
  const metadata: SampleMetadata[] = rows.map((row, i) => ({
    sampleName: row.FullName, FullName: row.FullName, Group1Term: metas[i].Group1Term, Group2Term: metas[i].Group2Term,
    ReplicateTerm: metas[i].ReplicateTerm, PatientTerm: metas[i].PatientTerm, TimePointTerm: metas[i].TimePointTerm,
  }));
  // ASTR7: the sources' frozen QC decisions (catalogue codes), by the study's sample column. Round 2: a source built
  // before W4c holds no decisions, so it cannot stand for "none excluded": it blocks the study until it is rebuilt.
  const qcExclusions = matched.flatMap(({ header, book }) => {
    const decision = book.qcDecisions?.get(header);
    return decision?.excluded && decision.reason ? [{ sampleName: header, reason: decision.reason }] : [];
  });
  const studySources = JSON.stringify(input.sources.map((source, s) => ({
    orderCode: source.orderCode, datasetId: source.datasetId, version: source.version, sha256: source.sha256,
    samples: parsed[s].headers.length, replaces: source.replaces ?? null,
  })));
  const distinct = (key: string) => [...new Set(parsed.map(book => book.provenance[key]).filter(value => value !== null && value !== "not provided").map(String))].join("; ") || undefined;
  const bytes = await buildDatasetV1(classified, {
    headerMode: "sampleName", metadata, qcExclusions,
    provenance: {
      sourceText: studySources, datasetVersion: `${input.studyCode} v${input.version}`,
      sciexOsVersion: distinct("sciex_os_version"), processingMethod: distinct("processing_method"),
      extra: [
        ["study_code", input.studyCode], ["study_version", input.version], ["study_sources", studySources],
        ["study_samples", JSON.stringify(rows)],
      ],
    },
  });
  const legacy = new Set([...byFullName.values()].flat());
  const unpaired = matched.flatMap(item => item.sample || legacy.has(item.header) ? [] : [item.id]);
  const rebuild = [...byFullName].map(([source, headers]) => `${source.orderCode} v${source.version} does not record which sample each of its ${headers.length} sample columns is (${shown(headers)}); it was built before order builds recorded sample codes, and a FullName or injection name may have been changed or reused since. Rebuild the order dataset of ${source.orderCode} first (Release: build a new version and release it), then publish the study again.`);
  const withoutQc = input.sources.filter((_, s) => !parsed[s].qcDecisions).map(source => `${source.orderCode} v${source.version} was built before the lab's QC decisions were written into its workbook, so the study cannot tell which of its samples the lab excluded. Rebuild the order dataset of ${source.orderCode} first (Release: build a new version and release it), then publish the study again.`);
  rebuild.push(...withoutQc);
  const collision = collisionProblem(pseudonymCollisions(rows.flatMap(row => row.PatientNumber ? [row.PatientNumber] : []), [...input.patientCodes, ...input.clientTerms ?? []]));
  const blockers = [...rebuild, ...(collision ? [collision] : []), ...blockersOf(rows, metas, unpaired), ...await codeBlockers(bytes, rows, matched.map(item => item.id), input.patientCodes, input.clientTerms ?? [], input.sources.map(source => source.orderCode))];
  return { bytes, sha256: digest(bytes), sizeBytes: bytes.byteLength, samples: rows.length, lipids: lipids.length, rows, blockers };
}
