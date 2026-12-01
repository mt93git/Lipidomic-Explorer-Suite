import "server-only";
import { createHash } from "node:crypto";
import ExcelJS from "exceljs";
import type { Cell } from "./clinical-sheet";

// The clinicians' .xlsx, read in memory: the bytes come from an upload (or from the RTX browser for the hourly sync,
// lib/workbook-cdp.ts) and are dropped after reading; nothing is written to disk, the database, storage or a log. Only the
// cell values go to parseClinicalSheet, which keeps the approved allowlist. Of the file itself only its SHA-256 is kept
// (admin.clinical_workbook), to tell whether it changed.
export const MAX_WORKBOOK_BYTES = 5 * 1024 * 1024;
const MAX_ROWS = 5000;
const MAX_COLUMNS = 200;
const PATIENT_HEADER = /^(patient( ?id)?|subject( id)?|participant( id)?|pseudonym|study id)$/i;

export const sha256 = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");

function cellValue(value: ExcelJS.CellValue): Cell {
  if (value === null || value === undefined) return null;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean" || value instanceof Date) return value;
  if ("richText" in value) return value.richText.map(part => part.text).join("");
  if ("result" in value) return value.result === undefined ? null : cellValue(value.result as ExcelJS.CellValue);
  if ("text" in value && typeof value.text === "string") return value.text;
  return null; // errors and anything else: empty
}

// The rows of the sheet that has a Patient ID header in its first ten rows (else the first sheet), as plain cells.
// max: 5 MB for an upload; the sync allows the 20 MB its page script accepts.
export async function readWorkbookTable(bytes: Uint8Array, max = MAX_WORKBOOK_BYTES): Promise<Cell[][]> {
  if (bytes.byteLength > max) throw new Error(`The workbook must be ${max / 1024 / 1024} MB at most.`);
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(Buffer.from(bytes) as unknown as ExcelJS.Buffer);
  } catch {
    throw new Error("This file is not an Excel workbook (.xlsx).");
  }
  const table = (sheet: ExcelJS.Worksheet) => {
    const rows: Cell[][] = [];
    const last = Math.min(sheet.rowCount, MAX_ROWS);
    const width = Math.min(sheet.columnCount, MAX_COLUMNS);
    for (let r = 1; r <= last; r++) {
      const row = sheet.getRow(r);
      rows.push(Array.from({ length: width }, (_, c) => cellValue(row.getCell(c + 1).value)));
    }
    return rows;
  };
  const sheets = workbook.worksheets;
  if (!sheets.length) throw new Error("The workbook has no sheet.");
  for (const sheet of sheets) {
    const rows = table(sheet);
    if (rows.slice(0, 10).some(row => row.some(cell => typeof cell === "string" && PATIENT_HEADER.test(cell.trim())))) return rows;
  }
  return table(sheets[0]);
}
