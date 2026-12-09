// P5b review fixes on the behaviour Prepare and quality check (decisions G7.2 and G7.7, P0-ANSWERS.md): unique patient
// counts per group for a named condition (each patient's first draw with it), Diagnosis pending as "n pending, not in
// groups", the draws without behaviour with their reasons, the measures and window settings, and a keyboard-reachable
// table of the flagged samples. Synthetic fixture only.
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import fixture from '../../mock/behaviourFixture.json';
import { BehaviourPrepareScreen, FlaggedSamples } from './BehaviourScreens';
import { WaitingForLab } from './WaitingForLab';
import { startStrings } from './StartScreen';
import { prepareModel } from '../../behaviour/shell';
import { flaggedSamples } from '../../behaviour/quality';
import type { BehaviourSummary, MixAnswer, QualityAnswer } from '../../behaviourCharts/types';
import type { DatasetSession } from '../../api';

const summary = fixture.summary as unknown as BehaviourSummary;
const quality = fixture.quality as unknown as QualityAnswer;
const session = { sessionId: 's', datasetKind: 'behaviour', summary, dataset: { adminDatasetId: 'b', orderCode: 'STD900', version: 1, datasetKind: 'behaviour' } } as unknown as DatasetSession;

describe('Prepare counts each patient once (P5BSOL-11, P5BNEON-18, G7.2)', () => {
  it('counts, for each condition, the patients by the group of their first draw with it, as the API’s group mix does', () => {
    for (const condition of summary.conditions) {
      const m = prepareModel(summary, condition), rows = (fixture.mix as Record<string, MixAnswer>)['group||' + condition].rows;
      expect(m.condition).toBe(condition);
      expect(m.groups.filter(g => g.subjects).map(g => [g.name, g.subjects])).toEqual(rows.filter(r => r.key !== 'Diagnosis pending').map(r => [r.key, r.n]));
      expect(m.pending).toBe(rows.find(r => r.key === 'Diagnosis pending')?.n ?? 0);
      // Never above the patients that have the condition.
      const patients = new Set(summary.sampleList!.filter(s => s.condition === condition).map(s => s.patient)).size;
      expect(m.groups.reduce((n, g) => n + g.subjects, 0) + m.pending).toBe(patients);
    }
  });
  it('opens on Control and says Diagnosis pending as "n pending, not in groups"', () => {
    const html = renderToStaticMarkup(<BehaviourPrepareScreen session={session} onCancel={() => {}} onContinue={() => {}}/>);
    expect(prepareModel(summary).condition).toBe('Control');
    expect(html).toContain('1 pending, not in groups');
    expect(html).not.toContain('2 patients');
    expect(html).toMatch(/<select[^>]*aria-label="Condition for the group counts"/);
  });
});

describe('Prepare says what the dataset leaves out (P5BNEON-9)', () => {
  it('lists the draws without behaviour with their reasons, the missing measures, the units and the window settings', () => {
    const m = prepareModel(summary);
    expect(m.notExported.map(d => d.drawId)).toEqual(['DR017', 'DR019', 'DR034', 'DR040']);
    const html = renderToStaticMarkup(<BehaviourPrepareScreen session={session} onCancel={() => {}} onContinue={() => {}}/>);
    expect(html).toContain('PX-15 · D2');
    expect(html).toContain('its movies link to different samples');
    expect(html).toContain('MeanAR3');
    expect(html).toContain('Units not confirmed');
    expect(html).toContain('5-frame windows');
    expect(html).toMatch(/42<\/dd>/); // draws with behaviour
  });
});

describe('the quality check lists the flagged samples (P5BNEON-8, G7.7)', () => {
  it('names every low sample and every sample without minutes', () => {
    const rows = flaggedSamples(quality, summary);
    expect(rows.filter(r => r.low)).toHaveLength(quality.cellsPerSample.filter(r => r.low).length);
    expect(rows.filter(r => r.minutes === null)).toHaveLength(quality.minutes.filter(r => r.minutes === null).length);
    expect(rows.every(r => /^PX-\d+ · /.test(r.name))).toBe(true);
  });
  it('is a table the keyboard reaches, under a second-level heading', () => {
    const html = renderToStaticMarkup(<FlaggedSamples rows={flaggedSamples(quality, summary)} minCells={30}/>);
    expect(html).toMatch(/<h2[^>]*>Flagged samples<\/h2>/);
    expect(html).toMatch(/<div[^>]*tabindex="0"[^>]*role="region"|<div[^>]*role="region"[^>]*tabindex="0"/);
    expect(html).toContain('<table');
    expect(html).toContain('fewer than 30 cells');
    expect(html).toContain('no minutes');
  });
});

// CANDASTRA-5 (decision G8.4) on lab/main: a client member whose client's members do not prepare never gets the behaviour
// Prepare; they wait on lab/main's WaitingForLab (F1), which a behaviour dataset shares and which never says "Lipidomic".
describe('waiting for the lab on a behaviour dataset', () => {
  it('says plainly that the lab prepares it first, in Start’s words, with a way back to Start', () => {
    const html = renderToStaticMarkup(<WaitingForLab name="STD900 · v1" onStart={() => {}}/>);
    expect(html).toContain(startStrings.waiting);
    expect(html).toContain('The lab prepares this dataset first.');
    expect(html).toMatch(/<button[^>]*>Back to Start<\/button>/);
    expect(html).not.toMatch(/Prepare STD900|quality check|lipid/i);
  });
});
