// Checks a behaviour workbook v1 against docs/integration/behaviour-dataset.md, independently of generate.mjs (it re-reads
// the bytes and, for the fixture, re-derives every value from bridge-input.json with its own code):
//   - the reader checks of section 5, in the precedence of section 7 (format first);
//   - the package and document metadata of section 2;
//   - the build rules of section 8 (row order, ids, draw_order, rounding, zip entry dates);
//   - for the committed fixture only: bridge-input.json against the Atlas contract 1.7 (its tables, columns and the value
//     formats of section 2.0), the pair and loss rules the build applies (R5, R13, R14), then every Draws, Samples,
//     Behaviours, Transitions, Cells and Background value and every Provenance value re-derived from that input, a leak
//     test against every identifier of the input, and the cases the fixture must cover.
// It never prints a cell value, a tag or a key read from the file: each failure is a check code with a sheet, a row and a
// contract column name.
// Run from the repository root, after `npm ci` in packages/admin-ingest:
//   node tests/fixtures/behaviour-dataset-v1/check.mjs [path.xlsx]
// Exit 0 and "ok <sha256>" when every check passes; exit 1 with every failure otherwise.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(join(here, "../../../packages/admin-ingest/package.json"));
const ExcelJS = require("exceljs");
const JSZip = require("jszip");
const path = process.argv[2] ?? join(here, "behaviour-dataset-v1.xlsx");
const isFixture = process.argv[2] === undefined;
const shown = relative(process.cwd(), path) || path; // never an absolute path (user folders)

// ------------------------------------------------------------------ the contract (section numbers of the doc)
const SHEETS = ["Provenance", "Draws", "Samples", "Behaviours", "Transitions", "Cells", "Background"];
const B = ["B1", "B2", "B3", "B4", "B5"];
const MEASURES = [
  "TraveledDistance", "MeanVelocity", "StdVelocity", "MaxVelocity", "MinVelocity", "CVvelocity", "LinearDistance",
  "Tortuosity", "MeanVolume", "MeanSurfaceArea", "MeanSphericity", "MeanProlateEllipt", "MeanOblateEllipt",
  "MeanMajorAxis", "MeanMidAxis", "MeanMinAxis", "MeanAR1", "MeanAR2", "MeanAR3", "AngleOfDirection_Sum",
  "StdVolume", "StdSurfaceArea", "StdSphericity", "StdMajorAxis", "StdMidAxis", "StdMinAxis", "AngleOfDirection_Std",
];
const HEADERS = {
  Provenance: ["Key", "Value"],
  Draws: ["draw_id", "draw_order", "patient", "group", "day", "status", "conditions_filmed", "conditions_exported", "losses"],
  Samples: ["sample_id", "draw_id", "draw_order", "patient", "group", "day", "condition", "positions", "movies", "cells",
    "minutes_since_first_recording", "transitions_status"],
  Behaviours: ["sample_id", ...B],
  Transitions: ["sample_id", "from", "to", "count"],
  Cells: ["sample_id", "cell_seq", "behaviour", "umap_x", "umap_y", ...MEASURES],
  Background: ["seq", "behaviour", "umap_x", "umap_y"],
};
const PROVENANCE_KEYS = ["dataset_kind", "dataset_format", "study_code", "study_version", "atlas_version", "bridge_publication_id",
  "bridge_written_at", "min_cells", "cells_per_sample_cap", "background_cap", "background_status", "window_frames", "smoothing",
  "measure_units", "missing_measures"];
const GROUPS = ["Healthy donor", "Hospitalized control", "Infection without sepsis", "Severe sepsis", "Septic shock", "Flu A", "Diagnosis pending"];
// The closed list of reason codes, in the order of the Atlas contract's table 1.6 and DDL 2.1.
const REASONS = [
  "assay_unknown", "subjects_differ", "samples_differ", "sample_partial", "conditions_over_limit", "phago_runs",
  "runs_not_visible", "groups_mixed", "group_not_rule_derived", "group_not_in_contract", "condition_alphabet",
  "condition_no_letter", "condition_digits", "condition_date", "condition_token", "condition_code",
  "condition_group_word", "condition_assay_word", "condition_not_registered", "condition_pending",
  "condition_not_eligible", "track_state_invalid", "zero_cells", "window_settings_unknown",
  "window_settings_differ", "transitions_bad_state", "transitions_no_windows", "minutes_unknown",
  "minutes_span_clock_groups",
];
const WITHHELD_CODES = REASONS.slice(0, 5);
const GROUP_CODES = ["groups_mixed", "group_not_rule_derived", "group_not_in_contract"];
const LOST_CODES = REASONS.slice(REASONS.indexOf("condition_alphabet"), REASONS.indexOf("zero_cells") + 1);
const TRANSITION_CODES = ["window_settings_unknown", "window_settings_differ", "transitions_bad_state", "transitions_no_windows"];
const WINDOW_CODES = ["window_settings_unknown", "window_settings_differ"];
const MINUTE_CODES = ["minutes_unknown", "minutes_span_clock_groups"];
const PSEUDONYM = /^PX-(0[1-9]|[1-9][0-9]+)$/;
const SAMPLE_ID = /^S[0-9]{3,}$/;
const DRAW_ID = /^DR[0-9]{3,}$/;
const PUBLICATION_ID = /^[0-9a-f]{32}$/; // Atlas contract 2.0: 32 lower-case hex, no dashes, not a UUID
const INSTANT_MS = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$/;
const LOSSES = /^[a-z_]+:[1-9][0-9]*(,[a-z_]+:[1-9][0-9]*)*$/;
const MAX_BYTES = 80 * 1024 * 1024; // section 9: under 80 MiB (Nexo's API caps a download at 90 MiB)
const MAX_SAMPLES = 1000;
const MAX_ROWS = 1048575;
const DOC_AUTHOR = "behaviour-dataset-v1";
const FIXED_INSTANT = "1980-01-01T00:00:00Z";
// Package parts a v1 workbook may hold (section 2): anything else (comments, drawings, custom properties, macros,
// external links, printer settings, worksheet relationships) is refused.
const PARTS = new Set(["[Content_Types].xml", "_rels/.rels", "docProps/app.xml", "docProps/core.xml", "xl/workbook.xml",
  "xl/_rels/workbook.xml.rels", "xl/styles.xml", "xl/theme/theme1.xml", "xl/sharedStrings.xml",
  ...SHEETS.map((_, i) => `xl/worksheets/sheet${i + 1}.xml`)]);
// Every text element of docProps/app.xml and its one allowed value (section 2); the part titles are checked apart.
const APP_VALUES = { Application: "Microsoft Excel", DocSecurity: "0", ScaleCrop: "false", Company: "", Manager: "",
  LinksUpToDate: "false", SharedDoc: "false", HyperlinksChanged: "false", AppVersion: "16.0300", "vt:i4": String(SHEETS.length) };

// ------------------------------------------------------------------ section 6: the condition rules a reader can check
// Grammar (code condition; Atlas contract 2.0): the closed alphabet, 1 to 30 characters, no empty '+' part, an ASCII
// letter in every part. Guards (code condition_text; Atlas contract 1.3 and the Admin's record-number rule), on every
// unit: the whole label L, L without its '+' signs (J) and each part.
const conditionGrammar = c => /^[A-Za-z0-9+]{1,30}$/.test(c) && c.split("+").every(part => /[A-Za-z]/.test(part));
const MONTHS = "(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)";
const DATE_A = new RegExp(`[0-9]{1,2}${MONTHS}[a-z]*[0-9]{2,4}`), DATE_B = new RegExp(`${MONTHS}[a-z]*[0-9]{3,6}`);
const TOKEN_IN = /T[BCDFGHJKLMNPQRSTVWXZ23456789]{5}/;
const squash = s => s.toLowerCase().replace(/[ _]/g, "");
const GROUP_WORDS = new Set(GROUPS.map(squash));
const ASSAY_WORDS = new Set(["behaviour", "behavior", "phago", "phagocytosis"]);
const looksLikeRecordNumber = text => /\p{Nd}{7}/u.test(text.normalize("NFKC").replace(/[^\p{L}\p{Nd}]+/gu, "")); // atlas-file-name.ts:20-22
function conditionGuard(c) {
  if (c === "Control") return true;
  if (["control", "pbs", "vehicle"].includes(c.toLowerCase())) return false; // every control crosses as Control
  const parts = c.split("+"), units = [c, c.replace(/\+/g, ""), ...parts];
  if (units.some(u => /[0-9]{6,}/.test(u) || looksLikeRecordNumber(u))) return false;
  if (units.some(u => DATE_A.test(u.toLowerCase()) || DATE_B.test(u.toLowerCase()))) return false;
  if (parts.some(p => TOKEN_IN.test(p.toUpperCase()))) return false;
  if (units.some(u => GROUP_WORDS.has(squash(u)) || ASSAY_WORDS.has(u.toLowerCase()))) return false;
  return true;
}

const failures = [];
const passed = [];
const fail = (check, where) => { if (failures.length < 200) failures.push(`${check}: ${where}`); };
const at = (sheet, r, column) => `${sheet} row ${r}${column ? ` column ${column}` : ""}`;
// Integers stay exactly serialisable (section 2; decision G6.4): at most 2^53 - 1.
const isInt = (v, min = 0) => typeof v === "number" && Number.isInteger(v) && v >= min && v <= Number.MAX_SAFE_INTEGER;
const finite = v => typeof v === "number" && Number.isFinite(v);
const codePoint = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const validInstant = t => { if (typeof t !== "string" || !INSTANT_MS.test(t)) return false; const d = new Date(t); return !Number.isNaN(d.getTime()) && d.toISOString() === t; };
const num = p => (typeof p === "string" && PSEUDONYM.test(p) ? Number(p.slice(3)) : Infinity);

const bytes = readFileSync(path);
const sha = createHash("sha256").update(bytes).digest("hex");
const finish = () => {
  if (failures.length) { console.error(failures.join("\n")); console.error(`FAILED (${failures.length}${failures.length === 200 ? "+" : ""}) ${sha}  ${shown}`); process.exit(1); }
  for (const line of passed) console.log(line);
  console.log(`ok ${sha}  ${shown}`);
  process.exit(0);
};

// ================================================================== 7. precedence: size, the package, then the format
if (bytes.byteLength >= MAX_BYTES) fail("size", `the file is not under ${MAX_BYTES} bytes`);
let zip, book;
try { zip = await JSZip.loadAsync(bytes); book = new ExcelJS.Workbook(); await book.xlsx.load(bytes); }
catch { fail("xlsx", "the bytes are not an xlsx workbook"); finish(); }

// The format probe: the first sheet is Provenance and its rows 2 and 3 are dataset_kind and dataset_format.
const first = book.worksheets[0];
const probe = r => first?.getRow(r).getCell(2).value;
if (first?.name !== "Provenance" || first.getRow(2).getCell(1).value !== "dataset_kind" || first.getRow(3).getCell(1).value !== "dataset_format") {
  fail("provenance_keys", "the first sheet is not Provenance starting with dataset_kind and dataset_format"); finish();
}
if (probe(3) !== 1) { fail("dataset_format_unsupported", at("Provenance", 3, "Value")); finish(); }
if (probe(2) !== "behaviour") fail("dataset_kind", at("Provenance", 2, "Value"));

// ================================================================== 2. package parts and document metadata
const entries = Object.values(zip.files);
for (const e of entries) if (!e.dir && !PARTS.has(e.name)) fail("package_part", "a package part outside the v1 list");
const text = async name => (zip.file(name) ? await zip.file(name).async("string") : "");
const workbookXml = await text("xl/workbook.xml");
if (/<definedNames?\b/.test(workbookXml)) fail("package_part", "xl/workbook.xml has defined names");
if (/state="(hidden|veryHidden)"/.test(workbookXml)) fail("sheets", "a hidden sheet");
for (let i = 1; i <= SHEETS.length; i++) {
  const xml = await text(`xl/worksheets/sheet${i}.xml`);
  if (/<(mergeCells?|dataValidations?|hyperlinks?|conditionalFormatting|legacyDrawing|drawing|headerFooter)\b/.test(xml)) fail("package_part", `sheet ${i} has merged cells, validation, links, drawings or a print header or footer`);
  if (/<f[ >]/.test(xml)) fail("cell_type", `sheet ${i} has a formula`);
}
if (/<r>/.test(await text("xl/sharedStrings.xml"))) fail("cell_type", "a rich text string");
const core = await text("docProps/core.xml");
const element = (xml, tag) => { const m = new RegExp(`<${tag}(?: [^>]*)?>([^<]*)</${tag}>`).exec(xml); return m ? m[1] : null; };
const allowedCore = { "dc:creator": DOC_AUTHOR, "cp:lastModifiedBy": DOC_AUTHOR, "dcterms:created": FIXED_INSTANT, "dcterms:modified": FIXED_INSTANT };
for (const m of core.matchAll(/<([a-zA-Z]+:[a-zA-Z]+)(?: [^>]*)?>([^<]*)<\/\1>/g)) {
  const [, tag, value] = m;
  if (Object.hasOwn(allowedCore, tag) ? value !== allowedCore[tag] : value !== "") fail("metadata", "docProps/core.xml has an element with a value outside section 2");
}
for (const tag of Object.keys(allowedCore)) if (element(core, tag) === null) fail("metadata", "docProps/core.xml lacks an element of section 2");
const app = await text("docProps/app.xml");
for (const m of app.matchAll(/<([A-Za-z:]+[A-Za-z0-9]*)(?: [^>]*)?>([^<]*)<\/\1>/g)) {
  const [, tag, value] = m;
  if (tag === "vt:lpstr") { if (value !== "Worksheets" && !SHEETS.includes(value)) fail("metadata", "docProps/app.xml names a part outside the v1 list"); }
  else if (!Object.hasOwn(APP_VALUES, tag) || APP_VALUES[tag] !== value) fail("metadata", "docProps/app.xml has an element with a value outside section 2");
}

// ================================================================== 2-3. sheets, headers and cell types
const names = book.worksheets.map(ws => ws.name);
if (names.length !== SHEETS.length || names.some((n, i) => n !== SHEETS[i])) { fail("sheets", "not exactly the seven sheets in order"); finish(); }
function valueOf(sheet, r, c, cell) {
  const v = cell.value;
  if (v === null || v === undefined) return null;
  if (typeof v === "number") return v;
  if (typeof v === "string") { if (v === "" || v !== v.trim()) fail("cell_type", at(sheet, r, HEADERS[sheet][c - 1])); return v === "" ? null : v; }
  fail("cell_type", at(sheet, r, HEADERS[sheet][c - 1]));
  return null;
}
function rowsOf(name) {
  const ws = book.getWorksheet(name);
  const width = HEADERS[name].length;
  const rows = [];
  ws.eachRow({ includeEmpty: true }, (row, r) => {
    while (rows.length < r - 1) { fail("blank_row", at(name, rows.length + 1)); rows.push(Array(width).fill(null)); }
    for (let c = width + 1; c <= row.cellCount; c++) if (row.getCell(c).value !== null) fail("extra_column", at(name, r));
    const values = Array.from({ length: width }, (_, i) => valueOf(name, r, i + 1, row.getCell(i + 1)));
    if (r > 1 && values.every(v => v === null)) fail("blank_row", at(name, r));
    rows.push(values);
  });
  return rows;
}
const data = Object.fromEntries(SHEETS.map(name => [name, rowsOf(name)]));
for (const name of SHEETS) {
  const header = data[name][0] ?? [];
  if (header.length !== HEADERS[name].length || header.some((h, i) => h !== HEADERS[name][i])) fail("header", at(name, 1));
  if (data[name].length - 1 > MAX_ROWS) fail("size", `${name} has more rows than a sheet holds`);
}

// ================================================================== 3.1 Provenance
const prov = data.Provenance.slice(1);
if (prov.length !== PROVENANCE_KEYS.length || prov.some((row, i) => row[0] !== PROVENANCE_KEYS[i])) fail("provenance_keys", "not exactly the fifteen keys in order");
const P = Object.fromEntries(prov.map(row => [row[0], row[1]]));
const pv = (ok, key) => { if (!ok) fail("provenance_value", at("Provenance", PROVENANCE_KEYS.indexOf(key) + 2, key)); };
pv(typeof P.study_code === "string" && /^STD[0-9]{3,}$/.test(P.study_code), "study_code");
pv(isInt(P.study_version, 1), "study_version");
pv(isInt(P.atlas_version, 1), "atlas_version");
pv(typeof P.bridge_publication_id === "string" && PUBLICATION_ID.test(P.bridge_publication_id), "bridge_publication_id");
pv(validInstant(P.bridge_written_at), "bridge_written_at");
pv(isInt(P.min_cells, 1) && P.min_cells <= 10000, "min_cells"); // G2: 1 to 10,000
pv(P.cells_per_sample_cap === 400, "cells_per_sample_cap");
pv(P.background_cap === 2000, "background_cap");
pv(["ok", "none", "withheld"].includes(P.background_status), "background_status");
pv(isInt(P.window_frames, 3) && P.window_frames <= 15 && P.window_frames % 2 === 1, "window_frames");
pv(P.smoothing === "on" || P.smoothing === "off", "smoothing");
pv(P.measure_units === "voxel_frame" || P.measure_units === "um_min", "measure_units");
const missing = P.missing_measures === null || P.missing_measures === undefined ? [] : String(P.missing_measures).split(",");
pv(missing.every(m => MEASURES.includes(m)) && missing.every((m, i) => i === 0 || MEASURES.indexOf(missing[i - 1]) < MEASURES.indexOf(m)), "missing_measures");
const cap = 400;

// ================================================================== 3.2 Draws
const draws = data.Draws.slice(1).map((row, i) => ({ r: i + 2, ...Object.fromEntries(HEADERS.Draws.map((h, c) => [h, row[c]])) }));
const D = (check, d, column) => fail(check, at("Draws", d.r, column));
const drawById = new Map(), drawsOfPatient = new Map();
for (const d of draws) {
  if (typeof d.draw_id !== "string" || !DRAW_ID.test(d.draw_id)) D("draw_id", d, "draw_id");
  else if (drawById.has(d.draw_id)) D("draw_id_duplicate", d, "draw_id");
  else drawById.set(d.draw_id, d);
  if (!isInt(d.draw_order, 1)) D("draw_order", d, "draw_order");
  if (typeof d.patient !== "string" || !PSEUDONYM.test(d.patient)) D("patient", d, "patient");
  if (!["exported", "withheld", "nothing"].includes(d.status)) D("status", d, "status");
  if (d.status === "exported" ? !GROUPS.includes(d.group) : d.group !== null) D("group", d, "group");
  if (!(d.day === null || (isInt(d.day, 0) && d.day <= 999))) D("day", d, "day");
  if (!isInt(d.conditions_filmed, 0) || d.conditions_filmed > 99) D("conditions_filmed", d, "conditions_filmed");
  if (!isInt(d.conditions_exported, 0) || (isInt(d.conditions_filmed, 0) && d.conditions_exported > d.conditions_filmed) ||
    (d.status === "exported") !== (d.conditions_exported >= 1)) D("conditions_exported", d, "conditions_exported");
  // losses: "code:n" pairs from the closed list, in its order, each once.
  d.loss = new Map();
  if (d.losses !== null) {
    const pairs = typeof d.losses === "string" && LOSSES.test(d.losses) ? d.losses.split(",").map(p => p.split(":")) : null;
    if (!pairs || pairs.some(([code], i) => !REASONS.includes(code) || (i && REASONS.indexOf(pairs[i - 1][0]) >= REASONS.indexOf(code)))) D("losses", d, "losses");
    else for (const [code, n] of pairs) d.loss.set(code, Number(n));
  }
  if (PSEUDONYM.test(d.patient ?? "")) drawsOfPatient.set(d.patient, [...(drawsOfPatient.get(d.patient) ?? []), d]);
}
for (const [, list] of drawsOfPatient) {
  // draw_order is 1..k per patient; numbered days rise with it and undated draws come after them; one draw per patient
  // and numbered day.
  const sorted = [...list].sort((a, b) => a.draw_order - b.draw_order);
  if (sorted.some((d, i) => d.draw_order !== i + 1)) D("draw_order", sorted[0], "draw_order");
  for (let i = 1; i < sorted.length; i++) {
    const a = sorted[i - 1].day, b = sorted[i].day;
    if ((a === null && b !== null) || (a !== null && b !== null && a >= b)) D(a === b ? "day_duplicate" : "draw_order", sorted[i], a === b ? "day" : "draw_order");
  }
}

// ================================================================== 3.3 Samples
const samples = data.Samples.slice(1).map((row, i) => ({ r: i + 2, ...Object.fromEntries(HEADERS.Samples.map((h, c) => [h, row[c]])) }));
// A workbook with no Samples row is valid (section 2; P4 round 2): publishing one is an Admin rule, not a format rule.
if (samples.length > MAX_SAMPLES) fail("size", `more than ${MAX_SAMPLES} samples`);
const byId = new Map(), rowsOfDraw = new Map();
const S = (check, s, column) => fail(check, at("Samples", s.r, column));
for (const s of samples) {
  if (typeof s.sample_id !== "string" || !SAMPLE_ID.test(s.sample_id)) S("sample_id", s, "sample_id");
  else if (byId.has(s.sample_id)) S("sample_id_duplicate", s, "sample_id");
  else byId.set(s.sample_id, s);
  const d = drawById.get(s.draw_id);
  if (!d || d.status !== "exported") S("unknown_draw", s, "draw_id");
  else if (["draw_order", "patient", "group", "day"].some(k => d[k] !== s[k])) S("draw_inconsistent", s, "draw_id");
  if (typeof s.condition !== "string" || !conditionGrammar(s.condition)) S("condition", s, "condition");
  else if (!conditionGuard(s.condition)) S("condition_text", s, "condition");
  if (!isInt(s.positions, 1)) S("positions", s, "positions");
  if (!isInt(s.movies, 1) || (isInt(s.positions, 1) && s.movies > s.positions)) S("movies", s, "movies");
  if (!isInt(s.cells, 1)) S("cells", s, "cells");
  if (!(s.minutes_since_first_recording === null || isInt(s.minutes_since_first_recording, 0))) S("minutes", s, "minutes_since_first_recording");
  if (s.transitions_status !== "ok" && s.transitions_status !== "missing") S("transitions_status", s, "transitions_status");
  const list = rowsOfDraw.get(s.draw_id) ?? [];
  if (list.some(o => o.condition === s.condition)) S("draw_condition_duplicate", s, "condition");
  rowsOfDraw.set(s.draw_id, [...list, s]);
}
// The dataset's total of cells is a count on the wire too: at most 2^53 - 1 (decision G6.4), summed exactly.
if (samples.reduce((t, s) => t + (isInt(s.cells, 0) ? BigInt(s.cells) : 0n), 0n) > BigInt(Number.MAX_SAFE_INTEGER)) fail("cells", "the total of cells exceeds 2^53 - 1");
// Draws against Samples: exported counts, and the identities of the Atlas contract 1.6 carried per draw (losses_identity).
const sum = (d, codes) => codes.reduce((x, c) => x + (d.loss.get(c) ?? 0), 0);
for (const d of draws) {
  const rows = rowsOfDraw.get(d.draw_id) ?? [];
  if (isInt(d.conditions_exported, 0) && d.conditions_exported !== rows.length) D("conditions_exported", d, "conditions_exported");
  const codes = [...d.loss.keys()];
  if (d.status === "withheld") {
    if (codes.length !== 1 || !WITHHELD_CODES.includes(codes[0]) || (codes[0] === "conditions_over_limit" && d.conditions_filmed !== 0)) D("losses_identity", d, "losses");
  } else if (d.status === "exported" || d.status === "nothing") {
    const ok = !codes.some(c => WITHHELD_CODES.includes(c)) &&
      d.conditions_filmed - d.conditions_exported === sum(d, LOST_CODES) &&
      sum(d, TRANSITION_CODES) === rows.filter(s => s.transitions_status === "missing").length &&
      sum(d, MINUTE_CODES) === rows.filter(s => s.minutes_since_first_recording === null).length &&
      (sum(d, GROUP_CODES) === 0 || d.group === "Diagnosis pending") &&
      // Section 3.5 (G8.6): a window-settings loss covers every exported condition of the draw, all of them missing.
      (!codes.some(c => WINDOW_CODES.includes(c)) || (sum(d, WINDOW_CODES) === rows.length && rows.every(s => s.transitions_status === "missing")));
    if (!ok) D("losses_identity", d, "losses");
  }
}

// ================================================================== 3.4 Behaviours
const beh = data.Behaviours.slice(1);
const counts = new Map();
if (beh.length !== samples.length) fail("behaviours_rows", "not one Behaviours row per sample");
beh.forEach((row, i) => {
  const [id, ...c] = row;
  if (!byId.has(id)) { fail("unknown_sample", at("Behaviours", i + 2, "sample_id")); return; }
  if (counts.has(id)) fail("behaviours_rows", at("Behaviours", i + 2, "sample_id"));
  c.forEach((v, k) => { if (!isInt(v, 0)) fail("count", at("Behaviours", i + 2, B[k])); });
  if (c.every(v => isInt(v, 0)) && c.reduce((x, y) => x + y, 0) !== byId.get(id).cells) fail("behaviour_sum", at("Behaviours", i + 2));
  counts.set(id, c);
});

// ================================================================== 3.5 Transitions
const tr = data.Transitions.slice(1);
const transitionsOf = new Map();
tr.forEach((row, i) => {
  const [id, from, to, count] = row;
  if (!byId.has(id)) { fail("unknown_sample", at("Transitions", i + 2, "sample_id")); return; }
  if (!B.includes(from) || !B.includes(to)) fail("transitions_rows", at("Transitions", i + 2));
  if (!isInt(count, 0)) fail("count", at("Transitions", i + 2, "count"));
  transitionsOf.set(id, [...(transitionsOf.get(id) ?? []), { from, to, count, r: i + 2 }]);
});
for (const s of samples) {
  const list = transitionsOf.get(s.sample_id) ?? [];
  const expected = s.transitions_status === "ok" ? 25 : 0;
  if (list.length !== expected) S("transitions_rows", s, "transitions_status");
  if (list.length === 25 && list.some((t, k) => t.from !== B[Math.floor(k / 5)] || t.to !== B[k % 5])) S("transitions_rows", s, "sample_id");
}

// ================================================================== 3.6 Cells
const cellRows = data.Cells.slice(1);
const cellsOf = new Map();
cellRows.forEach((row, i) => {
  const [id, seq, behaviour, x, y, ...m] = row;
  const r = i + 2;
  if (!byId.has(id)) { fail("unknown_sample", at("Cells", r, "sample_id")); return; }
  const list = cellsOf.get(id) ?? [];
  if (seq !== list.length + 1) fail("cell_seq", at("Cells", r, "cell_seq"));
  if (!B.includes(behaviour)) fail("behaviour", at("Cells", r, "behaviour"));
  if (!((x === null && y === null) || (finite(x) && finite(y)))) fail("umap", at("Cells", r, "umap_x"));
  m.forEach((v, k) => {
    if (v !== null && !finite(v)) fail("measure", at("Cells", r, MEASURES[k]));
    if (v !== null && missing.includes(MEASURES[k])) fail("missing_measure", at("Cells", r, MEASURES[k]));
  });
  list.push({ behaviour, r, x, y, m, row });
  cellsOf.set(id, list);
});
for (const s of samples) {
  const list = cellsOf.get(s.sample_id) ?? [];
  if (list.length !== Math.min(s.cells, cap)) S("cells_rows", s, "cells");
  const c = counts.get(s.sample_id);
  if (c) B.forEach((b, k) => {
    const n = list.filter(v => v.behaviour === b).length;
    // All of a sample's cells are in the sheet when it has at most cap of them; above it, a subset.
    if (n > c[k] || (s.cells <= cap && n !== c[k])) S("cells_behaviour", s, b);
  });
}
if (cellRows.length > MAX_SAMPLES * cap) fail("size", "more Cells rows than the bound");

// ================================================================== 3.7 Background
const bg = data.Background.slice(1);
// background_status ok: 1 to background_cap rows; none and withheld: no row (F7).
if (P.background_status === "ok" ? bg.length < 1 || bg.length > P.background_cap : bg.length !== 0) fail("background_rows", at("Provenance", PROVENANCE_KEYS.indexOf("background_status") + 2, "background_status"));
bg.forEach((row, i) => {
  const [seq, behaviour, x, y] = row;
  if (seq !== i + 1) fail("seq", at("Background", i + 2, "seq"));
  if (!B.includes(behaviour)) fail("behaviour", at("Background", i + 2, "behaviour"));
  if (!finite(x) || !finite(y)) fail("umap", at("Background", i + 2, "umap_x"));
});

// ================================================================== 8. build rules (a reader need not check them)
const sortedDraws = [...draws].sort((a, b) => num(a.patient) - num(b.patient) || a.draw_order - b.draw_order);
if (sortedDraws.some((d, i) => d !== draws[i])) fail("order", "Draws rows are not in patient number, draw_order order");
if (draws.some((d, i) => d.draw_id !== `DR${String(i + 1).padStart(3, "0")}`)) fail("order", "draw_id is not DR001, DR002 ... in Draws row order");
const conditionOrder = (a, b) => (a === "Control" ? -1 : b === "Control" ? 1 : codePoint(a, b));
const sorted = [...samples].sort((a, b) => num(a.patient) - num(b.patient) || a.draw_order - b.draw_order || conditionOrder(a.condition, b.condition));
if (sorted.some((s, i) => s !== samples[i])) fail("order", "Samples rows are not in patient number, draw_order, condition order");
if (samples.some((s, i) => s.sample_id !== `S${String(i + 1).padStart(3, "0")}`)) fail("order", "sample_id is not S001, S002 ... in row order");
if (beh.some((row, i) => row[0] !== samples[i]?.sample_id)) fail("order", "Behaviours rows are not in Samples order");
const trOrder = samples.filter(s => s.transitions_status === "ok").flatMap(s => Array(25).fill(s.sample_id));
if (tr.some((row, i) => row[0] !== trOrder[i])) fail("order", "Transitions rows are not in Samples order");
const cellOrder = samples.flatMap(s => Array(Math.min(s.cells, cap)).fill(s.sample_id));
if (cellRows.some((row, i) => row[0] !== cellOrder[i])) fail("order", "Cells rows are not contiguous in Samples order");
const roundedTo = (v, f) => v === null || typeof v !== "number" || Number(f(v)) === v;
cellRows.forEach((row, i) => {
  if (!roundedTo(row[3], v => v.toFixed(3)) || !roundedTo(row[4], v => v.toFixed(3))) fail("rounding", at("Cells", i + 2, "umap_x"));
  row.slice(5).forEach((v, k) => { if (!roundedTo(v, x => x.toPrecision(4))) fail("rounding", at("Cells", i + 2, MEASURES[k])); });
});
bg.forEach((row, i) => { if (!roundedTo(row[2], v => v.toFixed(3)) || !roundedTo(row[3], v => v.toFixed(3))) fail("rounding", at("Background", i + 2, "umap_x")); });
if (entries.some(e => !e.dir && e.date.getTime() !== Date.parse(FIXED_INSTANT))) fail("zip_date", "a zip entry is not dated 1980-01-01T00:00:00Z");
passed.push(`checked: ${draws.length} draws of ${drawsOfPatient.size} patients, ${samples.length} samples, ${tr.length} transition rows, ${cellRows.length} cells, ${bg.length} background cells, ${entries.length} zip entries`);

// ================================================================== the fixture: the input, every value, leaks and coverage
if (isFixture) {
  const input = JSON.parse(readFileSync(join(here, "bridge-input.json"), "utf8"));
  const { admin } = input;
  const RS = input.bridge?.registry_status ?? {}, EX = input.bridge?.behaviour_export ?? {};
  const J = (what, where) => fail("join", `${what}${where ? ` (${where})` : ""}`);
  const X = (what) => fail("bridge", what);
  // ---------------------------------------------------------------- the input follows the Atlas contract 1.7
  const ddl = {
    meta: ["status_seq", "written_at", "registry_read_at", "registry_revision"],
    tube_status: ["token", "issue", "movies", "positions", "ready", "pending", "excluded", "sent_back", "to_review"],
    behaviour_meta: ["id", "publication_id", "atlas_version", "min_cells", "failure"],
    behaviour_token: ["token", "issue", "status", "group_label", "conditions_filmed", "conditions_exported"],
    tube_behaviour: ["token", "issue", "condition", "b1", "b2", "b3", "b4", "b5", "cells", "movies", "positions", "minutes_since_first", "transitions_status"],
    behaviour_loss: ["token", "issue", "reason", "n"],
    "export meta": ["id", "publication_id", "written_at", "atlas_version", "registry_revision", "cells_cap", "background_cap",
      "background_status", "window_frames", "smoothing", "measure_units", "missing_measures"],
    transitions: ["token", "issue", "condition", "from_behaviour", "to_behaviour", "count"],
    cells: ["token", "issue", "condition", "seq", "behaviour", "umap_x", "umap_y", ...MEASURES],
    atlas_background: ["seq", "behaviour", "umap_x", "umap_y"],
  };
  const tables = { meta: RS.meta, tube_status: RS.tube_status, behaviour_meta: RS.behaviour_meta, behaviour_token: RS.behaviour_token,
    tube_behaviour: RS.tube_behaviour, behaviour_loss: RS.behaviour_loss, "export meta": EX.meta, transitions: EX.transitions,
    cells: EX.cells, atlas_background: EX.atlas_background };
  const T = {};
  for (const [name, cols] of Object.entries(ddl)) {
    const t = tables[name];
    if (!t || !Array.isArray(t.columns) || t.columns.length !== cols.length || t.columns.some((c, i) => c !== cols[i])) { X(`table ${name} does not have the columns of the Atlas DDL`); T[name] = []; continue; }
    T[name] = t.rows.map(r => Object.fromEntries(cols.map((c, i) => [c, r[i]])));
  }
  // The value formats of the Atlas contract 2.0, one table at a time.
  const isToken = t => typeof t === "string" && /^T-[BCDFGHJKLMNPQRSTVWXZ23456789]{5}$/.test(t);
  const isIssue = s => typeof s === "string" && s.length === 36;
  const isB = b => B.includes(b);
  const real = v => typeof v === "number" && Number.isFinite(v);
  const fmt = (ok, name) => { if (!ok) X(`a value of ${name} outside the Atlas contract 2.0`); };
  const SM = T.meta[0] ?? {}, BM = T.behaviour_meta[0] ?? {}, XM = T["export meta"][0] ?? {};
  fmt(T.meta.length === 1 && validInstant(SM.written_at) && validInstant(SM.registry_read_at) && isInt(SM.registry_revision, 0), "meta");
  fmt(T.behaviour_meta.length === 1 && BM.id === 1 && PUBLICATION_ID.test(BM.publication_id ?? "") && isInt(BM.atlas_version, 1) &&
    (BM.failure === null ? isInt(BM.min_cells, 1) && BM.min_cells <= 10000 : true), "behaviour_meta");
  fmt(T["export meta"].length === 1 && XM.id === 1 && PUBLICATION_ID.test(XM.publication_id ?? "") && validInstant(XM.written_at) &&
    isInt(XM.atlas_version, 1) && (XM.registry_revision === null || isInt(XM.registry_revision, 0)) && XM.cells_cap === 400 &&
    XM.background_cap === 2000 && ["ok", "none", "withheld"].includes(XM.background_status) && isInt(XM.window_frames, 3) &&
    XM.window_frames <= 15 && XM.window_frames % 2 === 1 && (XM.smoothing === 0 || XM.smoothing === 1) &&
    ["voxel_frame", "um_min"].includes(XM.measure_units) && typeof XM.missing_measures === "string", "export meta");
  fmt(EX.application_id === 1111573848, "the export's application_id");
  let missingIn = [];
  try { missingIn = JSON.parse(XM.missing_measures); } catch { X("missing_measures is not JSON"); }
  fmt(Array.isArray(missingIn) && missingIn.every((m, i) => MEASURES.includes(m) && (i === 0 || MEASURES.indexOf(missingIn[i - 1]) < MEASURES.indexOf(m))), "missing_measures");
  fmt(T.tube_status.every(r => isToken(r.token) && isIssue(r.issue) && ["movies", "positions", "ready", "pending", "excluded", "sent_back", "to_review"].every(c => isInt(r[c], 0))), "tube_status");
  fmt(T.behaviour_token.every(r => isToken(r.token) && isIssue(r.issue) && ["exported", "withheld", "nothing"].includes(r.status) &&
    (r.status === "exported" ? GROUPS.includes(r.group_label) : r.group_label === null) && isInt(r.conditions_filmed, 0) && r.conditions_filmed <= 99 &&
    isInt(r.conditions_exported, 0) && r.conditions_exported <= r.conditions_filmed && (r.status === "exported") === (r.conditions_exported >= 1)), "behaviour_token");
  fmt(T.tube_behaviour.every(r => isToken(r.token) && isIssue(r.issue) && conditionGrammar(r.condition) && ["b1", "b2", "b3", "b4", "b5"].every(c => isInt(r[c], 0)) &&
    isInt(r.cells, 1) && r.cells === r.b1 + r.b2 + r.b3 + r.b4 + r.b5 && isInt(r.movies, 1) && isInt(r.positions, r.movies) &&
    (r.minutes_since_first === null || isInt(r.minutes_since_first, 0)) && ["ok", "missing"].includes(r.transitions_status)), "tube_behaviour");
  fmt(T.behaviour_loss.every(r => isToken(r.token) && isIssue(r.issue) && REASONS.includes(r.reason) && isInt(r.n, 1)), "behaviour_loss");
  fmt(T.transitions.every(r => isToken(r.token) && isIssue(r.issue) && conditionGrammar(r.condition) && isB(r.from_behaviour) && isB(r.to_behaviour) && isInt(r.count, 0)), "transitions");
  fmt(T.cells.every(r => isToken(r.token) && isIssue(r.issue) && conditionGrammar(r.condition) && isInt(r.seq, 1) && r.seq <= 400 && isB(r.behaviour) &&
    ((r.umap_x === null && r.umap_y === null) || (real(r.umap_x) && real(r.umap_y))) && MEASURES.every(m => r[m] === null || real(r[m]))), "cells");
  fmt(T.atlas_background.every(r => isInt(r.seq, 1) && r.seq <= 2000 && isB(r.behaviour) && real(r.umap_x) && real(r.umap_y)), "atlas_background");
  // ---------------------------------------------------------------- the pair and the build's gates (R5, R13, R14)
  const low = s => String(s).toLowerCase();
  const tk = (token, issue) => `${token}|${low(issue)}`;
  if (BM.failure !== null) J("behaviour_meta.failure is set");
  if (BM.publication_id !== XM.publication_id || BM.atlas_version !== XM.atlas_version || SM.written_at !== XM.written_at) J("the two files are not one publication");
  if (SM.registry_revision !== XM.registry_revision || XM.registry_revision === null || XM.registry_revision < admin.registry_revision) J("registry revision: the pair disagrees, is NULL, or is older than the build's");
  if ((XM.background_status === "ok") !== (T.atlas_background.length >= 1) || T.atlas_background.some((r, i) => r.seq !== i + 1)) J("background_status and the background rows disagree");
  const tubeIssue = new Map(T.tube_status.map(r => [r.token, low(r.issue)]));
  const tokenOf = new Map(T.behaviour_token.map(r => [tk(r.token, r.issue), r]));
  if (T.behaviour_token.some(r => tubeIssue.get(r.token) !== low(r.issue)) || T.tube_status.some(r => !T.behaviour_token.some(t => t.token === r.token))) J("behaviour_token is not one row per tube_status token with its issue");
  const group = (rows, keyOf) => { const m = new Map(); for (const r of rows) { const k = keyOf(r); m.set(k, [...(m.get(k) ?? []), r]); } return m; };
  const rowsOfToken = group(T.tube_behaviour, r => tk(r.token, r.issue));
  const lossOfToken = group(T.behaviour_loss, r => tk(r.token, r.issue));
  const trOf = group(T.transitions, r => `${tk(r.token, r.issue)}|${r.condition}`);
  const cellsIn = group(T.cells, r => `${tk(r.token, r.issue)}|${r.condition}`);
  for (const [k, rows] of [...rowsOfToken, ...lossOfToken]) if (!tokenOf.has(k)) J("a row whose token and issue have no behaviour_token row");
  for (const t of T.behaviour_token) { // the identities of Atlas 1.6, checked as the Admin does (R13), and completeness (R5)
    const k = tk(t.token, t.issue), rows = rowsOfToken.get(k) ?? [], loss = new Map((lossOfToken.get(k) ?? []).map(l => [l.reason, l.n]));
    const n = codes => codes.reduce((x, c) => x + (loss.get(c) ?? 0), 0);
    if (rows.length !== t.conditions_exported) J("conditions_exported is not the token's tube_behaviour rows");
    if (t.status === "withheld" ? loss.size !== 1 || !WITHHELD_CODES.includes([...loss.keys()][0]) :
      t.conditions_filmed - t.conditions_exported !== n(LOST_CODES) || n(TRANSITION_CODES) !== rows.filter(r => r.transitions_status === "missing").length ||
      n(MINUTE_CODES) !== rows.filter(r => r.minutes_since_first === null).length) J("a token's losses do not explain its rows (Atlas 1.6)");
    for (const r of rows) {
      if ((trOf.get(`${k}|${r.condition}`) ?? []).length !== (r.transitions_status === "ok" ? 25 : 0)) J("transition rows of a tube_behaviour row (R5)");
      const cs = cellsIn.get(`${k}|${r.condition}`) ?? [];
      if (cs.length !== Math.min(r.cells, 400) || [...cs].sort((a, b) => a.seq - b.seq).some((c, i) => c.seq !== i + 1)) J("cell rows of a tube_behaviour row (R5)");
    }
  }
  // ---------------------------------------------------------------- Provenance from the pair
  const smoothing = { 0: "off", 1: "on" }[XM.smoothing];
  const wantP = { study_code: admin.study_code, study_version: admin.behaviour_version, atlas_version: XM.atlas_version,
    bridge_publication_id: XM.publication_id, bridge_written_at: XM.written_at, min_cells: BM.min_cells, cells_per_sample_cap: XM.cells_cap,
    background_cap: XM.background_cap, background_status: XM.background_status, window_frames: XM.window_frames, smoothing,
    measure_units: XM.measure_units, missing_measures: missingIn.length ? missingIn.join(",") : null };
  for (const [k, v] of Object.entries(wantP)) if (P[k] !== v) J("a Provenance value is not the bridge's", at("Provenance", PROVENANCE_KEYS.indexOf(k) + 2, k));
  // ---------------------------------------------------------------- study inclusion, Draws (decisions 5, 21; F4)
  const included = admin.visits.filter(v => ["order", "sample"].includes(v.relation) && v.state === "expected" && !v.excluded);
  const pseudonymOf = new Map(admin.patients.map(p => [p.patient_id, p.pseudonym]));
  const expectedDraws = included.map(v => {
    const t = tokenOf.get(tk(v.tube_token, v.tube_issue));
    const loss = t ? lossOfToken.get(tk(t.token, t.issue)) ?? [] : [];
    return { v, t, patient: pseudonymOf.get(v.patient_id), status: t?.status ?? "nothing", filmed: t?.conditions_filmed ?? 0, exported: t?.conditions_exported ?? 0,
      group: t?.status === "exported" ? t.group_label : null,
      losses: loss.length ? [...loss].sort((a, b) => REASONS.indexOf(a.reason) - REASONS.indexOf(b.reason)).map(l => `${l.reason}:${l.n}`).join(",") : null,
      rows: t ? rowsOfToken.get(tk(t.token, t.issue)) ?? [] : [] };
  });
  const perPatient = group(expectedDraws, d => d.patient);
  for (const list of perPatient.values()) { // by day (numbered, then undated), reception date, token; written apart from generate.mjs
    const dayKey = d => (d.v.day === null ? 1e9 : d.v.day);
    list.sort((a, b) => dayKey(a) - dayKey(b) || codePoint(a.v.received_on, b.v.received_on) || codePoint(a.v.tube_token, b.v.tube_token));
    list.forEach((d, i) => { d.order = i + 1; });
  }
  const drawAt = new Map(expectedDraws.map(d => [`${d.patient}|${d.order}`, d]));
  if (drawAt.size !== draws.length) J("the number of Draws rows differs from the included visits");
  const drawOfId = new Map();
  for (const d of draws) {
    const e = drawAt.get(`${d.patient}|${d.draw_order}`);
    if (!e) { J("a Draws row that no included visit explains", at("Draws", d.r)); continue; }
    drawOfId.set(d.draw_id, e);
    const want = { group: e.group, day: e.v.day, status: e.status, conditions_filmed: e.filmed, conditions_exported: e.exported, losses: e.losses };
    for (const [k, v] of Object.entries(want)) if (d[k] !== v) J("a Draws value differs from the input", at("Draws", d.r, k));
  }
  // ---------------------------------------------------------------- Samples, Behaviours, Transitions, Cells, Background
  let compared = 0;
  const same = (a, b) => { compared += 1; return a === b; };
  const wantSamples = expectedDraws.flatMap(d => d.rows.map(r => ({ d, r }))).length;
  if (wantSamples !== samples.length) J("the number of samples differs from the included visits' rows");
  for (const s of samples) {
    const e = drawOfId.get(s.draw_id);
    const r = e?.rows.find(x => x.condition === s.condition);
    if (!r) { J("a sample that no tube_behaviour row explains", at("Samples", s.r)); continue; }
    if (r.condition !== "Control" && !e.v.conditions.includes(r.condition)) J("a condition not registered for its visit (F2)", at("Samples", s.r, "condition"));
    const want = { positions: r.positions, movies: r.movies, cells: r.cells, minutes_since_first_recording: r.minutes_since_first, transitions_status: r.transitions_status };
    for (const [k, v] of Object.entries(want)) if (!same(s[k], v)) J("a Samples value differs from the input", at("Samples", s.r, k));
    const c = counts.get(s.sample_id) ?? [];
    if (["b1", "b2", "b3", "b4", "b5"].some((b, i) => !same(c[i], r[b]))) J("Behaviours differ from tube_behaviour", at("Samples", s.r));
    const k = `${tk(r.token, r.issue)}|${r.condition}`;
    const wantTr = [...(trOf.get(k) ?? [])].sort((a, b) => B.indexOf(a.from_behaviour) * 5 + B.indexOf(a.to_behaviour) - B.indexOf(b.from_behaviour) * 5 - B.indexOf(b.to_behaviour));
    const gotTr = transitionsOf.get(s.sample_id) ?? [];
    if (wantTr.length !== gotTr.length || wantTr.some((t, i) => !same(gotTr[i].from, t.from_behaviour) || !same(gotTr[i].to, t.to_behaviour) || !same(gotTr[i].count, t.count))) J("Transitions differ from the export", at("Samples", s.r));
    const wantCells = [...(cellsIn.get(k) ?? [])].sort((a, b) => a.seq - b.seq);
    const gotCells = cellsOf.get(s.sample_id) ?? [];
    if (wantCells.length !== gotCells.length) J("Cells rows differ from the export", at("Samples", s.r));
    else wantCells.forEach((w, i) => {
      const got = gotCells[i].row;
      const want = [w.seq, w.behaviour, w.umap_x, w.umap_y, ...MEASURES.map(m => w[m])];
      if (want.some((v, j) => !same(got[j + 1], v))) J("a Cells value differs from the export", at("Cells", gotCells[i].r));
    });
  }
  if (T.atlas_background.length !== bg.length || T.atlas_background.some((w, i) => [w.seq, w.behaviour, w.umap_x, w.umap_y].some((v, j) => !same(bg[i][j], v)))) J("Background differs from the export");
  const left = T.tube_behaviour.length - samples.length;
  passed.push(`input: bridge-input.json has the ${Object.keys(ddl).length} tables of the Atlas contract 1.7 with their DDL columns; every value has its 2.0 format; the pair, R5 completeness and the 1.6 identities of ${T.behaviour_token.length} tokens hold`);
  passed.push(`joins: ${included.length} of ${admin.visits.length} visits included, ${draws.length} Draws rows (${draws.filter(d => d.status === "exported").length} exported); ${left} tube_behaviour rows left out; ${compared} Samples, Behaviours, Transitions, Cells and Background values re-derived from the input, and every Draws and Provenance value`);

  // Leaks: no identifier of the input appears anywhere in the package (every part, decompressed).
  const all = (await Promise.all(entries.filter(e => !e.dir).map(e => e.async("string")))).join("\n");
  const secrets = [
    ...admin.visits.flatMap(v => [["token", v.tube_token], ["issue", v.tube_issue], ["visit id", v.visit_id], ["reception date", v.received_on]]),
    ...admin.patients.map(p => ["patient id", p.patient_id]),
    ...T.tube_status.flatMap(r => [["token", r.token], ["issue", r.issue]]),
    ["registry revision", String(admin.registry_revision)], ["registry revision", String(SM.registry_revision)],
    ["registry read time", SM.registry_read_at],
  ];
  const leaked = new Set(secrets.filter(([, v]) => all.includes(v)).map(([k]) => k));
  for (const k of leaked) fail("leak", `a ${k} of the input is in the workbook`);
  if (/T-[BCDFGHJKLMNPQRSTVWXZ23456789]{5}/.test(all)) fail("leak", "a tube token shape is in the workbook");
  if ((all.match(/[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+Z/g) ?? []).some(t => t !== P.bridge_written_at && t !== FIXED_INSTANT)) fail("leak", "an instant other than bridge_written_at and the fixed document date");
  if (!leaked.size) passed.push(`leaks: none of ${secrets.length} input identifiers (tokens, issues, visit and patient ids, reception dates, registry revisions, the registry read time) is in any part`);

  // Coverage: the cases P3, P4 and P5 test.
  const expect = (ok, what) => { if (!ok) fail("fixture_coverage", what); else passed.push(`covered: ${what}`); };
  const pts = [...drawsOfPatient.keys()].sort((a, b) => num(a) - num(b));
  const groupsOf = p => new Set(drawsOfPatient.get(p).filter(d => d.status === "exported").map(d => d.group));
  const firstGroup = p => drawsOfPatient.get(p).filter(d => d.status === "exported").sort((a, b) => a.draw_order - b.draw_order)[0]?.group;
  const has = (d, code) => d.loss.has(code);
  expect(pts.length === 20 && pts[0] === "PX-01" && pts.at(-1) === "PX-100" && samples.findIndex(s => s.patient === "PX-100") > samples.findIndex(s => s.patient === "PX-19"), "20 subjects PX-01..PX-19 and PX-100, in number order (PX-100 after PX-19)");
  const donors = pts.filter(p => firstGroup(p) === "Healthy donor");
  expect(donors.length === 5 && draws.filter(d => donors.includes(d.patient)).every(d => d.day === null), "5 healthy donors, every donor draw undated");
  expect(donors.some(p => drawsOfPatient.get(p).length === 2), "a donor with two undated draws (draw_order 1 and 2 by reception date)");
  expect(pts.some(p => drawsOfPatient.get(p).some(d => d.day === null) && drawsOfPatient.get(p).some(d => d.day !== null)), "a patient with numbered days and an undated draw after them");
  expect(pts.some(p => firstGroup(p) === "Diagnosis pending"), "a Diagnosis pending patient");
  for (const g of ["Hospitalized control", "Severe sepsis", "Septic shock"]) expect(pts.filter(p => firstGroup(p) === g).length >= 3, `at least 3 patients in ${g}`);
  const days = p => new Set(drawsOfPatient.get(p).filter(d => d.status === "exported").map(d => d.day));
  expect(pts.some(p => [0, 2, 5].every(d => days(p).has(d))) && pts.some(p => days(p).has(0) && !days(p).has(2)) && pts.some(p => days(p).has(0) && !days(p).has(5)), "patients with D0, D2, D5 and some visits missing");
  expect(draws.some(d => has(d, "groups_mixed") && d.group === "Diagnosis pending" && groupsOf(d.patient).size > 1), "a mixed-group draw (groups_mixed, Diagnosis pending) in a patient whose other draws have a group");
  expect(draws.some(d => d.status === "exported" && d.conditions_filmed === 1 && d.conditions_exported === 1), "a draw filmed in one condition only");
  expect(draws.some(d => d.status === "exported" && d.conditions_filmed > d.conditions_exported && has(d, "condition_pending")), "an exported draw with a lost condition (condition_pending)");
  expect(draws.some(d => d.status === "nothing" && d.conditions_filmed >= 1 && has(d, "zero_cells") && has(d, "condition_not_eligible")), "a draw that lost every filmed condition: nothing, filmed 2, two reasons (ASTRA3-4)");
  expect(draws.filter(d => d.status === "nothing" && d.conditions_filmed === 0).length >= 2, "draws with nothing filmed: a visit not seen yet and a token whose rows carry another issuance");
  expect(draws.some(d => d.status === "withheld" && has(d, "samples_differ")), "a draw withheld as a whole (samples_differ), with no Samples row");
  expect(draws.some(d => has(d, "phago_runs")) && draws.some(d => has(d, "runs_not_visible")), "information codes (phago_runs, runs_not_visible) on exported draws");
  expect(draws.some(d => has(d, "window_settings_unknown") && (rowsOfDraw.get(d.draw_id) ?? []).every(s => s.transitions_status === "missing")), "window_settings_unknown: every row of the draw without transitions, counts and cells present (F5)");
  expect(draws.some(d => has(d, "transitions_bad_state")), "transitions_bad_state on one row of a draw");
  expect([...transitionsOf.values()].some(list => B.some((_, i) => list.slice(i * 5, i * 5 + 5).every(t => t.count === 0))), "a transition row with no windows (row sum 0)");
  expect(samples.filter(s => s.cells < P.min_cells).length >= 3 && samples.some(s => s.cells === 1), "samples under min_cells, one with a single cell");
  expect(samples.filter(s => s.cells > cap).length >= 3, "samples above the cap of 400");
  expect(draws.some(d => has(d, "minutes_unknown")) && draws.some(d => has(d, "minutes_span_clock_groups")) && samples.some(s => s.minutes_since_first_recording === 0) && samples.some(s => s.minutes_since_first_recording > 0), "minutes empty (both codes), zero and positive");
  expect(samples.some(s => s.positions > s.movies), "a movie with several positions");
  expect(samples.some(s => s.condition.includes("+")), "a registered composite condition (LTB4+fMLP)");
  expect(cellRows.some(row => row[3] === null && row[4] === null) && cellRows.some(row => row.slice(5).some((v, k) => v === null && !missing.includes(MEASURES[k]))), "a cell without a map position (both coordinates empty) and an empty measure");
  expect(missing.length === 2 && cellRows.every(row => missing.every(m => row[5 + MEASURES.indexOf(m)] === null)), "two missing measures, empty in every Cells row");
  expect(P.background_status === "ok" && bg.length === 2000, "a background of 2,000 cells, background_status ok");
  const outside = admin.visits.filter(v => !included.includes(v));
  expect(["other_study", "none", "archived_order"].every(rel => outside.some(v => v.relation === rel)) && outside.some(v => v.state === "withdrawn") && outside.some(v => v.excluded), "Atlas rows of another study's visit, an unsplit tube, a visit reached only through an archived order, a withdrawn and an excluded visit, all left out");
  expect(T.behaviour_token.some(t => !admin.visits.some(v => v.tube_token === t.token)) && T.behaviour_token.some(t => admin.visits.some(v => v.tube_token === t.token && low(v.tube_issue) !== low(t.issue))), "a token unknown to the Admin and an older issuance, both left out");
  expect(bytes.byteLength < 1.5 * 1000 * 1000, "the workbook is under 1.5 MB");
}
finish();
