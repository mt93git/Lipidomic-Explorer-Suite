// Synthetic behaviour workbook v1 (docs/integration/behaviour-dataset.md), seed 0. Synthetic data only: no real patient,
// sample, study, date, token or file name (dates are in 2099, tokens and ids are drawn from the seed).
// Run from the repository root, after `npm ci` in packages/admin-ingest:
//   node tests/fixtures/behaviour-dataset-v1/generate.mjs
// It writes, next to this file:
//   bridge-input.json          what P3 reads: a synthetic Admin snapshot (visits of the study and of elsewhere) and a
//                              synthetic Atlas bridge pair (status rows, per-token facts, every track's behaviour);
//   behaviour-dataset-v1.xlsx  the workbook P3's rules build from it (sections 3, 4 and 8 of the contract);
// and prints the workbook's sha256. Two runs give the same bytes: nothing reads the clock, and the zip entry dates are
// set explicitly on every entry (never by freezing Date).
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
// The xlsx writer the Admin already uses (exceljs 4.4.0) and its zip library (jszip 3.10.2), pinned in packages/admin-ingest.
const require = createRequire(join(here, "../../../packages/admin-ingest/package.json"));
const ExcelJS = require("exceljs");
const JSZip = require("jszip");

// ------------------------------------------------------------------ the contract's constants (keep in step with the doc)
const B = ["B1", "B2", "B3", "B4", "B5"];
// The 27 measures in the Atlas order (ATLAS app/lib/core/measureInfo.ts:9-38 at b8540e39).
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
const CAP = 400;              // cells_per_sample_cap (decision of 2026-12-08)
const BACKGROUND_CAP = 2000;  // background_cap (P0-ANSWERS, atlas background)
const ZIP_DATE = new Date(Date.UTC(1980, 0, 1, 0, 0, 0)); // every zip entry and the document's created/modified
const DOC_AUTHOR = "behaviour-dataset-v1";

// ------------------------------------------------------------------ deterministic random numbers (mulberry32, seed 0)
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(0);
const between = (lo, hi) => lo + (hi - lo) * rand();
const int = (lo, hi) => Math.floor(between(lo, hi + 1));
const normal = () => Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand());
const pick = chars => chars[Math.floor(rand() * chars.length)];
const hex = n => Array.from({ length: n }, () => pick("0123456789abcdef")).join("");
const uuid = () => `${hex(8)}-${hex(4)}-4${hex(3)}-${pick("89ab")}${hex(3)}-${hex(12)}`;
const token = () => `T-${Array.from({ length: 5 }, () => pick("BCDFGHJKLMNPQRSTVWXZ23456789")).join("")}`;
// The Atlas's rounding (P0-ANSWERS round 1, answer 6): map coordinates to 3 decimals, measures to 4 significant digits.
const coord = x => Number(x.toFixed(3));
const sig4 = x => Number(x.toPrecision(4));
const codePoint = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// Counts that sum to n from shares, by largest remainder after a small random jitter.
function countsOf(shares, n) {
  const w = shares.map(s => Math.max(0.001, s * (1 + 0.25 * normal())));
  const total = w.reduce((x, y) => x + y, 0);
  const raw = w.map(x => (x / total) * n);
  const out = raw.map(Math.floor);
  const order = raw.map((x, i) => [x - Math.floor(x), i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  const left = n - out.reduce((x, y) => x + y, 0);
  for (let k = 0; k < left; k++) out[order[k][1]] += 1;
  return out;
}
// ATLAS evenSubsample (app/lib/server/patientData.ts:114-118): at most max, at regular intervals, the first always in.
const evenSubsample = (xs, max) => (xs.length <= max ? xs.slice() : Array.from({ length: max }, (_, i) => xs[Math.floor((i * xs.length) / max)]));

// ================================================================== 1. synthetic inputs (what P3 reads)
// Subjects: PX-01..PX-05 healthy donors (undated draws: a donor's visit has no study day, frontends/admin
// src/lib/study-view.ts:100); PX-06..PX-19 three diagnosis groups with D0, D2, D5; PX-100 diagnosis pending (the client's
// pseudonyms are client-wide, so a study can hold PX-100 next to PX-19: numeric order, not text order).
const NUMBERS = [...Array.from({ length: 19 }, (_, i) => i + 1), 100];
const pseudonymOf = n => `PX-${String(n).padStart(2, "0")}`;
const groupOf = n => n <= 5 ? "Healthy donor" : n <= 10 ? "Hospitalized control" : n <= 15 ? "Severe sepsis" : n <= 19 ? "Septic shock" : "Diagnosis pending";
const BASE = { // B1..B5 shares per group (synthetic, only for a visible difference in the plots)
  "Healthy donor": [0.30, 0.25, 0.20, 0.15, 0.10],
  "Hospitalized control": [0.26, 0.24, 0.20, 0.17, 0.13],
  "Severe sepsis": [0.18, 0.22, 0.20, 0.22, 0.18],
  "Septic shock": [0.12, 0.18, 0.20, 0.26, 0.24],
  "Diagnosis pending": [0.20, 0.22, 0.20, 0.20, 0.18],
};
const date = (month, day) => `2099-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
// The study's draws: day null = undated (a donor's draw, or a patient's draw whose day is pending).
function drawsOf(n) {
  if (n <= 4) return [{ day: null, received_on: date(1, 4 + n) }];
  if (n === 5) return [{ day: null, received_on: date(2, 14) }, { day: null, received_on: date(1, 10) }]; // two undated draws
  if (n === 100) return [{ day: null, received_on: date(4, 2) }];
  const missing = { 8: [5], 13: [2], 17: [2, 5], 19: [5] }[n] ?? [];
  const draws = [0, 2, 5].filter(d => !missing.includes(d)).map(day => ({ day, received_on: date(3, n + day) }));
  if (n === 13) draws.push({ day: null, received_on: date(4, 20) }); // a patient's undated draw after its numbered days
  return draws;
}
const key = (n, day) => `${pseudonymOf(n)}/${day ?? "-"}`;
const FILMED_ONE = new Set(["PX-12/0"]);         // a draw filmed in one condition only
const WITHHELD = new Set(["PX-14/2"]);           // filmed in two, TL0259 withheld by the bridge (only Control crosses)
const NO_TRANSITIONS = new Set(["PX-16/2/TL0259"]); // transitions_status = missing
const MIXED = new Set(["PX-19/2"]);              // counted runs disagree on the group: Diagnosis pending, group_status mixed
const NO_CLOCK = new Set(["PX-06/5/TL0259"]);    // acquisition time unknown: minutes empty
const NO_CLOCK_DRAW = new Set(["PX-17/0"]);      // both conditions without a clock
const FORCED_CELLS = { // low samples (< 30), one with a single cell, three above the cap
  "PX-09/2/TL0259": 18, "PX-15/5/Control": 24, "PX-03/-/TL0259": 29, "PX-07/5/TL0259": 1,
  "PX-06/0/Control": 401, "PX-11/0/TL0259": 650, "PX-18/2/Control": 1001,
};

const patients = NUMBERS.map(n => ({ patient_id: uuid(), pseudonym: pseudonymOf(n), n }));
const visits = [];
const tokens = [];
const rows = [];
let nextTrackId = 1000;
function bridgeRows(visit, n, day, conditions, group, options = {}) {
  const issue = options.issue ?? visit.issue;
  const filmed = options.filmed ?? conditions.length;
  tokens.push({ token: visit.token, issue, conditions_filmed: filmed, group: options.mixed ? "Diagnosis pending" : group, group_status: options.mixed ? "mixed" : "single", withheld: null });
  const first = rand() < 0.3 ? "TL0259" : "Control"; // which condition was recorded first that day
  const offset = rand() < 0.25 ? int(5, 20) : 0;      // the subject's first recording that day can be another movie
  const gap = int(25, 70);
  for (const condition of conditions) {
    const k = `${key(n, day)}/${condition}`;
    const cells = FORCED_CELLS[k] ?? int(30, 100);
    const positions = int(1, 3);
    const movies = Math.min(positions, int(1, 2));
    const minutes = NO_CLOCK.has(k) || NO_CLOCK_DRAW.has(key(n, day)) ? null : offset + (conditions.length === 1 || condition === first ? 0 : gap);
    const drift = (day ?? 1) / 5; // shares move towards B1 over the days (recovery), and TL0259 shifts B4 to B2
    const shares = BASE[group].map((s, i) => s + drift * [0.05, 0.01, 0, -0.03, -0.03][i] + (condition === "TL0259" ? [0, 0.05, 0, -0.05, 0][i] : 0));
    const counts = countsOf(shares, cells);
    // Every track of the sample: behaviours shuffled, dealt to the positions; the Atlas id of track k of position p is
    // first_track_id + k * positions + p, so ordering by id interleaves the positions (not "position, then cell").
    const all = counts.flatMap((c, i) => Array(c).fill(String(i + 1)));
    for (let i = all.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [all[i], all[j]] = [all[j], all[i]]; }
    const tracks = Array.from({ length: positions }, () => "");
    all.forEach(b => { tracks[int(0, positions - 1)] += b; });
    const first_track_id = nextTrackId;
    nextTrackId += positions * Math.max(...tracks.map(t => t.length)) + 7;
    let transitions = null;
    if (!NO_TRANSITIONS.has(k)) {
      transitions = [];
      for (let i = 0; i < 5; i++) { // window transitions: each cell gives several windows; staying is likely
        const windows = counts[i] * int(3, 6);
        const moves = countsOf([1, 1, 1, 1], Math.round(windows * (1 - between(0.55, 0.8))));
        for (let j = 0; j < 5; j++) transitions.push(j === i ? windows - moves.reduce((x, y) => x + y, 0) : moves[j < i ? j : j - 1]);
      }
    }
    rows.push({ token: visit.token, issue, condition, counts, positions, movies, minutes_since_first: minutes,
      transitions_status: transitions ? "ok" : "missing", transitions, first_track_id, tracks });
  }
}
for (const p of patients) {
  const group = groupOf(p.n);
  for (const d of drawsOf(p.n)) {
    const visit = { visit_id: uuid(), patient_id: p.patient_id, day: d.day, received_on: d.received_on, token: token(), issue: uuid(),
      relation: p.n <= 5 ? "sample" : "order", state: "expected", excluded: false };
    visits.push(visit);
    const k = key(p.n, d.day);
    if (k === "PX-10/2") { bridgeRows(visit, p.n, d.day, ["Control", "TL0259"], group, { issue: uuid() }); continue; } // an older issuance only
    if (k === "PX-15/2") { // the bridge withheld the whole token (decision 10: it spans two Atlas samples): facts, no rows
      tokens.push({ token: visit.token, issue: visit.issue, conditions_filmed: 2, group, group_status: "single", withheld: "spans_samples" });
      continue;
    }
    const conditions = FILMED_ONE.has(k) || WITHHELD.has(k) ? ["Control"] : ["Control", "TL0259"];
    bridgeRows(visit, p.n, d.day, conditions, group, { filmed: WITHHELD.has(k) ? 2 : undefined, mixed: MIXED.has(k) });
  }
}
// Visits the dataset must leave out, each with bridge rows that are therefore never read.
const outside = [
  { n: 7, day: 9, relation: "other_study", state: "expected", excluded: false },   // a draw of another study's order
  { n: 8, day: null, relation: "none", state: "expected", excluded: false },       // a tube not split yet (no study)
  { n: 9, day: 7, relation: "order", state: "withdrawn", excluded: false },        // request removed (R7)
  { n: 11, day: 7, relation: "order", state: "expected", excluded: true },         // excluded from the Atlas (0055)
];
for (const o of outside) {
  const p = patients.find(x => x.n === o.n);
  const visit = { visit_id: uuid(), patient_id: p.patient_id, day: o.day, received_on: date(5, o.n), token: token(), issue: uuid(),
    relation: o.relation, state: o.state, excluded: o.excluded };
  visits.push(visit);
  bridgeRows(visit, o.n, o.day, ["Control", "TL0259"], groupOf(o.n));
}
bridgeRows({ token: token(), issue: uuid() }, 3, 4, ["Control"], "Healthy donor"); // a token the Admin does not know (R6)

// The atlas background population: every atlas cell, by atlas track id; a few without a finite map position.
const backgroundInput = Array.from({ length: 2300 }, () => {
  const b = int(1, 5);
  const [cx, cy] = { 1: [-4, 3], 2: [-1, -4], 3: [0, 0], 4: [4, 3], 5: [3, -3] }[b];
  const missing = rand() < 0.01;
  return [b, missing ? null : coord(cx + 1.3 * normal()), coord(cy + 1.3 * normal())];
});

const PUBLICATION_ID = uuid();
const WRITTEN_AT = "2099-06-30T12:00:00.000Z";
const input = {
  about: "Synthetic only. P3's inputs for the fixture: an Admin snapshot and an Atlas bridge pair (contract v1.7 draft). " +
    "relation: how the visit reaches study STD900 (order = visit.order_id is an order of the study; sample = a live sample of " +
    "an order of the study points at the visit; other_study and none: it does not). Track ids: first_track_id + k * positions + p " +
    "for the k-th behaviour (1 = B1 .. 5 = B5) of position p. Background ids: background.first_id + index.",
  admin: { study_code: "STD900", behaviour_version: 1, registry_revision: 4086000000000, patients, visits },
  bridge: {
    status_meta: { publication_id: PUBLICATION_ID, written_at: WRITTEN_AT, registry_revision: 4086000000123, atlas_version: 3, min_cells: 30, failure: null },
    export_meta: { publication_id: PUBLICATION_ID, written_at: WRITTEN_AT, atlas_version: 3, cells_cap: CAP, background_cap: BACKGROUND_CAP,
      transition_window_frames: 5, transition_smoothing: "on", measure_units: "voxel_frame", missing_measures: [] },
    tokens, rows,
    background: { first_id: 1, cells: backgroundInput },
  },
};

// ================================================================== 2. the build (P3's rules, section 8 of the contract)
const S = input.bridge.status_meta, X = input.bridge.export_meta;
if (S.publication_id !== X.publication_id || S.written_at !== X.written_at || S.atlas_version !== X.atlas_version || S.failure !== null)
  throw new Error("the bridge pair does not match");
if (S.registry_revision < input.admin.registry_revision) throw new Error("the bridge read an older registry");
const pseudonym = new Map(input.admin.patients.map(p => [p.patient_id, p.pseudonym]));
const eligible = input.admin.visits.filter(v => (v.relation === "order" || v.relation === "sample") && v.state === "expected" && !v.excluded);
const sameIssue = (a, b) => a.toLowerCase() === b.toLowerCase();
const draws = [];
let withheldDraws = 0;
for (const v of eligible) {
  const t = input.bridge.tokens.find(x => x.token === v.token && sameIssue(x.issue, v.issue));
  const r = input.bridge.rows.filter(x => x.token === v.token && sameIssue(x.issue, v.issue));
  if (t && t.withheld) { withheldDraws += 1; continue; } // withheld by the bridge as a whole: counted, never in the rows
  if (!t || !r.length) continue; // no behaviour for this visit yet: listed for the lab, not in the file
  draws.push({ visit: v, patient: pseudonym.get(v.patient_id), token: t, rows: r });
}
const num = p => Number(p.slice(3));
const conditionOrder = (a, b) => (a === "Control" ? -1 : b === "Control" ? 1 : codePoint(a, b));
// draw_order: per patient, by day (numbered days ascending, undated after them), then reception date, then token.
const byPatient = new Map();
for (const d of draws) byPatient.set(d.patient, [...(byPatient.get(d.patient) ?? []), d]);
for (const list of byPatient.values()) {
  list.sort((a, b) => (a.visit.day ?? Infinity) - (b.visit.day ?? Infinity) || codePoint(a.visit.received_on, b.visit.received_on) || codePoint(a.visit.token, b.visit.token));
  list.forEach((d, i) => { d.draw_order = i + 1; });
}
draws.sort((a, b) => num(a.patient) - num(b.patient) || a.draw_order - b.draw_order);
const samples = [];
draws.forEach((d, i) => {
  const drawId = `DR${String(i + 1).padStart(3, "0")}`;
  for (const r of [...d.rows].sort((a, b) => conditionOrder(a.condition, b.condition))) {
    samples.push({ sample_id: `S${String(samples.length + 1).padStart(3, "0")}`, draw_id: drawId, draw_order: d.draw_order, patient: d.patient,
      group: d.token.group, group_status: d.token.group_status, day: d.visit.day, condition: r.condition, conditions_filmed: d.token.conditions_filmed,
      positions: r.positions, movies: r.movies, cells: r.counts.reduce((x, y) => x + y, 0), minutes: r.minutes_since_first,
      transitions_status: r.transitions_status, row: r });
  }
});

// Cell measures and map positions (synthetic profiles per behaviour), drawn only for the selected cells.
const CENTRE = { B1: [-4, 3], B2: [-1, -4], B3: [0, 0], B4: [4, 3], B5: [3, -3] };
const SPEED = { B1: 0.4, B2: 1.2, B3: 2.2, B4: 3.4, B5: 1.8 };
const STRAIGHT = { B1: 0.15, B2: 0.35, B3: 0.55, B4: 0.75, B5: 0.4 };
function measuresOf(b) {
  const frames = int(20, 60);
  const mean = SPEED[b] * Math.exp(0.2 * normal());
  const std = mean * between(0.2, 0.6);
  const max = mean + std * between(1.5, 3);
  const min = Math.max(0.01, mean - std * between(1, 2));
  const traveled = mean * frames;
  const linear = Math.max(0.05, traveled * STRAIGHT[b] * between(0.7, 1.3));
  const volume = 380 * Math.exp(0.15 * normal());
  const major = 12 * Math.exp(0.1 * normal()) * (b === "B4" ? 1.3 : 1);
  const mid = major * between(0.6, 0.9);
  const minor = mid * between(0.6, 0.9);
  const surface = 4.84 * Math.pow(volume, 2 / 3) * between(1.02, 1.3);
  const sphericity = (Math.pow(Math.PI, 1 / 3) * Math.pow(6 * volume, 2 / 3)) / surface;
  const v = {
    TraveledDistance: traveled, MeanVelocity: mean, StdVelocity: std, MaxVelocity: max, MinVelocity: min,
    CVvelocity: std / mean, LinearDistance: linear, Tortuosity: traveled / linear, MeanVolume: volume,
    MeanSurfaceArea: surface, MeanSphericity: sphericity, MeanProlateEllipt: (major - mid) / major,
    MeanOblateEllipt: (mid - minor) / mid, MeanMajorAxis: major, MeanMidAxis: mid, MeanMinAxis: minor,
    MeanAR1: major / mid, MeanAR2: major / minor, MeanAR3: mid / minor, AngleOfDirection_Sum: frames * between(10, 60) / STRAIGHT[b],
    StdVolume: volume * between(0.03, 0.15), StdSurfaceArea: surface * between(0.03, 0.15), StdSphericity: between(0.01, 0.06),
    StdMajorAxis: major * between(0.03, 0.15), StdMidAxis: mid * between(0.03, 0.15), StdMinAxis: minor * between(0.03, 0.15),
    AngleOfDirection_Std: between(10, 80),
  };
  const empty = rand() < 0.01 ? int(0, MEASURES.length - 1) : -1; // now and then the Atlas has no finite value
  return MEASURES.map((m, i) => (i === empty ? null : sig4(v[m])));
}

const behaviourRows = [], transitionRows = [], cellRows = [];
for (const s of samples) {
  behaviourRows.push([s.sample_id, ...s.row.counts]);
  if (s.row.transitions) s.row.transitions.forEach((count, i) => transitionRows.push([s.sample_id, B[Math.floor(i / 5)], B[i % 5], count]));
  // The cell rule (decision 25): the sample's tracks ordered by Atlas track id, evenSubsample to the cap, seq 1-based.
  const P = s.row.positions;
  const tracks = s.row.tracks.flatMap((text, p) => [...text].map((b, k) => ({ id: s.row.first_track_id + k * P + p, b: `B${b}` })));
  tracks.sort((a, b) => a.id - b.id);
  evenSubsample(tracks, CAP).forEach((t, k) => {
    const [cx, cy] = CENTRE[t.b];
    const noMap = rand() < 0.005;
    cellRows.push([s.sample_id, k + 1, t.b, noMap ? null : coord(cx + 0.9 * normal()), noMap ? null : coord(cy + 0.9 * normal()), ...measuresOf(t.b)]);
  });
}
// The background (decision 25): non-finite positions dropped first, then by atlas id, evenSubsample to 2,000, seq 1-based.
const finite = backgroundInput.map((c, i) => ({ id: input.bridge.background.first_id + i, c })).filter(({ c }) => Number.isFinite(c[1]) && Number.isFinite(c[2]));
const backgroundRows = evenSubsample(finite, BACKGROUND_CAP).map(({ c }, k) => [k + 1, `B${c[0]}`, c[1], c[2]]);

// ================================================================== 3. the workbook
const book = new ExcelJS.Workbook();
book.creator = DOC_AUTHOR;
book.lastModifiedBy = DOC_AUTHOR;
book.created = ZIP_DATE;
book.modified = ZIP_DATE;
const sheet = (name, rowsOut) => { const ws = book.addWorksheet(name); ws.addRow(HEADERS[name]); for (const row of rowsOut) ws.addRow(row); };
sheet("Provenance", [
  ["dataset_kind", "behaviour"], ["dataset_format", 1], ["study_code", input.admin.study_code], ["study_version", input.admin.behaviour_version],
  ["atlas_version", X.atlas_version], ["bridge_publication_id", X.publication_id], ["bridge_written_at", X.written_at],
  ["cells_per_sample_cap", X.cells_cap], ["background_cap", X.background_cap], ["min_cells_default", S.min_cells],
  ["transition_window_frames", X.transition_window_frames], ["transition_smoothing", X.transition_smoothing],
  ["measure_units", X.measure_units], ["missing_measures", X.missing_measures.length ? X.missing_measures.join(",") : null], ["draws_withheld", withheldDraws],
]);
sheet("Samples", samples.map(s => [s.sample_id, s.draw_id, s.draw_order, s.patient, s.group, s.group_status, s.day, s.condition,
  s.conditions_filmed, s.positions, s.movies, s.cells, s.minutes, s.transitions_status]));
sheet("Behaviours", behaviourRows);
sheet("Transitions", transitionRows);
sheet("Cells", cellRows);
sheet("Background", backgroundRows);

// exceljs stamps every zip entry with the time of the write; the entries are copied into a new zip, in the same order,
// each with its date given explicitly (ZIP_DATE). Nothing global changes, so concurrent builds cannot stamp each other.
async function withFixedEntryDates(buffer) {
  const written = await JSZip.loadAsync(buffer);
  const out = new JSZip();
  for (const entry of Object.values(written.files)) {
    if (entry.dir) continue; // folder entries are optional in a zip and carry nothing
    out.file(entry.name, await entry.async("uint8array"), { date: ZIP_DATE, createFolders: false, binary: true });
  }
  return out.generateAsync({ type: "nodebuffer", compression: "DEFLATE", compressionOptions: { level: 6 }, platform: "DOS" });
}
const bytes = await withFixedEntryDates(await book.xlsx.writeBuffer({ zip: { compression: "STORE" } }));
writeFileSync(join(here, "behaviour-dataset-v1.xlsx"), bytes);
writeFileSync(join(here, "bridge-input.json"), JSON.stringify(input) + "\n");
console.log(`${createHash("sha256").update(bytes).digest("hex")}  behaviour-dataset-v1.xlsx (${bytes.byteLength} bytes; ${samples.length} samples of ${draws.length} draws, ${cellRows.length} cells, ${backgroundRows.length} background cells)`);
