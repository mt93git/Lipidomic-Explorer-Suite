// The behaviour dataset's way to the canvas (phase P5b item 1): a read-only Prepare screen (v1 has no setting to change)
// and the behaviour quality check (GET /behaviour/quality: cells per sample with the low line, minutes by condition and
// the positionsAgreeNote). The lipid Prepare and Check screens are not touched; these reuse their layout classes.
import { useEffect, useRef, useState } from 'react';
import { Icon } from '../Icon';
import type { DatasetSession } from '../../api';
import { behaviourRoute } from '../../behaviour/session';
import { prepareModel, sessionSummary, type PrepareModel } from '../../behaviour/shell';
import { cellsPerSample, flaggedSamples, minutesByCondition, positionsNote, withoutHeaderRows, type FlaggedSample } from '../../behaviour/quality';
import type { BehaviourSummary, QualityAnswer } from '../../behaviourCharts/types';
import type { Figure } from '../../editor/applyEditor';
import { plotlyReady } from '../../cards';
import './entry.css';
import './PrepareScreen.css';
import './CheckScreen.css';
import './BehaviourScreens.css';

export const behaviourStrings = {
  prepare: (name: string) => `Prepare ${name}`, untitled: 'Prepare the behaviour dataset', start: 'Start',
  lede: 'A behaviour dataset, read as it was published. This version has no setting to change: check what it holds, then go on to the quality check.',
  groups: 'Groups', groupsHelp: 'From the dataset (the Atlas diagnosis rule). Each patient counts once in a condition: the group of their first draw with it, as every group plot does. Diagnosis pending is shown apart, never inside a group.',
  groupCondition: 'Condition for the group counts', conditionLabel: 'Patients per group in', groupsIn: (c: string) => `Patients per group in ${c}`,
  pending: (n: number) => `Diagnosis pending: ${n} pending, not in groups`,
  notExported: 'Draws without behaviour', notExportedHelp: 'Counted in Draws, never in a statistic: the Atlas withheld them or nothing could be exported.',
  noneNotExported: 'Every draw has behaviour.',
  measures: 'Cell measures and windows', measuresHelp: 'What the cell measures and the switches plots can show.',
  measuresKept: (kept: number, total: number) => `${kept} of ${total} cell measures in this dataset`,
  measuresMissing: (names: string[]) => `Not in this dataset (its Atlas version lacks them): ${names.join(', ')}`,
  window: (w: string) => `Switches between behaviours: ${w}`,
  drawsExported: 'Draws with behaviour',
  visits: 'Visits', visitsHelp: 'Numbered days of each patient. Undated draws stay in the data but never on a day axis.',
  undated: (n: number) => `${n} undated ${n === 1 ? 'draw' : 'draws'}`, noUndated: 'No undated draw',
  dayPatients: (n: number) => `${n} ${n === 1 ? 'patient' : 'patients'}`,
  conditions: 'Conditions', conditionsHelp: 'Each sample was recorded in one condition; responses compare a condition with Control in the same draw.',
  rules: 'How Nexo summarises', rulesHelp: 'Fixed for behaviour datasets.',
  minCells: 'Minimum cells', side: 'The dataset', cells: 'tracked cells',
  samples: 'Samples', subjects: 'Subjects', draws: 'Draws', readOnly: 'Read-only in this version', cancel: 'Cancel', go: 'Go to the quality check',
  checkTitle: 'Quality check', loading: 'Reading the quality check…', failed: (m: string) => `The quality check could not load: ${m} You can still open the Canvas.`,
  back: 'Back to Prepare', open: 'Open the Canvas',
  cellsTitle: 'Cells per sample', minutesTitle: 'Minutes by condition', positionsTitle: 'Positions agree',
  flagged: 'Flagged samples', flaggedHelp: (min: number) => `Low: fewer than ${min} cells, marked and kept in every median. No minutes: not drawn on Minutes by condition.`,
  noneFlagged: 'No sample is flagged.', sample: 'Sample', cellsCol: 'Cells', flag: 'Flag', lowFlag: 'low', noMinutesFlag: 'no minutes',
  lows: (n: number, min: number) => n ? `${n} low ${n === 1 ? 'sample' : 'samples'} (fewer than ${min} cells): marked and kept in every median.` : `Every sample has at least ${min} cells.`,
  minutes: (n: number) => n ? `${n} ${n === 1 ? 'sample has' : 'samples have'} no minutes since the first recording.` : 'Every sample has its minutes since the first recording.',
  statLow: (n: number) => `${n} low ${n === 1 ? 'sample' : 'samples'} marked`, statOk: 'Ready for the Canvas',
  note: 'Low samples are marked, never dropped. The Canvas opens either way.',
  // CANDASTRA-5: a client member whose client's members do not prepare, on a dataset the lab has not prepared yet.
  // The title is Start's own words for that row (startStrings.waiting).
  waitingTitle: 'Waiting for the lab', waiting: (name?: string) => `The lab prepares ${name ?? 'this dataset'} first. When it is ready, it shows up on Start as prepared by the lab, ready to open.`,
  toStart: 'Go to Start',
};
const s = behaviourStrings;

/** A dataset's name as Prepare says it: "Prepare STD900 · v1". */
const titleOf = (session: DatasetSession) => session.dataset?.orderCode ? `${session.dataset.orderCode} · v${session.dataset.version}` : undefined;

export function BehaviourPrepareScreen({ session, onCancel, onContinue }: { session: DatasetSession; onCancel(): void; onContinue(): void }) {
  const summary = sessionSummary(session);
  const [loaded, setLoaded] = useState<BehaviourSummary | undefined>(summary), [error, setError] = useState<string>();
  useEffect(() => { if (!summary) behaviourRoute(session, 'summary').then(setLoaded, e => setError(e instanceof Error ? e.message : String(e))); }, [session]);
  const [condition, setCondition] = useState<string>();
  const name = titleOf(session), m = loaded && prepareModel(loaded, condition);
  return <div className="entry entry-step behaviour-entry">
    <div className="prep">
      <section className="sheet form" aria-labelledby="bprep-title">
        <button type="button" className="crumb" onClick={onCancel}><Icon name="left"/>{s.start}</button>
        <h1 id="bprep-title">{name ? s.prepare(name) : s.untitled}</h1>
        <p className="lede">{s.lede}</p>
        {error && <p className="err" role="alert"><span>{error}</span></p>}
        {m && <>
          <div className="frow" role="group" aria-labelledby="bprep-groups"><div><h2 id="bprep-groups">{s.groups}</h2><p>{s.groupsHelp}</p></div><div className="ctl">
            <label className="behaviour-condition">{s.conditionLabel}<select aria-label={s.groupCondition} value={m.condition} onChange={e => setCondition(e.target.value)}>
              {m.conditions.map(c => <option key={c} value={c}>{c}</option>)}</select></label>
            <ul className="behaviour-list" aria-label={s.groupsIn(m.condition)}>{m.groups.map(g => <li key={g.name}><b>{g.name}</b><span>{s.dayPatients(g.subjects)}</span></li>)}</ul>
            {m.pending > 0 && <p className="help">{s.pending(m.pending)}</p>}</div></div>
          <div className="frow" role="group" aria-labelledby="bprep-visits"><div><h2 id="bprep-visits">{s.visits}</h2><p>{s.visitsHelp}</p></div><div className="ctl">
            <ul className="behaviour-list">{m.days.map(d => <li key={d.label}><b>{d.label}</b><span>{s.dayPatients(d.patients)}</span></li>)}</ul>
            <p className="help">{m.undated ? s.undated(m.undated) : s.noUndated}</p></div></div>
          <div className="frow" role="group" aria-labelledby="bprep-conditions"><div><h2 id="bprep-conditions">{s.conditions}</h2><p>{s.conditionsHelp}</p></div><div className="ctl">
            <ul className="behaviour-chips">{m.conditions.map(c => <li key={c}>{c}</li>)}</ul></div></div>
          <div className="frow" role="group" aria-labelledby="bprep-lost"><div><h2 id="bprep-lost">{s.notExported}</h2><p>{s.notExportedHelp}</p></div><div className="ctl">
            <NotExported draws={m.notExported}/></div></div>
          <div className="frow" role="group" aria-labelledby="bprep-measures"><div><h2 id="bprep-measures">{s.measures}</h2><p>{s.measuresHelp}</p></div><div className="ctl">
            <ul className="behaviour-rules"><li>{s.measuresKept(m.measures.kept, m.measures.total)}{m.measures.missing.length ? '. ' + s.measuresMissing(m.measures.missing) : ''}</li>
              <li>{m.measures.units}</li><li>{s.window(m.window)}</li></ul></div></div>
          <div className="frow" role="group" aria-labelledby="bprep-rules"><div><h2 id="bprep-rules">{s.rules}</h2><p>{s.rulesHelp}</p></div><div className="ctl">
            <ul className="behaviour-rules">{m.rules.map(r => <li key={r}>{r}</li>)}</ul></div></div>
        </>}
      </section>
      <aside className="card side" aria-label={s.side}>
        <h2>{s.side}</h2>
        {m && <><div className="hero"><b>{m.counts.cells.toLocaleString('en-US')}</b><span>{s.cells}</span></div>
          <dl className="facts">{([[s.samples, m.counts.samples], [s.subjects, m.counts.subjects], [s.draws, m.counts.draws], [s.drawsExported, m.counts.exported], [s.minCells, m.minCells]] as const)
            .map(([term, value]) => <div key={term}><dt>{term}</dt><dd>{value.toLocaleString('en-US')}</dd></div>)}</dl></>}
      </aside>
    </div>
    <div className="stickybar"><div className="in">
      <p className="stat">{m ? <><b>{m.counts.samples}</b> {`samples · ${m.counts.subjects} subjects`}</> : ''}</p>
      <p className="grow changed">{s.readOnly}</p>
      <button type="button" className="btn secondary" onClick={onCancel}>{s.cancel}</button>
      <button type="button" className="btn primary" disabled={!m} onClick={onContinue}>{s.go}</button>
    </div></div>
  </div>;
}

/** The draws without behaviour, each with its patient, day and reason in words. */
function NotExported({ draws }: { draws: PrepareModel['notExported'] }) {
  if (!draws.length) return <p className="help">{s.noneNotExported}</p>;
  return <ul className="behaviour-rules behaviour-lost">{draws.map(d => <li key={d.drawId}><b>{d.patient} · {d.when}</b>: {d.why}</li>)}</ul>;
}

/** The flagged samples as a table the keyboard reaches (a focusable scrolling region), so a reader can name every low
 *  sample and every sample without minutes without the plots (decision G7.7). */
export function FlaggedSamples({ rows, minCells }: { rows: FlaggedSample[]; minCells: number }) {
  return <section aria-labelledby="bcheck-flagged" className="behaviour-flagged"><h2 id="bcheck-flagged">{s.flagged}</h2>
    <p className="check-res">{s.flaggedHelp(minCells)}</p>
    {rows.length ? <div className="behaviour-table" role="region" aria-labelledby="bcheck-flagged" tabIndex={0}>
      <table><thead><tr><th scope="col">{s.sample}</th><th scope="col">{s.cellsCol}</th><th scope="col">{s.flag}</th></tr></thead>
        <tbody>{rows.map(r => <tr key={r.sampleId}><th scope="row">{r.name}</th><td>{r.cells ?? '—'}</td>
          <td>{[...(r.low ? [s.lowFlag] : []), ...(r.minutes === null ? [s.noMinutesFlag] : [])].join(', ')}</td></tr>)}</tbody></table></div>
      : <p className="check-res">{s.noneFlagged}</p>}
  </section>;
}

/** One Plotly figure of the check, drawn at the width of its card. */
function CheckPlot({ figure, label }: { figure: Figure; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current; if (!el) return;
    let live = true;
    void plotlyReady().then(Plotly => {
      if (!live) return;
      const height = Math.max(280, (figure.layout.margin?.t ?? 0) + (figure.layout.margin?.b ?? 0) + 220);
      void Plotly.newPlot(el, structuredClone(figure.data) as unknown[], { ...structuredClone(figure.layout), autosize: true, height }, { displayModeBar: false, responsive: true });
    }).catch(() => { if (live) el.textContent = label; });
    return () => { live = false; window.Plotly?.purge(el); };
  }, [figure]);
  return <div className="behaviour-plot" ref={ref} role="img" aria-label={label}/>;
}

export function BehaviourCheckScreen({ session, onBack, onOpenCanvas }: { session: DatasetSession; onBack(): void; onOpenCanvas(): void }) {
  const [quality, setQuality] = useState<QualityAnswer>(), [summary, setSummary] = useState<BehaviourSummary | undefined>(sessionSummary(session)), [error, setError] = useState<string>();
  useEffect(() => {
    let live = true;
    Promise.all([behaviourRoute(session, 'quality'), summary ?? behaviourRoute(session, 'summary')])
      .then(([q, sum]) => { if (live) { setQuality(q); setSummary(sum); } }, e => { if (live) setError(s.failed(e instanceof Error ? e.message : String(e))); });
    return () => { live = false; };
  }, [session]);
  const name = titleOf(session), min = summary?.minCells ?? 30;
  const lows = quality?.cellsPerSample.filter(r => r.low).length ?? 0, noMinutes = quality?.minutes.filter(r => r.minutes === null).length ?? 0;
  const flagged = quality && summary ? flaggedSamples(quality, summary) : [], model = summary && prepareModel(summary);
  const figures = quality && summary && { cells: withoutHeaderRows(cellsPerSample(quality, min, summary.sampleList, summary.drawList)),
    minutes: withoutHeaderRows(minutesByCondition(quality, summary.conditions, summary.sampleList, summary.drawList)) };
  return <><div className="entry-check behaviour-check"><div className="check-sheet">
    <button type="button" className="check-crumb" onClick={onBack}><Icon name="left"/>{s.back}</button>
    <div className="check-title"><h1>{s.checkTitle}</h1>{name && <span className="check-name">{name}</span>}</div>
    {error ? <p className="check-error" role="alert">{error}</p> : !figures ? <p className="check-status" role="status">{s.loading}</p> : <div className="check-cards">
      <section aria-labelledby="bcheck-cells"><h2 id="bcheck-cells">{s.cellsTitle}</h2><p className="check-res">{s.lows(lows, min)}</p>
        <CheckPlot figure={figures.cells} label={s.cellsTitle + ': ' + s.lows(lows, min)}/></section>
      <section aria-labelledby="bcheck-minutes"><h2 id="bcheck-minutes">{s.minutesTitle}</h2><p className="check-res">{s.minutes(noMinutes)}</p>
        <CheckPlot figure={figures.minutes} label={s.minutesTitle + ': ' + s.minutes(noMinutes)}/></section>
      <FlaggedSamples rows={flagged} minCells={min}/>
      {model && <section aria-labelledby="bcheck-lost"><h2 id="bcheck-lost">{s.notExported}</h2><p className="check-res">{s.notExportedHelp}</p>
        <NotExported draws={model.notExported}/></section>}
      <section aria-labelledby="bcheck-positions"><h2 id="bcheck-positions">{s.positionsTitle}</h2>
        <p className="check-res behaviour-positions">{positionsNote(quality!) ?? `${quality!.positionsAgree.length} samples compared.`}</p></section>
    </div>}
  </div></div>
  <div className="check-bar"><div className="check-bar-in"><p className={`check-stat ${lows ? 'look' : 'ok'}`}>{quality ? lows ? s.statLow(lows) : s.statOk : error ? s.failed('').split(':')[0] : s.loading}</p>
    <p className="check-grow check-note">{s.note}</p>
    <button type="button" className="check-btn secondary check-change" onClick={onBack}>{s.back}</button>
    <button type="button" className="check-btn primary" onClick={onOpenCanvas}>{s.open}</button></div></div></>;
}

/** A client member whose client's members do not prepare, on a behaviour dataset the lab has not prepared yet
 *  (CANDASTRA-5, decision G8.4): a plain message and the way back to Start, never Prepare and never a board. */
export function BehaviourWaitingScreen({ name, onStart }: { name?: string; onStart(): void }) {
  return <div className="entry entry-art-matrix"><section className="picker" aria-labelledby="behaviour-waiting-title">
    <h1 id="behaviour-waiting-title">{s.waitingTitle}</h1><p role="status">{s.waiting(name)}</p>
    <button type="button" onClick={onStart}>{s.toStart}</button></section></div>;
}
