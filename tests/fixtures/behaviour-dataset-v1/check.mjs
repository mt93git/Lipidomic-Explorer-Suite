// Checks a behaviour workbook v1 against docs/integration/behaviour-dataset.md, independently of generate.mjs (it re-reads
// the bytes and, for the fixture, re-derives the rows from bridge-input.json with its own code):
//   - the reader checks of section 5, in the precedence of section 7 (format first);
//   - the package and document metadata of section 6;
//   - the build rules of section 8 (row order, ids, draw_order, zip entry dates);
//   - for the committed fixture only: the joins and orderings P3 relies on (study inclusion, token and issue, pseudonym,
//     draw_order, condition order, cell and background selection), a leak test against every identifier of the input,
//     and the cases the fixture must cover.
// It never prints a cell value: each failure is a check code with a sheet, a row and a contract column name.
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
const SHEETS = ["Provenance", "Samples", "Behaviours", "Transitions", "Cells", "Background"];
const B = ["B1", "B2", "B3", "B4", "B5"];
const MEASURES = [
  "TraveledDistance", "MeanVelocity", "StdVelocity", "MaxVelocity", "MinVelocity", "CVvelocity", "LinearDistance",
  "Tortuosity", "MeanVolume", "MeanSurfaceArea", "MeanSphericity", "MeanProlateEllipt", "MeanOblateEllipt",
  "MeanMajorAxis", "MeanMidAxis", "MeanMinAxis", "MeanAR1", "MeanAR2", "MeanAR3", "AngleOfDirection_Sum",
  "StdVolume", "StdSurfaceArea", "StdSphericity", "StdMajorAxis", "StdMidAxis", "StdMinAxis", "AngleOfDirection_Std",
];
const HEADERS = {
  Provenance: ["Key", "Value"],
  Samples: ["sample_id", "draw_id", "draw_order", "patient", "group", "group_status", "day", "condition", "conditions_filmed",
    "positions", "movies", "cells", "minutes_since_first_recording", "transitions_status"],
  Behaviours: ["sample_id", ...B],
  Transitions: ["sample_id", "from", "to", "count"],
  Cells: ["sample_id", "cell_seq", "behaviour", "umap_x", "umap_y", ...MEASURES],
  Background: ["seq", "behaviour", "umap_x", "umap_y"],
};
const PROVENANCE_KEYS = ["dataset_kind", "dataset_format", "study_code", "study_version", "atlas_version", "bridge_publication_id",
  "bridge_written_at", "cells_per_sample_cap", "background_cap", "min_cells_default", "transition_window_frames",
  "transition_smoothing", "measure_units", "missing_measures", "draws_withheld"];
const GROUPS = ["Healthy donor", "Hospitalized control", "Infection without sepsis", "Severe sepsis", "Septic shock", "Flu A", "Diagnosis pending"];
const PSEUDONYM = /^PX-(0[1-9]|[1-9][0-9]+)$/;
const SAMPLE_ID = /^S[0-9]{3,}$/;
const DRAW_ID = /^DR[0-9]{3,}$/;
const CONDITION = /^[A-Za-z0-9+]{1,30}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const INSTANT_MS = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$/;
const MAX_BYTES = 80 * 1024 * 1024; // section 9: under 80 MiB (Nexo's API caps a download at 90 MiB)
const MAX_SAMPLES = 1000;
const MAX_ROWS = 1048575;
const DOC_AUTHOR = "behaviour-dataset-v1";
const FIXED_INSTANT = "1980-01-01T00:00:00Z";
// Package parts a v1 workbook may hold (section 6): anything else (comments, drawings, custom properties, macros,
// external links, printer settings, worksheet relationships) is refused.
const PARTS = new Set(["[Content_Types].xml", "_rels/.rels", "docProps/app.xml", "docProps/core.xml", "xl/workbook.xml",
  "xl/_rels/workbook.xml.rels", "xl/styles.xml", "xl/theme/theme1.xml", "xl/sharedStrings.xml",
  ...SHEETS.map((_, i) => `xl/worksheets/sheet${i + 1}.xml`)]);
// The privacy shape of a condition (section 6, the part a reader can check): the closed alphabet, at least one letter,
// never seven digits with only separators between them (admin.looks_like_mrn / looksLikeRecordNumber,
// frontends/admin/src/lib/atlas-file-name.ts:20-22), never a month-name date.
const looksLikeRecordNumber = text => /\p{Nd}{7}/u.test(text.normalize("NFKC").replace(/[^\p{L}\p{Nd}]+/gu, ""));
const MONTH_DATE = /(^|[^a-z])[0-9]{1,2}(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[0-9]{2,4}|(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[0-9]{1,2}[0-9]{4}/i;
const conditionIsSafe = c => /[A-Za-z]/.test(c) && !looksLikeRecordNumber(c) && !MONTH_DATE.test(c);

const failures = [];
const passed = [];
const fail = (check, where) => { if (failures.length < 200) failures.push(`${check}: ${where}`); };
const at = (sheet, r, column) => `${sheet} row ${r}${column ? ` column ${column}` : ""}`;
const isInt = (v, min = 0) => typeof v === "number" && Number.isInteger(v) && v >= min;
const finite = v => typeof v === "number" && Number.isFinite(v);
const codePoint = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const evenSubsample = (xs, max) => (xs.length <= max ? xs.slice() : Array.from({ length: max }, (_, i) => xs[Math.floor((i * xs.length) / max)]));

const bytes = readFileSync(path);
const sha = createHash("sha256").update(bytes).digest("hex");
const finish = () => {
  if (failures.length) { console.error(failures.join("\n")); console.error(`FAILED (${failures.length}${failures.length === 200 ? "+" : ""}) ${sha}  ${shown}`); process.exit(1); }
  for (const line of passed) console.log(line);
  console.log(`ok ${sha}  ${shown}`);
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

// ================================================================== 6. package parts and document metadata
const entries = Object.values(zip.files);
for (const e of entries) if (!e.dir && !PARTS.has(e.name)) fail("package_part", "a package part outside the v1 list");
const text = async name => (zip.file(name) ? await zip.file(name).async("string") : "");
const workbookXml = await text("xl/workbook.xml");
if (/<definedNames?\b/.test(workbookXml)) fail("package_part", "xl/workbook.xml has defined names");
if (/state="(hidden|veryHidden)"/.test(workbookXml)) fail("sheets", "a hidden sheet");
for (let i = 1; i <= SHEETS.length; i++) {
  const xml = await text(`xl/worksheets/sheet${i}.xml`);
  if (/<(mergeCells?|dataValidations?|hyperlinks?|conditionalFormatting|legacyDrawing|drawing)\b/.test(xml)) fail("package_part", `sheet ${i} has merged cells, validation, links or drawings`);
  if (/<f[ >]/.test(xml)) fail("cell_type", `sheet ${i} has a formula`);
}
if (/<r>/.test(await text("xl/sharedStrings.xml"))) fail("cell_type", "a rich text string");
const core = await text("docProps/core.xml");
const element = (xml, tag) => { const m = new RegExp(`<${tag}(?: [^>]*)?>([^<]*)</${tag}>`).exec(xml); return m ? m[1] : null; };
const allowedCore = { "dc:creator": DOC_AUTHOR, "cp:lastModifiedBy": DOC_AUTHOR, "dcterms:created": FIXED_INSTANT, "dcterms:modified": FIXED_INSTANT };
for (const m of core.matchAll(/<([a-zA-Z]+:[a-zA-Z]+)(?: [^>]*)?>([^<]*)<\/\1>/g)) {
  const [, tag, value] = m;
  if (tag in allowedCore ? value !== allowedCore[tag] : value !== "") fail("metadata", `docProps/core.xml ${tag}`);
}
for (const tag of Object.keys(allowedCore)) if (element(core, tag) === null) fail("metadata", `docProps/core.xml ${tag} is missing`);
const app = await text("docProps/app.xml");
for (const tag of ["Company", "Manager", "HyperlinkBase"]) if ((element(app, tag) ?? "") !== "") fail("metadata", `docProps/app.xml ${tag}`);
for (const m of app.matchAll(/<vt:lpstr>([^<]*)<\/vt:lpstr>/g)) if (m[1] !== "Worksheets" && !SHEETS.includes(m[1])) fail("metadata", "docProps/app.xml names a part outside the v1 list");

// ================================================================== 2-3. sheets, headers and cell types
const names = book.worksheets.map(ws => ws.name);
if (names.length !== SHEETS.length || names.some((n, i) => n !== SHEETS[i])) { fail("sheets", "not exactly the six sheets in order"); finish(); }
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
pv(typeof P.bridge_publication_id === "string" && UUID.test(P.bridge_publication_id), "bridge_publication_id");
pv(typeof P.bridge_written_at === "string" && INSTANT_MS.test(P.bridge_written_at) && new Date(P.bridge_written_at).toISOString() === P.bridge_written_at, "bridge_written_at");
pv(P.cells_per_sample_cap === 400, "cells_per_sample_cap");
pv(P.background_cap === 2000, "background_cap");
pv(isInt(P.min_cells_default, 1) && P.min_cells_default <= 400, "min_cells_default");
pv(isInt(P.transition_window_frames, 1), "transition_window_frames");
pv(P.transition_smoothing === "on" || P.transition_smoothing === "off", "transition_smoothing");
pv(P.measure_units === "voxel_frame" || P.measure_units === "um_min", "measure_units");
const missing = P.missing_measures === null || P.missing_measures === undefined ? [] : String(P.missing_measures).split(",");
pv(missing.every(m => MEASURES.includes(m)) && new Set(missing).size === missing.length &&
  missing.every((m, i) => i === 0 || MEASURES.indexOf(missing[i - 1]) < MEASURES.indexOf(m)), "missing_measures");
pv(isInt(P.draws_withheld, 0), "draws_withheld");
const cap = 400;

// ================================================================== 3.2 Samples
const samples = data.Samples.slice(1).map((row, i) => ({ r: i + 2, ...Object.fromEntries(HEADERS.Samples.map((h, c) => [h, row[c]])) }));
if (!samples.length) fail("empty", "Samples has no row");
if (samples.length > MAX_SAMPLES) fail("size", `more than ${MAX_SAMPLES} samples`);
const byId = new Map(), byDraw = new Map(), byPatient = new Map();
const S = (check, s, column) => fail(check, at("Samples", s.r, column));
for (const s of samples) {
  if (typeof s.sample_id !== "string" || !SAMPLE_ID.test(s.sample_id)) S("sample_id", s, "sample_id");
  else if (byId.has(s.sample_id)) S("sample_id_duplicate", s, "sample_id");
  else byId.set(s.sample_id, s);
  if (typeof s.draw_id !== "string" || !DRAW_ID.test(s.draw_id)) S("draw_id", s, "draw_id");
  if (!isInt(s.draw_order, 1)) S("draw_order", s, "draw_order");
  if (typeof s.patient !== "string" || !PSEUDONYM.test(s.patient)) S("patient", s, "patient");
  if (!GROUPS.includes(s.group)) S("group", s, "group");
  if (s.group_status !== "single" && s.group_status !== "mixed") S("group_status", s, "group_status");
  else if (s.group_status === "mixed" && s.group !== "Diagnosis pending") S("group_status", s, "group_status");
  if (!(s.day === null || (isInt(s.day, 0) && s.day <= 999))) S("day", s, "day");
  if (typeof s.condition !== "string" || !CONDITION.test(s.condition)) S("condition", s, "condition");
  else if (!conditionIsSafe(s.condition)) S("condition_text", s, "condition");
  if (!isInt(s.conditions_filmed, 1) || s.conditions_filmed > 99) S("conditions_filmed", s, "conditions_filmed");
  if (!isInt(s.positions, 1)) S("positions", s, "positions");
  if (!isInt(s.movies, 1) || (isInt(s.positions, 1) && s.movies > s.positions)) S("movies", s, "movies");
  if (!isInt(s.cells, 1)) S("cells", s, "cells");
  if (!(s.minutes_since_first_recording === null || isInt(s.minutes_since_first_recording, 0))) S("minutes", s, "minutes_since_first_recording");
  if (s.transitions_status !== "ok" && s.transitions_status !== "missing") S("transitions_status", s, "transitions_status");
  const draw = byDraw.get(s.draw_id) ?? [];
  if (draw.some(o => o.condition === s.condition)) S("draw_condition_duplicate", s, "condition");
  if (draw.some(o => ["patient", "draw_order", "group", "group_status", "day", "conditions_filmed"].some(k => o[k] !== s[k]))) S("draw_inconsistent", s, "draw_id");
  byDraw.set(s.draw_id, [...draw, s]);
}
for (const [, rows] of byDraw) {
  if (rows[0].conditions_filmed < rows.length) S("conditions_filmed", rows[0], "conditions_filmed");
  const list = byPatient.get(rows[0].patient) ?? [];
  list.push(rows[0]);
  byPatient.set(rows[0].patient, list);
}
for (const [, draws] of byPatient) {
  // draw_order is 1..k per patient, one draw each; numbered days rise with it and undated draws come after them; one
  // draw per patient and numbered day.
  const sorted = [...draws].sort((a, b) => a.draw_order - b.draw_order);
  if (sorted.some((d, i) => d.draw_order !== i + 1)) S("draw_order", sorted[0], "draw_order");
  for (let i = 1; i < sorted.length; i++) {
    const a = sorted[i - 1].day, b = sorted[i].day;
    if ((a === null && b !== null) || (a !== null && b !== null && a >= b)) S(a === b ? "day_duplicate" : "draw_order", sorted[i], a === b ? "day" : "draw_order");
  }
}

// ================================================================== 3.3 Behaviours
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

// ================================================================== 3.4 Transitions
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

// ================================================================== 3.5 Cells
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
  list.push({ behaviour, r, x, y, m });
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

// ================================================================== 3.6 Background
const bg = data.Background.slice(1);
if (bg.length > P.background_cap) fail("background_rows", "more Background rows than background_cap");
bg.forEach((row, i) => {
  const [seq, behaviour, x, y] = row;
  if (seq !== i + 1) fail("seq", at("Background", i + 2, "seq"));
  if (!B.includes(behaviour)) fail("behaviour", at("Background", i + 2, "behaviour"));
  if (!finite(x) || !finite(y)) fail("umap", at("Background", i + 2, "umap_x"));
});

// ================================================================== 8. build rules (a reader need not check them)
const num = p => Number(p.slice(3));
const conditionOrder = (a, b) => (a === "Control" ? -1 : b === "Control" ? 1 : codePoint(a, b));
const sorted = [...samples].sort((a, b) => num(a.patient) - num(b.patient) || a.draw_order - b.draw_order || conditionOrder(a.condition, b.condition));
if (sorted.some((s, i) => s !== samples[i])) fail("order", "Samples rows are not in patient number, draw_order, condition order");
if (samples.some((s, i) => s.sample_id !== `S${String(i + 1).padStart(3, "0")}`)) fail("order", "sample_id is not S001, S002 ... in row order");
const drawIds = [...new Set(samples.map(s => s.draw_id))];
if (drawIds.some((d, i) => d !== `DR${String(i + 1).padStart(3, "0")}`)) fail("order", "draw_id is not DR001, DR002 ... in row order");
if (beh.some((row, i) => row[0] !== samples[i]?.sample_id)) fail("order", "Behaviours rows are not in Samples order");
const trOrder = samples.filter(s => s.transitions_status === "ok").flatMap(s => Array(25).fill(s.sample_id));
if (tr.some((row, i) => row[0] !== trOrder[i])) fail("order", "Transitions rows are not in Samples order");
const cellOrder = samples.flatMap(s => Array(Math.min(s.cells, cap)).fill(s.sample_id));
if (cellRows.some((row, i) => row[0] !== cellOrder[i])) fail("order", "Cells rows are not contiguous in Samples order");
const roundedTo = (v, f) => v === null || Number(f(v)) === v;
cellRows.forEach((row, i) => {
  if (!roundedTo(row[3], v => v.toFixed(3)) || !roundedTo(row[4], v => v.toFixed(3))) fail("rounding", at("Cells", i + 2, "umap_x"));
  row.slice(5).forEach((v, k) => { if (!roundedTo(v, x => x.toPrecision(4))) fail("rounding", at("Cells", i + 2, MEASURES[k])); });
});
bg.forEach((row, i) => { if (!roundedTo(row[2], v => v.toFixed(3)) || !roundedTo(row[3], v => v.toFixed(3))) fail("rounding", at("Background", i + 2, "umap_x")); });
if (entries.some(e => !e.dir && e.date.getTime() !== Date.parse(FIXED_INSTANT))) fail("zip_date", "a zip entry is not dated 1980-01-01T00:00:00Z");
passed.push(`checked: ${samples.length} samples of ${byDraw.size} draws of ${byPatient.size} patients, ${tr.length} transition rows, ${cellRows.length} cells, ${bg.length} background cells, ${entries.length} zip entries`);

// ================================================================== the fixture: joins, leaks and coverage
if (isFixture) {
  const input = JSON.parse(readFileSync(join(here, "bridge-input.json"), "utf8"));
  const { admin, bridge } = input;
  const J = (what, where) => fail("join", `${what}${where ? ` (${where})` : ""}`);
  // The pair and the registry (decisions 6 and 8).
  const sm = bridge.status_meta, xm = bridge.export_meta;
  if (sm.publication_id !== xm.publication_id || sm.written_at !== xm.written_at || sm.atlas_version !== xm.atlas_version) J("the bridge pair does not match");
  if (!(sm.registry_revision >= admin.registry_revision)) J("the bridge read an older registry than the build's");
  if (P.bridge_publication_id !== xm.publication_id || P.bridge_written_at !== xm.written_at || P.atlas_version !== xm.atlas_version) J("Provenance does not carry the pair's id, time and atlas version");
  if (P.min_cells_default !== sm.min_cells || P.transition_window_frames !== xm.transition_window_frames || P.transition_smoothing !== xm.transition_smoothing || P.measure_units !== xm.measure_units) J("Provenance settings differ from the bridge");
  if (P.study_code !== admin.study_code || P.study_version !== admin.behaviour_version) J("Provenance study code or version");
  // Study inclusion (decision 5), token and issue (R2), then one expected draw per included visit that has rows.
  const lower = s => s.toLowerCase();
  const included = admin.visits.filter(v => ["order", "sample"].includes(v.relation) && v.state === "expected" && !v.excluded);
  const pseudonymOf = new Map(admin.patients.map(p => [p.patient_id, p.pseudonym]));
  const expectedDraws = [];
  let withheld = 0;
  for (const v of included) {
    const rows = bridge.rows.filter(r => r.token === v.token && lower(r.issue) === lower(v.issue));
    const tok = bridge.tokens.find(t => t.token === v.token && lower(t.issue) === lower(v.issue));
    if (tok?.withheld) withheld += 1;
    else if (rows.length && tok) expectedDraws.push({ v, rows, tok, patient: pseudonymOf.get(v.patient_id) });
  }
  if (P.draws_withheld !== withheld) J("draws_withheld is not the number of included visits the bridge withheld");
  // draw_order (decision 21): by day (numbered, then undated), reception date, token; written apart from generate.mjs.
  const perPatient = new Map();
  for (const d of expectedDraws) perPatient.set(d.patient, [...(perPatient.get(d.patient) ?? []), d]);
  for (const list of perPatient.values()) {
    const dayKey = d => (d.v.day === null ? 1e9 : d.v.day);
    list.sort((a, b) => dayKey(a) - dayKey(b) || codePoint(a.v.received_on, b.v.received_on) || codePoint(a.v.token, b.v.token));
    list.forEach((d, i) => { d.order = i + 1; });
  }
  const expected = new Map();
  for (const d of expectedDraws) for (const r of d.rows) {
    expected.set(`${d.patient}|${d.order}|${r.condition}`, { d, r });
  }
  if (expected.size !== samples.length) J("the number of samples differs from the included visits' rows");
  const tracksByIdOf = r => r.tracks.flatMap((t, p) => [...t].map((b, k) => ({ id: r.first_track_id + k * r.positions + p, b: `B${b}` }))).sort((a, b) => a.id - b.id);
  for (const s of samples) {
    const e = expected.get(`${s.patient}|${s.draw_order}|${s.condition}`);
    if (!e) { J("a sample that no included visit explains", at("Samples", s.r)); continue; }
    const { d, r } = e;
    const want = { group: d.tok.group, group_status: d.tok.group_status, day: d.v.day, conditions_filmed: d.tok.conditions_filmed,
      positions: r.positions, movies: r.movies, cells: r.counts.reduce((x, y) => x + y, 0), minutes_since_first_recording: r.minutes_since_first,
      transitions_status: r.transitions_status };
    for (const [k, v] of Object.entries(want)) if (s[k] !== v) J("a Samples value differs from the input", at("Samples", s.r, k));
    const tally = B.map((_, k) => r.tracks.join("").split("").filter(b => b === String(k + 1)).length);
    if (tally.some((n, k) => n !== r.counts[k])) J("the input's counts are not its tracks", at("Samples", s.r));
    const c = counts.get(s.sample_id) ?? [];
    if (c.some((n, k) => n !== r.counts[k])) J("Behaviours differ from the bridge counts", at("Samples", s.r));
    const t = (transitionsOf.get(s.sample_id) ?? []).map(x => x.count);
    if ((r.transitions ?? []).length !== t.length || t.some((n, k) => n !== r.transitions[k])) J("Transitions differ from the bridge", at("Samples", s.r));
    // The cell rule (decision 25): tracks by Atlas id, evenSubsample to the cap, seq 1-based; never "position, then cell".
    const picked = evenSubsample(tracksByIdOf(r), cap).map(x => x.b);
    const got = (cellsOf.get(s.sample_id) ?? []).map(x => x.behaviour);
    if (picked.length !== got.length || picked.some((b, k) => b !== got[k])) J("Cells are not evenSubsample of the tracks by id", at("Samples", s.r));
  }
  // Background (decision 25): non-finite dropped first, by atlas id, evenSubsample to 2,000, seq 1-based.
  const pool = bridge.background.cells.filter(c => Number.isFinite(c[1]) && Number.isFinite(c[2]));
  const wantBg = evenSubsample(pool, P.background_cap);
  if (wantBg.length !== bg.length || wantBg.some((c, k) => `B${c[0]}` !== bg[k][1] || c[1] !== bg[k][2] || c[2] !== bg[k][3])) J("Background is not evenSubsample of the finite atlas cells");
  // The same draws reached by a different condition order would show here: Control first, then code point.
  const byDrawRows = [...byDraw.values()];
  if (byDrawRows.some(rows => rows.some((s, i) => i > 0 && conditionOrder(rows[i - 1].condition, s.condition) >= 0))) J("conditions of a draw are not Control first, then by code point");
  passed.push(`joins: ${included.length} of ${admin.visits.length} visits included, ${expectedDraws.length} with behaviour; ${bridge.rows.length - expected.size} bridge rows left out; every Samples, Behaviours, Transitions, Cells and Background value re-derived`);

  // Leaks: no identifier of the input appears anywhere in the package (every part, decompressed).
  const all = (await Promise.all(entries.filter(e => !e.dir).map(e => e.async("string")))).join("\n");
  const secrets = [
    ...admin.visits.flatMap(v => [["token", v.token], ["issue", v.issue], ["visit id", v.visit_id], ["reception date", v.received_on]]),
    ...admin.patients.map(p => ["patient id", p.patient_id]),
    ...bridge.rows.map(r => ["token", r.token]),
    ["registry revision", String(admin.registry_revision)], ["registry revision", String(sm.registry_revision)],
  ];
  const leaked = new Set(secrets.filter(([, v]) => all.includes(v)).map(([k]) => k));
  for (const k of leaked) fail("leak", `a ${k} of the input is in the workbook`);
  if (/T-[BCDFGHJKLMNPQRSTVWXZ23456789]{5}/.test(all)) fail("leak", "a tube token shape is in the workbook");
  if ((all.match(/[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+Z/g) ?? []).some(t => t !== P.bridge_written_at && t !== FIXED_INSTANT)) fail("leak", "an instant other than bridge_written_at and the fixed document date");
  if (!leaked.size) passed.push(`leaks: none of ${secrets.length} input identifiers (tokens, issues, visit and patient ids, reception dates, registry revisions) is in any part`);

  // Coverage: the cases P3, P4 and P5 test.
  const expect = (ok, what) => { if (!ok) fail("fixture_coverage", what); else passed.push(`covered: ${what}`); };
  const pts = [...byPatient.keys()].sort((a, b) => num(a) - num(b));
  const groupOfFirst = p => byPatient.get(p).find(d => d.draw_order === 1).group;
  expect(pts.length === 20 && pts[0] === "PX-01" && pts.at(-1) === "PX-100" && samples.findIndex(s => s.patient === "PX-100") > samples.findIndex(s => s.patient === "PX-19"), "20 subjects PX-01..PX-19 and PX-100, in number order (PX-100 after PX-19)");
  const donors = pts.filter(p => groupOfFirst(p) === "Healthy donor");
  expect(donors.length === 5 && samples.filter(s => donors.includes(s.patient)).every(s => s.day === null), "5 healthy donors, every donor draw undated");
  expect(donors.some(p => byPatient.get(p).length === 2), "a donor with two undated draws (draw_order 1 and 2 by reception date)");
  expect(pts.some(p => byPatient.get(p).some(d => d.day === null) && byPatient.get(p).some(d => d.day !== null)), "a patient with numbered days and an undated draw after them");
  expect(pts.some(p => groupOfFirst(p) === "Diagnosis pending"), "a Diagnosis pending patient");
  for (const g of ["Hospitalized control", "Severe sepsis", "Septic shock"]) expect(pts.filter(p => groupOfFirst(p) === g).length >= 3, `at least 3 patients in ${g}`);
  const days = p => new Set(byPatient.get(p).map(d => d.day));
  expect(pts.some(p => [0, 2, 5].every(d => days(p).has(d))) && pts.some(p => days(p).has(0) && !days(p).has(2)) && pts.some(p => days(p).has(0) && !days(p).has(5)), "patients with D0, D2, D5 and some visits missing");
  expect(samples.some(s => s.group_status === "mixed") && pts.some(p => new Set(byPatient.get(p).map(d => d.group)).size > 1), "a mixed-group draw (Diagnosis pending) in a patient whose other draws have a group");
  expect([...byDraw.values()].some(rows => rows.length === 1 && rows[0].conditions_filmed === 1), "a draw filmed in one condition only");
  expect([...byDraw.values()].some(rows => rows.length < rows[0].conditions_filmed), "a draw with a withheld condition (conditions_filmed above its rows)");
  expect(samples.some(s => s.transitions_status === "missing"), "transitions_status missing (no Transitions rows)");
  expect([...transitionsOf.values()].some(list => B.some((_, i) => list.slice(i * 5, i * 5 + 5).every(t => t.count === 0))), "a transition row with no windows (row sum 0)");
  expect(samples.filter(s => s.cells < P.min_cells_default).length >= 3 && samples.some(s => s.cells === 1), "samples under min_cells_default, one with a single cell");
  expect(samples.filter(s => s.cells > cap).length >= 3, "samples above the cap of 400");
  expect(samples.some(s => s.minutes_since_first_recording === null) && samples.some(s => s.minutes_since_first_recording === 0) && samples.some(s => s.minutes_since_first_recording > 0), "minutes empty, zero and positive");
  expect(samples.some(s => s.positions > s.movies), "a movie with several positions");
  expect(cellRows.some(row => row[3] === null) && cellRows.some(row => row.slice(5).includes(null)), "a cell without a map position and an empty measure");
  expect(bg.length === 2000 && pool.length < bridge.background.cells.length, "a background of 2,000 cells after dropping non-finite positions");
  const outside = admin.visits.filter(v => !included.includes(v));
  expect(["other_study", "none"].every(rel => outside.some(v => v.relation === rel)) && outside.some(v => v.state === "withdrawn") && outside.some(v => v.excluded), "bridge rows of another study's visit, an unsplit tube, a withdrawn and an excluded visit, all left out");
  expect(bridge.rows.some(r => !admin.visits.some(v => v.token === r.token)) && bridge.rows.some(r => admin.visits.some(v => v.token === r.token && lower(v.issue) !== lower(r.issue))), "a token unknown to the Admin and an older issuance, both left out");
  expect(withheld >= 1 && P.draws_withheld === withheld, "a draw the bridge withheld as a whole, counted in draws_withheld");
  expect(bytes.byteLength < 1.5 * 1000 * 1000, "the fixture is under 1.5 MB");
}
finish();
