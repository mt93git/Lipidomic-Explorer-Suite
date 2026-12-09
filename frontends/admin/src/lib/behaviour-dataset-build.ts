import "server-only";
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { ATLAS_STATUS_MAX_AGE_MS, parseZonedInstant } from "./atlas-status";
import { looksLikeRecordNumber } from "./atlas-file-name";
import { carriesCode, keysOf } from "./identifier-check";
import { pseudonymCollisions } from "./pseudonym";
import { personKey } from "./sample-label";

// The behaviour dataset build (phase P3; docs/integration/behaviour-dataset.md is the workbook, behaviour-admin.md
// section 3 the build, admin-atlas-bridge.md "v1.7 behaviour" rules A1-A12 the reading of the bridge pair). From the
// Admin snapshot of one study (admin.behaviour_build_snapshot) and the bridge pair (data/atlas-behaviour.ts), ONE
// seven-sheet workbook, its frozen draw-to-visit manifest and the bridge facts the attestation binds. Pure: it reads
// nothing else, never the clock (the caller passes "now" for the freshness rule) and never a random source, so the
// same inputs give the same bytes (tests/fixtures/behaviour-dataset-v1: same sha256 as the fixture).
// Values are copied, never repaired: a value outside its Atlas 2.0 format blocks the build. Blocker messages name the
// sheet, the row, the draw (by pseudonym and day) and a check, never a condition text, a patient code or term, a
// reception date, a token or issue, a path or an Atlas message (G5.8, G8.5).
// Memory (G5.9): the large tables (cells, transitions) are indexed once by sample, never scanned per sample and never
// copied into row objects; the Cells sheet is written as a stream straight into its zip entry, row by row, with exactly
// the XML exceljs writes, so the workbook of 1,000 samples at the cap never exists as a cell model or a single string.

export const BEHAVIOURS = ["B1", "B2", "B3", "B4", "B5"] as const;
// The 27 measures in MEASURE_INFO order (Atlas contract 3.2; workbook section 3.6).
export const MEASURES = [
  "TraveledDistance", "MeanVelocity", "StdVelocity", "MaxVelocity", "MinVelocity", "CVvelocity", "LinearDistance",
  "Tortuosity", "MeanVolume", "MeanSurfaceArea", "MeanSphericity", "MeanProlateEllipt", "MeanOblateEllipt",
  "MeanMajorAxis", "MeanMidAxis", "MeanMinAxis", "MeanAR1", "MeanAR2", "MeanAR3", "AngleOfDirection_Sum",
  "StdVolume", "StdSurfaceArea", "StdSphericity", "StdMajorAxis", "StdMidAxis", "StdMinAxis", "AngleOfDirection_Std",
] as const;
// The 29 reason codes of Atlas 1.6, in that list's order.
export const REASONS = [
  "assay_unknown", "subjects_differ", "samples_differ", "sample_partial", "conditions_over_limit", "phago_runs",
  "runs_not_visible", "groups_mixed", "group_not_rule_derived", "group_not_in_contract", "condition_alphabet",
  "condition_no_letter", "condition_digits", "condition_date", "condition_token", "condition_code",
  "condition_group_word", "condition_assay_word", "condition_not_registered", "condition_pending",
  "condition_not_eligible", "track_state_invalid", "zero_cells", "window_settings_unknown",
  "window_settings_differ", "transitions_bad_state", "transitions_no_windows", "minutes_unknown",
  "minutes_span_clock_groups",
] as const;
const LOST = REASONS.slice(REASONS.indexOf("condition_alphabet"), REASONS.indexOf("zero_cells") + 1) as readonly string[];
const WITHHELD_CODES = ["assay_unknown", "subjects_differ", "samples_differ", "sample_partial", "conditions_over_limit"];
const TRANSITION_CODES = ["window_settings_unknown", "window_settings_differ", "transitions_bad_state", "transitions_no_windows"];
const MINUTES_CODES = ["minutes_unknown", "minutes_span_clock_groups"];
const GROUP_CODES = ["groups_mixed", "group_not_rule_derived", "group_not_in_contract"];
export const GROUPS = ["Healthy donor", "Hospitalized control", "Infection without sepsis", "Severe sepsis", "Septic shock", "Flu A", "Diagnosis pending"] as const;
export const SHEETS = ["Provenance", "Draws", "Samples", "Behaviours", "Transitions", "Cells", "Background"] as const;
const HEADERS: Record<(typeof SHEETS)[number], string[]> = {
  Provenance: ["Key", "Value"],
  Draws: ["draw_id", "draw_order", "patient", "group", "day", "status", "conditions_filmed", "conditions_exported", "losses"],
  Samples: ["sample_id", "draw_id", "draw_order", "patient", "group", "day", "condition", "positions", "movies", "cells",
    "minutes_since_first_recording", "transitions_status"],
  Behaviours: ["sample_id", ...BEHAVIOURS],
  Transitions: ["sample_id", "from", "to", "count"],
  Cells: ["sample_id", "cell_seq", "behaviour", "umap_x", "umap_y", ...MEASURES],
  Background: ["seq", "behaviour", "umap_x", "umap_y"],
};
export const EXPORT_APPLICATION_ID = 1111573848; // 0x42414558 "BAEX" (Atlas contract 3.2)
export const CELLS_CAP = 400;
export const BACKGROUND_CAP = 2000;
export const MAX_BYTES = 83_886_080; // 80 MiB (workbook section 9)
const MAX_DRAWS = 1000, MAX_SAMPLES = 1000;
// Every zip entry and the document's created/modified (workbook section 8): fixed, never the clock.
const FIXED_DATE = new Date(Date.UTC(1980, 0, 1, 0, 0, 0));
const DOC_AUTHOR = "behaviour-dataset-v1";

// ---------------------------------------------------------------- inputs

export type BridgeValue = string | number | bigint | null;
export type BridgeTable = { columns: string[]; rows: BridgeValue[][] };
// The two Atlas files, each table as the reader returns it (and as tests/fixtures/behaviour-dataset-v1/bridge-input.json
// holds it): its columns in DDL order and its rows.
export type BehaviourBridge = {
  registry_status: { meta: BridgeTable; tube_status: BridgeTable; behaviour_meta: BridgeTable | null; behaviour_token: BridgeTable | null;
    tube_behaviour: BridgeTable | null; behaviour_loss: BridgeTable | null };
  // truncated: a table of the export was over the reader's row bound (data/atlas-behaviour.ts); the build blocks on size.
  behaviour_export: { application_id: number; meta: BridgeTable; transitions: BridgeTable; cells: BridgeTable; atlas_background: BridgeTable; truncated?: boolean } | null;
};
export type SnapshotVisit = {
  visit_id: string; patient_id: string; day: number | null; received_on: string | null; tube_token: string; tube_issue: string;
  relation: string; state: string; excluded: boolean; conditions: string[]; reason?: string | null;
};
// admin.behaviour_build_snapshot's answer (the fixture's "admin" object is a subset of it).
export type BehaviourSnapshot = {
  study_code: string; behaviour_version: number; registry_revision: number;
  patients: { patient_id: string; pseudonym: string | null; code?: string }[];
  visits: SnapshotVisit[];
  client_terms?: (string | null)[]; known_tokens?: string[];
  // [patient id, term]: each patient's own sample terms (the allocator's input, G5.5).
  patient_terms?: [string, string][];
};
export type BehaviourBuildInput = { admin: BehaviourSnapshot; bridge: BehaviourBridge; now: Date };

export type ManifestEntry = {
  draw_id: string; visit_id: string; tube_issue: string; patient_id: string; pseudonym: string; day: number | null; received_on: string | null;
  draw_order: number; status: "exported" | "withheld" | "nothing"; group: string | null; conditions: string[]; values_sha256: string;
};
export type BridgeFacts = { publication_id: string; written_at: string; atlas_version: number; bridge_registry_revision: number; admin_registry_revision: number };
export type BehaviourBuild = {
  blockers: string[]; notes: string[];
  bytes: Buffer | null; sha256: string | null; sizeBytes: number;
  manifest: ManifestEntry[]; manifestSha256: string | null; draws: number; samples: number; cells: number;
  bridge: BridgeFacts | null;
};

// ---------------------------------------------------------------- canonical JSON (PostgreSQL's jsonb text form)

// Keys ordered as jsonb orders them (shorter first, then by code unit), ", " and ": " as separators: the text
// admin.behaviour_manifest_sha256 hashes (SELECT p_manifest::text), so the server and the database get the same digest.
export function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(", ")}]`;
  if (typeof value === "object") {
    const keys = Object.keys(value as object).sort((a, b) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0));
    return `{${keys.map(key => `${JSON.stringify(key)}: ${canonicalJson((value as Record<string, unknown>)[key])}`).join(", ")}}`;
  }
  if (typeof value === "bigint") return value.toString();
  return JSON.stringify(value);
}
export const sha256Hex = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");

// ---------------------------------------------------------------- the condition rules (workbook section 6)

const MONTHS = "(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)";
const DATE_A = new RegExp(`[0-9]{1,2}${MONTHS}[a-z]*[0-9]{2,4}`), DATE_B = new RegExp(`${MONTHS}[a-z]*[0-9]{3,6}`);
const TOKEN_IN = /T[BCDFGHJKLMNPQRSTVWXZ23456789]{5}/;
const squash = (text: string) => text.toLowerCase().replace(/[ _]/g, "");
const GROUP_WORDS = new Set(GROUPS.map(squash));
const ASSAY_WORDS = new Set(["behaviour", "behavior", "phago", "phagocytosis"]);
export const conditionUnits = (condition: string) => [condition, condition.replace(/\+/g, ""), ...condition.split("+")];
export const conditionGrammar = (condition: string) => /^[A-Za-z0-9+]{1,30}$/.test(condition) && condition.split("+").every(part => /[A-Za-z]/.test(part));
export function conditionGuard(condition: string): boolean {
  if (condition === "Control") return true;
  if (["control", "pbs", "vehicle"].includes(condition.toLowerCase())) return false;
  const units = conditionUnits(condition), parts = condition.split("+");
  if (units.some(unit => /[0-9]{6,}/.test(unit) || looksLikeRecordNumber(unit))) return false;
  if (units.some(unit => DATE_A.test(unit.toLowerCase()) || DATE_B.test(unit.toLowerCase()))) return false;
  if (parts.some(part => TOKEN_IN.test(part.toUpperCase()))) return false;
  if (units.some(unit => GROUP_WORDS.has(squash(unit)) || ASSAY_WORDS.has(unit.toLowerCase()))) return false;
  return true;
}

// ---------------------------------------------------------------- helpers

type Row = Record<string, BridgeValue>;
const rowsOf = (table: BridgeTable | null | undefined): Row[] => (table?.rows ?? []).map(row => Object.fromEntries(table!.columns.map((column, i) => [column, row[i] ?? null])));
const asNumber = (value: BridgeValue): number | null => typeof value === "bigint" ? Number(value) : typeof value === "number" ? value : null;
const isInt = (value: BridgeValue, min = 0, max = Number.MAX_SAFE_INTEGER) => { const n = asNumber(value); return n !== null && Number.isInteger(n) && n >= min && n <= max; };
const text = (value: BridgeValue) => (typeof value === "string" ? value : null);
const codePoint = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const sameIssue = (a: BridgeValue, b: BridgeValue) => typeof a === "string" && typeof b === "string" && a.toLowerCase() === b.toLowerCase();
const finite = (value: BridgeValue) => typeof value === "number" && Number.isFinite(value);
const roundedTo = (value: BridgeValue, digits: (v: number) => string) => value === null || (typeof value === "number" && Number.isFinite(value) && Number(digits(value)) === value);
const CANONICAL_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const ISSUE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const TOKEN = /^T-[BCDFGHJKLMNPQRSTVWXZ23456789]{5}$/; // Atlas 2.1 (behaviour_token.token)
// The six failure codes of Atlas 2.1 (behaviour_meta.failure); anything else is shown as "unknown", never echoed.
const FAILURES = ["behaviour_failed", "no_active_version", "export_target_conflict", "export_target_refused", "export_cleanup_failed", "export_write_failed"];
const WINDOW_CODES = ["window_settings_unknown", "window_settings_differ"];
export const MIN_CELLS_MAX = 10_000; // G2: the Atlas setting's own range, 1 to 10,000
const pad3 = (n: number) => String(n).padStart(3, "0");
const pseudonymNumber = (pseudonym: string) => Number(pseudonym.slice(3));
const sampleKey = (token: BridgeValue, issue: BridgeValue, condition: BridgeValue) => `${String(token)}\u0000${String(issue).toLowerCase()}\u0000${String(condition)}`;

// A large export table (cells, transitions) grouped by sample (token, issue, condition), rows kept as the reader gave
// them (arrays in DDL order), read once.
type Grouped = { at: (column: string) => number; groups: Map<string, BridgeValue[][]> };
function groupBySample(table: BridgeTable): Grouped {
  const index = new Map(table.columns.map((column, i) => [column, i]));
  const at = (column: string) => index.get(column) ?? -1;
  const [t, i, c] = [at("token"), at("issue"), at("condition")];
  const groups = new Map<string, BridgeValue[][]>();
  for (const row of table.rows) {
    const key = sampleKey(row[t], row[i], row[c]);
    const list = groups.get(key);
    if (list) list.push(row); else groups.set(key, [row]);
  }
  return { at, groups };
}

// The zip entry dates and the document metadata (workbook section 8), checked on the written package before anything
// is stored (G5.8; workbook sections 2 and 6): exactly these parts, each dated FIXED_DATE, these two property parts
// byte for byte, the seven sheets in order and no defined names.
const PARTS = ["[Content_Types].xml", "_rels/.rels", "xl/_rels/workbook.xml.rels", ...SHEETS.map((_, i) => `xl/worksheets/sheet${i + 1}.xml`),
  "xl/sharedStrings.xml", "xl/theme/theme1.xml", "xl/styles.xml", "docProps/app.xml", "docProps/core.xml", "xl/workbook.xml"];
const CORE_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:creator>${DOC_AUTHOR}</dc:creator><dc:title></dc:title><dc:subject></dc:subject><dc:description></dc:description><cp:keywords></cp:keywords><cp:category></cp:category><cp:lastModifiedBy>${DOC_AUTHOR}</cp:lastModifiedBy><dcterms:created xsi:type="dcterms:W3CDTF">1980-01-01T00:00:00Z</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">1980-01-01T00:00:00Z</dcterms:modified></cp:coreProperties>`;
const APP_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><Application>Microsoft Excel</Application><DocSecurity>0</DocSecurity><ScaleCrop>false</ScaleCrop><HeadingPairs><vt:vector size="2" baseType="variant"><vt:variant><vt:lpstr>Worksheets</vt:lpstr></vt:variant><vt:variant><vt:i4>7</vt:i4></vt:variant></vt:vector></HeadingPairs><TitlesOfParts><vt:vector size="7" baseType="lpstr">${SHEETS.map(name => `<vt:lpstr>${name}</vt:lpstr>`).join("")}</vt:vector></TitlesOfParts><Company></Company><Manager></Manager><LinksUpToDate>false</LinksUpToDate><SharedDoc>false</SharedDoc><HyperlinksChanged>false</HyperlinksChanged><AppVersion>16.0300</AppVersion></Properties>`;
export async function packageProblem(bytes: Uint8Array): Promise<string | null> {
  let zip: JSZip;
  try { zip = await JSZip.loadAsync(bytes); } catch { return "xlsx"; }
  const entries = Object.values(zip.files);
  if (entries.some(entry => entry.dir) || entries.map(entry => entry.name).join("\n") !== PARTS.join("\n")) return "package_part";
  if (entries.some(entry => entry.date.getTime() !== FIXED_DATE.getTime())) return "zip_date";
  if (await zip.file("docProps/core.xml")!.async("string") !== CORE_XML || await zip.file("docProps/app.xml")!.async("string") !== APP_XML) return "metadata";
  const workbook = await zip.file("xl/workbook.xml")!.async("string");
  const names = [...workbook.matchAll(/<sheet sheetId="(\d+)" name="([^"]*)" state="([^"]*)" r:id="rId\d+"\/>/g)];
  if (/<definedName/.test(workbook) || (workbook.match(/<sheet /g) ?? []).length !== names.length || names.map(m => m[2]).join("\n") !== SHEETS.join("\n")
    || names.some(m => m[3] !== "visible")) return "sheets";
  return null;
}

// The copy of exceljs's bytes, entry by entry in the same order, each with its date given explicitly (workbook section 8):
// nothing global changes, so concurrent builds cannot stamp each other. `replace` swaps the content of named entries
// (a stream for the Cells sheet), which JSZip compresses chunk by chunk with the same deflate as a buffer.
async function withFixedEntryDates(buffer: ArrayBuffer | Uint8Array, replace: Map<string, string | NodeJS.ReadableStream> = new Map()): Promise<Buffer> {
  const written = await JSZip.loadAsync(buffer);
  const out = new JSZip();
  for (const entry of Object.values(written.files)) {
    if (entry.dir) continue;
    const swapped = replace.get(entry.name);
    out.file(entry.name, swapped ?? await entry.async("uint8array"), { date: FIXED_DATE, createFolders: false, binary: typeof swapped !== "string" });
  }
  return out.generateAsync({ type: "nodebuffer", compression: "DEFLATE", compressionOptions: { level: 6 }, platform: "DOS" });
}

// exceljs's cell reference letters (A..Z, AA..).
const columnLetter = (n: number) => { let out = ""; for (let k = n; k > 0; k = Math.floor((k - 1) / 26)) out = String.fromCharCode(65 + ((k - 1) % 26)) + out; return out; };
// One sheet row exactly as exceljs 4.4 writes it (worksheet xform: spans over every set column, null cells left out,
// numbers as String(n), texts as shared-string indexes), for the streamed Cells sheet.
function sheetRowXml(r: number, values: (string | number | null)[], letters: string[], sharedIndex: (text: string) => number): string {
  let out = `<row r="${r}" spans="1:${values.length}" x14ac:dyDescent="0.25">`;
  for (let i = 0; i < values.length; i++) {
    const value = values[i];
    if (value === null) continue;
    out += typeof value === "number" ? `<c r="${letters[i]}${r}"><v>${String(value)}</v></c>` : `<c r="${letters[i]}${r}" t="s"><v>${sharedIndex(value)}</v></c>`;
  }
  return `${out}</row>`;
}

const NOT_READY = "Behaviour export not ready; try again in a few minutes";
const empty = (blockers: string[], notes: string[] = []): BehaviourBuild => ({
  blockers, notes, bytes: null, sha256: null, sizeBytes: 0, manifest: [], manifestSha256: null, draws: 0, samples: 0, cells: 0, bridge: null,
});

// ---------------------------------------------------------------- the build

export async function buildBehaviourWorkbook(input: BehaviourBuildInput): Promise<BehaviourBuild> {
  const { admin, bridge, now } = input;
  const RS = bridge.registry_status, EX = bridge.behaviour_export;
  // A2: no behaviour tables, or a failure code (one of the six, or "unknown": never an Atlas text).
  if (!RS.behaviour_meta) return empty(["Behaviour not published by the Atlas."]);
  const metaRows = rowsOf(RS.behaviour_meta), statusMetaRows = rowsOf(RS.meta);
  if (metaRows.length !== 1 || statusMetaRows.length !== 1 || asNumber(metaRows[0].id) !== 1) return empty([`${NOT_READY} (check: meta).`]);
  const behaviourMeta = metaRows[0], statusMeta = statusMetaRows[0];
  if (behaviourMeta.failure !== null) {
    const code = typeof behaviourMeta.failure === "string" && FAILURES.includes(behaviourMeta.failure) ? behaviourMeta.failure : "unknown";
    return empty([`Behaviour data unavailable in the Atlas (${code}).`]);
  }
  // A3 (Atlas R3): the status file is fresh by the existing rule (missing, malformed, unzoned, future or older than 2 hours
  // is stale), in the canonical millisecond form.
  const writtenAt = text(statusMeta.written_at);
  const written = writtenAt && CANONICAL_INSTANT.test(writtenAt) ? parseZonedInstant(writtenAt) : null;
  if (written === null || written > now.getTime() || now.getTime() - written > ATLAS_STATUS_MAX_AGE_MS) return empty(["Atlas status unavailable: the status file is not fresh."]);
  // A3 (Atlas R5): the export pairs with it.
  if (!EX || !RS.behaviour_token || !RS.tube_behaviour || !RS.behaviour_loss) return empty([`${NOT_READY} (check: export).`]);
  if (EX.application_id !== EXPORT_APPLICATION_ID) return empty([`${NOT_READY} (check: application_id).`]);
  const exportRows = rowsOf(EX.meta);
  if (exportRows.length !== 1 || asNumber(exportRows[0].id) !== 1) return empty([`${NOT_READY} (check: export meta).`]);
  const exportMeta = exportRows[0];
  const pair: [boolean, string][] = [
    [EX.application_id === EXPORT_APPLICATION_ID, "application_id"],
    [typeof behaviourMeta.publication_id === "string" && /^[0-9a-f]{32}$/.test(behaviourMeta.publication_id) && behaviourMeta.publication_id === exportMeta.publication_id, "publication_id"],
    [isInt(behaviourMeta.atlas_version, 1) && asNumber(behaviourMeta.atlas_version) === asNumber(exportMeta.atlas_version), "atlas_version"],
    [writtenAt === exportMeta.written_at, "written_at"],
  ];
  const failedPair = pair.find(([ok]) => !ok);
  if (failedPair) return empty([`${NOT_READY} (check: ${failedPair[1]}).`]);
  // A4: equal integers >= 0, not null, and at least the Admin's revision read in the build's own snapshot.
  const statusRevision = asNumber(statusMeta.registry_revision), exportRevision = asNumber(exportMeta.registry_revision);
  if (!isInt(statusMeta.registry_revision, 0) || !isInt(exportMeta.registry_revision, 0) || statusRevision !== exportRevision || !Number.isSafeInteger(admin.registry_revision)) {
    return empty([`${NOT_READY} (check: registry_revision).`]);
  }
  if (statusRevision! < admin.registry_revision) return empty(["The Atlas has not read the latest registry yet; try again in a few minutes."]);
  // A10: the formats of the export meta (Atlas 2.0; min_cells 1 to 10,000, G2).
  const blockers: string[] = [];
  const formats: [boolean, string][] = [
    [isInt(behaviourMeta.min_cells, 1, MIN_CELLS_MAX), "min_cells"],
    [asNumber(exportMeta.cells_cap) === CELLS_CAP && asNumber(exportMeta.background_cap) === BACKGROUND_CAP, "caps"],
    [isInt(exportMeta.window_frames, 3, 15) && asNumber(exportMeta.window_frames)! % 2 === 1, "window_frames"],
    [asNumber(exportMeta.smoothing) === 0 || asNumber(exportMeta.smoothing) === 1, "smoothing"],
    [exportMeta.measure_units === "voxel_frame" || exportMeta.measure_units === "um_min", "measure_units"],
    [["ok", "none", "withheld"].includes(String(exportMeta.background_status)), "background_status"],
  ];
  for (const [ok, check] of formats) if (!ok) blockers.push(`Provenance: the export's ${check} is outside the Atlas format.`);
  let missingMeasures: string[] = [];
  try {
    const parsed: unknown = JSON.parse(String(exportMeta.missing_measures));
    if (!Array.isArray(parsed) || parsed.some((name, i) => !MEASURES.includes(name) || (i > 0 && MEASURES.indexOf(parsed[i - 1]) >= MEASURES.indexOf(name)))) throw new Error();
    missingMeasures = parsed as string[];
  } catch {
    blockers.push("Provenance: the export's missing_measures is outside the Atlas format.");
  }
  const backgroundRows = rowsOf(EX.atlas_background);
  const backgroundOk = exportMeta.background_status === "ok"
    ? backgroundRows.length >= 1 && backgroundRows.length <= BACKGROUND_CAP
    : backgroundRows.length === 0;
  if (!backgroundOk || backgroundRows.some((row, i) => asNumber(row.seq) !== i + 1)) blockers.push(`${NOT_READY} (check: background_status and the background rows).`);
  backgroundRows.forEach((row, i) => {
    if (!BEHAVIOURS.includes(row.behaviour as never) || !finite(row.umap_x) || !finite(row.umap_y) || !roundedTo(row.umap_x, v => v.toFixed(3)) || !roundedTo(row.umap_y, v => v.toFixed(3))) {
      blockers.push(`Background row ${i + 2}: a value outside the Atlas format (check: background).`);
    }
  });
  if (EX.truncated) blockers.push("The dataset is over its size bounds (check: size).");
  if (blockers.length) return empty(blockers.slice(0, 20));

  // ------------------------------------------------ the draw records (behaviour-admin.md section 3; A5-A9; Atlas 2.1)
  const tokenRows = rowsOf(RS.behaviour_token), behaviourRows = rowsOf(RS.tube_behaviour), lossRows = rowsOf(RS.behaviour_loss), statusRows = rowsOf(RS.tube_status);
  const transitions = groupBySample(EX.transitions), cells = groupBySample(EX.cells);
  // A5 (Atlas R2, last sentence): every row of one token carries one issue in every table, or the pair is corrupt; every
  // token has the Atlas alphabet.
  const issueOf = new Map<string, string>();
  const sameToken = (token: BridgeValue, issue: BridgeValue): string | null => {
    const t = text(token), i = text(issue);
    if (!t || !TOKEN.test(t) || !i || !ISSUE.test(i)) return "token and issue";
    const known = issueOf.get(t);
    if (known !== undefined && known !== i.toLowerCase()) return "one issue per token";
    issueOf.set(t, i.toLowerCase());
    return null;
  };
  for (const row of [...statusRows, ...tokenRows, ...behaviourRows, ...lossRows]) {
    const problem = sameToken(row.token, row.issue);
    if (problem) return empty([`${NOT_READY} (check: ${problem}).`]);
  }
  for (const grouped of [transitions, cells]) for (const rows of grouped.groups.values()) {
    const problem = sameToken(rows[0][grouped.at("token")], rows[0][grouped.at("issue")]);
    if (problem) return empty([`${NOT_READY} (check: ${problem}).`]);
  }
  // Atlas 2.1 (P3SOL-13, P3ASTRA-11): one tube_status row and one behaviour_token row per token, each with the other;
  // every tube_behaviour and behaviour_loss row under its behaviour_token, (token, condition) and (token, reason) once,
  // the condition a text; every transitions and cells row under its tube_behaviour row.
  const statusTokens = new Set(statusRows.map(row => String(row.token)));
  const parents = new Set(tokenRows.map(row => String(row.token)));
  const children = new Set<string>();
  const records = statusTokens.size === statusRows.length && parents.size === tokenRows.length
    && [...statusTokens].every(token => parents.has(token)) && [...parents].every(token => statusTokens.has(token))
    && behaviourRows.every(row => {
      if (typeof row.condition !== "string" || !parents.has(String(row.token))) return false;
      const key = sampleKey(row.token, row.issue, row.condition);
      if (children.has(key)) return false;
      children.add(key);
      return true;
    })
    && lossRows.every(row => parents.has(String(row.token)))
    && new Set(lossRows.map(row => `${String(row.token)}\u0000${String(row.reason)}`)).size === lossRows.length
    && [...transitions.groups.keys(), ...cells.groups.keys()].every(key => children.has(key));
  if (!records) return empty([`${NOT_READY} (check: draw records).`]);

  const notes: string[] = [];
  const pseudonym = new Map(admin.patients.map(p => [p.patient_id, p.pseudonym]));
  // G8.5 (CANDASTRA-6): a draw is named by its pseudonym and day only, never by the patient code or the reception date
  // (the message reaches the study page verbatim); a visit without a pseudonym is counted, not named.
  const visitName = (v: SnapshotVisit) => `${pseudonym.get(v.patient_id) ?? "a patient without a pseudonym"} ${v.day === null ? "undated" : `D${v.day}`}`;
  const inStudy = admin.visits.filter(v => v.relation === "order" || v.relation === "sample");
  for (const v of inStudy) {
    if (v.state !== "expected") notes.push(`${visitName(v)} left out: ${v.reason === "archived" ? "patient or client archived" : "Atlas request withdrawn"}.`);
    else if (v.excluded) notes.push(`${visitName(v)} left out: excluded from the Atlas.`);
  }
  const included = inStudy.filter(v => v.state === "expected" && !v.excluded);
  // R6: tokens no visit holds are ignored and counted; a token of another study's visit is ignored silently.
  const known = new Set(admin.known_tokens ?? admin.visits.map(v => v.tube_token));
  const unknown = [...parents].filter(token => !known.has(token)).length;
  if (unknown) notes.push(`${unknown} Atlas token${unknown === 1 ? "" : "s"} unknown to the Admin ignored.`);

  const tokenOf = new Map(tokenRows.map(row => [String(row.token), row]));
  const rowsOfToken = new Map<string, Row[]>(), lossesOfToken = new Map<string, Row[]>();
  for (const row of behaviourRows) rowsOfToken.set(String(row.token), [...rowsOfToken.get(String(row.token)) ?? [], row]);
  for (const row of lossRows) lossesOfToken.set(String(row.token), [...lossesOfToken.get(String(row.token)) ?? [], row]);
  const cellsAt = { seq: cells.at("seq"), behaviour: cells.at("behaviour"), x: cells.at("umap_x"), y: cells.at("umap_y"), measures: MEASURES.map(m => cells.at(m)) };
  const trAt = { from: transitions.at("from_behaviour"), to: transitions.at("to_behaviour"), count: transitions.at("count") };
  const cellsOf = (r: Row) => cells.groups.get(sampleKey(r.token, r.issue, r.condition)) ?? [];
  const transitionsOf = (r: Row) => transitions.groups.get(sampleKey(r.token, r.issue, r.condition)) ?? [];

  type Draw = { visit: SnapshotVisit; patient: string; token: Row | null; rows: Row[]; losses: Row[]; status: "exported" | "withheld" | "nothing"; filmed: number; exported: number; draw_order: number; draw_id: string };
  const draws: Draw[] = [];
  let unnamed = 0;
  for (const v of included) {
    const name = visitName(v);
    const patient = pseudonym.get(v.patient_id);
    if (!patient || !/^PX-(0[1-9]|[1-9][0-9]+)$/.test(patient)) { unnamed++; continue; }
    const candidate = tokenOf.get(v.tube_token) ?? null;
    const t = candidate && sameIssue(candidate.issue, v.tube_issue) ? candidate : null;
    if (!t && candidate) notes.push(`${name}: the Atlas rows are for another issuance of the tube; the draw has nothing exported.`);
    else if (!t) notes.push(`${name}: not seen by the Atlas yet.`);
    if (v.day === null) notes.push(`${name}: no day yet (listed apart in Nexo, never on the day axis).`);
    const rows = t ? rowsOfToken.get(String(t.token)) ?? [] : [];
    const losses = t ? lossesOfToken.get(String(t.token)) ?? [] : [];
    const status = t ? (t.status as Draw["status"]) : "nothing";
    if (t) {
      // Formats (Atlas 2.0) and the identities of Atlas 1.6 (A8).
      const filmed = asNumber(t.conditions_filmed), exported = asNumber(t.conditions_exported);
      if (!["exported", "withheld", "nothing"].includes(String(t.status)) || !isInt(t.conditions_filmed, 0, 99) || !isInt(t.conditions_exported, 0, filmed ?? 0)
        || (exported! >= 1) !== (t.status === "exported")) { blockers.push(`Draws: ${name}: the Atlas draw is outside its format (check: behaviour_token).`); continue; }
      if (t.status === "exported" ? !GROUPS.includes(t.group_label as never) : t.group_label !== null) { blockers.push(`Draws: ${name}: the Atlas group is not one of the seven labels (check: group).`); continue; }
      if (losses.some(l => !REASONS.includes(l.reason as never) || !isInt(l.n, 1)) || new Set(losses.map(l => l.reason)).size !== losses.length) { blockers.push(`Draws: ${name}: a loss is outside its format (check: losses).`); continue; }
      const sum = (codes: readonly string[]) => losses.filter(l => codes.includes(String(l.reason))).reduce((n, l) => n + asNumber(l.n)!, 0);
      const identity = t.status === "withheld"
        // Atlas 1.6 (and check.mjs): a withheld token writes its one token-level reason only; conditions_filmed is 0
        // only for conditions_over_limit.
        ? losses.length === 1 && WITHHELD_CODES.includes(String(losses[0].reason)) && rows.length === 0
          && (losses[0].reason !== "conditions_over_limit" || filmed === 0)
        : !losses.some(l => WITHHELD_CODES.includes(String(l.reason))) && filmed! - exported! === sum(LOST)
          && sum(TRANSITION_CODES) === rows.filter(r => r.transitions_status === "missing").length
          && sum(MINUTES_CODES) === rows.filter(r => r.minutes_since_first === null).length
          && (!losses.some(l => GROUP_CODES.includes(String(l.reason))) || t.group_label === "Diagnosis pending");
      if (rows.length !== exported || !identity) { blockers.push(`Draws: ${name}: the Atlas counts do not add up (check: losses_identity).`); continue; }
      // Workbook 4 (P3SOL-1): (draw, condition) once.
      if (new Set(rows.map(r => r.condition)).size !== rows.length) { blockers.push(`Samples: ${name}: a condition is listed twice (check: draw_condition_duplicate).`); continue; }
      // Workbook 3.5, F5 (P3SOL-14): window settings are the token's: with such a loss, no matrix of the draw is accepted.
      if (losses.some(l => WINDOW_CODES.includes(String(l.reason))) && rows.some(r => r.transitions_status !== "missing")) {
        blockers.push(`Transitions: ${name}: a matrix was computed with window settings the Atlas flagged (check: window_settings).`); continue;
      }
      // G8.6 (CANDASTRA-12), as the Nexo reader (behaviour_reader.R, losses_identity): the window-settings losses of a
      // draw account for every exported condition of the draw (they mark the whole token missing).
      if (losses.some(l => WINDOW_CODES.includes(String(l.reason))) && sum(WINDOW_CODES) !== rows.length) {
        blockers.push(`Draws: ${name}: the window-settings losses do not cover every exported condition of the draw (check: losses_identity).`); continue;
      }
      for (const r of rows) {
        const condition = r.condition as string; // a text (checked with the draw records)
        const where = `Samples: ${name}, one condition`;
        if (condition !== "Control" && !v.conditions.includes(condition)) { blockers.push(`${where} is not registered for the visit (check: condition).`); continue; }
        if (!conditionGrammar(condition) || !conditionGuard(condition)) { blockers.push(`${where} fails the condition rules (check: condition_text).`); continue; }
        const b = BEHAVIOURS.map(k => r[k.toLowerCase()]);
        if (!b.every(x => isInt(x)) || !isInt(r.cells, 1) || b.reduce<number>((n, x) => n + asNumber(x)!, 0) !== asNumber(r.cells)
          || !isInt(r.positions, 1) || !isInt(r.movies, 1, asNumber(r.positions) ?? 0) || !(r.minutes_since_first === null || isInt(r.minutes_since_first))
          || !["ok", "missing"].includes(String(r.transitions_status))) { blockers.push(`${where}: a count is outside its format (check: samples).`); continue; }
        const tr = transitionsOf(r);
        if (tr.length !== (r.transitions_status === "ok" ? 25 : 0) || tr.some(x => !BEHAVIOURS.includes(x[trAt.from] as never) || !BEHAVIOURS.includes(x[trAt.to] as never) || !isInt(x[trAt.count]))
          || new Set(tr.map(x => `${x[trAt.from]}${x[trAt.to]}`)).size !== tr.length) { blockers.push(`Transitions: ${name}: the rows are incomplete (check: transitions_rows).`); continue; }
        tr.sort((a, c) => BEHAVIOURS.indexOf(a[trAt.from] as never) - BEHAVIOURS.indexOf(c[trAt.from] as never) || BEHAVIOURS.indexOf(a[trAt.to] as never) - BEHAVIOURS.indexOf(c[trAt.to] as never));
        const cs = cellsOf(r).sort((a, c) => asNumber(a[cellsAt.seq])! - asNumber(c[cellsAt.seq])!);
        const total = asNumber(r.cells)!;
        if (cs.length !== Math.min(total, CELLS_CAP) || cs.some((c, i) => asNumber(c[cellsAt.seq]) !== i + 1)) { blockers.push(`Cells: ${name}: the rows are incomplete (check: cells_rows).`); continue; }
        const badCell = cs.findIndex(c => !BEHAVIOURS.includes(c[cellsAt.behaviour] as never) || (c[cellsAt.x] === null) !== (c[cellsAt.y] === null)
          || !roundedTo(c[cellsAt.x], x => x.toFixed(3)) || !roundedTo(c[cellsAt.y], x => x.toFixed(3))
          || MEASURES.some((m, k) => !roundedTo(c[cellsAt.measures[k]], x => x.toPrecision(4)) || (missingMeasures.includes(m) && c[cellsAt.measures[k]] !== null)));
        if (badCell >= 0) { blockers.push(`Cells: ${name}, cell ${badCell + 1}: a value outside the Atlas format (check: rounding, umap or measure).`); continue; }
        // Workbook 3.6 and 5 (P3SOL-2, P3ASTRA-10): per behaviour no more cells than Behaviours counts, exactly as many at or
        // under the cap.
        const tally = BEHAVIOURS.map(k => cs.filter(c => c[cellsAt.behaviour] === k).length);
        if (tally.some((n, k) => (total <= CELLS_CAP ? n !== asNumber(b[k]) : n > asNumber(b[k])!))) blockers.push(`Cells: ${name}: the cells disagree with the Behaviours counts (check: cells_behaviour).`);
      }
    }
    draws.push({ visit: v, patient, token: t, rows, losses, status, filmed: t ? asNumber(t.conditions_filmed)! : 0, exported: t ? asNumber(t.conditions_exported)! : 0, draw_order: 0, draw_id: "" });
  }
  if (unnamed) blockers.push(`Draws: a visit of the study has no client pseudonym yet (${unnamed} such visit${unnamed === 1 ? "" : "s"}; check: pseudonym).`);
  // Pseudonym collisions with the client's own codes and terms (named by pseudonym only).
  const clientTexts = [...admin.patients.map(p => p.code ?? null), ...(admin.client_terms ?? [])];
  const collisions = pseudonymCollisions(draws.map(d => d.patient), clientTexts);
  if (collisions.length) blockers.push(`Draws: ${collisions.map(c => c.pseudonym).join(", ")} ${collisions.length === 1 ? "is" : "are"} also how this client writes a patient code or term of its own; change that code or term in Admin and build again (check: pseudonym collision).`);
  // Conditions against the client's codes and terms (workbook section 6, Admin only), on every unit.
  const unitProblems = conditionCodeProblems(draws.map(d => ({ name: visitName(d.visit), conditions: d.rows.map(r => String(r.condition)) })), clientTexts);
  blockers.push(...unitProblems);

  // draw_order (workbook section 8): per patient, numbered days ascending, undated after, then reception date, then token.
  const byPatient = new Map<string, Draw[]>();
  for (const d of draws) byPatient.set(d.patient, [...(byPatient.get(d.patient) ?? []), d]);
  for (const list of byPatient.values()) {
    list.sort((a, b) => (a.visit.day ?? Infinity) - (b.visit.day ?? Infinity) || codePoint(a.visit.received_on ?? "", b.visit.received_on ?? "") || codePoint(a.visit.tube_token, b.visit.tube_token));
    list.forEach((d, i) => { d.draw_order = i + 1; });
    if (list.some((d, i) => i > 0 && d.visit.day !== null && d.visit.day === list[i - 1].visit.day)) blockers.push(`Draws: ${list[0].patient} has two draws on one numbered day (check: day_duplicate).`);
  }
  draws.sort((a, b) => pseudonymNumber(a.patient) - pseudonymNumber(b.patient) || a.draw_order - b.draw_order);
  draws.forEach((d, i) => { d.draw_id = `DR${pad3(i + 1)}`; });
  const conditionOrder = (a: string, b: string) => (a === "Control" ? -1 : b === "Control" ? 1 : codePoint(a, b));
  const samples: { sample_id: string; d: Draw; r: Row }[] = [];
  for (const d of draws) for (const r of [...d.rows].sort((a, b) => conditionOrder(String(a.condition), String(b.condition)))) samples.push({ sample_id: `S${pad3(samples.length + 1)}`, d, r });
  if (!draws.length) blockers.push("Draws: the study has no eligible visit with an Atlas tube.");
  if (!samples.length && draws.length) blockers.push("Samples: no draw of the study has behaviour exported yet.");
  if (draws.length > MAX_DRAWS || samples.length > MAX_SAMPLES) blockers.push("The dataset is over its size bounds (check: size).");
  // G8.6 (CANDASTRA-11): every count is at most 2^53 - 1, the dataset's total of cells too (workbook section 2; the Nexo
  // reader refuses a larger running total at Samples "cells"). Summed exactly: each count is a checked safe integer.
  const totalCells = samples.reduce((total, { r }) => total + BigInt(r.cells as number | bigint), BigInt(0));
  if (totalCells > BigInt(Number.MAX_SAFE_INTEGER)) blockers.push("Samples: the dataset's total of cells is over 9,007,199,254,740,991 (check: cells).");
  if (blockers.length) return { ...empty(blockers, notes) };

  // ------------------------------------------------ the workbook
  const groupOfDraw = (d: Draw) => (d.status === "exported" ? String(d.token!.group_label) : null);
  const lossText = (d: Draw) => REASONS.filter(code => d.losses.some(l => l.reason === code)).map(code => `${code}:${asNumber(d.losses.find(l => l.reason === code)!.n)}`).join(",") || null;
  const n = (value: BridgeValue) => asNumber(value);
  const cellValues = (c: BridgeValue[]) => [n(c[cellsAt.seq]), String(c[cellsAt.behaviour]), n(c[cellsAt.x]), n(c[cellsAt.y]), ...cellsAt.measures.map(k => n(c[k]))];

  const book = new ExcelJS.Workbook();
  book.creator = DOC_AUTHOR;
  book.lastModifiedBy = DOC_AUTHOR;
  book.created = FIXED_DATE;
  book.modified = FIXED_DATE;
  const sheet = (name: (typeof SHEETS)[number], rowsOut: (string | number | null)[][]) => { const ws = book.addWorksheet(name); ws.addRow(HEADERS[name]); for (const row of rowsOut) ws.addRow(row); };
  sheet("Provenance", [
    ["dataset_kind", "behaviour"], ["dataset_format", 1], ["study_code", admin.study_code], ["study_version", admin.behaviour_version],
    ["atlas_version", n(exportMeta.atlas_version)], ["bridge_publication_id", String(exportMeta.publication_id)], ["bridge_written_at", String(exportMeta.written_at)],
    ["min_cells", n(behaviourMeta.min_cells)], ["cells_per_sample_cap", n(exportMeta.cells_cap)], ["background_cap", n(exportMeta.background_cap)],
    ["background_status", String(exportMeta.background_status)], ["window_frames", n(exportMeta.window_frames)], ["smoothing", n(exportMeta.smoothing) === 1 ? "on" : "off"],
    ["measure_units", String(exportMeta.measure_units)], ["missing_measures", missingMeasures.length ? missingMeasures.join(",") : null],
  ]);
  sheet("Draws", draws.map(d => [d.draw_id, d.draw_order, d.patient, groupOfDraw(d), d.visit.day, d.status, d.filmed, d.exported, lossText(d)]));
  sheet("Samples", samples.map(({ sample_id, d, r }) => [sample_id, d.draw_id, d.draw_order, d.patient, groupOfDraw(d), d.visit.day, String(r.condition),
    n(r.positions), n(r.movies), n(r.cells), n(r.minutes_since_first), String(r.transitions_status)]));
  sheet("Behaviours", samples.map(({ sample_id, r }) => [sample_id, n(r.b1), n(r.b2), n(r.b3), n(r.b4), n(r.b5)]));
  sheet("Transitions", samples.flatMap(({ sample_id, r }) => transitionsOf(r).map(x => [sample_id, String(x[trAt.from]), String(x[trAt.to]), n(x[trAt.count])])));
  // Cells: the header only in exceljs's model; its rows are streamed into the entry below. Every text of a Cells row (a
  // sample id, B1..B5) is already a shared string of an earlier sheet, so the shared-string table exceljs writes only
  // lacks the count of those references, added below.
  sheet("Cells", []);
  sheet("Background", backgroundRows.map(r => [n(r.seq), String(r.behaviour), n(r.umap_x), n(r.umap_y)]));
  const shell = await book.xlsx.writeBuffer({ zip: { compression: "STORE" } } as Partial<ExcelJS.XlsxWriteOptions>) as ArrayBuffer;
  const shellZip = await JSZip.loadAsync(shell);
  const cellsEntry = `xl/worksheets/sheet${SHEETS.indexOf("Cells") + 1}.xml`;
  const [cellsHead, sharedXml] = [await shellZip.file(cellsEntry)!.async("string"), await shellZip.file("xl/sharedStrings.xml")!.async("string")];
  const shared = new Map([...sharedXml.matchAll(/<si><t>([^<]*)<\/t><\/si>/g)].map((m, i) => [m[1], i]));
  const sharedIndex = (value: string) => { const i = shared.get(value); if (i === undefined) throw new Error("a Cells text is not a shared string"); return i; };
  const cellCount = samples.reduce((sum, { r }) => sum + cellsOf(r).length, 0);
  const columns = HEADERS.Cells.length, letters = Array.from({ length: columns }, (_, i) => columnLetter(i + 1));
  const lastRef = `${letters[columns - 1]}${cellCount + 1}`;
  const headEnd = cellsHead.indexOf("</row>") + "</row>".length, tailStart = cellsHead.indexOf("</sheetData>");
  if (headEnd < 6 || tailStart < headEnd || !cellsHead.includes(`<dimension ref="A1:${letters[columns - 1]}1"/>`)) throw new Error("unexpected exceljs sheet layout");
  const prefix = cellsHead.slice(0, headEnd).replace(`<dimension ref="A1:${letters[columns - 1]}1"/>`, `<dimension ref="A1:${lastRef}"/>`), suffix = cellsHead.slice(tailStart);
  const countMatch = /<sst [^>]*count="(\d+)"/.exec(sharedXml);
  if (!countMatch) throw new Error("unexpected exceljs shared strings");
  const sharedOut = sharedXml.replace(countMatch[0], countMatch[0].replace(`count="${countMatch[1]}"`, `count="${Number(countMatch[1]) + 2 * cellCount}"`));
  function* cellsXml(): Generator<string> {
    yield prefix;
    let r = 1, chunk = "";
    for (const { sample_id, r: sampleRow } of samples) {
      for (const c of cellsOf(sampleRow)) {
        chunk += sheetRowXml(++r, [sample_id, ...cellValues(c)], letters, sharedIndex);
        if (chunk.length > 1 << 16) { yield chunk; chunk = ""; }
      }
    }
    yield chunk + suffix;
  }
  const stream = Readable.from((function* () { for (const part of cellsXml()) yield Buffer.from(part, "utf8"); })(), { objectMode: false });
  const bytes = await withFixedEntryDates(shell, new Map<string, string | NodeJS.ReadableStream>([[cellsEntry, stream], ["xl/sharedStrings.xml", sharedOut]]));
  if (bytes.byteLength >= MAX_BYTES) return empty(["The workbook is 80 MiB or more; it is never cut to fit (check: size)."], notes);
  const packaged = await packageProblem(bytes);
  if (packaged) return empty([`The workbook package is not the fixed one (check: ${packaged}).`], notes);

  // ------------------------------------------------ the frozen manifest (behaviour-admin.md sections 2 and 3)
  const manifest: ManifestEntry[] = draws.map(d => {
    const own = samples.filter(s => s.d === d);
    const values = {
      patient: d.patient, group: groupOfDraw(d), day: d.visit.day, status: d.status, conditions_filmed: d.filmed, conditions_exported: d.exported, losses: lossText(d),
      samples: Object.fromEntries(own.map(({ r }) => [String(r.condition), {
        positions: n(r.positions), movies: n(r.movies), cells: n(r.cells), minutes: n(r.minutes_since_first), transitions_status: String(r.transitions_status),
        behaviours: BEHAVIOURS.map(k => n(r[k.toLowerCase()])),
        transitions: transitionsOf(r).map(x => [String(x[trAt.from]), String(x[trAt.to]), n(x[trAt.count])]),
        cell_rows: cellsOf(r).map(cellValues),
      }])),
    };
    return {
      draw_id: d.draw_id, visit_id: d.visit.visit_id.toLowerCase(), tube_issue: d.visit.tube_issue.toLowerCase(), patient_id: d.visit.patient_id.toLowerCase(),
      pseudonym: d.patient, day: d.visit.day, received_on: d.visit.received_on, draw_order: d.draw_order, status: d.status, group: groupOfDraw(d),
      conditions: own.map(s => String(s.r.condition)), values_sha256: sha256Hex(canonicalJson(values)),
    };
  });
  return {
    blockers: [], notes, bytes, sha256: sha256Hex(bytes), sizeBytes: bytes.byteLength, manifest, manifestSha256: sha256Hex(canonicalJson(manifest)),
    draws: draws.length, samples: samples.length, cells: cellCount,
    bridge: { publication_id: String(exportMeta.publication_id), written_at: String(exportMeta.written_at), atlas_version: n(exportMeta.atlas_version)!,
      bridge_registry_revision: statusRevision!, admin_registry_revision: admin.registry_revision },
  };
}

// The full identifier scan of the conditions (workbook section 6; G5.5, G8.5): every condition against the client's
// patient codes and terms, (1) every unit as carriesCode reads it (conditionCarriesKey; admin.behaviour_unit_keys) and
// (2) the condition as the Atlas export check reads a known code (conditionEmbedsIdentifier;
// admin.behaviour_condition_embeds). Run by the build on its snapshot and again by the server on fresh codes and terms
// right before the attestation and before a signature; admin.behaviour_recheck runs the same scan in SQL inside those
// transactions. Messages name the draw (for the lab), never the condition or the code.
export function conditionCodeProblems(draws: readonly { name: string; conditions: readonly string[] }[], clientTexts: readonly (string | null | undefined)[]): string[] {
  const keys = keysOf(clientTexts), forms = identifierForms(clientTexts);
  const seen = new Map<string, boolean>();
  const carries = (condition: string) => {
    if (!seen.has(condition)) seen.set(condition, conditionCarriesKey(condition, keys) || conditionEmbedsIdentifier(condition, forms));
    return seen.get(condition)!;
  };
  return draws.filter(d => d.conditions.some(carries))
    .map(d => `Samples: ${d.name}, one condition carries one of the client's patient codes or terms (check: condition_text).`);
}
// (1) A unit of the condition is one of the people of keys (carriesCode, the lab's person rule; G5.5).
export const conditionCarriesKey = (condition: string, keys: Set<string>) => conditionUnits(condition).some(unit => carriesCode(unit, keys, null));

// (2) G8.5 (CANDASTRA-4): an identifier embedded inside a longer condition, read as the Atlas export check reads a known
// code (P0-ANSWERS G4.1: after case folding the condition contains the code as a literal substring, or its zero-normalised
// form contains the zero-normalised code; no minimum length). Both sides are folded the same way: NFKC, letters and
// digits only (ASCII), lower case; the condition also without its `+` signs, so it covers every unit. An identifier's
// forms are its folded text and, for a patient or a donor (personKey patient:n / donor:n), its Atlas spellings p<n>,
// patient<n> and donor<n>; each form and the condition are compared literally and zero-normalised (every run of digits
// without its leading zeros), any against any (fail-closed). A number alone, empty or NA is no person (as keysOf: the
// condition grammar requires a letter in every part); Control, the fixed control word, is never read.
// admin.behaviour_condition_embeds is the same rule in SQL (parity cases pinned in both test suites).
const asciiFolded = (text: string) => text.normalize("NFKC").replace(/[^A-Za-z0-9]/g, "").toLowerCase();
const zeroFolded = (text: string) => text.replace(/(^|[^0-9])0+([0-9])/g, "$1$2");
export function identifierForms(texts: Iterable<string | null | undefined>): Set<string> {
  const forms = new Set<string>();
  for (const text of texts) {
    if (!text?.trim() || /^n\/?a$/i.test(text.trim())) continue;
    const bare = asciiFolded(text);
    if (!/[a-z]/.test(bare)) continue;
    const person = /^(patient|donor):([0-9]+)$/.exec(personKey(text.normalize("NFKC")));
    const own = [bare, ...(person?.[1] === "patient" ? [`p${person[2]}`, `patient${person[2]}`] : person ? [`donor${person[2]}`] : [])];
    for (const form of own) { forms.add(form); forms.add(zeroFolded(form)); }
  }
  return forms;
}
export function conditionEmbedsIdentifier(condition: string, forms: ReadonlySet<string>): boolean {
  if (condition === "Control" || !forms.size) return false;
  const folded = asciiFolded(condition);
  const mine = [folded, zeroFolded(folded)];
  for (const form of forms) if (form && mine.some(text => text.includes(form))) return true;
  return false;
}
