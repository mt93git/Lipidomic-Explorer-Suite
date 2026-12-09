// Synthetic behaviour workbook v1 (docs/integration/behaviour-dataset.md), seed 0. Synthetic data only: no real patient,
// sample, study, date, token or file name (dates are in 2099, tokens and ids are drawn from the seed).
// Run from the repository root, after `npm ci` in packages/admin-ingest:
//   node tests/fixtures/behaviour-dataset-v1/generate.mjs
// It writes, next to this file:
//   bridge-input.json          what P3 reads: a synthetic Admin snapshot and a synthetic Atlas bridge pair whose tables,
//                              columns and value formats are those of the Atlas contract 1.7 (sections 2.0, 2.1 and 3.2 of
//                              docs/integration/nexo-behaviour/atlas-CONTRACT-1.7-behaviour.md), cell coordinates and
//                              measures included;
//   behaviour-dataset-v1.xlsx  the workbook P3's rules build from bridge-input.json alone (sections 3, 4 and 8);
// and prints the workbook's sha256. Two runs give the same bytes: nothing reads the clock, and the zip entry dates are
// set explicitly on every entry (never by freezing Date).
//
// Two stages, kept apart on purpose (F10): stage 1 plays the Atlas and the Admin and draws every value from the seed;
// stage 2 is P3's build. Between them the input is frozen as JSON and the random source is sealed, so the build cannot
// invent a value: it reads the frozen input and nothing else.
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

// ------------------------------------------------------------------ constants of the two contracts (keep in step)
const B = ["B1", "B2", "B3", "B4", "B5"];
// The 27 measures in MEASURE_INFO order (Atlas contract 3.2 and 3.4; ATLAS app/lib/core/measureInfo.ts:9-38).
const MEASURES = [
  "TraveledDistance", "MeanVelocity", "StdVelocity", "MaxVelocity", "MinVelocity", "CVvelocity", "LinearDistance",
  "Tortuosity", "MeanVolume", "MeanSurfaceArea", "MeanSphericity", "MeanProlateEllipt", "MeanOblateEllipt",
  "MeanMajorAxis", "MeanMidAxis", "MeanMinAxis", "MeanAR1", "MeanAR2", "MeanAR3", "AngleOfDirection_Sum",
  "StdVolume", "StdSurfaceArea", "StdSphericity", "StdMajorAxis", "StdMidAxis", "StdMinAxis", "AngleOfDirection_Std",
];
// The 29 reason codes in the order of the Atlas contract's DDL (section 2.1) and table 1.6.
const REASONS = [
  "assay_unknown", "subjects_differ", "samples_differ", "sample_partial", "conditions_over_limit", "phago_runs",
  "runs_not_visible", "groups_mixed", "group_not_rule_derived", "group_not_in_contract", "condition_alphabet",
  "condition_no_letter", "condition_digits", "condition_date", "condition_token", "condition_code",
  "condition_group_word", "condition_assay_word", "condition_not_registered", "condition_pending",
  "condition_not_eligible", "track_state_invalid", "zero_cells", "window_settings_unknown",
  "window_settings_differ", "transitions_bad_state", "transitions_no_windows", "minutes_unknown",
  "minutes_span_clock_groups",
];
// "Lost-condition codes" (Atlas 1.6): condition_alphabet .. zero_cells.
const LOST = REASONS.slice(REASONS.indexOf("condition_alphabet"), REASONS.indexOf("zero_cells") + 1);
// Column lists of the Atlas DDL (sections 2.1 and 3.2), in DDL order; v1.5 tables as CONTRACT.md point 11.
const COLUMNS = {
  meta: ["status_seq", "written_at", "registry_read_at", "registry_revision"],
  tube_status: ["token", "issue", "movies", "positions", "ready", "pending", "excluded", "sent_back", "to_review"],
  behaviour_meta: ["id", "publication_id", "atlas_version", "min_cells", "failure"],
  behaviour_token: ["token", "issue", "status", "group_label", "conditions_filmed", "conditions_exported"],
  tube_behaviour: ["token", "issue", "condition", "b1", "b2", "b3", "b4", "b5", "cells", "movies", "positions", "minutes_since_first", "transitions_status"],
  behaviour_loss: ["token", "issue", "reason", "n"],
  export_meta: ["id", "publication_id", "written_at", "atlas_version", "registry_revision", "cells_cap", "background_cap",
    "background_status", "window_frames", "smoothing", "measure_units", "missing_measures"],
  transitions: ["token", "issue", "condition", "from_behaviour", "to_behaviour", "count"],
  cells: ["token", "issue", "condition", "seq", "behaviour", "umap_x", "umap_y", ...MEASURES],
  atlas_background: ["seq", "behaviour", "umap_x", "umap_y"],
};
const EXPORT_APPLICATION_ID = 1111573848; // 0x42414558 "BAEX" (Atlas contract 3.2)
// The workbook (docs/integration/behaviour-dataset.md section 3).
const SHEETS = ["Provenance", "Draws", "Samples", "Behaviours", "Transitions", "Cells", "Background"];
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
const CAP = 400;              // cells_cap (decision of 2026-12-08; Atlas 3.2)
const BACKGROUND_CAP = 2000;  // background_cap (P0-ANSWERS, atlas background; Atlas 3.2)
const ZIP_DATE = new Date(Date.UTC(1980, 0, 1, 0, 0, 0)); // every zip entry and the document's created/modified
const DOC_AUTHOR = "behaviour-dataset-v1";
const codePoint = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const table = (name, rows) => ({ columns: COLUMNS[name], rows: rows.map(r => COLUMNS[name].map(c => (r[c] === undefined ? null : r[c]))) });

// ------------------------------------------------------------------ deterministic random numbers (mulberry32, seed 0)
let sealed = false; // set before stage 2: the build may not draw a value
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    if (sealed) throw new Error("the build drew a random value: every value must come from bridge-input.json");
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
// The Atlas's rounding (Atlas contract 3.6): coordinates toFixed(3), measures toPrecision(4), -0 written as 0.
const coord = x => Number(x.toFixed(3)) + 0;
const sig4 = x => Number(x.toPrecision(4)) + 0;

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

// ================================================================== stage 1: the Admin snapshot and the Atlas pair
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
  const missing = { 8: [5], 13: [2], 17: [5], 19: [5] }[n] ?? [];
  const draws = [0, 2, 5].filter(d => !missing.includes(d)).map(day => ({ day, received_on: date(3, n + day) }));
  if (n === 13) draws.push({ day: null, received_on: date(4, 20) }); // a patient's undated draw after its numbered days
  return draws;
}
const key = (n, day) => `${pseudonymOf(n)}/${day ?? "-"}`;
// What the Atlas did with each draw (Atlas contract 1.6, 2.3, 2.4, 3.3). Keys: pseudonym/day or pseudonym/day/condition.
const COMPOSITE = new Set(["PX-11/0", "PX-16/0"]);    // also filmed in the registered composite LTB4+fMLP
const FILMED_ONE = new Set(["PX-12/0"]);              // filmed in Control only: filmed 1, exported 1
const PENDING = new Set(["PX-14/2"]);                 // TL0259 still pending: filmed 2, exported 1, condition_pending 1
const LOST_ALL = new Set(["PX-09/5"]);                // every filmed condition lost: status nothing, filmed 2 (ASTRA3-4)
const NOTHING_FILMED = new Set(["PX-17/2"]);          // no credited run yet: status nothing, filmed 0
const WITHHELD = new Set(["PX-15/2"]);                // token withheld: samples_differ (Atlas 1.2)
const OLDER_ISSUE = new Set(["PX-10/2"]);             // the Atlas rows carry an older issuance of the token (R2)
const MIXED = new Set(["PX-19/2"]);                   // groups_mixed: Diagnosis pending
const WINDOWS_UNKNOWN = new Set(["PX-18/5"]);         // window_settings_unknown on every row of the token (F5)
const BAD_STATE = new Set(["PX-16/2/TL0259"]);        // transitions_bad_state on one row
const NO_CLOCK = new Set(["PX-06/5/TL0259"]);         // minutes_unknown
const SPAN_CLOCK = new Set(["PX-17/0"]);              // minutes_span_clock_groups on both rows
const INFO = { "PX-07/0": { phago_runs: 2 }, "PX-11/2": { runs_not_visible: 1 } }; // information codes
const FORCED_CELLS = { // low samples (< 30), one with a single cell, three above the cap
  "PX-09/2/TL0259": 18, "PX-15/5/Control": 24, "PX-03/-/TL0259": 29, "PX-07/5/TL0259": 1,
  "PX-06/0/Control": 401, "PX-11/0/TL0259": 650, "PX-18/2/Control": 1001,
};
const MISSING_MEASURES = ["MeanAR3", "StdMinAxis"]; // not declared by the active atlas version (Atlas 3.4)
const CENTRE = { B1: [-4, 3], B2: [-1, -4], B3: [0, 0], B4: [4, 3], B5: [3, -3] };
const SPEED = { B1: 0.4, B2: 1.2, B3: 2.2, B4: 3.4, B5: 1.8 };
const STRAIGHT = { B1: 0.15, B2: 0.35, B3: 0.55, B4: 0.75, B5: 0.4 };
function measuresOf(b) { // synthetic per-track measures, rounded as the Atlas rounds them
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
  return Object.fromEntries(MEASURES.map((m, i) => [m, i === empty || MISSING_MEASURES.includes(m) ? null : sig4(v[m])]));
}

const patients = NUMBERS.map(n => ({ patient_id: uuid(), pseudonym: pseudonymOf(n), n }));
const visits = [];
const atlas = { tube_status: [], behaviour_token: [], tube_behaviour: [], behaviour_loss: [], transitions: [], cells: [] };
let nextTrackId = 1000;

// The Atlas side of one token: rows of both files for the conditions it exports, and its losses (Atlas 1.6 identity).
function atlasToken(tok, issue, n, day, spec) {
  const k = key(n, day);
  const losses = { ...(INFO[k] ?? {}) };
  const add = (reason, count = 1) => { losses[reason] = (losses[reason] ?? 0) + count; };
  let filmed = spec.conditions.length + spec.lost.length;
  if (spec.withheld) {
    add(spec.withheld);
    atlas.behaviour_token.push({ token: tok, issue, status: "withheld", group_label: null, conditions_filmed: filmed, conditions_exported: 0 });
  }
  const group = MIXED.has(k) ? "Diagnosis pending" : groupOf(n);
  if (MIXED.has(k)) add("groups_mixed");
  for (const reason of spec.lost) add(reason);
  let positionsAll = spec.lost.length + Object.values(INFO[k] ?? {}).reduce((x, y) => x + y, 0), moviesAll = spec.lost.length;
  if (spec.withheld) { positionsAll += spec.conditions.length; moviesAll += 1; } // its runs stay credited and counted (Atlas 1.2)
  const exported = spec.withheld ? [] : spec.conditions;
  const first = rand() < 0.3 ? "TL0259" : "Control"; // which condition was recorded first that day
  const offset = rand() < 0.25 ? int(5, 20) : 0;      // the subject's first recording that day can be another movie
  const gap = int(25, 70);
  for (const condition of exported) {
    const kc = `${k}/${condition}`;
    const cells = FORCED_CELLS[kc] ?? int(30, 100);
    const positions = int(1, 3);
    const movies = Math.min(positions, int(1, 2));
    positionsAll += positions; moviesAll += movies;
    let minutes = offset + (exported.length === 1 || condition === first ? 0 : gap);
    if (NO_CLOCK.has(kc)) { minutes = null; add("minutes_unknown"); }
    if (SPAN_CLOCK.has(k)) { minutes = null; add("minutes_span_clock_groups"); }
    const drift = (day ?? 1) / 5; // shares move towards B1 over the days (recovery); the drugs shift B4 to B2
    const shift = condition === "Control" ? [0, 0, 0, 0, 0] : condition === "TL0259" ? [0, 0.05, 0, -0.05, 0] : [0.03, 0.04, 0, -0.07, 0];
    const shares = BASE[groupOf(n)].map((s, i) => s + drift * [0.05, 0.01, 0, -0.03, -0.03][i] + shift[i]);
    const counts = countsOf(shares, cells);
    let transitions_status = "ok";
    if (WINDOWS_UNKNOWN.has(k)) { transitions_status = "missing"; add("window_settings_unknown"); }
    else if (BAD_STATE.has(kc)) { transitions_status = "missing"; add("transitions_bad_state"); }
    atlas.tube_behaviour.push({ token: tok, issue, condition, b1: counts[0], b2: counts[1], b3: counts[2], b4: counts[3], b5: counts[4],
      cells, movies, positions, minutes_since_first: minutes, transitions_status });
    if (transitions_status === "ok") for (let i = 0; i < 5; i++) { // window transitions: several windows per cell, staying likely
      const windows = counts[i] * int(3, 6);
      const moves = countsOf([1, 1, 1, 1], Math.round(windows * (1 - between(0.55, 0.8))));
      for (let j = 0; j < 5; j++) atlas.transitions.push({ token: tok, issue, condition, from_behaviour: B[i], to_behaviour: B[j],
        count: j === i ? windows - moves.reduce((x, y) => x + y, 0) : moves[j < i ? j : j - 1] });
    }
    // Every track of the row: behaviours shuffled, dealt to the positions; the Atlas id of track k of position p is
    // first + k * positions + p, so ordering by id interleaves the positions (Atlas 3.4: tracks by tracks.id).
    const all = counts.flatMap((c, i) => Array(c).fill(B[i]));
    for (let i = all.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [all[i], all[j]] = [all[j], all[i]]; }
    const perPosition = Array.from({ length: positions }, () => []);
    all.forEach(b => { perPosition[int(0, positions - 1)].push(b); });
    const firstId = nextTrackId;
    nextTrackId += positions * Math.max(...perPosition.map(t => t.length)) + 7;
    const tracks = perPosition.flatMap((list, p) => list.map((b, i) => ({ id: firstId + i * positions + p, b }))).sort((a, b) => a.id - b.id);
    evenSubsample(tracks, CAP).forEach((t, i) => {
      const [cx, cy] = CENTRE[t.b];
      const noMap = rand() < 0.005; // no map position: both coordinates NULL (Atlas 3.4, F6)
      atlas.cells.push({ token: tok, issue, condition, seq: i + 1, behaviour: t.b,
        umap_x: noMap ? null : coord(cx + 0.9 * normal()), umap_y: noMap ? null : coord(cy + 0.9 * normal()), ...measuresOf(t.b) });
    });
  }
  if (!spec.withheld) {
    const status = exported.length ? "exported" : "nothing";
    atlas.behaviour_token.push({ token: tok, issue, status, group_label: status === "exported" ? group : null, conditions_filmed: filmed, conditions_exported: exported.length });
  }
  for (const reason of REASONS) if (losses[reason]) atlas.behaviour_loss.push({ token: tok, issue, reason, n: losses[reason] });
  const pending = spec.lost.filter(r => r === "condition_pending").length, notEligible = spec.lost.filter(r => r === "condition_not_eligible").length;
  atlas.tube_status.push({ token: tok, issue, movies: moviesAll, positions: positionsAll, ready: positionsAll - pending - notEligible,
    pending, excluded: notEligible, sent_back: 0, to_review: 0 });
}
function specOf(n, day) {
  const k = key(n, day);
  if (NOTHING_FILMED.has(k)) return { conditions: [], lost: [] };
  if (LOST_ALL.has(k)) return { conditions: [], lost: ["zero_cells", "condition_not_eligible"] };
  if (WITHHELD.has(k)) return { conditions: ["Control", "TL0259"], lost: [], withheld: "samples_differ" };
  if (FILMED_ONE.has(k)) return { conditions: ["Control"], lost: [] };
  if (PENDING.has(k)) return { conditions: ["Control"], lost: ["condition_pending"] };
  return { conditions: ["Control", "TL0259", ...(COMPOSITE.has(k) ? ["LTB4+fMLP"] : [])], lost: [] };
}
const registeredOf = (n, day) => ["Vehicle", "TL0259", ...(COMPOSITE.has(key(n, day)) ? ["LTB4+fMLP"] : [])]; // admin.visit_condition (0065)
for (const p of patients) {
  for (const d of drawsOf(p.n)) {
    const visit = { visit_id: uuid(), patient_id: p.patient_id, day: d.day, received_on: d.received_on, tube_token: token(), tube_issue: uuid(),
      relation: p.n <= 5 ? "sample" : "order", state: "expected", excluded: false, conditions: registeredOf(p.n, d.day) };
    visits.push(visit);
    const issue = OLDER_ISSUE.has(key(p.n, d.day)) ? uuid() : visit.tube_issue;
    atlasToken(visit.tube_token, issue, p.n, d.day, specOf(p.n, d.day));
  }
}
// Visits the dataset must leave out, each with Atlas rows that are therefore never read.
const outside = [
  { n: 7, day: 9, relation: "other_study", state: "expected", excluded: false },     // a draw of another study's order
  { n: 8, day: null, relation: "none", state: "expected", excluded: false },         // a tube not split yet (no study)
  { n: 9, day: 7, relation: "order", state: "withdrawn", excluded: false },          // request removed (R7)
  { n: 11, day: 7, relation: "order", state: "expected", excluded: true },           // excluded from the Atlas (0055)
  { n: 12, day: 9, relation: "archived_order", state: "expected", excluded: false }, // reached only through an archived order
];
for (const o of outside) {
  const p = patients.find(x => x.n === o.n);
  const visit = { visit_id: uuid(), patient_id: p.patient_id, day: o.day, received_on: date(5, o.n), tube_token: token(), tube_issue: uuid(),
    relation: o.relation, state: o.state, excluded: o.excluded, conditions: registeredOf(o.n, o.day) };
  visits.push(visit);
  atlasToken(visit.tube_token, visit.tube_issue, o.n, o.day, specOf(o.n, o.day));
}
atlasToken(token(), uuid(), 3, 4, { conditions: ["Control"], lost: [] }); // a token the Admin does not know (R6)

// The atlas background as the Atlas exports it (Atlas 3.5): at most 2,000 cells already selected, seq 1-based.
const background = Array.from({ length: BACKGROUND_CAP }, (_, i) => {
  const b = B[int(0, 4)];
  const [cx, cy] = CENTRE[b];
  return { seq: i + 1, behaviour: b, umap_x: coord(cx + 1.3 * normal()), umap_y: coord(cy + 1.3 * normal()) };
});

const PUBLICATION_ID = hex(32); // 16 random bytes, lower-case hex (Atlas 2.0, 4.5)
const WRITTEN_AT = "2099-06-30T12:00:00.000Z";
const REGISTRY_REVISION = 4086000000123;
const byToken = rows => [...rows].sort((a, b) => codePoint(a.token, b.token));
const draft = {
  about: "Synthetic only. P3's inputs for the fixture. admin: a snapshot of study STD900 (relation: how the visit reaches the " +
    "study; order = visit.order_id is a live order of the study; sample = a live sample of a live order of the study points " +
    "at the visit; other_study, none and archived_order: it does not; conditions: admin.visit_condition of the visit). " +
    "bridge: the two Atlas files, each table as {columns, rows} with the columns of the Atlas contract 1.7 DDL in DDL order " +
    "(registry_status.sqlite: sections 2.1 and CONTRACT.md point 11; behaviour_export.sqlite: section 3.2).",
  admin: { study_code: "STD900", behaviour_version: 1, registry_revision: 4086000000000,
    patients: patients.map(({ patient_id, pseudonym }) => ({ patient_id, pseudonym })), visits },
  bridge: {
    registry_status: {
      meta: table("meta", [{ status_seq: 4211, written_at: WRITTEN_AT, registry_read_at: "2099-06-30T11:58:00.000Z", registry_revision: REGISTRY_REVISION }]),
      tube_status: table("tube_status", byToken(atlas.tube_status)),
      behaviour_meta: table("behaviour_meta", [{ id: 1, publication_id: PUBLICATION_ID, atlas_version: 3, min_cells: 30, failure: null }]),
      behaviour_token: table("behaviour_token", byToken(atlas.behaviour_token)),
      tube_behaviour: table("tube_behaviour", atlas.tube_behaviour),
      behaviour_loss: table("behaviour_loss", atlas.behaviour_loss),
    },
    behaviour_export: {
      application_id: EXPORT_APPLICATION_ID,
      meta: table("export_meta", [{ id: 1, publication_id: PUBLICATION_ID, written_at: WRITTEN_AT, atlas_version: 3, registry_revision: REGISTRY_REVISION,
        cells_cap: CAP, background_cap: BACKGROUND_CAP, background_status: "ok", window_frames: 5, smoothing: 1, measure_units: "voxel_frame",
        missing_measures: JSON.stringify(MISSING_MEASURES) }]),
      transitions: table("transitions", atlas.transitions),
      cells: table("cells", atlas.cells),
      atlas_background: table("atlas_background", background),
    },
  },
};
const inputText = JSON.stringify(draft) + "\n";

// ================================================================== stage 2: P3's build, from the frozen input only
sealed = true;
const input = JSON.parse(inputText);
const blocked = what => { throw new Error(`build blocked: ${what}`); }; // the build's blockers (behaviour-admin.md section 3)
const rowsOf = t => t.rows.map(r => Object.fromEntries(t.columns.map((c, i) => [c, r[i]])));
const one = t => { const rows = rowsOf(t); if (rows.length !== 1) blocked("a meta table without exactly one row"); return rows[0]; };
const RS = input.bridge.registry_status, EX = input.bridge.behaviour_export;
const statusMeta = one(RS.meta), behaviourMeta = one(RS.behaviour_meta), exportMeta = one(EX.meta);
// The pair (Atlas R5, R14; admin-atlas-bridge.md v1.7).
if (behaviourMeta.failure !== null) blocked("behaviour_meta.failure");
if (EX.application_id !== EXPORT_APPLICATION_ID) blocked("export application_id");
if (!/^[0-9a-f]{32}$/.test(behaviourMeta.publication_id) || behaviourMeta.publication_id !== exportMeta.publication_id) blocked("publication_id");
if (behaviourMeta.atlas_version !== exportMeta.atlas_version) blocked("atlas_version");
if (statusMeta.written_at !== exportMeta.written_at) blocked("written_at");
if (statusMeta.registry_revision === null || statusMeta.registry_revision !== exportMeta.registry_revision) blocked("registry_revision of the pair");
if (statusMeta.registry_revision < input.admin.registry_revision) blocked("the Atlas has not read the latest registry");
if (!Number.isInteger(behaviourMeta.min_cells) || behaviourMeta.min_cells < 1 || behaviourMeta.min_cells > 10000) blocked("min_cells"); // G2: 1 to 10,000
if (exportMeta.cells_cap !== CAP || exportMeta.background_cap !== BACKGROUND_CAP) blocked("caps");
if (exportMeta.smoothing !== 0 && exportMeta.smoothing !== 1) blocked("smoothing");
const missingMeasures = JSON.parse(exportMeta.missing_measures);
if (!Array.isArray(missingMeasures) || missingMeasures.some((m, i) => !MEASURES.includes(m) || (i && MEASURES.indexOf(missingMeasures[i - 1]) >= MEASURES.indexOf(m)))) blocked("missing_measures");
const backgroundRows = rowsOf(EX.atlas_background);
if ((exportMeta.background_status === "ok") !== (backgroundRows.length >= 1 && backgroundRows.length <= BACKGROUND_CAP) || backgroundRows.some((r, i) => r.seq !== i + 1)) blocked("background_status and the background rows");

const sameIssue = (a, b) => a.toLowerCase() === b.toLowerCase();
const tokenRows = rowsOf(RS.behaviour_token), behaviourRows = rowsOf(RS.tube_behaviour), lossRows = rowsOf(RS.behaviour_loss);
const transitionRows = rowsOf(EX.transitions), cellRowsIn = rowsOf(EX.cells);
const pseudonym = new Map(input.admin.patients.map(p => [p.patient_id, p.pseudonym]));
// Study inclusion (behaviour-admin.md section 3) and eligibility (expected, not excluded).
const included = input.admin.visits.filter(v => (v.relation === "order" || v.relation === "sample") && v.state === "expected" && !v.excluded);
const draws = included.map(v => {
  const t = tokenRows.find(x => x.token === v.tube_token && sameIssue(x.issue, v.tube_issue));
  const rows = t ? behaviourRows.filter(x => x.token === t.token && sameIssue(x.issue, t.issue)) : [];
  const losses = t ? lossRows.filter(x => x.token === t.token && sameIssue(x.issue, t.issue)) : [];
  if (!pseudonym.get(v.patient_id)) blocked("a visit without a pseudonym");
  if (t) { // the identities of Atlas 1.6 (R13)
    if (rows.length !== t.conditions_exported) blocked("conditions_exported");
    const lost = losses.filter(l => LOST.includes(l.reason)).reduce((x, l) => x + l.n, 0);
    if (t.status !== "withheld" && t.conditions_filmed - t.conditions_exported !== lost) blocked("filmed conditions not explained");
    for (const r of rows) {
      if (r.condition !== "Control" && !v.conditions.includes(r.condition)) blocked("a condition not registered for the visit");
      const tr = transitionRows.filter(x => x.token === r.token && x.condition === r.condition);
      if (tr.length !== (r.transitions_status === "ok" ? 25 : 0)) blocked("transition rows");
      const cs = cellRowsIn.filter(x => x.token === r.token && x.condition === r.condition);
      if (cs.length !== Math.min(r.cells, CAP) || cs.some((c, i) => c.seq !== i + 1)) blocked("cell rows");
    }
  }
  return { visit: v, patient: pseudonym.get(v.patient_id), token: t, rows, losses,
    status: t ? t.status : "nothing", filmed: t ? t.conditions_filmed : 0, exported: t ? t.conditions_exported : 0 };
});
const num = p => Number(p.slice(3));
const conditionOrder = (a, b) => (a === "Control" ? -1 : b === "Control" ? 1 : codePoint(a, b));
// draw_order: per patient, by day (numbered days ascending, undated after them), then reception date, then token.
const byPatient = new Map();
for (const d of draws) byPatient.set(d.patient, [...(byPatient.get(d.patient) ?? []), d]);
for (const list of byPatient.values()) {
  list.sort((a, b) => (a.visit.day ?? Infinity) - (b.visit.day ?? Infinity) || codePoint(a.visit.received_on, b.visit.received_on) || codePoint(a.visit.tube_token, b.visit.tube_token));
  list.forEach((d, i) => { d.draw_order = i + 1; });
  if (list.some((d, i) => i && d.visit.day !== null && d.visit.day === list[i - 1].visit.day)) blocked("two draws of one patient on one numbered day");
}
draws.sort((a, b) => num(a.patient) - num(b.patient) || a.draw_order - b.draw_order);
draws.forEach((d, i) => { d.draw_id = `DR${String(i + 1).padStart(3, "0")}`; });
const lossText = d => REASONS.filter(r => d.losses.some(l => l.reason === r)).map(r => `${r}:${d.losses.find(l => l.reason === r).n}`).join(",") || null;
const samples = [];
for (const d of draws) for (const r of [...d.rows].sort((a, b) => conditionOrder(a.condition, b.condition))) {
  samples.push({ sample_id: `S${String(samples.length + 1).padStart(3, "0")}`, d, r });
}
const groupOfDraw = d => (d.status === "exported" ? d.token.group_label : null);
const smoothingText = { 0: "off", 1: "on" }[exportMeta.smoothing]; // the workbook's encoding of the Atlas integer (section 3.1)

// ================================================================== 3. the workbook
const book = new ExcelJS.Workbook();
book.creator = DOC_AUTHOR;
book.lastModifiedBy = DOC_AUTHOR;
book.created = ZIP_DATE;
book.modified = ZIP_DATE;
const sheet = (name, rowsOut) => { const ws = book.addWorksheet(name); ws.addRow(HEADERS[name]); for (const row of rowsOut) ws.addRow(row); };
sheet("Provenance", [
  ["dataset_kind", "behaviour"], ["dataset_format", 1], ["study_code", input.admin.study_code], ["study_version", input.admin.behaviour_version],
  ["atlas_version", exportMeta.atlas_version], ["bridge_publication_id", exportMeta.publication_id], ["bridge_written_at", exportMeta.written_at],
  ["min_cells", behaviourMeta.min_cells], ["cells_per_sample_cap", exportMeta.cells_cap], ["background_cap", exportMeta.background_cap],
  ["background_status", exportMeta.background_status], ["window_frames", exportMeta.window_frames], ["smoothing", smoothingText],
  ["measure_units", exportMeta.measure_units], ["missing_measures", missingMeasures.length ? missingMeasures.join(",") : null],
]);
sheet("Draws", draws.map(d => [d.draw_id, d.draw_order, d.patient, groupOfDraw(d), d.visit.day, d.status, d.filmed, d.exported, lossText(d)]));
sheet("Samples", samples.map(({ sample_id, d, r }) => [sample_id, d.draw_id, d.draw_order, d.patient, groupOfDraw(d), d.visit.day, r.condition,
  r.positions, r.movies, r.cells, r.minutes_since_first, r.transitions_status]));
sheet("Behaviours", samples.map(({ sample_id, r }) => [sample_id, r.b1, r.b2, r.b3, r.b4, r.b5]));
sheet("Transitions", samples.flatMap(({ sample_id, r }) => transitionRows.filter(x => x.token === r.token && x.condition === r.condition)
  .sort((a, b) => B.indexOf(a.from_behaviour) - B.indexOf(b.from_behaviour) || B.indexOf(a.to_behaviour) - B.indexOf(b.to_behaviour))
  .map(x => [sample_id, x.from_behaviour, x.to_behaviour, x.count])));
const cellSheet = samples.flatMap(({ sample_id, r }) => cellRowsIn.filter(x => x.token === r.token && x.condition === r.condition)
  .sort((a, b) => a.seq - b.seq).map(c => [sample_id, c.seq, c.behaviour, c.umap_x, c.umap_y, ...MEASURES.map(m => c[m])]));
sheet("Cells", cellSheet);
sheet("Background", backgroundRows.map(r => [r.seq, r.behaviour, r.umap_x, r.umap_y]));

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
writeFileSync(join(here, "bridge-input.json"), inputText);
console.log(`${createHash("sha256").update(bytes).digest("hex")}  behaviour-dataset-v1.xlsx (${bytes.byteLength} bytes; ${draws.length} draws, ${samples.length} samples, ${cellSheet.length} cells, ${backgroundRows.length} background cells; bridge-input.json ${Buffer.byteLength(inputText)} bytes)`);
