// The checks the sample registry runs on every paste: column matching, errors that block saving and warnings with
// suggested fixes. Pure: no React, no server imports. Presentation only; nothing here changes a computed value.
import { columns, emptyDraft, fieldForHeader, isCanonicalHeader, parseVolume, pasteLines, type SampleDraft, type SampleField } from "./samples";

export type Mapping = (SampleField | null)[];
export type ReadPaste = { headers: string[] | null; cells: string[][]; mapping: Mapping };

const labelOf = (field: SampleField) => columns.find(column => column.field === field)?.label ?? field;

// First header to claim a column gets it; a later repeat is left unused.
export function matchColumns(headers: string[]): Mapping {
  const seen = new Set<SampleField>();
  return headers.map(header => {
    const field = fieldForHeader(header);
    if (!field || seen.has(field)) return null;
    seen.add(field);
    return field;
  });
}

// The matches worth telling the operator about: a header that was not already the column's own name.
export function columnMatches(headers: string[], mapping: Mapping): { from: string; to: SampleField }[] {
  return headers.flatMap((from, index) => { const to = mapping[index]; return to && !isCanonicalHeader(from, to) ? [{ from, to }] : []; });
}

// A first row is a header when its first cell, or at least two of its cells, name one of our columns. Without a
// header the cells are read in the grid's column order.
export function readPaste(text: string): ReadPaste {
  const lines = pasteLines(text);
  if (!lines.length) return { headers: null, cells: [], mapping: [] };
  const first = lines[0];
  const known = first.filter(cell => fieldForHeader(cell)).length;
  if (fieldForHeader(first[0]) || known >= 2) return { headers: first, cells: lines.slice(1), mapping: matchColumns(first) };
  const width = Math.max(...lines.map(cells => cells.length));
  return { headers: null, cells: lines, mapping: Array.from({ length: width }, (_, index) => columns[index]?.field ?? null) };
}

export function draftFromCells(line: string[], mapping: Mapping): SampleDraft {
  const draft = emptyDraft();
  line.forEach((cell, index) => { const field = mapping[index]; if (field) draft[field] = cell; });
  return draft;
}

export const rowsFromPaste = (cells: string[][], mapping: Mapping): SampleDraft[] => cells.map(line => draftFromCells(line, mapping)).filter(draft => Object.values(draft).some(Boolean));

// ---------------------------------------------------------------- checks

export type Severity = "error" | "warning";
// row null: the issue is about a whole column. fix: the value a warning suggests, only when it is unambiguous.
export type CheckIssue = { severity: Severity; row: number | null; field: SampleField; message: string; fix?: string };
// A sample the order already has, seen as whose sample it is and when: its PatientTerm and TimePointTerm.
// matrix and replicate tell apart the several samples drawn from one blood draw (plasma, neutrophils…) and their replicates.
export type PatientTimePair = { patient: string | null; timePoint: string | null; matrix?: string | null; replicate?: string | null };
export type CheckOptions = { existingNames?: string[]; existingPairs?: PatientTimePair[]; manifest?: string[] | null };

// The six columns Nexo reads from the Metadata sheet.
export const metadataFields: SampleField[] = ["full_name", "group1_term", "group2_term", "replicate_term", "patient_term", "time_point_term"];
const groupFields: SampleField[] = ["group1_term", "group2_term"];

const isNA = (value: string) => /^n\/?a$/i.test(value.trim());
// A real term: written and not NA.
const isReal = (value: string | null | undefined): value is string => !!value?.trim() && !isNA(value);
const part = (text: string | null | undefined) => (text ?? "").trim().toLowerCase();
const pairKey = (patient: string, timePoint: string, matrix?: string | null, replicate?: string | null) =>
  `${patient.trim()}\u0000${timePoint.trim()}\u0000${isNA(part(matrix)) ? "" : part(matrix)}\u0000${isNA(part(replicate)) ? "" : part(replicate)}`;
const normalLabel = (value: string) => value.trim().toLowerCase().replace(/[\s_-]+/g, " ");

function distance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    previous = current;
  }
  return previous[b.length];
}

// "Apoptotic cel" and "Apoptotic cells", "WT" and "wt": a likely typo. "Dose1" and "Dose2" are two levels, not a typo.
export function nearDuplicate(a: string, b: string): boolean {
  const x = normalLabel(a);
  const y = normalLabel(b);
  if (a.trim() === b.trim()) return false;
  if (x === y) return true;
  if (x.replace(/\d+/g, "#") === y.replace(/\d+/g, "#")) return false;
  const longest = Math.max(x.length, y.length);
  return Math.min(x.length, y.length) >= 4 && distance(x, y) <= Math.max(1, Math.floor(longest / 6));
}

// The day a time point label names, when it looks like one: "D7", "Day 7", "d07", "day_7" and a plain "7" all give 7.
// prefixed is false for a plain number, which alone does not say it counts days.
export function dayLabel(label: string): { day: number; prefixed: boolean } | null {
  const match = /^(d|days?)?[\s_.-]*(\d+)$/i.exec(label.trim());
  return match ? { day: Number(match[2]), prefixed: !!match[1] } : null;
}

// Where a time point label sits in time, to find a list's earliest one. A unit gives hours; T1, V2 or a plain number
// are steps of their own kind; a baseline label comes before everything. null: not a time point we can place.
type TimePlace = { at: number; unit: number | null; kind: string };
const hoursPer: Record<string, number> = { min: 1 / 60, mins: 1 / 60, minute: 1 / 60, minutes: 1 / 60, h: 1, hr: 1, hrs: 1, hour: 1, hours: 1, d: 24, day: 24, days: 24, w: 168, wk: 168, wks: 168, week: 168, weeks: 168, m: 730, mo: 730, month: 730, months: 730, y: 8760, yr: 8760, year: 8760, years: 8760 };
const stepKinds = new Set(["", "t", "tp", "v", "visit"]);
function timePlace(label: string): TimePlace | "baseline" | null {
  const text = label.trim().toLowerCase();
  if (/^(baseline|bl|pre|pre[\s_-]?(op|treatment|dose)|screening)$/.test(text)) return "baseline";
  const match = /^([a-z]*)[\s_.-]*(\d+(?:[.,]\d+)?)[\s_.-]*([a-z]*)$/.exec(text);
  if (!match || (match[1] && match[3])) return null;
  const kind = match[1] || match[3];
  const at = Number(match[2].replace(",", "."));
  if (Object.hasOwn(hoursPer, kind)) return { at: at * hoursPer[kind], unit: hoursPer[kind], kind: "time" };
  return stepKinds.has(kind) ? { at, unit: null, kind } : null;
}

// Each label's place in time, comparable across the list, or null when the labels cannot be ordered together (an
// unknown label, T and V steps mixed, steps mixed with units). Plain numbers take the unit when only one is used.
export function timeOrder(labels: string[]): Map<string, number> | null {
  const places = new Map<string, TimePlace | "baseline" | null>(labels.map(label => [label, timePlace(label)]));
  if ([...places.values()].includes(null)) return null;
  const placed = [...places.values()].filter((place): place is TimePlace => place !== null && place !== "baseline");
  const steps = new Set(placed.filter(place => place.unit === null).map(place => place.kind));
  const units = new Set(placed.flatMap(place => place.unit === null ? [] : [place.unit]));
  if (steps.size > 1 || (steps.size === 1 && units.size > 0 && !(steps.has("") && units.size === 1))) return null;
  const plainUnit = units.size === 1 ? [...units][0] : 1;
  return new Map([...places].map(([label, place]) => [label, place === "baseline" ? -Infinity : place!.unit === null && place!.kind === "" ? place!.at * plainUnit : place!.at]));
}

// The replicate set a FullName belongs to: AC_2h_R3 → AC_2h, Ctrl_1 → Ctrl.
export const fullNameStem = (name: string) => name.trim().replace(/[_\-. ]*(?:rep|r)?\d+$/i, "");

const severityRank: Record<Severity, number> = { error: 0, warning: 1 };
const fieldRank = (field: SampleField) => columns.findIndex(column => column.field === field);

export function checkSamples(drafts: SampleDraft[], options: CheckOptions = {}): CheckIssue[] {
  const issues: CheckIssue[] = [];
  if (!drafts.length) return issues;
  const value = (row: number, field: SampleField) => drafts[row][field].trim();

  // FullName: present, unique in the list (the later row is the one to fix) and not already registered.
  const registered = new Set((options.existingNames ?? []).map(name => name.trim()));
  const firstRow = new Map<string, number>();
  drafts.forEach((_, row) => {
    const name = value(row, "full_name");
    if (!name) issues.push({ severity: "error", row, field: "full_name", message: "FullName is empty. Every sample needs one." });
    else if (registered.has(name)) issues.push({ severity: "error", row, field: "full_name", message: `FullName ${name} is already registered in this order. Nexo matches samples by FullName.` });
    else if (firstRow.has(name)) issues.push({ severity: "error", row, field: "full_name", message: `FullName ${name} is already used. Nexo matches samples by FullName.` });
    if (name && !firstRow.has(name)) firstRow.set(name, row);
  });

  // A Metadata column no row fills is a column the paste did not bring.
  for (const field of metadataFields.slice(1)) {
    if (drafts.every((_, row) => !value(row, field))) issues.push({ severity: "error", row: null, field, message: `${labelOf(field)} column is missing. Nexo needs the six Metadata columns: map a pasted column to it, or write NA where it does not apply.` });
  }

  // A time-course design (some row has a real time point) needs every TimePointTerm; NA says there is none.
  if (drafts.some((_, row) => value(row, "time_point_term") && !isNA(value(row, "time_point_term")))) {
    drafts.forEach((_, row) => { if (!value(row, "time_point_term")) issues.push({ severity: "error", row, field: "time_point_term", message: "TimePointTerm is empty in a time-course design. Write NA only if there is none." }); });
  }

  // Follow-up: one sample per patient, time point, sample type (matrix) and replicate, in the list (the later row is
  // the one to fix) and in the order. One blood draw gives several samples (plasma, neutrophils…): those differ by matrix.
  const registeredPairs = new Set((options.existingPairs ?? []).flatMap(({ patient, timePoint, matrix, replicate }) => isReal(patient) && isReal(timePoint) ? [pairKey(patient, timePoint, matrix, replicate)] : []));
  const seenPairs = new Set<string>();
  drafts.forEach((_, row) => {
    const patient = value(row, "patient_term");
    const timePoint = value(row, "time_point_term");
    if (!isReal(patient) || !isReal(timePoint)) return;
    const matrix = value(row, "matrix"), replicate = value(row, "replicate_term");
    const key = pairKey(patient, timePoint, matrix, replicate);
    const what = `${matrix && !isNA(matrix) ? `${matrix} sample` : "sample"}${replicate && !isNA(replicate) ? ` (replicate ${replicate})` : ""}`;
    if (registeredPairs.has(key)) issues.push({ severity: "error", row, field: "patient_term", message: `Patient ${patient} already has a registered ${what} at time point ${timePoint} in this order.` });
    else if (seenPairs.has(key)) issues.push({ severity: "error", row, field: "patient_term", message: `Patient ${patient} already has a ${what} at time point ${timePoint}. Samples from one draw need a different Matrix or ReplicateTerm.` });
    seenPairs.add(key);
  });

  // A follow-up design (several real time points, some row naming a patient) needs to know whose each sample is.
  // NA throughout is a list of samples taken once each (cells, animals), not a follow-up.
  const timePoints = new Set(drafts.map((_, row) => value(row, "time_point_term")).filter(isReal));
  if (timePoints.size > 1) {
    const patientWritten = drafts.some((_, row) => value(row, "patient_term"));
    const followsPatients = drafts.some((_, row) => isReal(value(row, "patient_term")));
    drafts.forEach((_, row) => {
      if (!isReal(value(row, "time_point_term"))) return;
      const patient = value(row, "patient_term");
      if (!patient && patientWritten) issues.push({ severity: "error", row, field: "patient_term", message: "PatientTerm is empty and the list has several time points. Write whose sample it is, or NA if the samples do not follow patients." });
      else if (patient && isNA(patient) && followsPatients) issues.push({ severity: "error", row, field: "patient_term", message: "PatientTerm is NA in a follow-up design. Write whose sample it is: other rows follow patients over time." });
    });
  }

  const manifest = (options.manifest ?? []).map(id => id.trim().toLowerCase()).filter(Boolean);
  if (manifest.length) {
    const listed = new Set(manifest);
    drafts.forEach((_, row) => {
      const id = value(row, "client_sample_id");
      if (!id) issues.push({ severity: "error", row, field: "client_sample_id", message: "Client ID is empty, so it cannot be matched to the client's manifest." });
      else if (!listed.has(id.toLowerCase())) issues.push({ severity: "error", row, field: "client_sample_id", message: `Client ID ${id} is not in the client's manifest.` });
    });
  }

  drafts.forEach((draft, row) => {
    if (draft.volume_ul.trim() && parseVolume(draft.volume_ul) === null) issues.push({ severity: "error", row, field: "volume_ul", message: "Volume must be a number of µL, 0 or more." });
  });

  // Group labels: near-duplicates (the rarer spelling is flagged, the commoner one suggested) and terms used once.
  for (const field of groupFields) {
    const counts = new Map<string, number>();
    drafts.forEach((_, row) => { const term = value(row, field); if (term && !isNA(term)) counts.set(term, (counts.get(term) ?? 0) + 1); });
    const flagged = new Map<string, { like: string; fix?: string }>();
    for (const [term, count] of counts) {
      const near = [...counts].filter(([other, otherCount]) => other !== term && otherCount >= count && nearDuplicate(term, other)).sort((a, b) => b[1] - a[1]);
      if (!near.length) continue;
      const commoner = near.filter(([, otherCount]) => otherCount > count);
      flagged.set(term, { like: near[0][0], fix: commoner.length === 1 && near.length === 1 ? commoner[0][0] : undefined });
    }
    drafts.forEach((_, row) => {
      const term = value(row, field);
      const near = flagged.get(term);
      if (near) { issues.push({ severity: "warning", row, field, message: `"${term}" looks like "${near.like}"`, ...(near.fix ? { fix: near.fix } : {}) }); return; }
      if (counts.get(term) !== 1) return;
      // The other replicates of this sample (same FullName stem) agreeing on one value make that value the fix.
      const name = value(row, "full_name");
      const stem = fullNameStem(name);
      const siblings = stem && stem !== name ? drafts.flatMap((_, other) => other !== row && fullNameStem(value(other, "full_name")) === stem ? [value(other, field)] : []) : [];
      const agreed = new Set(siblings);
      const fix = siblings.length >= 2 && agreed.size === 1 && siblings[0] && siblings[0] !== term ? siblings[0] : undefined;
      issues.push({ severity: "warning", row, field, message: `${labelOf(field)} "${term}" appears once`, ...(fix ? { fix } : {}) });
    });
  }

  // Day labels written several ways for one day ("D7", "Day 7", "7"): the rarer spellings are flagged and the commonest
  // one suggested; a tie for the commonest is flagged without a fix.
  const timeCounts = new Map<string, number>();
  drafts.forEach((_, row) => { const term = value(row, "time_point_term"); if (isReal(term)) timeCounts.set(term, (timeCounts.get(term) ?? 0) + 1); });
  const spellings = new Map<number, { term: string; count: number; prefixed: boolean }[]>();
  for (const [term, count] of timeCounts) {
    const label = dayLabel(term);
    if (label) spellings.set(label.day, [...(spellings.get(label.day) ?? []), { term, count, prefixed: label.prefixed }]);
  }
  const daySpelling = new Map<string, { like: string; fix?: string }>();
  for (const terms of spellings.values()) {
    if (terms.length < 2 || !terms.some(term => term.prefixed)) continue;
    const sorted = [...terms].sort((a, b) => b.count - a.count);
    const leaders = sorted.filter(term => term.count === sorted[0].count);
    for (const { term } of sorted) {
      if (leaders.length === 1 && term === leaders[0].term) continue;
      const like = sorted.find(other => other.term !== term)!.term;
      daySpelling.set(term, { like, fix: leaders.length === 1 ? leaders[0].term : undefined });
    }
  }
  drafts.forEach((_, row) => {
    const term = value(row, "time_point_term");
    const near = daySpelling.get(term);
    if (near) issues.push({ severity: "warning", row, field: "time_point_term", message: `"${term}" looks like "${near.like}"`, ...(near.fix ? { fix: near.fix } : {}) });
  });

  // Follow-up with 2+ time points: a followed patient without a sample at the list's earliest time point likely misses its
  // baseline. One warning per patient, on its first row; a baseline registered earlier in the order counts.
  const order = timePoints.size > 1 ? timeOrder([...timePoints]) : null;
  if (order) {
    const earliest = Math.min(...order.values());
    const earliestLabel = drafts.map((_, row) => value(row, "time_point_term")).find(term => order.get(term) === earliest)!;
    const atBaseline = new Set((options.existingPairs ?? []).flatMap(({ patient, timePoint }) => {
      if (!isReal(patient) || !isReal(timePoint)) return [];
      const pair = timeOrder([timePoint.trim(), earliestLabel]);
      return pair && pair.get(timePoint.trim()) === pair.get(earliestLabel) ? [patient.trim()] : [];
    }));
    const firstRowOf = new Map<string, number>();
    drafts.forEach((_, row) => {
      const patient = value(row, "patient_term");
      const timePoint = value(row, "time_point_term");
      if (!isReal(patient) || !isReal(timePoint)) return;
      if (!firstRowOf.has(patient)) firstRowOf.set(patient, row);
      if (order.get(timePoint) === earliest) atBaseline.add(patient);
    });
    // Only when some patient is followed (seen at 2+ time points); one sample per patient is not a follow-up.
    const followed = [...firstRowOf.keys()].some(patient => new Set(drafts.flatMap((_, row) => value(row, "patient_term") === patient && isReal(value(row, "time_point_term")) ? [order.get(value(row, "time_point_term"))] : [])).size > 1);
    if (followed) for (const [patient, row] of firstRowOf) {
      if (!atBaseline.has(patient)) issues.push({ severity: "warning", row, field: "time_point_term", message: `Patient ${patient} has no sample at the earliest time point, ${earliestLabel} (missing baseline?)` });
    }
  }

  const levels = new Set(drafts.map((_, row) => value(row, "group1_term")).filter(term => term && !isNA(term)));
  const group1Filled = drafts.some((_, row) => value(row, "group1_term"));
  if (group1Filled && levels.size < 2) issues.push({ severity: "warning", row: null, field: "group1_term", message: levels.size ? `Group1Term has only one level (${[...levels][0]}). A comparison needs at least 2.` : "Group1Term has no level: every row is NA. A comparison needs at least 2." });

  return issues.map((issue, order) => ({ issue, order })).sort((a, b) =>
    severityRank[a.issue.severity] - severityRank[b.issue.severity] || (a.issue.row ?? -1) - (b.issue.row ?? -1) || fieldRank(a.issue.field) - fieldRank(b.issue.field) || a.order - b.order,
  ).map(({ issue }) => issue);
}

// ---------------------------------------------------------------- what the screen shows

export type Fix = { field: SampleField; value: string };
export type CheckItem = { severity: Severity; row: number | null; text: string; fixes: Fix[] };
export type CheckSummary = { validRows: number[]; errors: number; warnings: number; items: CheckItem[] };

// One line per row and severity, as the "Fix before saving" list reads; column-wide issues first.
export function summarizeChecks(drafts: SampleDraft[], issues: CheckIssue[]): CheckSummary {
  const errorRows = new Set(issues.flatMap(issue => issue.severity === "error" && issue.row !== null ? [issue.row] : []));
  const items: CheckItem[] = [];
  for (const severity of ["error", "warning"] as const) {
    const ofSeverity = issues.filter(issue => issue.severity === severity);
    for (const issue of ofSeverity.filter(issue => issue.row === null)) items.push({ severity, row: null, text: issue.message, fixes: [] });
    const rows = [...new Set(ofSeverity.flatMap(issue => issue.row === null ? [] : [issue.row]))].sort((a, b) => a - b);
    for (const row of rows) {
      const own = ofSeverity.filter(issue => issue.row === row);
      const joined = severity === "error" ? own.map(issue => issue.message).join(" ") : `${own.map(issue => issue.message).join("; ")}.`;
      items.push({ severity, row, text: `Row ${row + 1}: ${joined}`, fixes: own.flatMap(issue => issue.fix === undefined ? [] : [{ field: issue.field, value: issue.fix }]) });
    }
  }
  return {
    validRows: drafts.flatMap((_, row) => errorRows.has(row) ? [] : [row]),
    errors: items.filter(item => item.severity === "error").length,
    warnings: items.filter(item => item.severity === "warning").length,
    items,
  };
}

// The suggested fixes of one row (or of every row), applied to a copy of the list.
export function applyFixes(drafts: SampleDraft[], issues: CheckIssue[], row?: number): SampleDraft[] {
  const next = drafts.map(draft => ({ ...draft }));
  for (const issue of issues) {
    if (issue.fix === undefined || issue.row === null || (row !== undefined && issue.row !== row)) continue;
    next[issue.row][issue.field] = issue.fix;
  }
  return next;
}
