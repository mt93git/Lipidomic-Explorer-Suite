// Checks a behaviour workbook v1 against docs/integration/behaviour-dataset.md: layout, types, joins, invariants and the
// privacy scan, then (for the fixture only) that the fixture covers the cases P3, P4 and P5 test. Independent of
// generate.mjs on purpose (it re-reads the bytes). Run from the repository root, after `npm ci` in packages/admin-ingest:
//   node tests/fixtures/behaviour-dataset-v1/check.mjs [path.xlsx]
// Exit 0 and "ok" when every check passes; exit 1 with every failure, each with its check code, otherwise.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(join(here, "../../../packages/admin-ingest/package.json"));
const ExcelJS = require("exceljs");
const path = process.argv[2] ?? join(here, "behaviour-dataset-v1.xlsx");
const isFixture = process.argv[2] === undefined;

// ------------------------------------------------------------------ the contract (section numbers of the doc)
const SHEETS = ["Provenance", "Samples", "Behaviours", "Transitions", "Cells"];
const B = ["B1", "B2", "B3", "B4", "B5"];
const MEASURES = [
  "TraveledDistance", "MeanVelocity", "StdVelocity", "MaxVelocity", "MinVelocity", "CVvelocity", "LinearDistance",
  "Tortuosity", "MeanVolume", "MeanSurfaceArea", "MeanSphericity", "MeanProlateEllipt", "MeanOblateEllipt",
  "MeanMajorAxis", "MeanMidAxis", "MeanMinAxis", "MeanAR1", "MeanAR2", "MeanAR3", "AngleOfDirection_Sum",
  "StdVolume", "StdSurfaceArea", "StdSphericity", "StdMajorAxis", "StdMidAxis", "StdMinAxis", "AngleOfDirection_Std",
];
const HEADERS = {
  Provenance: ["Key", "Value"],
  Samples: ["sample_id", "draw_id", "patient", "group", "day", "condition", "wells", "cells", "minutes_since_first_recording"],
  Behaviours: ["sample_id", ...B],
  Transitions: ["sample_id", "from", "to", "count"],
  Cells: ["sample_id", "cell_seq", "behaviour", "umap_x", "umap_y", ...MEASURES],
};
const PROVENANCE_KEYS = ["dataset_kind", "dataset_format", "study_code", "study_version", "atlas_version", "bridge_revision",
  "cells_per_sample_cap", "min_cells_default", "built_at"];
const GROUPS = ["Healthy donor", "Hospitalized control", "Severe sepsis", "Septic shock", "Diagnosis pending"];
const PSEUDONYM = /^PX-(0[1-9]|[1-9][0-9]{1,})$/;
const SAMPLE_ID = /^S[0-9]{3,}$/;
const DRAW_ID = /^DR[0-9]{3,}$/;
const CONDITION = /^[A-Za-z0-9+]{1,30}$/;
const MAX_ROWS = 1048575; // data rows of one xlsx sheet
// Section 9 bounds (default, pending coordinator).
const MAX_SAMPLES = 1000;
const MAX_BYTES = 200 * 1000 * 1000;
// Privacy scan (section 6): texts that must never be in any cell of the file.
const LEAKS = [
  ["tube_token", /T-[BCDFGHJKLMNPQRSTVWXZ23456789]{5}/i],
  ["date", /\b(19|20)[0-9]{2}-?(0[1-9]|1[0-2])-?(0[1-9]|[12][0-9]|3[01])\b/],
  ["file_name", /\.(nd2|tif{1,2}|czi|lif|csv|xlsx?|txt|zip)\b/i],
  ["sample_code", /\b[A-Z]{2,5}[0-9]{2,4}-S[0-9]{3}\b/],
  ["email", /[^\s@]+@[^\s@]+\.[a-z]{2,}/i],
  ["path", /(^|[\s"'])(\/|[A-Za-z]:\\|\\\\)[^\s]+/],
];

const failures = [];
const fail = (check, message) => { if (failures.length < 200) failures.push(`${check}: ${message}`); };

const bytes = readFileSync(path);
if (bytes.byteLength > MAX_BYTES) fail("size", `the file has ${bytes.byteLength} bytes (at most ${MAX_BYTES})`);
const book = new ExcelJS.Workbook();
await book.xlsx.load(bytes);

// A cell as the reader sees it: null when empty; numbers and texts as stored; anything else (dates, formulas, rich text,
// errors) is refused.
function valueOf(sheet, r, c, cell) {
  const v = cell.value;
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number" || typeof v === "string") return v;
  fail("cell_type", `${sheet} row ${r} column ${c} holds a ${v instanceof Date ? "date" : typeof v} (only numbers and texts)`);
  return null;
}
function rowsOf(name) {
  const sheet = book.getWorksheet(name);
  const width = HEADERS[name].length;
  const rows = [];
  sheet.eachRow({ includeEmpty: true }, (row, r) => {
    if (row.cellCount > width) for (let c = width + 1; c <= row.cellCount; c++) if (row.getCell(c).value !== null) fail("extra_column", `${name} row ${r} has a value in column ${c}`);
    rows.push(Array.from({ length: width }, (_, i) => valueOf(name, r, i + 1, row.getCell(i + 1))));
  });
  return rows;
}
const isInt = (v, min = 0) => typeof v === "number" && Number.isInteger(v) && v >= min;
const finite = v => typeof v === "number" && Number.isFinite(v);

// 1. Sheets, in order, nothing else.
const names = book.worksheets.map(ws => ws.name);
if (names.join("|") !== SHEETS.join("|")) { fail("sheets", `sheets are ${names.join(", ")}; expected ${SHEETS.join(", ")}`); }
else {
  const data = Object.fromEntries(SHEETS.map(name => [name, rowsOf(name)]));
  for (const name of SHEETS) {
    const header = data[name][0] ?? [];
    if (header.join("|") !== HEADERS[name].join("|")) fail("header", `${name} header is ${header.join(", ")}`);
    if (data[name].length - 1 > MAX_ROWS) fail("size", `${name} has more than ${MAX_ROWS} rows`);
  }

  // 2. Provenance.
  const prov = data.Provenance.slice(1);
  const keys = prov.map(row => row[0]);
  if (keys.join("|") !== PROVENANCE_KEYS.join("|")) fail("provenance_keys", `keys are ${keys.join(", ")}`);
  const P = Object.fromEntries(prov.map(row => [row[0], row[1]]));
  if (P.dataset_kind !== "behaviour") fail("dataset_kind", `dataset_kind is ${P.dataset_kind}`);
  if (P.dataset_format !== 1) fail("dataset_format", `dataset_format is ${P.dataset_format}`);
  if (typeof P.study_code !== "string" || !/^STD[0-9]{3,}$/.test(P.study_code)) fail("provenance_value", `study_code ${P.study_code}`);
  if (!isInt(P.study_version, 1)) fail("provenance_value", `study_version ${P.study_version}`);
  if (typeof P.atlas_version !== "string" || !/^[A-Za-z0-9._+-]{1,64}$/.test(P.atlas_version)) fail("provenance_value", `atlas_version ${P.atlas_version}`);
  if (!isInt(P.bridge_revision, 1)) fail("provenance_value", `bridge_revision ${P.bridge_revision}`);
  if (!isInt(P.cells_per_sample_cap, 1)) fail("provenance_value", `cells_per_sample_cap ${P.cells_per_sample_cap}`);
  if (!isInt(P.min_cells_default, 1)) fail("provenance_value", `min_cells_default ${P.min_cells_default}`);
  if (typeof P.built_at !== "string" || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$/.test(P.built_at) || Number.isNaN(Date.parse(P.built_at))) fail("provenance_value", `built_at ${P.built_at}`);
  const cap = P.cells_per_sample_cap;

  // 3. Samples.
  const samples = data.Samples.slice(1).map(([sample_id, draw_id, patient, group, day, condition, wells, cells, minutes]) => ({ sample_id, draw_id, patient, group, day, condition, wells, cells, minutes }));
  if (!samples.length) fail("empty", "Samples has no row");
  if (samples.length > MAX_SAMPLES) fail("size", `${samples.length} samples (at most ${MAX_SAMPLES})`);
  const byId = new Map();
  const byDraw = new Map();
  const groupOfPatient = new Map();
  samples.forEach((s, i) => {
    const at = `Samples row ${i + 2}`;
    if (typeof s.sample_id !== "string" || !SAMPLE_ID.test(s.sample_id)) fail("sample_id", `${at}: ${s.sample_id}`);
    else if (byId.has(s.sample_id)) fail("sample_id_duplicate", `${at}: ${s.sample_id}`);
    else byId.set(s.sample_id, s);
    if (typeof s.draw_id !== "string" || !DRAW_ID.test(s.draw_id)) fail("draw_id", `${at}: ${s.draw_id}`);
    if (typeof s.patient !== "string" || !PSEUDONYM.test(s.patient)) fail("patient", `${at}: ${s.patient}`);
    if (!GROUPS.includes(s.group)) fail("group", `${at}: ${s.group}`);
    if (!(s.day === null || isInt(s.day, 0) && s.day <= 999)) fail("day", `${at}: ${s.day}`);
    if (typeof s.condition !== "string" || !CONDITION.test(s.condition)) fail("condition", `${at}: ${s.condition}`);
    if (!isInt(s.wells, 1)) fail("wells", `${at}: ${s.wells}`);
    if (!isInt(s.cells, 0)) fail("cells", `${at}: ${s.cells}`);
    if (!isInt(s.minutes, 0)) fail("minutes", `${at}: ${s.minutes}`);
    const draw = byDraw.get(s.draw_id) ?? [];
    if (draw.some(o => o.condition === s.condition)) fail("draw_condition_duplicate", `${at}: ${s.draw_id} ${s.condition}`);
    if (draw.some(o => o.patient !== s.patient || o.group !== s.group || o.day !== s.day)) fail("draw_inconsistent", `${at}: ${s.draw_id}`);
    byDraw.set(s.draw_id, [...draw, s]);
    if (groupOfPatient.has(s.patient) && groupOfPatient.get(s.patient) !== s.group) fail("group_not_constant", `${at}: ${s.patient}`);
    groupOfPatient.set(s.patient, s.group);
  });
  for (const [draw, rows] of byDraw) if (Math.min(...rows.map(r => r.minutes)) !== 0) fail("minutes", `${draw}: no condition at minute 0`);
  // Build rule (section 8): the row order and the ids follow it.
  const num = p => Number(p.slice(3));
  const rank = c => (c === "Vehicle" ? "0" : "1") + c;
  const sorted = [...samples].sort((a, b) => num(a.patient) - num(b.patient) || (a.day ?? 1e9) - (b.day ?? 1e9) || (a.draw_id < b.draw_id ? -1 : a.draw_id > b.draw_id ? 1 : 0) || (rank(a.condition) < rank(b.condition) ? -1 : 1));
  if (sorted.some((s, i) => s !== samples[i])) fail("order", "Samples rows are not in patient, day, draw, condition order");
  if (samples.some((s, i) => s.sample_id !== `S${String(i + 1).padStart(3, "0")}`)) fail("order", "sample_id is not S001, S002 ... in row order");
  const draws = [...new Set(samples.map(s => s.draw_id))];
  if (draws.some((d, i) => d !== `DR${String(i + 1).padStart(3, "0")}`)) fail("order", "draw_id is not DR001, DR002 ... in row order");

  // 4. Behaviours: one row per sample, same order; counts; sum = cells.
  const beh = data.Behaviours.slice(1);
  if (beh.length !== samples.length) fail("behaviours_rows", `${beh.length} rows for ${samples.length} samples`);
  const counts = new Map();
  beh.forEach((row, i) => {
    const [id, ...c] = row;
    if (!byId.has(id)) { fail("unknown_sample", `Behaviours row ${i + 2}: ${id}`); return; }
    if (counts.has(id)) fail("behaviours_rows", `Behaviours row ${i + 2}: ${id} twice`);
    if (id !== samples[i]?.sample_id) fail("order", `Behaviours row ${i + 2} is not the sample of Samples row ${i + 2}`);
    if (!c.every(v => isInt(v, 0))) fail("count", `Behaviours row ${i + 2}: ${c.join(", ")}`);
    else if (c.reduce((x, y) => x + y, 0) !== byId.get(id).cells) fail("behaviour_sum", `Behaviours row ${i + 2}: B1..B5 sum ${c.reduce((x, y) => x + y, 0)} but cells ${byId.get(id).cells}`);
    counts.set(id, c);
  });

  // 5. Transitions: 25 rows per sample, B1..B5 x B1..B5, in order.
  const tr = data.Transitions.slice(1);
  if (tr.length !== 25 * samples.length) fail("transitions_rows", `${tr.length} rows for ${samples.length} samples`);
  tr.forEach((row, i) => {
    const [id, from, to, count] = row;
    const s = samples[Math.floor(i / 25)];
    if (!byId.has(id)) fail("unknown_sample", `Transitions row ${i + 2}: ${id}`);
    if (id !== s?.sample_id || from !== B[Math.floor((i % 25) / 5)] || to !== B[i % 5]) fail("transitions_rows", `Transitions row ${i + 2}: ${id} ${from} ${to}`);
    if (!isInt(count, 0)) fail("count", `Transitions row ${i + 2}: ${count}`);
  });

  // 6. Cells: rows per sample = min(cells, cap), contiguous, cell_seq 1..k, behaviour B1..B5, numbers.
  const cellRows = data.Cells.slice(1);
  if (cellRows.length > MAX_SAMPLES * cap) fail("size", `${cellRows.length} cell rows (at most ${MAX_SAMPLES} x ${cap})`);
  const seen = new Map();
  let previous = null;
  const finished = new Set();
  cellRows.forEach((row, i) => {
    const [id, seq, behaviour, x, y, ...m] = row;
    const at = `Cells row ${i + 2}`;
    if (!byId.has(id)) { fail("unknown_sample", `${at}: ${id}`); return; }
    if (id !== previous) { if (previous !== null) finished.add(previous); if (finished.has(id)) fail("order", `${at}: ${id} is not contiguous`); previous = id; }
    const list = seen.get(id) ?? [];
    if (seq !== list.length + 1) fail("cell_seq", `${at}: ${seq}`);
    if (!B.includes(behaviour)) fail("behaviour", `${at}: ${behaviour}`);
    if (!finite(x) || !finite(y)) fail("umap", `${at}: ${x}, ${y}`);
    m.forEach((v, k) => { if (v !== null && !finite(v)) fail("measure", `${at} ${MEASURES[k]}: ${v}`); });
    list.push(behaviour);
    seen.set(id, list);
  });
  const order = samples.map(s => s.sample_id).filter(id => seen.has(id));
  const inFile = [...seen.keys()];
  if (order.join("|") !== inFile.join("|")) fail("order", "Cells samples are not in Samples order");
  for (const s of samples) {
    const list = seen.get(s.sample_id) ?? [];
    if (list.length !== Math.min(s.cells, cap)) fail("cells_rows", `${s.sample_id}: ${list.length} cell rows, expected min(${s.cells}, ${cap})`);
    const c = counts.get(s.sample_id);
    if (c) B.forEach((b, k) => { const n = list.filter(v => v === b).length; if (n > c[k]) fail("cells_behaviour", `${s.sample_id}: ${n} ${b} cells in Cells, ${c[k]} in Behaviours`); });
  }

  // 7. Privacy scan: every text cell of every sheet (built_at is the one timestamp allowed, in its own field).
  for (const name of SHEETS) data[name].forEach((row, r) => row.forEach((v, c) => {
    if (typeof v !== "string" || (name === "Provenance" && row[0] === "built_at" && c === 1)) return;
    for (const [check, pattern] of LEAKS) if (pattern.test(v)) fail(`leak_${check}`, `${name} row ${r + 1} column ${c + 1}: a text that looks like a ${check.replace("_", " ")}`);
  }));

  // 8. What the fixture must cover (only for the committed fixture).
  if (isFixture) {
    const patients = [...groupOfPatient.keys()];
    const expect = (ok, what) => { if (!ok) fail("fixture_coverage", what); };
    expect(patients.length === 20 && patients[0] === "PX-01" && patients[19] === "PX-20", "20 subjects PX-01..PX-20");
    const hd = patients.filter(p => groupOfPatient.get(p) === "Healthy donor");
    expect(hd.length === 5 && samples.filter(s => hd.includes(s.patient)).every(s => s.day === 0), "5 healthy donors with D0 only");
    for (const g of ["Hospitalized control", "Severe sepsis", "Septic shock"]) expect(patients.filter(p => groupOfPatient.get(p) === g).length >= 3, `at least 3 patients in ${g}`);
    expect(patients.filter(p => groupOfPatient.get(p) === "Diagnosis pending").length === 1, "one Diagnosis pending patient");
    const days = p => new Set(samples.filter(s => s.patient === p).map(s => s.day));
    const sick = patients.filter(p => !hd.includes(p));
    expect(sick.some(p => [0, 2, 5].every(d => days(p).has(d))) && sick.some(p => !days(p).has(2)) && sick.some(p => !days(p).has(5)), "patients with D0, D2, D5 and some visits missing");
    expect(samples.some(s => s.day === null), "a draw whose day is not known (empty day)");
    expect(new Set(samples.map(s => s.condition)).size === 2 && samples.every(s => ["Vehicle", "TL0259"].includes(s.condition)), "conditions Vehicle and TL0259");
    expect([...byDraw.values()].some(rows => rows.length === 1), "a draw with one condition only");
    expect(samples.every(s => s.wells === 2 || s.wells === 3), "2 or 3 wells per sample");
    expect(samples.filter(s => s.cells < P.min_cells_default).length >= 3 && samples.some(s => s.cells === 0), "a few samples under 30 cells, one with none");
    expect(samples.filter(s => s.cells > cap).length >= 3 && cap === 400, "samples above the cap of 400");
    expect(samples.some(s => s.minutes > 0 && s.condition === "Vehicle") && samples.some(s => s.minutes > 0 && s.condition === "TL0259"), "both recording orders");
  }
}

const sha = createHash("sha256").update(bytes).digest("hex");
if (failures.length) { console.error(failures.join("\n")); console.error(`FAILED (${failures.length}${failures.length === 200 ? "+" : ""}) ${sha}  ${path}`); process.exit(1); }
console.log(`ok ${sha}  ${path}`);
