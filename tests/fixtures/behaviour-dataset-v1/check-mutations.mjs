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
const samplesCol = name => ["sample_id", "draw_id", "draw_order", "patient", "group", "group_status", "day", "condition"].indexOf(name) + 1;
const setSample = (row, column, value) => book => { book.getWorksheet("Samples").getRow(row).getCell(samplesCol(column)).value = value; };
async function zipEdit(name, change) {
  const zip = await JSZip.loadAsync(original);
  zip.file(name, change(await zip.file(name).async("string")));
  return repack(await zip.generateAsync({ type: "nodebuffer" }));
}

const cases = [
  ["condition_text", "4471923", () => edit(setSample(2, "condition", "4471923"))],
  ["condition", "Zz-901.nd2", () => edit(setSample(2, "condition", "Zz-901.nd2"))],
  ["condition_text", "01Mar2099", () => edit(setSample(2, "condition", "01Mar2099"))],
  ["patient", "Zz-901", () => edit(setSample(2, "patient", "Zz-901"))],
  ["group", "Zz group", () => edit(setSample(2, "group", "Zz group"))],
  ["day_duplicate", null, () => edit(book => { // a second draw of one patient on a numbered day it already has
    const ws = book.getWorksheet("Samples");
    const rows = []; ws.eachRow((row, r) => { if (r > 1) rows.push({ r, patient: row.getCell(4).value, order: row.getCell(3).value, day: row.getCell(7).value }); });
    const d2 = rows.find(x => x.day === 2 && rows.some(y => y.patient === x.patient && y.day === 0));
    for (const x of rows.filter(y => y.patient === d2.patient && y.order === d2.order)) ws.getRow(x.r).getCell(7).value = 0;
  })],
  ["dataset_format_unsupported", null, () => edit(book => { book.getWorksheet("Provenance").getRow(3).getCell(2).value = 2; })],
  ["metadata", "Zz-901 2099-03-01", () => zipEdit("docProps/core.xml", xml => xml.replace("<dc:title></dc:title>", "<dc:title>Zz-901 2099-03-01</dc:title>"))],
  ["package_part", "Zz-901", async () => repack(original, { "docProps/custom.xml": "<Properties><property name=\"Zz-901\"/></Properties>" })],
  ["transitions_rows", null, () => edit(book => { // a sample marked ok loses its 25 rows
    const ws = book.getWorksheet("Transitions");
    ws.spliceRows(2, 25);
  })],
  ["cells", null, () => edit(book => { book.getWorksheet("Samples").getRow(2).getCell(12).value = 0; })],
  ["provenance_value", "2099-06-30T12:00:00Z", () => edit(book => { book.getWorksheet("Provenance").getRow(8).getCell(2).value = "2099-06-30T12:00:00Z"; })],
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
