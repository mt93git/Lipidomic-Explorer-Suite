import { parsePatientId } from "@/lib/sample-label";

// Several draws match a pending tube: staff date it by hand with "Set day" on the patient page (0066, admin.set_visit_day).
export const SET_DAY_BY_HAND = "Several draws match the order's received date: set the tube's day on the patient page (Set day)";

// Reads the clinicians' workbook: a paste from Excel (tab-separated, header row) or the rows of an uploaded .xlsx (read
// in memory by clinical-workbook.ts). Patient rows "Yale-003" and draw rows "Yale-003-D5" may be mixed.
// PRIVACY BY DESIGN: the hospital workbook has PHI. Only the APPROVED allowlist leaves this parser, per patient
// pseudonym: disease category, diagnosis, age, sex, hospitalized, care level, died in hospital, days to discharge, and
// per draw its study day and collection time (time of day). The ED arrival, collection and discharge DATES are read
// only here, in memory, to count days from ED arrival (and to match a pending visit to its draw by the order's received
// date); they never leave this module, in any form. Every other column (MRN, names, birth dates, history, medications,
// race, ethnicity, notes…) is never read: only its header is reported, so the page can say which columns were
// ignored on purpose. Messages never quote a cell outside the allowlist. Ages above 89 are kept as 90 ("90 or older").

export type Cell = string | number | boolean | Date | null | undefined;
export type Sex = "female" | "male" | "other";
export type ClinicalDraw = { day: number; collection_time: string | null };
// snake_case, as admin.apply_clinical reads it.
export type ClinicalPatient = {
  patient: string; disease_category: string | null; diagnosis: string | null; age: number | null; sex: Sex | null;
  hospitalized: boolean | null; care_level: string | null; died_in_hospital: boolean | null; days_to_discharge: number | null;
  draws: ClinicalDraw[];
};
export type PatientField = Exclude<keyof ClinicalPatient, "patient" | "draws">;
// A visit received with "Day pending": the order's received date (YYYY-MM-DD, in memory only) and the days the patient
// already has, so a draw is only matched to a day still free.
export type PendingVisit = { visitId: string; patient: string; receivedOn: string | null; takenDays: number[] };
export type VisitDay = { visitId: string; patient: string; day: number };
export type ClinicalConflict = { patient: string; field: string; values?: string[]; message: string };
export type ClinicalSheet = {
  patients: ClinicalPatient[];
  visitDays: VisitDay[];
  ignoredColumns: string[];
  dateColumns: string[];
  conflicts: ClinicalConflict[];
  skippedRows: { row: number; reason: string }[];
  error?: string;
};

// The allowed fields and their header aliases. Adding one here is a privacy decision agreed with the clinicians.
// Notes in parentheses are dropped ("Hospitalized (Y/N)", "Disease Category (PI to adjudicate)"), also one cut off by the
// column width ("… level of care (0= not admitted, 1 = floor").
const headerKey = (header: string) => header.toLowerCase().replace(/\([^)]*(\)|$)/g, " ").replace(/[^a-z0-9]+/g, " ").trim();
const PATIENT_HEADERS = new Set(["patient id", "patient", "patientid", "subject id", "subject", "participant id", "participant", "pseudonym", "study id"]);
const PATIENT_FIELDS: Record<PatientField, string[]> = {
  disease_category: ["disease category", "diseasecategory", "disease group", "diagnosis category", "category"],
  diagnosis: ["diagnosis", "primary diagnosis", "final diagnosis", "dx"],
  age: ["age", "age years", "age y", "age at ed", "age at ed arrival", "age at enrollment"],
  sex: ["sex", "sex at birth", "biological sex"],
  hospitalized: ["hospitalized", "hospitalised", "admitted", "hospital admission", "admitted to hospital"],
  care_level: ["care level", "level of care", "highest level of care", "highest care level", "if admitted floor or higher level of care"],
  died_in_hospital: ["died in hospital", "in hospital death", "in hospital mortality", "hospital death", "death in hospital", "did patient die in hospital"],
  days_to_discharge: ["days to discharge", "length of stay", "length of stay days", "los", "los days"],
};
const DRAW_FIELDS = { draw_day: ["draw day", "study day", "day", "day of draw", "collection day"], collection_time: ["collection time", "draw time", "time of collection", "time of draw", "time of blood collection"] };
// Read in memory only, to count days; never in the output.
const DATE_FIELDS = {
  ed_date: ["ed date", "ed arrival", "ed arrival date", "ed visit date", "date of ed visit", "date of ed arrival", "ed presentation date", "date of ed presentation"],
  collection_date: ["collection date", "draw date", "date of collection", "date of draw", "collection date time", "collection datetime"],
  discharge_date: ["discharge date", "date of discharge", "hospital discharge date"],
};
type DrawField = keyof typeof DRAW_FIELDS;
type DateField = keyof typeof DATE_FIELDS;
type Column = { kind: "patient" } | { kind: "field"; field: PatientField } | { kind: "draw"; field: DrawField } | { kind: "date"; field: DateField };

// A collection date counts for a pending visit received this many days later at most (a tube travels a few days).
export const MATCH_WINDOW_DAYS = 7;
const DAY_MS = 86_400_000;
const EXCEL_EPOCH_OFFSET = 25_569; // Excel serial of 1970-01-01

// ---------------------------------------------------------------- paste

// Excel copies cells with tabs, newlines or quotes inside double quotes ("" for a quote); everything else is raw.
function readTsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false, i = 0;
  const endCell = () => { row.push(cell); cell = ""; };
  while (i < text.length) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') { cell += '"'; i += 2; continue; }
      if (char === '"') quoted = false; else cell += char;
    } else if (char === '"' && cell === "") quoted = true;
    else if (char === "\t") endCell();
    else if (char === "\n" || char === "\r") { endCell(); rows.push(row); row = []; if (char === "\r" && text[i + 1] === "\n") i++; }
    else cell += char;
    i++;
  }
  if (cell !== "" || row.length) { endCell(); rows.push(row); }
  return rows;
}

// ---------------------------------------------------------------- cell readers

const clean = (value: Cell) => (value === null || value === undefined || value instanceof Date ? "" : String(value)).replace(/\s+/g, " ").trim();
const blankCell = (value: Cell) => value === null || value === undefined || (typeof value === "string" && !value.trim());
const DATE_SHAPED = /\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}/;
type Read<T> = { ok: true; value: T | null } | { ok: false; reason: string };
const ok = <T>(value: T | null): Read<T> => ({ ok: true, value });
const bad = <T>(reason: string): Read<T> => ({ ok: false, reason });

function readText(value: Cell, max: number): Read<string> {
  if (value instanceof Date) return bad("is a date, not kept");
  const text = clean(value);
  if (!text) return ok(null);
  if (DATE_SHAPED.test(text)) return bad("looks like a date, not kept");
  return text.length > max ? bad(`is longer than ${max} characters`) : ok(text);
}
function readAge(value: Cell): Read<number> {
  if (blankCell(value)) return ok(null);
  const text = clean(value);
  if (/^(?:>\s*89|90\s*\+|≥\s*90)$/.test(text)) return ok(90);
  const n = typeof value === "number" ? value : /^\d{1,3}(?:\.\d+)?$/.test(text) ? Number(text) : NaN;
  return Number.isFinite(n) && n >= 0 && n < 130 ? ok(Math.min(Math.floor(n), 90)) : bad("is not an age in years");
}
function readSex(value: Cell): Read<Sex> {
  const text = clean(value).toLowerCase();
  if (!text || ["unknown", "u", "not recorded", "na", "n/a"].includes(text)) return ok(null);
  if (["f", "female", "woman"].includes(text)) return ok("female");
  if (["m", "male", "man"].includes(text)) return ok("male");
  if (["other", "o", "x", "intersex"].includes(text)) return ok("other");
  return bad("is not female, male or other");
}
// The workbook codes the level of care 0 = not admitted, 1 = floor, 2 = above floor; text is kept as written.
const CARE_CODES: Record<string, string> = { "0": "Not admitted", "1": "Floor", "2": "Above floor" };
function readCareLevel(value: Cell): Read<string> {
  const code = typeof value === "number" ? String(value) : clean(value);
  return code in CARE_CODES ? ok(CARE_CODES[code]) : readText(value, 80);
}
function readYesNo(value: Cell): Read<boolean> {
  if (typeof value === "boolean") return ok(value);
  const text = clean(value).toLowerCase();
  if (!text || ["unknown", "na", "n/a"].includes(text)) return ok(null);
  if (["yes", "y", "true", "1"].includes(text)) return ok(true);
  if (["no", "n", "false", "0"].includes(text)) return ok(false);
  return bad("is not yes or no");
}
function readCount(value: Cell, min: number, max: number): Read<number> {
  if (blankCell(value)) return ok(null);
  const text = clean(value).replace(/^(?:day|d)\s*/i, "");
  const n = typeof value === "number" ? value : /^-?\d+$/.test(text) ? Number(text) : NaN;
  return Number.isInteger(n) && n >= min && n <= max ? ok(n) : bad("is not a whole number of days");
}
const hhmm = (hours: number, minutes: number) => `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
function readTime(value: Cell): Read<string> {
  if (blankCell(value)) return ok(null);
  if (value instanceof Date) return ok(hhmm(value.getUTCHours(), value.getUTCMinutes())); // Excel time cells: 1899-12-30Thh:mm Z
  if (typeof value === "number" && value >= 0 && value < 1) { const minutes = Math.round(value * 1440) % 1440; return ok(hhmm(Math.floor(minutes / 60), minutes % 60)); }
  const text = clean(value).toLowerCase();
  const m = text.match(/^(\d{1,2})(?::?(\d{2}))?(?::\d{2})?\s*(am|pm)?$/);
  if (!m || (m[2] === undefined && !m[3] && m[1].length < 3)) return bad("is not a time of day");
  let hours = Number(m[1]); const minutes = Number(m[2] ?? 0);
  if (m[3]) { if (hours < 1 || hours > 12) return bad("is not a time of day"); hours = (hours % 12) + (m[3] === "pm" ? 12 : 0); }
  return hours <= 23 && minutes <= 59 ? ok(hhmm(hours, minutes)) : bad("is not a time of day");
}
// A date (and its time of day, when it has one) as a day number, in memory only. Text dates are read as the hospital
// writes them: 2026-01-05, 1/5/2026 or 1/5/26 (month first), optionally followed by a time.
type MemoryDate = { day: number; time: string | null };
function readDate(value: Cell): MemoryDate | null | "bad" {
  if (blankCell(value)) return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return "bad";
    const time = value.getUTCHours() || value.getUTCMinutes() ? hhmm(value.getUTCHours(), value.getUTCMinutes()) : null;
    return { day: Math.floor(value.getTime() / DAY_MS), time };
  }
  if (typeof value === "number") return value > 1 ? { day: Math.floor(value) - EXCEL_EPOCH_OFFSET, time: value % 1 ? (readTime(value % 1) as { value: string }).value : null } : "bad";
  const text = clean(value);
  const iso = text.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T](.+))?$/);
  const us = text.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})(?:[ T](.+))?$/);
  const parts = iso ? [Number(iso[1]), Number(iso[2]), Number(iso[3]), iso[4]] as const
    : us ? [us[3].length === 2 ? 2000 + Number(us[3]) : Number(us[3]), Number(us[1]), Number(us[2]), us[4]] as const : null;
  if (!parts) return "bad";
  const [year, month, dayOfMonth, rest] = parts;
  const ms = Date.UTC(year, month - 1, dayOfMonth);
  const check = new Date(ms);
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== dayOfMonth) return "bad";
  const time = rest ? readTime(rest) : ok<string>(null);
  return { day: ms / DAY_MS, time: time.ok ? time.value : null };
}
const dayOf = (isoDate: string | null) => {
  const m = isoDate?.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / DAY_MS : null;
};

// ---------------------------------------------------------------- the sheet

type DrawRow = { row: number; idDay: number | null; drawDay: number | null; collected: MemoryDate | null; time: string | null };
type PatientRows = { values: Map<PatientField, unknown[]>; ed: number[]; discharge: number[]; draws: DrawRow[] };
const same = (a: unknown, b: unknown) => typeof a === "string" && typeof b === "string" ? a.toLowerCase() === b.toLowerCase() : a === b;
const shown = (value: unknown) => typeof value === "boolean" ? (value ? "yes" : "no") : String(value);

function columnOf(header: string): Column | null {
  const key = headerKey(header);
  if (PATIENT_HEADERS.has(key)) return { kind: "patient" };
  for (const [field, aliases] of Object.entries(PATIENT_FIELDS)) if (aliases.includes(key)) return { kind: "field", field: field as PatientField };
  for (const [field, aliases] of Object.entries(DRAW_FIELDS)) if (aliases.includes(key)) return { kind: "draw", field: field as DrawField };
  for (const [field, aliases] of Object.entries(DATE_FIELDS)) if (aliases.includes(key)) return { kind: "date", field: field as DateField };
  return null;
}

function readField(field: PatientField, value: Cell): Read<unknown> {
  switch (field) {
    case "disease_category": return readText(value, 120);
    case "diagnosis": return readText(value, 120);
    case "care_level": return readCareLevel(value);
    case "age": return readAge(value);
    case "sex": return readSex(value);
    case "hospitalized": case "died_in_hospital": return readYesNo(value);
    case "days_to_discharge": return readCount(value, 0, 3650);
  }
}

// One key for a patient across the workbook and the Admin, as the Behaviour Atlas matches them: the letters without
// case and the number without leading zeros, whatever separates them (Yale30, Yale-030 and "yale 30" are one patient).
export function patientKey(code: string): string {
  const match = code.trim().match(/^([A-Za-z]+)[\s._-]*0*(\d+)$/);
  return match ? `${match[1].toLowerCase()}-${match[2]}` : code.trim().toLowerCase();
}

// The hospital workbook numbers its first cohort 1, 2, 3...; the Admin and the Behaviour Atlas call those patients P-1,
// P-2, P-3. Only a whole number of one to four digits is read this way: a longer one could be a record number and
// stays unread, like any other cell that is not a pseudonym.
export const NUMBER_ONLY_PREFIX = "P";
const numberOnlyPatient = (id: string): { patient: string; day?: number } | null =>
  /^\d{1,4}$/.test(id) ? { patient: `${NUMBER_ONLY_PREFIX}-${Number(id)}` } : null;

export function parseClinicalSheet(input: string | Cell[][], options: { pending?: PendingVisit[] } = {}): ClinicalSheet {
  const empty: ClinicalSheet = { patients: [], visitDays: [], ignoredColumns: [], dateColumns: [], conflicts: [], skippedRows: [] };
  const table: Cell[][] = typeof input === "string" ? readTsv(input) : input;
  const blank = (row: Cell[]) => !row.some(cell => !blankCell(cell));
  const headerIndex = table.findIndex(row => !blank(row));
  if (headerIndex < 0) return { ...empty, error: "The workbook is empty: it needs the header row and the rows below it." };
  const header = table[headerIndex].map(cell => cell instanceof Date ? "" : clean(cell));
  const rows = table.slice(headerIndex + 1);

  const columns = new Map<number, Column>();
  const taken = new Set<string>();
  const ignoredColumns: string[] = [];
  const dateColumns: string[] = [];
  header.forEach((cell, index) => {
    const column = columnOf(cell);
    const name = column ? (column.kind === "patient" ? "patient" : column.field) : "";
    if (column && !taken.has(name)) { taken.add(name); columns.set(index, column); if (column.kind === "date") dateColumns.push(cell); }
    else ignoredColumns.push(cell || `Unnamed column ${index + 1}`);
  });
  const patientColumn = [...columns].find(([, column]) => column.kind === "patient")?.[0];
  if (patientColumn === undefined) return { ...empty, error: "No Patient ID column: the header row needs a column named Patient ID." };

  // Rows are numbered as in Excel (the header is its own row).
  const byPatient = new Map<string, PatientRows>();
  // One patient written two ways in the workbook (Yale30, Yale-030) is one patient here, under its first spelling.
  const spellings = new Map<string, string>();
  const skippedRows: ClinicalSheet["skippedRows"] = [];
  const conflicts: ClinicalConflict[] = [];
  rows.forEach((row, index) => {
    if (blank(row)) return;
    const excelRow = headerIndex + index + 2;
    const id = clean(row[patientColumn]);
    const read = id ? parsePatientId(id) ?? numberOnlyPatient(id) : null;
    const parsed = read ? { ...read, patient: spellings.get(patientKey(read.patient)) ?? read.patient } : null;
    if (parsed && !spellings.has(patientKey(parsed.patient))) spellings.set(patientKey(parsed.patient), parsed.patient);
    // The ID is shown only when it is shaped like a pseudonym prefix: a name or an MRN in this column is not quoted.
    if (!parsed) { skippedRows.push({ row: excelRow, reason: id ? "The Patient ID is not a pseudonym like Yale-003" : "No Patient ID" }); return; }
    const entry: PatientRows = byPatient.get(parsed.patient) ?? { values: new Map(), ed: [], discharge: [], draws: [] };
    byPatient.set(parsed.patient, entry);
    const draw: DrawRow = { row: excelRow, idDay: parsed.day ?? null, drawDay: null, collected: null, time: null };
    for (const [index, column] of columns) {
      const value = row[index];
      if (column.kind === "field") {
        const read = readField(column.field, value);
        if (!read.ok) { skippedRows.push({ row: excelRow, reason: `${header[index]} ${read.reason}` }); continue; }
        if (read.value === null) continue;
        const seen = entry.values.get(column.field) ?? [];
        if (!seen.some(item => same(item, read.value))) seen.push(read.value);
        entry.values.set(column.field, seen);
      } else if (column.kind === "draw") {
        const read = column.field === "draw_day" ? readCount(value, -99999, 99999) : readTime(value);
        if (!read.ok) { skippedRows.push({ row: excelRow, reason: `${header[index]} ${read.reason}` }); continue; }
        if (column.field === "draw_day") draw.drawDay = read.value as number | null; else draw.time = read.value as string | null;
      } else if (column.kind === "date") {
        const read = readDate(value);
        if (read === "bad") { skippedRows.push({ row: excelRow, reason: `${header[index]} is not a date` }); continue; }
        if (!read) continue;
        if (column.field === "ed_date" && !entry.ed.includes(read.day)) entry.ed.push(read.day);
        if (column.field === "discharge_date" && !entry.discharge.includes(read.day)) entry.discharge.push(read.day);
        if (column.field === "collection_date") draw.collected = read;
      }
    }
    if (draw.idDay !== null || draw.drawDay !== null || draw.collected || draw.time) entry.draws.push(draw);
  });

  const patients: ClinicalPatient[] = [];
  const memoryDraws = new Map<string, { day: number; collectedDay: number | null }[]>();
  for (const [patient, entry] of byPatient) {
    const value = <T>(field: PatientField): T | null => {
      const seen = entry.values.get(field) ?? [];
      if (seen.length > 1) conflicts.push({ patient, field, values: seen.map(shown), message: `${seen.length} different values in the workbook` });
      return seen.length === 1 ? seen[0] as T : null;
    };
    const ed = entry.ed.length === 1 ? entry.ed[0] : null;
    if (entry.ed.length > 1) conflicts.push({ patient, field: "ED date", message: "The ED arrival date differs between rows: days from ED cannot be counted" });
    let daysToDischarge = value<number>("days_to_discharge");
    if (ed !== null && entry.discharge.length === 1) {
      const counted = entry.discharge[0] - ed;
      if (counted < 0 || counted > 3650) conflicts.push({ patient, field: "days_to_discharge", message: "The discharge date is before the ED arrival date" });
      else if (daysToDischarge === null && !(entry.values.get("days_to_discharge")?.length)) daysToDischarge = counted;
      else if (daysToDischarge !== null && daysToDischarge !== counted) { conflicts.push({ patient, field: "days_to_discharge", message: "The Days to discharge column and the dates disagree" }); daysToDischarge = null; }
    }

    // Each draw's day: the Draw day column, the -D of its ID and the days from ED to collection must agree.
    const draws = new Map<number, ClinicalDraw>();
    const inMemory: { day: number; collectedDay: number | null }[] = [];
    for (const draw of entry.draws) {
      const counted = ed !== null && draw.collected ? draw.collected.day - ed : null;
      // The study day written by the clinicians (Draw day column or the ID's -D) wins; the days counted from ED arrival
      // only fill a draw that has neither (a late-evening arrival makes D0 fall on the next calendar day).
      const written = [...new Set([draw.drawDay, draw.idDay].filter((day): day is number => day !== null))];
      const candidates = written.length ? written : counted !== null ? [counted] : [];
      if (candidates.length > 1) { conflicts.push({ patient, field: "draw day", message: `Row ${draw.row}: the Draw day column and the ID disagree` }); continue; }
      // No day yet (no Draw day, no -D, no ED arrival date): not a conflict, the workbook just has not given it yet.
      if (!candidates.length) continue;
      const day = candidates[0];
      const time = draw.time ?? draw.collected?.time ?? null;
      const known = draws.get(day);
      if (known && known.collection_time && time && known.collection_time !== time) {
        conflicts.push({ patient, field: "collection_time", values: [known.collection_time, time], message: `Two collection times for day ${day}` });
        draws.set(day, { day, collection_time: null });
      } else if (!known || (!known.collection_time && time)) draws.set(day, { day, collection_time: time });
      inMemory.push({ day, collectedDay: draw.collected?.day ?? null });
    }
    memoryDraws.set(patientKey(patient), inMemory);
    patients.push({
      patient,
      disease_category: value("disease_category"), diagnosis: value("diagnosis"), age: value("age"), sex: value("sex"),
      hospitalized: value("hospitalized"), care_level: value("care_level"), died_in_hospital: value("died_in_hospital"), days_to_discharge: daysToDischarge,
      draws: [...draws.values()].sort((a, b) => a.day - b.day),
    });
  }

  // A pending visit gets the day of the one draw of its patient collected 0 to MATCH_WINDOW_DAYS days before its
  // order was received, with a day the patient does not have yet. Two candidates, or two visits on one draw: conflict.
  const visitDays: VisitDay[] = [];
  const claimed = new Map<string, VisitDay[]>();
  for (const visit of options.pending ?? []) {
    const received = dayOf(visit.receivedOn);
    if (received === null) continue;
    const candidates = [...new Set((memoryDraws.get(patientKey(visit.patient)) ?? [])
      .filter(draw => draw.collectedDay !== null && received - draw.collectedDay >= 0 && received - draw.collectedDay <= MATCH_WINDOW_DAYS && !visit.takenDays.includes(draw.day))
      .map(draw => draw.day))];
    if (candidates.length > 1) { conflicts.push({ patient: visit.patient, field: "visit day", values: candidates.map(String), message: SET_DAY_BY_HAND }); continue; }
    if (candidates.length === 1) {
      const key = `${patientKey(visit.patient)} ${candidates[0]}`;
      claimed.set(key, [...(claimed.get(key) ?? []), { visitId: visit.visitId, patient: visit.patient, day: candidates[0] }]);
    }
  }
  for (const [, list] of claimed) {
    if (list.length === 1) visitDays.push(list[0]);
    else conflicts.push({ patient: list[0].patient, field: "visit day", values: [String(list[0].day)], message: `${list.length} pending visits match the same draw` });
  }

  return { patients, visitDays, ignoredColumns, dateColumns, conflicts, skippedRows };
}

// ---------------------------------------------------------------- the preview against the study

// What the study has now: each patient's stored fields and its visits (day null = pending).
export type StoredPatient = Omit<ClinicalPatient, "patient" | "draws"> & { code: string; complete: boolean; visits: { id: string; day: number | null; collection_time: string | null }[] };
export type ApplyRow = ClinicalPatient & { visit_days: { visit_id: string; day: number }[] };
export type ClinicalPreview = {
  patientsUpdated: number; visitsDated: number; timesSet: number; complete: number;
  conflicts: ClinicalConflict[]; unknownPatients: string[];
  ignoredColumns: string[]; dateColumns: string[]; skippedRows: ClinicalSheet["skippedRows"];
  rows: ApplyRow[];
};
export const PATIENT_FIELD_NAMES: Record<PatientField, string> = {
  disease_category: "Disease category", diagnosis: "Diagnosis", age: "Age", sex: "Sex", hospitalized: "Hospitalized",
  care_level: "Care level", died_in_hospital: "Died in hospital", days_to_discharge: "Days to discharge",
};
const FIELD_LIST = Object.keys(PATIENT_FIELD_NAMES) as PatientField[];

// Complete: every field known; died in hospital and days to discharge only matter for a hospitalized patient.
// Same rule as admin.patient_clinical_complete (0045).
export function clinicalComplete(p: Omit<ClinicalPatient, "patient" | "draws">): boolean {
  return p.disease_category !== null && p.diagnosis !== null && p.age !== null && p.sex !== null && p.hospitalized !== null && p.care_level !== null
    && (!p.hospitalized || (p.died_in_hospital !== null && p.days_to_discharge !== null));
}

// What admin.apply_clinical will do (it only fills empty values; a different stored value is a conflict), counted
// the same way, plus the rows to send. Patients not in the study are listed, never created.
export function planClinicalImport(sheet: ClinicalSheet, stored: readonly StoredPatient[]): ClinicalPreview {
  // The workbook's own conflicts name a known patient with its stored spelling (SYN-002, not the parser's Syn-002).
  // The stored patient a workbook ID names: the same code ignoring case, else the only stored patient with the same
  // letters and number (Yale30 is Yale-030, 19 is P-19). Two stored patients that differ only in padding: no guess.
  const alike = new Map<string, StoredPatient[]>();
  for (const patient of stored) alike.set(patientKey(patient.code), [...(alike.get(patientKey(patient.code)) ?? []), patient]);
  const storedFor = (name: string): StoredPatient | undefined => {
    const exact = stored.find(item => item.code.toLowerCase() === name.toLowerCase());
    const sameKey = alike.get(patientKey(name)) ?? [];
    return exact ?? (sameKey.length === 1 ? sameKey[0] : undefined);
  };
  const conflicts = sheet.conflicts.map(item => ({ ...item, patient: storedFor(item.patient)?.code ?? item.patient }));
  const unknownPatients: string[] = [];
  const rows: ApplyRow[] = [];
  let patientsUpdated = 0, timesSet = 0, complete = 0;
  const dated = new Set(sheet.visitDays.map(item => item.visitId));
  for (const row of sheet.patients) {
    const current = storedFor(row.patient);
    if (!current) { unknownPatients.push(row.patient); continue; }
    const merged = { ...current };
    let changed = false;
    for (const field of FIELD_LIST) {
      const next = row[field], now = current[field];
      if (next === null) continue;
      if (now === null) { (merged as Record<PatientField, unknown>)[field] = next; changed = true; }
      else if (!same(now, next)) conflicts.push({ patient: current.code, field, values: [shown(now), shown(next)], message: "The workbook differs from what is stored: kept as stored" });
    }
    if (changed) patientsUpdated++;
    if (!current.complete && clinicalComplete(merged)) complete++;
    const visitDays = sheet.visitDays.filter(item => item.patient.toLowerCase() === current.code.toLowerCase());
    const days = new Map(current.visits.map(visit => [visit.day, visit]));
    for (const item of visitDays) days.set(item.day, { id: item.visitId, day: item.day, collection_time: null });
    for (const draw of row.draws) {
      const visit = days.get(draw.day);
      if (!visit || !draw.collection_time) continue;
      if (!visit.collection_time) timesSet++;
      else if (visit.collection_time !== draw.collection_time) conflicts.push({ patient: current.code, field: "collection_time", values: [visit.collection_time, draw.collection_time], message: `Day ${draw.day}: the workbook differs from what is stored: kept as stored` });
    }
    rows.push({ ...row, patient: current.code, visit_days: visitDays.map(item => ({ visit_id: item.visitId, day: item.day })) });
  }
  return {
    patientsUpdated, visitsDated: dated.size, timesSet, complete, conflicts, unknownPatients,
    ignoredColumns: sheet.ignoredColumns, dateColumns: sheet.dateColumns, skippedRows: sheet.skippedRows, rows,
  };
}

// "3 patients updated, 2 visits get a day, 1 conflict".
export function previewSummary(preview: Pick<ClinicalPreview, "patientsUpdated" | "visitsDated" | "conflicts">): string {
  const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
  return `${n(preview.patientsUpdated, "patient updated", "patients updated")}, ${n(preview.visitsDated, "visit gets a day", "visits get a day")}, ${n(preview.conflicts.length, "conflict", "conflicts")}`;
}

// The rows an Apply sends back from the page, read again field by field: only the allowlist, each value re-checked as
// the parser reads it (anything else in the request is dropped before it can reach the database).
export function applyRowsFrom(input: unknown): ApplyRow[] | null {
  if (!Array.isArray(input) || input.length > 5000) return null;
  const rows: ApplyRow[] = [];
  for (const item of input) {
    if (!item || typeof item !== "object") return null;
    const source = item as Record<string, unknown>;
    const id = typeof source.patient === "string" ? parsePatientId(source.patient) : null;
    if (!id || id.day !== undefined) return null;
    const pick = <T>(field: PatientField, read: (value: Cell) => Read<T>): T | null => {
      const value = source[field];
      if (value !== null && value !== undefined && typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") return null;
      const result = read(value as Cell);
      return result.ok ? result.value : null;
    };
    const list = (value: unknown) => Array.isArray(value) ? value.slice(0, 500).filter((entry): entry is Record<string, unknown> => !!entry && typeof entry === "object") : [];
    rows.push({
      patient: id.patient,
      disease_category: pick("disease_category", value => readText(value, 120)), diagnosis: pick("diagnosis", value => readText(value, 120)),
      age: pick("age", readAge), sex: pick("sex", readSex), hospitalized: pick("hospitalized", readYesNo),
      care_level: pick("care_level", value => readText(value, 80)), died_in_hospital: pick("died_in_hospital", readYesNo),
      days_to_discharge: pick("days_to_discharge", value => readCount(value, 0, 3650)),
      draws: list(source.draws).flatMap(draw => {
        const day = typeof draw.day === "number" && Number.isInteger(draw.day) && Math.abs(draw.day) <= 99999 ? draw.day : null;
        const time = typeof draw.collection_time === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(draw.collection_time) ? draw.collection_time : null;
        return day === null ? [] : [{ day, collection_time: time }];
      }),
      visit_days: list(source.visit_days).flatMap(visit => {
        const day = typeof visit.day === "number" && Number.isInteger(visit.day) && Math.abs(visit.day) <= 99999 ? visit.day : null;
        const visitId = typeof visit.visit_id === "string" && /^[0-9a-zA-Z-]{1,64}$/.test(visit.visit_id) ? visit.visit_id : null;
        return day === null || visitId === null ? [] : [{ visit_id: visitId, day }];
      }),
    });
  }
  return rows;
}
