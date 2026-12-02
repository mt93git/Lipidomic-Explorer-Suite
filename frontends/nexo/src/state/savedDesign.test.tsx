// Steph review rows 2/12: the design the author confirmed travels in Nexo's member (nexo-canvas-v1.json) so a reopen
// can offer it; Team's own restore still clears the confirmation, so the reviewer confirms it (one click).
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { validateNexo, validateSavedDesign, withSavedDesign } from './nexo';
import { DesignDialog } from '../ui/Dialogs/DesignDialog';
import { strings as s } from '../ui/strings';
describe('saved study design in Nexo\'s member', () => {
  it('keeps a confirmed {unit, type}, beside the per-node entries', () => {
    const next = withSavedDesign(validateNexo({ version: 1, nodes: { a: { actions: ['runAnalysis'] } } }), { unit: 'Animal', type: 'independent' });
    expect(next).toEqual({ version: 1, nodes: { a: { actions: ['runAnalysis'] } }, design: { unit: 'Animal', type: 'independent' } });
    expect(validateNexo(JSON.parse(JSON.stringify(next)))).toEqual(next);
  });
  it('drops a malformed design and keeps the rest', () => {
    for (const design of [{ unit: 'Animal', type: 'crossover' }, { unit: '', type: 'paired' }, { unit: 'x'.repeat(81), type: 'paired' }, 'Animal', null])
      expect(validateNexo({ version: 1, nodes: {}, design })).toEqual({ version: 1, nodes: {} });
  });
});
// Patient follow-up confirmed on Prepare: the patient field and the ordered time points with their days.
describe('saved patient follow-up', () => {
  const followUp = { patientField: 'PatientNumber', timepoints: [{ label: 'BL', day: 0 }, { label: 'Crisis', day: null }, { label: 'D7', day: 7 }] };
  it('keeps a valid follow-up with the design and survives a save and reopen', () => {
    const next = withSavedDesign(validateNexo({ version: 1, nodes: {} }), { unit: 'Human', type: 'paired', followUp });
    expect(next.design).toEqual({ unit: 'Human', type: 'paired', followUp });
    expect(validateNexo(JSON.parse(JSON.stringify(next)))).toEqual(next);
    // As it travels in meta.origin.settings.design (with confirmed), read back the same.
    expect(validateSavedDesign({ unit: 'Human', type: 'paired', confirmed: true, followUp })).toEqual({ unit: 'Human', type: 'paired', followUp });
  });
  it('drops a malformed or oversized follow-up and keeps the design', () => {
    const tp = (n: number) => Array.from({ length: n }, (_, i) => ({ label: `D${i}`, day: i }));
    for (const bad of [
      { ...followUp, patientField: '' }, { ...followUp, patientField: 'x'.repeat(81) }, { patientField: 'PatientNumber' },
      { ...followUp, timepoints: tp(1) }, { ...followUp, timepoints: tp(51) },
      { ...followUp, timepoints: [{ label: 'BL', day: 0 }, { label: 'BL', day: 1 }] },
      { ...followUp, timepoints: [{ label: 'BL', day: 0 }, { label: '', day: 1 }] },
      { ...followUp, timepoints: [{ label: 'BL', day: 0 }, { label: 'D7', day: '7' }] },
      { ...followUp, timepoints: [{ label: 'BL', day: 0 }, { label: 'D7', day: Infinity }] },
      { ...followUp, timepoints: [{ label: 'BL', day: 0 }, { label: 'D7', day: 1e6 }] },
      { ...followUp, timepoints: [{ label: 'BL', day: 0 }, { label: 'D7' }] }, 'PatientNumber', null
    ]) expect(validateSavedDesign({ unit: 'Human', type: 'paired', followUp: bad })).toEqual({ unit: 'Human', type: 'paired' });
    expect(validateSavedDesign({ unit: 'Human', type: 'paired', followUp: { ...followUp, timepoints: tp(50) } })!.followUp!.timepoints).toHaveLength(50);
  });
});
describe('Confirm study design on reopen', () => {
  it('opens prefilled with the saved unit and type and says where they come from', () => {
    const html = renderToStaticMarkup(<DesignDialog sessionId="s" saved={{ unit: 'Human', type: 'paired' }} onConfirmed={() => {}} onClose={() => {}}/>);
    expect(html).toMatch(/<option selected="">Human<\/option>/);
    expect(html).toMatch(/<option value="paired" selected="">Matched or repeated measurements<\/option>/);
    expect(html).toContain('Saved with this design by the author; confirm to enable differential plots');
    expect(s.designSaved).toBe('Saved with this design by the author; confirm to enable differential plots.');
  });
  it('a saved unit outside the usual list is still offered and selected', () => {
    const html = renderToStaticMarkup(<DesignDialog sessionId="s" saved={{ unit: 'Zebrafish', type: 'independent' }} onConfirmed={() => {}} onClose={() => {}}/>);
    expect(html).toMatch(/<option selected="">Zebrafish<\/option>/);
  });
  it('without a saved design: Team\'s defaults and no note', () => {
    const html = renderToStaticMarkup(<DesignDialog sessionId="s" onConfirmed={() => {}} onClose={() => {}}/>);
    expect(html).toMatch(/<option selected="">Animal<\/option>/);
    expect(html).not.toContain('Saved with this design');
  });
});
