// Breaks the fixture on purpose, one way at a time, and checks that check.mjs refuses each copy with the expected check
// code and never prints the text that was put in (reader errors never echo cell values: contract section 7). Synthetic
// values only. Run from the repository root, after `npm ci` in packages/admin-ingest:
//   node tests/fixtures/behaviour-dataset-v1/check-mutations.mjs
// Writes its copies to a new temporary directory and removes it.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(join(here, "../../../packages/admin-ingest/package.json"));
const ExcelJS = require("exceljs");
const JSZip = require("jszip");
const FIXED = new Date(Date.UTC(1980, 0, 1));
const original = readFileSync(join(here, "behaviour-dataset-v1.xlsx"));

async function repack(buffer, extra = {}) { // the fixture's own packaging, so only the intended failure shows
  const written = await JSZip.loadAsync(buffer);
  const out = new JSZip();
  for (const e of Object.values(written.files)) if (!e.dir) out.file(e.name, await e.async("uint8array"), { date: FIXED, createFolders: false });
  for (const [name, text] of Object.entries(extra)) out.file(name, text, { date: FIXED, createFolders: false });
  return out.generateAsync({ type: "nodebuffer", compression: "DEFLATE", compressionOptions: { level: 6 } });
}
async function edit(change) {
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(original);
  await change(book);
  book.created = FIXED; book.modified = FIXED;
  return repack(await book.xlsx.writeBuffer());
}
const SAMPLES = ["sample_id", "draw_id", "draw_order", "patient", "group", "day", "condition", "positions", "movies", "cells",
  "minutes_since_first_recording", "transitions_status"];
const DRAWS = ["draw_id", "draw_order", "patient", "group", "day", "status", "conditions_filmed", "conditions_exported", "losses"];
const KEYS = ["dataset_kind", "dataset_format", "study_code", "study_version", "atlas_version", "bridge_publication_id",
  "bridge_written_at", "min_cells", "cells_per_sample_cap", "background_cap", "background_status", "window_frames", "smoothing",
  "measure_units", "missing_measures"];
const setSample = (row, column, value) => book => { book.getWorksheet("Samples").getRow(row).getCell(SAMPLES.indexOf(column) + 1).value = value; };
const setProvenance = (key, value) => book => { book.getWorksheet("Provenance").getRow(KEYS.indexOf(key) + 2).getCell(2).value = value; };
// The Draws row that satisfies a test, and one of its cells.
function drawRow(book, test) {
  const ws = book.getWorksheet("Draws");
  let found = null;
  ws.eachRow((row, r) => { if (r > 1 && !found) { const d = Object.fromEntries(DRAWS.map((h, i) => [h, row.getCell(i + 1).value])); if (test(d)) found = { row, d }; } });
  return found;
}
const setDraw = (test, column, value) => book => { drawRow(book, test).row.getCell(DRAWS.indexOf(column) + 1).value = value; };
async function zipEdit(name, change) {
  const zip = await JSZip.loadAsync(original);
  zip.file(name, change(await zip.file(name).async("string")));
  return repack(await zip.generateAsync({ type: "nodebuffer" }));
}

const cases = [
  // Reader checks of round 2, on the seven-sheet layout.
  ["condition_text", "Zz4471923", () => edit(setSample(2, "condition", "Zz4471923"))],
  ["condition", "Zz-901.nd2", () => edit(setSample(2, "condition", "Zz-901.nd2"))],
  ["condition_text", "01Mar2099", () => edit(setSample(2, "condition", "01Mar2099"))],
  ["patient", "Zz-901", () => edit(setDraw(d => d.draw_id === "DR001", "patient", "Zz-901"))],
  ["group", "Zz group", () => edit(setDraw(d => d.status === "exported", "group", "Zz group"))],
  ["day_duplicate", null, () => edit(book => { // a second draw of one patient on a numbered day it already has
    const d2 = drawRow(book, d => d.day === 2 && d.draw_order === 2);
    d2.row.getCell(DRAWS.indexOf("day") + 1).value = 0;
  })],
  ["dataset_format_unsupported", null, () => edit(setProvenance("dataset_format", 2))],
  ["metadata", "Zz-901 2099-03-01", () => zipEdit("docProps/core.xml", xml => xml.replace("<dc:title></dc:title>", "<dc:title>Zz-901 2099-03-01</dc:title>"))],
  ["package_part", "Zz-901", async () => repack(original, { "docProps/custom.xml": "<Properties><property name=\"Zz-901\"/></Properties>" })],
  ["transitions_rows", null, () => edit(book => { book.getWorksheet("Transitions").spliceRows(2, 25); })], // an ok sample loses its 25 rows
  ["cells", null, () => edit(setSample(2, "cells", 0))],
  ["provenance_value", "2099-06-30T12:00:00Z", () => edit(setProvenance("bridge_written_at", "2099-06-30T12:00:00Z"))],
  // Final fix: the Atlas contract 1.7 formats (F1), conditions (F2), Draws (F4), bounds (F6), background (F7).
  ["provenance_value", "0f1e2d3c-4b5a-4968-8776-655443322110", () => edit(setProvenance("bridge_publication_id", "0f1e2d3c-4b5a-4968-8776-655443322110"))],
  ["provenance_value", null, () => edit(setProvenance("smoothing", 1))],
  ["provenance_value", null, () => edit(setProvenance("min_cells", 10001))], // G2: 1 to 10,000
  ["provenance_value", null, () => edit(setProvenance("window_frames", 4))],
  ["background_rows", null, () => edit(setProvenance("background_status", "withheld"))],
  ["conditions_filmed", null, () => edit(setDraw(d => d.status === "exported", "conditions_filmed", 100))],
  ["losses", "spans_samples", () => edit(setDraw(d => d.status === "withheld", "losses", "spans_samples:1"))],
  ["losses_identity", null, () => edit(setDraw(d => d.status === "nothing" && d.conditions_filmed === 2, "losses", null))],
  ["conditions_exported", null, () => edit(setDraw(d => d.status === "nothing" && d.conditions_filmed === 2, "conditions_exported", 1))],
  ["unknown_draw", null, () => edit(book => { // a sample that points at a withheld draw
    setSample(2, "draw_id", drawRow(book, d => d.status === "withheld").d.draw_id)(book);
  })],
  ["umap", null, () => edit(book => { book.getWorksheet("Cells").getRow(2).getCell(5).value = null; })], // one coordinate alone
  ["condition", "10+50", () => edit(setSample(2, "condition", "10+50"))],
  ["condition", "LTB4++fMLP", () => edit(setSample(2, "condition", "LTB4++fMLP"))],
  ["condition_text", "T7K3QF", () => edit(setSample(2, "condition", "LTB4+T7K3QF"))],
  ["condition_text", "SevereSepsis", () => edit(setSample(2, "condition", "SevereSepsis+LTB4"))],
  ["condition_text", "Phago", () => edit(setSample(2, "condition", "LTB4+Phago"))],
  ["condition_text", "Vehicle", () => edit(setSample(2, "condition", "Vehicle"))],
  ["metadata", "Zz Clinic", () => zipEdit("docProps/app.xml", xml => xml.replace("<Application>Microsoft Excel</Application>", "<Application>Zz Clinic</Application>"))],
  ["package_part", "Zz-901", () => zipEdit("xl/worksheets/sheet3.xml", xml => xml.replace("</worksheet>", "<headerFooter><oddHeader>Zz-901</oddHeader></headerFooter></worksheet>"))],
];

const dir = mkdtempSync(join(tmpdir(), "behaviour-mutations-"));
let failed = 0;
try {
  for (const [i, [code, secret, make]] of cases.entries()) {
    const file = join(dir, `case-${i + 1}.xlsx`);
    writeFileSync(file, await make());
    const run = spawnSync(process.execPath, [join(here, "check.mjs"), file], { encoding: "utf8" });
    const output = run.stdout + run.stderr;
    const ok = run.status === 1 && output.includes(`${code}:`) && (secret === null || !output.includes(secret));
    if (!ok) failed += 1;
    console.log(`${ok ? "ok  " : "FAIL"} case ${i + 1}: refused with ${code}${secret ? ", the injected text not printed" : ""}${ok ? "" : ` (exit ${run.status})`}`);
  }
} finally { rmSync(dir, { recursive: true, force: true }); }
console.log(failed ? `FAILED ${failed} of ${cases.length}` : `ok ${cases.length} mutations refused`);
process.exit(failed ? 1 : 0);
