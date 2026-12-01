import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { UploadChoices, UploadDataset } from './UploadDataset';
import { changeUploadChoice, mergeUploadChoices, uploadReadSummary, withDetected, type UploadChoice } from '../../api/datasetUpload';
it('offers an Excel workbook dialog', () => {
 const html = renderToStaticMarkup(createElement(UploadDataset, { onUploaded() {}, onCancel() {} }));
 expect(html).toContain('Upload an Excel workbook');
 expect(html).toContain('role="dialog"');
 expect(html).toContain('<dialog');
 expect(html).toContain('.xlsx,.xls');
 expect(html).toContain('Cancel');
});

// The 422 for a workbook in the standard Admin/Team format: every choice read from its standard name (`detected`).
const standard: UploadChoice[] = [
 { name: 'sheet', label: 'Abundance worksheet', choices: ['Abundance', 'Metadata', '__all__'], detected: 'Abundance' },
 { name: 'metadataSheet', label: 'Sample labels worksheet', choices: ['Abundance', 'Metadata', '__none__'], detected: 'Metadata' },
 { name: 'idColumn', label: 'Column containing sample identifier', choices: ['FullName', 'Group1Term', 'TimePointTerm'], detected: 'FullName' },
 { name: 'mapGroup1', label: 'Condition / Group 1', choices: ['__none__', 'Group1Term', 'TimePointTerm'], detected: 'Group1Term' },
 { name: 'mapTimePoint', label: 'Time point', choices: ['__none__', 'Group1Term', 'TimePointTerm'], detected: '__none__' }];
const choicesView = (missing: UploadChoice[], changing: boolean) => renderToStaticMarkup(createElement(UploadChoices,
 { missing, choices: withDetected({}, missing), changing, busy: false, onChoose() {}, onChange() {} }));
it('reads a standard workbook without asking: one summary and a Change link', () => {
 const html = choicesView(standard, false);
 expect(html).toContain('We read: Data sheet Abundance, Metadata sheet Metadata, columns FullName (sample ID), Group1Term (condition / group 1).');
 expect(html).not.toContain('<select');
 expect(html).toMatch(/<button type="button"[^>]*>Change<\/button>/);
 // It appears after the round trip while focus stays on Continue: a screen reader hears it.
 expect(html).toMatch(/<span role="status">We read:[^<]+<\/span> <button/);
});
it('has a status region ready for the workbook summary before the first response', () => {
 expect(choicesView([], false)).toContain('<span role="status"></span>');
});
it('asks only what it could not read', () => {
 const html = choicesView([...standard.slice(0, 3), { name: 'mapGroup1', label: 'Condition / Group 1', choices: ['__none__', 'Condition'] }], false);
 expect(html.match(/<select/g)).toHaveLength(1);
 expect(html).toContain('Condition / Group 1');
 expect(html).toContain('We read: Data sheet Abundance, Metadata sheet Metadata, columns FullName (sample ID).');
});
it('Change opens the existing questions with what was read chosen, and a design field offers none as not in the workbook', () => {
 const html = choicesView(standard, true);
 expect(html.match(/<select/g)).toHaveLength(5);
 expect(html).not.toContain('We read');
 expect(html).toContain('<option value="TimePointTerm">TimePointTerm</option>');
 expect(html).toContain('<option value="__none__" selected="">Not in this workbook</option>');
 expect(html).toContain('<option value="Metadata" selected="">Metadata</option>');
});
it('the detected choices are sent back unless already answered', () => {
 expect(withDetected({ mapGroup1: 'TimePointTerm' }, standard)).toEqual({ sheet: 'Abundance', metadataSheet: 'Metadata', idColumn: 'FullName', mapGroup1: 'TimePointTerm', mapTimePoint: '__none__' });
 expect(uploadReadSummary([{ name: 'sheet', label: 'Abundance worksheet', choices: [], detected: '__all__' }])).toBe('We read: Data sheet all sheets combined.');
});
it('changing a sheet or the identifier column reads the later choices again; changing a design field keeps the rest', () => {
 const answers = withDetected({}, standard);
 const sheet = changeUploadChoice(answers, standard, 'metadataSheet', 'Abundance');
 expect(sheet.choices).toEqual({ sheet: 'Abundance', metadataSheet: 'Abundance' });
 expect(sheet.missing.map(m => m.name)).toEqual(['sheet', 'metadataSheet']);
 const field = changeUploadChoice(answers, standard, 'mapGroup1', '__none__');
 expect(field.choices).toEqual({ ...answers, mapGroup1: '__none__' });
 expect(field.missing).toBe(standard);
});
it('keeps earlier choices editable and asks only unanswered questions on the next response', () => {
 const id = { ...standard[2], choices: ['FullName', 'Sample name'], detected: undefined };
 const previous = [...standard.slice(0, 2), id];
 const answers = { ...withDetected({}, previous), idColumn: 'Sample name' };
 const condition = { ...standard[3], choices: ['__none__', 'Condition'], detected: undefined };
 const missing = mergeUploadChoices(previous, [condition, standard[4]], answers);
 expect(choicesView(missing, false).match(/<select/g)).toHaveLength(1);
 expect(choicesView(missing, true).match(/<select/g)).toHaveLength(5);
 expect(uploadReadSummary(missing)).toContain('Metadata sheet Metadata, columns Sample name (sample ID)');
});
