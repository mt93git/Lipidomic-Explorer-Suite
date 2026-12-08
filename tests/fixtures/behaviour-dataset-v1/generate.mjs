// Synthetic behaviour workbook v1 (docs/integration/behaviour-dataset.md), seed 0. Synthetic data only: no real
// patient, sample, study, date or file name. Run from the repository root, after `npm ci` in packages/admin-ingest:
//   node tests/fixtures/behaviour-dataset-v1/generate.mjs
// It writes behaviour-dataset-v1.xlsx next to this file and prints its sha256. Two runs give the same bytes.
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
// The xlsx writer the Admin already uses (exceljs 4.4.0, pinned in packages/admin-ingest and frontends/admin).
const require = createRequire(join(here, "../../../packages/admin-ingest/package.json"));
const ExcelJS = require("exceljs");

// ------------------------------------------------------------------ the contract's constants (keep in step with the doc)
const SHEETS = ["Provenance", "Samples", "Behaviours", "Transitions", "Cells"];
const BEHAVIOURS = ["B1", "B2", "B3", "B4", "B5"];
// The 27 measures in the Atlas order (ATLAS app/lib/core/measureInfo.ts:9-38, read from an unverified copy: see the doc).
const MEASURES = [
  "TraveledDistance", "MeanVelocity", "StdVelocity", "MaxVelocity", "MinVelocity", "CVvelocity", "LinearDistance",
  "Tortuosity", "MeanVolume", "MeanSurfaceArea", "MeanSphericity", "MeanProlateEllipt", "MeanOblateEllipt",
  "MeanMajorAxis", "MeanMidAxis", "MeanMinAxis", "MeanAR1", "MeanAR2", "MeanAR3", "AngleOfDirection_Sum",
  "StdVolume", "StdSurfaceArea", "StdSphericity", "StdMajorAxis", "StdMidAxis", "StdMinAxis", "AngleOfDirection_Std",
];
const SAMPLE_COLUMNS = ["sample_id", "draw_id", "patient", "group", "day", "condition", "wells", "cells", "minutes_since_first_recording"];
const BEHAVIOUR_COLUMNS = ["sample_id", ...BEHAVIOURS];
const TRANSITION_COLUMNS = ["sample_id", "from", "to", "count"];
const CELL_COLUMNS = ["sample_id", "cell_seq", "behaviour", "umap_x", "umap_y", ...MEASURES];
const GROUPS = ["Healthy donor", "Hospitalized control", "Severe sepsis", "Septic shock", "Diagnosis pending"];
const PROVENANCE_KEYS = ["dataset_kind", "dataset_format", "study_code", "study_version", "atlas_version",
  "bridge_revision", "cells_per_sample_cap", "min_cells_default", "built_at"];

const CAP = 400;
const BUILT_AT = "2026-01-01T00:00:00Z"; // fixed: the build takes it from the bridge input, never from the clock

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
const round = (x, digits = 3) => Number(x.toFixed(digits));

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

// ------------------------------------------------------------------ the synthetic cohort
// PX-01..PX-05 healthy donors (D0 only); PX-06..PX-19 three diagnosis groups; PX-20 diagnosis pending.
const groupOf = n => n <= 5 ? "Healthy donor" : n <= 10 ? "Hospitalized control" : n <= 15 ? "Severe sepsis" : n <= 19 ? "Septic shock" : "Diagnosis pending";
const BASE = { // B1..B5 shares per group (synthetic, only for a visible difference in the plots)
  "Healthy donor": [0.30, 0.25, 0.20, 0.15, 0.10],
  "Hospitalized control": [0.26, 0.24, 0.20, 0.17, 0.13],
  "Severe sepsis": [0.18, 0.22, 0.20, 0.22, 0.18],
  "Septic shock": [0.12, 0.18, 0.20, 0.26, 0.24],
  "Diagnosis pending": [0.20, 0.22, 0.20, 0.20, 0.18],
};
// Visits: day null = a draw whose day is not known yet. Missing visits on purpose.
const visitsOf = n => {
  if (n <= 5) return [0];
  const missing = { 8: [5], 13: [2], 17: [2, 5], 19: [5] }[n] ?? [];
  if (n === 20) return [0, null];
  return [0, 2, 5].filter(d => !missing.includes(d));
};
// Draws with one condition only (the Atlas day rule then takes a later day for TL0259 between groups).
const onlyVehicle = new Set(["PX-12/0"]);
// Low samples (< 30 cells), and one with no cell at all.
const forcedCells = { "PX-09/2/TL0259": 18, "PX-15/5/Vehicle": 24, "PX-03/0/TL0259": 29, "PX-07/5/TL0259": 0 };

const samples = [];
const behaviourRows = [];
const transitionRows = [];
const cellRows = [];
let drawNo = 0;
for (let n = 1; n <= 20; n++) {
  const patient = `PX-${String(n).padStart(2, "0")}`;
  const group = groupOf(n);
  for (const day of visitsOf(n)) {
    drawNo += 1;
    const drawId = `DR${String(drawNo).padStart(3, "0")}`;
    const conditions = onlyVehicle.has(`${patient}/${day}`) ? ["Vehicle"] : ["Vehicle", "TL0259"];
    const tl0259First = rand() < 0.3; // the recording order of the two conditions in this draw
    const gap = int(25, 70);
    for (const condition of conditions) {
      const key = `${patient}/${day ?? ""}/${condition}`;
      const cells = forcedCells[key] ?? int(40, 460);
      const wells = int(2, 3);
      const minutes = conditions.length === 1 ? 0 : (condition === "TL0259") === tl0259First ? 0 : gap;
      const drift = (day ?? 1) / 5; // shares move towards B1 over the days (recovery), and TL0259 shifts B4 to B2
      const shares = BASE[group].map((s, i) => s + drift * [0.05, 0.01, 0, -0.03, -0.03][i] + (condition === "TL0259" ? [0, 0.05, 0, -0.05, 0][i] : 0));
      const counts = countsOf(shares, cells);
      samples.push({ draw_id: drawId, patient, group, day, condition, wells, cells, minutes_since_first_recording: minutes, counts });
    }
  }
}
// Rows in the contract's order: patient number, then day (empty last), then condition (Vehicle first, then by name).
const conditionRank = c => (c === "Vehicle" ? "0" : "1") + c;
samples.sort((a, b) => a.patient.localeCompare(b.patient, "en") || (a.day ?? 1e9) - (b.day ?? 1e9) || a.draw_id.localeCompare(b.draw_id, "en") || conditionRank(a.condition).localeCompare(conditionRank(b.condition), "en"));
samples.forEach((s, i) => { s.sample_id = `S${String(i + 1).padStart(3, "0")}`; });

// UMAP centres per behaviour and measure profiles per behaviour (synthetic).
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
  return MEASURES.map(m => round(v[m]));
}

for (const s of samples) {
  behaviourRows.push([s.sample_id, ...s.counts]);
  // Window transitions (window behaviour, not the track behaviour): each cell gives several windows; staying is likely.
  for (let i = 0; i < 5; i++) {
    const windows = s.counts[i] * int(3, 6);
    const stay = between(0.55, 0.8);
    const moves = countsOf([1, 1, 1, 1], Math.round(windows * (1 - stay))); // to the four other behaviours, in order
    const row = [0, 1, 2, 3, 4].map(j => (j === i ? windows - moves.reduce((x, y) => x + y, 0) : moves[j < i ? j : j - 1]));
    row.forEach((count, j) => transitionRows.push([s.sample_id, BEHAVIOURS[i], BEHAVIOURS[j], count]));
  }
  // Every cell of the sample in the Atlas's track order (synthetic: a seeded interleaving of the behaviours), then the
  // cell sheet's rule: all of them up to the cap, else the cells at floor(k * n / cap), k = 0 .. cap-1. No randomness.
  const all = s.counts.flatMap((c, i) => Array(c).fill(BEHAVIOURS[i]));
  for (let k = all.length - 1; k > 0; k--) { const j = Math.floor(rand() * (k + 1)); [all[k], all[j]] = [all[j], all[k]]; }
  const n = all.length;
  const picked = n <= CAP ? all : Array.from({ length: CAP }, (_, k) => all[Math.floor((k * n) / CAP)]);
  picked.forEach((b, k) => {
    const [cx, cy] = CENTRE[b];
    cellRows.push([s.sample_id, k + 1, b, round(cx + 0.9 * normal()), round(cy + 0.9 * normal()), ...measuresOf(b)]);
  });
}

// ------------------------------------------------------------------ the workbook, with every timestamp fixed
const book = new ExcelJS.Workbook();
book.creator = "behaviour-dataset-v1";
book.lastModifiedBy = "behaviour-dataset-v1";
book.created = new Date(BUILT_AT);
book.modified = new Date(BUILT_AT);
const sheet = (name, header, rows) => { const ws = book.addWorksheet(name); ws.addRow(header); for (const row of rows) ws.addRow(row); };
sheet("Provenance", ["Key", "Value"], [
  ["dataset_kind", "behaviour"], ["dataset_format", 1], ["study_code", "STD900"], ["study_version", 1],
  ["atlas_version", "synthetic-atlas-1"], ["bridge_revision", 1], ["cells_per_sample_cap", CAP], ["min_cells_default", 30],
  ["built_at", BUILT_AT],
]);
sheet("Samples", SAMPLE_COLUMNS, samples.map(s => [s.sample_id, s.draw_id, s.patient, s.group, s.day, s.condition, s.wells, s.cells, s.minutes_since_first_recording]));
sheet("Behaviours", BEHAVIOUR_COLUMNS, behaviourRows);
sheet("Transitions", TRANSITION_COLUMNS, transitionRows);
sheet("Cells", CELL_COLUMNS, cellRows);

// exceljs's zip writer (jszip) stamps every entry with `new Date()`: freeze the clock while the bytes are written.
async function atFixedTime(iso, write) {
  const Real = Date;
  const fixed = Real.parse(iso);
  class Fixed extends Real { constructor(...args) { super(...(args.length ? args : [fixed])); } static now() { return fixed; } }
  globalThis.Date = Fixed;
  try { return await write(); } finally { globalThis.Date = Real; }
}
const bytes = Buffer.from(await atFixedTime(BUILT_AT, () => book.xlsx.writeBuffer()));
const out = join(here, "behaviour-dataset-v1.xlsx");
writeFileSync(out, bytes);
console.log(`${createHash("sha256").update(bytes).digest("hex")}  behaviour-dataset-v1.xlsx (${bytes.byteLength} bytes; ${samples.length} samples, ${cellRows.length} cells)`);
