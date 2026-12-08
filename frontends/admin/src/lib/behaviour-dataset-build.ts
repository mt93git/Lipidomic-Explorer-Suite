import "server-only";
import { createHash } from "node:crypto";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { ATLAS_STATUS_MAX_AGE_MS, parseZonedInstant } from "./atlas-status";
import { looksLikeRecordNumber } from "./atlas-file-name";
import { carriesCode, keysOf } from "./identifier-check";
import { pseudonymCollisions } from "./pseudonym";

// The behaviour dataset build (phase P3; docs/integration/behaviour-dataset.md is the workbook, behaviour-admin.md
// section 3 the build, admin-atlas-bridge.md "v1.7 behaviour" rules A1-A12 the reading of the bridge pair). From the
// Admin snapshot of one study (admin.behaviour_build_snapshot) and the bridge pair (data/atlas-behaviour.ts), ONE
// seven-sheet workbook, its frozen draw-to-visit manifest and the bridge facts the attestation binds. Pure: it reads
// nothing else, never the clock (the caller passes "now" for the freshness rule) and never a random source, so the
// same inputs give the same bytes (tests/fixtures/behaviour-dataset-v1: same sha256 as the fixture).
// Values are copied, never repaired: a value outside its Atlas 2.0 format blocks the build. Blocker messages name the
// sheet, the row, the visit (for the lab) and a check, never a condition text, a token or an Atlas message.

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
  behaviour_export: { application_id: number; meta: BridgeTable; transitions: BridgeTable; cells: BridgeTable; atlas_background: BridgeTable } | null;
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
const pad3 = (n: number) => String(n).padStart(3, "0");
const pseudonymNumber = (pseudonym: string) => Number(pseudonym.slice(3));

// The copy of exceljs's bytes, entry by entry in the same order, each with its date given explicitly (workbook section 8):
// nothing global changes, so concurrent builds cannot stamp each other.
async function withFixedEntryDates(buffer: ArrayBuffer | Uint8Array): Promise<Buffer> {
  const written = await JSZip.loadAsync(buffer);
  const out = new JSZip();
  for (const entry of Object.values(written.files)) {
    if (entry.dir) continue;
    out.file(entry.name, await entry.async("uint8array"), { date: FIXED_DATE, createFolders: false, binary: true });
  }
  return out.generateAsync({ type: "nodebuffer", compression: "DEFLATE", compressionOptions: { level: 6 }, platform: "DOS" });
}

const NOT_READY = "Behaviour export not ready; try again in a few minutes";
const empty = (blockers: string[], notes: string[] = []): BehaviourBuild => ({
  blockers, notes, bytes: null, sha256: null, sizeBytes: 0, manifest: [], manifestSha256: null, draws: 0, samples: 0, cells: 0, bridge: null,
});

// ---------------------------------------------------------------- the build

export async function buildBehaviourWorkbook(input: BehaviourBuildInput): Promise<BehaviourBuild> {
  const { admin, bridge, now } = input;
  const RS = bridge.registry_status, EX = bridge.behaviour_export;
  // A2: no behaviour tables, or a failure code.
  if (!RS.behaviour_meta) return empty(["Behaviour not published by the Atlas."]);
  const metaRows = rowsOf(RS.behaviour_meta), statusMetaRows = rowsOf(RS.meta);
  if (metaRows.length !== 1 || statusMetaRows.length !== 1) return empty([`${NOT_READY} (check: meta).`]);
  const behaviourMeta = metaRows[0], statusMeta = statusMetaRows[0];
  if (behaviourMeta.failure !== null) {
    const code = typeof behaviourMeta.failure === "string" && /^[a-z_]{1,40}$/.test(behaviourMeta.failure) ? behaviourMeta.failure : "unknown";
    return empty([`Behaviour data unavailable in the Atlas (${code}).`]);
  }
  // A3 (Atlas R3): the status file is fresh by the existing rule (missing, malformed, unzoned, future or older than 2 hours
  // is stale), in the canonical millisecond form.
  const writtenAt = text(statusMeta.written_at);
  const written = writtenAt && CANONICAL_INSTANT.test(writtenAt) ? parseZonedInstant(writtenAt) : null;
  if (written === null || written > now.getTime() || now.getTime() - written > ATLAS_STATUS_MAX_AGE_MS) return empty(["Atlas status unavailable: the status file is not fresh."]);
  // A3 (Atlas R5): the export pairs with it.
  if (!EX || !RS.behaviour_token || !RS.tube_behaviour || !RS.behaviour_loss) return empty([`${NOT_READY} (check: export).`]);
  const exportRows = rowsOf(EX.meta);
  if (exportRows.length !== 1) return empty([`${NOT_READY} (check: export meta).`]);
  const exportMeta = exportRows[0];
  const pair: [boolean, string][] = [
    [EX.application_id === EXPORT_APPLICATION_ID, "application_id"],
    [typeof behaviourMeta.publication_id === "string" && /^[0-9a-f]{32}$/.test(behaviourMeta.publication_id) && behaviourMeta.publication_id === exportMeta.publication_id, "publication_id"],
    [isInt(behaviourMeta.atlas_version, 1) && asNumber(behaviourMeta.atlas_version) === asNumber(exportMeta.atlas_version), "atlas_version"],
    [writtenAt === exportMeta.written_at, "written_at"],
  ];
  const failedPair = pair.find(([ok]) => !ok);
  if (failedPair) return empty([`${NOT_READY} (check: ${failedPair[1]}).`]);
  // A4: equal, not null, and at least the Admin's revision read in the build's own snapshot.
  const statusRevision = asNumber(statusMeta.registry_revision), exportRevision = asNumber(exportMeta.registry_revision);
  if (statusRevision === null || exportRevision === null || statusRevision !== exportRevision) return empty([`${NOT_READY} (check: registry_revision).`]);
  if (statusRevision < admin.registry_revision) return empty(["The Atlas has not read the latest registry yet; try again in a few minutes."]);
  // A10: the formats of the export meta (Atlas 2.0).
  const blockers: string[] = [];
  const formats: [boolean, string][] = [
    [isInt(behaviourMeta.min_cells, 1, 1000), "min_cells"],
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
  if (blockers.length) return empty(blockers.slice(0, 20));

  // ------------------------------------------------ the draws (behaviour-admin.md section 3; A5-A9)
  const tokenRows = rowsOf(RS.behaviour_token), behaviourRows = rowsOf(RS.tube_behaviour), lossRows = rowsOf(RS.behaviour_loss);
  const transitionRows = rowsOf(EX.transitions), cellRowsIn = rowsOf(EX.cells), statusRows = rowsOf(RS.tube_status);
  // A5 (Atlas R2, last sentence): every row of one token carries one issue in every table, or the pair is corrupt.
  const issueOf = new Map<string, string>();
  for (const row of [...statusRows, ...tokenRows, ...behaviourRows, ...lossRows, ...transitionRows, ...cellRowsIn]) {
    const token = text(row.token), issue = text(row.issue);
    if (!token || !issue || !ISSUE.test(issue)) return empty([`${NOT_READY} (check: token and issue).`]);
    const known = issueOf.get(token);
    if (known !== undefined && known !== issue.toLowerCase()) return empty([`${NOT_READY} (check: one issue per token).`]);
    issueOf.set(token, issue.toLowerCase());
  }
  const notes: string[] = [];
  const pseudonym = new Map(admin.patients.map(p => [p.patient_id, p.pseudonym]));
  const codeOf = new Map(admin.patients.map(p => [p.patient_id, p.code ?? null]));
  const visitName = (v: SnapshotVisit) => `${codeOf.get(v.patient_id) ?? pseudonym.get(v.patient_id) ?? "a patient"} ${v.day === null ? `(undated, received ${v.received_on ?? "?"})` : `D${v.day}`}`;
  const inStudy = admin.visits.filter(v => v.relation === "order" || v.relation === "sample");
  for (const v of inStudy) {
    if (v.state !== "expected") notes.push(`${visitName(v)} left out: ${v.reason === "archived" ? "patient or client archived" : "Atlas request withdrawn"}.`);
    else if (v.excluded) notes.push(`${visitName(v)} left out: excluded from the Atlas.`);
  }
  const included = inStudy.filter(v => v.state === "expected" && !v.excluded);
  // R6: tokens no visit holds are ignored and counted; a token of another study's visit is ignored silently.
  const known = new Set(admin.known_tokens ?? admin.visits.map(v => v.tube_token));
  const unknown = [...new Set(tokenRows.map(row => String(row.token)))].filter(token => !known.has(token)).length;
  if (unknown) notes.push(`${unknown} Atlas token${unknown === 1 ? "" : "s"} unknown to the Admin ignored.`);

  type Draw = { visit: SnapshotVisit; patient: string; token: Row | null; rows: Row[]; losses: Row[]; status: "exported" | "withheld" | "nothing"; filmed: number; exported: number; draw_order: number; draw_id: string };
  const draws: Draw[] = [];
  for (const v of included) {
    const name = visitName(v);
    const patient = pseudonym.get(v.patient_id);
    if (!patient || !/^PX-(0[1-9]|[1-9][0-9]+)$/.test(patient)) { blockers.push(`Draws: ${name} has no client pseudonym yet.`); continue; }
    const t = tokenRows.find(x => x.token === v.tube_token && sameIssue(x.issue, v.tube_issue)) ?? null;
    if (!t && tokenRows.some(x => x.token === v.tube_token)) notes.push(`${name}: the Atlas rows are for another issuance of the tube; the draw has nothing exported.`);
    else if (!t) notes.push(`${name}: not seen by the Atlas yet.`);
    if (v.day === null) notes.push(`${name}: no day yet (listed apart in Nexo, never on the day axis).`);
    const rows = t ? behaviourRows.filter(x => x.token === t.token && sameIssue(x.issue, t.issue)) : [];
    const losses = t ? lossRows.filter(x => x.token === t.token && sameIssue(x.issue, t.issue)) : [];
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
      for (const r of rows) {
        const condition = String(r.condition);
        const where = `Samples: ${name}, one condition`;
        if (condition !== "Control" && !v.conditions.includes(condition)) { blockers.push(`${where} is not registered for the visit (check: condition).`); continue; }
        if (!conditionGrammar(condition) || !conditionGuard(condition)) { blockers.push(`${where} fails the condition rules (check: condition_text).`); continue; }
        const b = BEHAVIOURS.map(k => r[k.toLowerCase()]);
        if (!b.every(x => isInt(x)) || !isInt(r.cells, 1) || b.reduce<number>((n, x) => n + asNumber(x)!, 0) !== asNumber(r.cells)
          || !isInt(r.positions, 1) || !isInt(r.movies, 1, asNumber(r.positions) ?? 0) || !(r.minutes_since_first === null || isInt(r.minutes_since_first))
          || !["ok", "missing"].includes(String(r.transitions_status))) { blockers.push(`${where}: a count is outside its format (check: samples).`); continue; }
        const tr = transitionRows.filter(x => x.token === r.token && sameIssue(x.issue, r.issue) && x.condition === r.condition);
        if (tr.length !== (r.transitions_status === "ok" ? 25 : 0) || tr.some(x => !BEHAVIOURS.includes(x.from_behaviour as never) || !BEHAVIOURS.includes(x.to_behaviour as never) || !isInt(x.count))
          || new Set(tr.map(x => `${x.from_behaviour}${x.to_behaviour}`)).size !== tr.length) { blockers.push(`Transitions: ${name}: the rows are incomplete (check: transitions_rows).`); continue; }
        const cs = cellRowsIn.filter(x => x.token === r.token && sameIssue(x.issue, r.issue) && x.condition === r.condition).sort((a, c) => asNumber(a.seq)! - asNumber(c.seq)!);
        if (cs.length !== Math.min(asNumber(r.cells)!, CELLS_CAP) || cs.some((c, i) => asNumber(c.seq) !== i + 1)) { blockers.push(`Cells: ${name}: the rows are incomplete (check: cells_rows).`); continue; }
        const badCell = cs.findIndex(c => !BEHAVIOURS.includes(c.behaviour as never) || (c.umap_x === null) !== (c.umap_y === null)
          || !roundedTo(c.umap_x, x => x.toFixed(3)) || !roundedTo(c.umap_y, x => x.toFixed(3))
          || MEASURES.some(m => !roundedTo(c[m], x => x.toPrecision(4)) || (missingMeasures.includes(m) && c[m] !== null)));
        if (badCell >= 0) blockers.push(`Cells: ${name}, cell ${badCell + 1}: a value outside the Atlas format (check: rounding, umap or measure).`);
      }
    }
    draws.push({ visit: v, patient, token: t, rows, losses, status, filmed: t ? asNumber(t.conditions_filmed)! : 0, exported: t ? asNumber(t.conditions_exported)! : 0, draw_order: 0, draw_id: "" });
  }
  // Pseudonym collisions with the client's own codes and terms (named by pseudonym only).
  const clientTexts = [...admin.patients.map(p => p.code ?? null), ...(admin.client_terms ?? [])];
  const collisions = pseudonymCollisions(draws.map(d => d.patient), clientTexts);
  if (collisions.length) blockers.push(`Draws: ${collisions.map(c => c.pseudonym).join(", ")} ${collisions.length === 1 ? "is" : "are"} also how this client writes a patient code or term of its own; change that code or term in Admin and build again (check: pseudonym collision).`);
  // Conditions against the client's codes and terms (workbook section 6, Admin only), on every unit.
  const keys = keysOf(clientTexts);
  for (const d of draws) for (const r of d.rows) {
    if (conditionUnits(String(r.condition)).some(unit => carriesCode(unit, keys, null))) blockers.push(`Samples: ${visitName(d.visit)}, one condition carries one of the client's patient codes or terms (check: condition_text).`);
  }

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
  if (blockers.length) return { ...empty(blockers, notes) };

  // ------------------------------------------------ the workbook
  const groupOfDraw = (d: Draw) => (d.status === "exported" ? String(d.token!.group_label) : null);
  const lossText = (d: Draw) => REASONS.filter(code => d.losses.some(l => l.reason === code)).map(code => `${code}:${asNumber(d.losses.find(l => l.reason === code)!.n)}`).join(",") || null;
  const transitionsOf = (r: Row) => transitionRows.filter(x => x.token === r.token && sameIssue(x.issue, r.issue) && x.condition === r.condition)
    .sort((a, b) => BEHAVIOURS.indexOf(a.from_behaviour as never) - BEHAVIOURS.indexOf(b.from_behaviour as never) || BEHAVIOURS.indexOf(a.to_behaviour as never) - BEHAVIOURS.indexOf(b.to_behaviour as never));
  const cellsOf = (r: Row) => cellRowsIn.filter(x => x.token === r.token && sameIssue(x.issue, r.issue) && x.condition === r.condition).sort((a, b) => asNumber(a.seq)! - asNumber(b.seq)!);
  const n = (value: BridgeValue) => asNumber(value);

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
  sheet("Transitions", samples.flatMap(({ sample_id, r }) => transitionsOf(r).map(x => [sample_id, String(x.from_behaviour), String(x.to_behaviour), n(x.count)])));
  const cellSheet = samples.flatMap(({ sample_id, r }) => cellsOf(r).map(c => [sample_id, n(c.seq), String(c.behaviour), n(c.umap_x), n(c.umap_y), ...MEASURES.map(m => n(c[m]))]));
  sheet("Cells", cellSheet);
  sheet("Background", backgroundRows.map(r => [n(r.seq), String(r.behaviour), n(r.umap_x), n(r.umap_y)]));
  const bytes = await withFixedEntryDates(await book.xlsx.writeBuffer({ zip: { compression: "STORE" } } as Partial<ExcelJS.XlsxWriteOptions>) as ArrayBuffer);
  if (bytes.byteLength >= MAX_BYTES) return empty(["The workbook is 80 MiB or more; it is never cut to fit (check: size)."], notes);

  // ------------------------------------------------ the frozen manifest (behaviour-admin.md sections 2 and 3)
  const manifest: ManifestEntry[] = draws.map(d => {
    const own = samples.filter(s => s.d === d);
    const values = {
      patient: d.patient, group: groupOfDraw(d), day: d.visit.day, status: d.status, conditions_filmed: d.filmed, conditions_exported: d.exported, losses: lossText(d),
      samples: Object.fromEntries(own.map(({ r }) => [String(r.condition), {
        positions: n(r.positions), movies: n(r.movies), cells: n(r.cells), minutes: n(r.minutes_since_first), transitions_status: String(r.transitions_status),
        behaviours: BEHAVIOURS.map(k => n(r[k.toLowerCase()])),
        transitions: transitionsOf(r).map(x => [String(x.from_behaviour), String(x.to_behaviour), n(x.count)]),
        cell_rows: cellsOf(r).map(c => [n(c.seq), String(c.behaviour), n(c.umap_x), n(c.umap_y), ...MEASURES.map(m => n(c[m]))]),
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
    draws: draws.length, samples: samples.length, cells: cellSheet.length,
    bridge: { publication_id: String(exportMeta.publication_id), written_at: String(exportMeta.written_at), atlas_version: n(exportMeta.atlas_version)!,
      bridge_registry_revision: statusRevision, admin_registry_revision: admin.registry_revision },
  };
}
