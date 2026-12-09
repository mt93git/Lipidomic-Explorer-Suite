import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { buildDatasetV1, classify, parseSciexTxt } from '../src/index.js';
const sourceText = readFileSync(new URL('./fixtures/sciex-synthetic.txt', import.meta.url), 'utf8');
const classified = () => classify(parseSciexTxt(sourceText));
const provenance = { sourceText, datasetVersion: 'synthetic-v1', sciexOsVersion: 'synthetic', processingMethod: 'Synthetic method' };
const metadata = ['S1','S2','S3'].map((sampleName,i) => ({ sampleName, FullName: `Group_${i+1}`, Group1Term: 'Group', Group2Term: 'Cohort', ReplicateTerm: i+1, PatientTerm: `P${i+1}`, TimePointTerm: '0h' }));
async function read(buffer: Buffer) {
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(buffer as unknown as Parameters<typeof book.xlsx.load>[0]);
  return book;
}
describe('buildDatasetV1', () => {
  it('round-trips every abundance cell exactly, preserving nulls and zero', async () => {
    const input = classified(); const before = structuredClone(input);
    const bytes = await buildDatasetV1(input, { headerMode: 'sampleName', provenance });
    expect(Buffer.isBuffer(bytes)).toBe(true);
    const book = await read(bytes);
    expect(book.worksheets.map(s => s.name)).toEqual(['Abundance','Metadata','Internal_Standards','QC_Injections','Provenance']);
    const sheet = book.getWorksheet('Abundance')!;
    expect(sheet.getRow(1).values).toEqual([,'Lipid','S1','S2','S3']);
    input.lipids.forEach((row, index) => {
      expect(sheet.getCell(index+2,1).value).toBe(row.name);
      row.values.forEach((value,col) => expect(sheet.getCell(index+2,col+2).value).toBe(value));
    });
    expect(sheet.rowCount).toBe(34);
    expect(sheet.columnCount).toBe(4);
    expect(book.getWorksheet('Internal_Standards')!.rowCount).toBe(7);
    expect(book.getWorksheet('Internal_Standards')!.getRow(1).values).toEqual([,'Lipid','S1','S2','S3']);
    input.internalStandards.forEach((row, r) => row.values.forEach((value,c) => expect(book.getWorksheet('Internal_Standards')!.getCell(r+2,c+2).value).toBe(value)));
    const qc = book.getWorksheet('QC_Injections')!;
    expect(qc.getRow(1).values).toEqual([,'Lipid','BLANK1','QC1']);
    input.qcInjections.analytes.forEach((row,r) => row.values.forEach((value,c) => expect(qc.getCell(r+2,c+2).value).toBe(value)));
    expect(book.getWorksheet('Metadata')!.getRow(1).values).toEqual([,'FullName','Group1Term','Group2Term','ReplicateTerm','PatientTerm','TimePointTerm']);
    expect(book.getWorksheet('Metadata')!.getCell('A2').value).toBe('S1');
    expect(input).toEqual(before);
  });
  it('writes complete provenance, hashing exact source bytes including BOM/CRLF', async () => {
    const exactSource = '\uFEFF' + sourceText.replace(/\n/g,'\r\n');
    const book = await read(await buildDatasetV1(classified(), { headerMode: 'sampleName', provenance: { ...provenance, sourceText: exactSource } }));
    const sheet = book.getWorksheet('Provenance')!;
    const values: Record<string, unknown> = {};
    sheet.eachRow((row, i) => { if(i > 1) values[String(row.getCell(1).value)] = row.getCell(2).value; });
    expect(values.dataset_format).toBe(1);
    expect(values.dataset_version).toBe('synthetic-v1');
    expect(values.source_txt_sha256).toBe(createHash('sha256').update(exactSource,'utf8').digest('hex'));
    expect(values.sciex_os_version).toBe('synthetic');
    expect(values.processing_method).toBe('Synthetic method');
    expect(values.value_type).toBe('raw peak area');
    // W4c: the lipid rows the classifier dropped are "dropped_rows" (never the lab's sample exclusions); no signatures row.
    expect(JSON.parse(String(values.dropped_rows))).toEqual(['DAG(20:0_20:4)+NH4 b']);
    expect(String(values.filters)).toContain('Unknown');
    expect(values).not.toHaveProperty('exclusions');
    expect(values).not.toHaveProperty('signatures');
  });
  it('W4c: with qcExclusions, Metadata gains qc_excluded and qc_exclusion_reason, one row per sample', async () => {
    const book = await read(await buildDatasetV1(classified(), { metadata, headerMode: 'fullName', provenance, qcExclusions: [{ sampleName: 'S2', reason: 'haemolysed' }] }));
    const sheet = book.getWorksheet('Metadata')!;
    expect(sheet.getRow(1).values).toEqual([,'FullName','Group1Term','Group2Term','ReplicateTerm','PatientTerm','TimePointTerm','qc_excluded','qc_exclusion_reason']);
    expect(sheet.getRow(2).values).toEqual([,'Group_1','Group','Cohort',1,'P1','0h',false]);
    expect(sheet.getRow(3).values).toEqual([,'Group_2','Group','Cohort',2,'P2','0h',true,'Haemolysed sample']);
    expect(sheet.getRow(4).values).toEqual([,'Group_3','Group','Cohort',3,'P3','0h',false]);
    expect(sheet.getCell('G2').value).toBe(false);
    expect(sheet.getCell('H2').value).toBeNull();
    expect(sheet.rowCount).toBe(4);
  });
  it('W4c: an empty qcExclusions still writes both columns (nothing excluded); without it Metadata keeps six columns', async () => {
    const none = await read(await buildDatasetV1(classified(), { headerMode: 'sampleName', provenance, qcExclusions: [] }));
    expect(none.getWorksheet('Metadata')!.getRow(1).values).toEqual([,'FullName','Group1Term','Group2Term','ReplicateTerm','PatientTerm','TimePointTerm','qc_excluded','qc_exclusion_reason']);
    expect([2, 3, 4].map(r => none.getWorksheet('Metadata')!.getCell(r, 7).value)).toEqual([false, false, false]);
    const plain = await read(await buildDatasetV1(classified(), { headerMode: 'sampleName', provenance }));
    expect(plain.getWorksheet('Metadata')!.columnCount).toBe(6);
  });
  it('W4c: refuses a QC exclusion of a sample not in the export, a duplicate, or a blank reason', async () => {
    for (const bad of [[{ sampleName: 'S9', reason: 'other' }], [{ sampleName: 'S1', reason: 'other' }, { sampleName: 'S1', reason: 'haemolysed' }], [{ sampleName: 'S1', reason: '  ' }]]) {
      await expect(buildDatasetV1(classified(), { headerMode: 'sampleName', provenance, qcExclusions: bad as never })).rejects.toThrow(/QC exclusion/);
    }
  });
  // Round-2 review ASTR1: the shared writer takes catalogue codes only; the lab's own words (or a label passed as if it
  // were a code) never reach a cell.
  it('refuses any reason that is not a code of the catalogue, and writes each code as its label', async () => {
    for (const reason of ['Patient 12 bled on arrival', 'Haemolysed sample', 'HAEMOLYSED', ' haemolysed']) {
      await expect(buildDatasetV1(classified(), { headerMode: 'sampleName', provenance, qcExclusions: [{ sampleName: 'S1', reason: reason as never }] }))
        .rejects.toThrow(/no reason from the list/);
    }
    const codes = ['failed_qc', 'injection_failed', 'insufficient_material'] as const;
    const book = await read(await buildDatasetV1(classified(), { headerMode: 'sampleName', provenance, qcExclusions: codes.map((reason, i) => ({ sampleName: `S${i + 1}`, reason })) }));
    expect([2, 3, 4].map(r => book.getWorksheet('Metadata')!.getCell(r, 8).value)).toEqual(['Failed quality control', 'Injection failed', 'Insufficient material']);
  });
  it('appends extra Provenance rows after the standard ones and refuses one that reuses a standard key', async () => {
    const extra: [string, string | number][] = [['study_code', 'STD001'], ['study_version', 2], ['study_sources', JSON.stringify([{ orderCode: 'ORD044' }])]];
    const book = await read(await buildDatasetV1(classified(), { headerMode: 'sampleName', provenance: { ...provenance, extra } }));
    const keys: unknown[] = [];
    book.getWorksheet('Provenance')!.eachRow((row, i) => { if (i > 1) keys.push(row.getCell(1).value); });
    expect(keys.slice(0, 2)).toEqual(['dataset_format', 'dataset_version']);
    expect(keys.slice(-3)).toEqual(['study_code', 'study_version', 'study_sources']);
    expect(book.getWorksheet('Provenance')!.getRow(keys.length + 1).values).toEqual([, 'study_sources', '[{"orderCode":"ORD044"}]']);
    await expect(buildDatasetV1(classified(), { headerMode: 'sampleName', provenance: { ...provenance, extra: [['dataset_format', 2]] } })).rejects.toThrow(/dataset_format/);
  });
  it('renames included sample headers via metadata and aligns the six metadata columns', async () => {
    const book = await read(await buildDatasetV1(classified(), { metadata: [...metadata].reverse(), headerMode: 'fullName', provenance }));
    expect(book.getWorksheet('Abundance')!.getRow(1).values).toEqual([,'Lipid','Group_1','Group_2','Group_3']);
    expect(book.getWorksheet('Internal_Standards')!.getRow(1).values).toEqual([,'Lipid','Group_1','Group_2','Group_3']);
    expect(book.getWorksheet('Metadata')!.getRow(2).values).toEqual([,'Group_1','Group','Cohort',1,'P1','0h']);
    expect(book.getWorksheet('QC_Injections')!.getRow(1).values).toEqual([,'Lipid','BLANK1','QC1']);
  });
  it('keeps sampleName metadata aligned even when supplied FullNames differ', async () => {
    const book = await read(await buildDatasetV1(classified(), { metadata, headerMode: 'sampleName', provenance }));
    expect(book.getWorksheet('Metadata')!.getCell('A2').value).toBe('S1');
    expect(book.getWorksheet('Metadata')!.getCell('B2').value).toBe('Group');
  });
  it('rejects missing, empty, duplicated FullNames and duplicated metadata keys', async () => {
    for (const bad of [undefined, metadata.slice(1), metadata.map((r,i)=>({...r, FullName:i===0?'':r.FullName})), metadata.map(r=>({...r,FullName:'Same'})), [...metadata, metadata[0]!]]) {
      await expect(buildDatasetV1(classified(), { ...(bad ? { metadata: bad } : {}), headerMode: 'fullName', provenance })).rejects.toThrow(/metadata|FullName/i);
    }
  });
  it('rejects duplicate sample headers in either mode', async () => {
    const c=classified(); c.samples[1]!.name='S1';
    await expect(buildDatasetV1(c, { headerMode: 'sampleName', provenance })).rejects.toThrow(/duplicat/i);
  });
});
