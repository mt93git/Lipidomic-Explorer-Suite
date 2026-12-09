import { Icon } from '../Icon';
import { useEffect, useId, useState } from 'react';
import { openDatasetSession, confirmDesign, AdminSignInRequired, adminSignInUrl, type DatasetSession, type DatasetSettings, type PreparationChoices } from '../../api';
import { datasetPreview } from '../../api/datasetSession';
import type { DatasetPreview } from '../../api/types';
import { prepareState, setSample, setSamples, setValue, settingsBody, canConfirm, changeCount, sampleGroups, type PrepareState } from '../datasetPrepare';
import { deduceDesign, PATIENT_FIELD, initialFollowUp, patientFields, patientStats, coverage, undated, setDay, timepointOrder, settingsFollowUp, withVisitSamples, type SampleFields } from '../followUp';
import { validateSavedDesign, type FollowUp } from '../../state/nexo';
import { datasetStrings as d } from '../strings';
import { prepareStrings as p } from './strings';
import { relationshipLabel } from '../designLabels';
import { qcExclusionsOf, qcStrings as qc, signersLine, withQcExclusions } from './prepareQc';
import './entry.css';
import './PrepareScreen.css';
// Team's imputation seed (R/utils_preparation.R); the 422 does not ask it, so it is sent only when changed.
const teamSeed = '42';
const groupColour = (i: number) => ['var(--s1,#2a78d6)', 'var(--s2,#eb6834)'][i] ?? 'var(--muted)';
const tickDigitWidth = 7;

/** The detection counts labelled under n + 1 bars `band` wide: every 1, 2, 5, 10… so that no two labels (11px digits, under 7
 * wide, plus a gap) overlap at any width (the chart scales as one), always with 0 and n; every bar keeps its tip and table row. */
function axisTicks(n: number, band: number): Set<number> {
  const room = String(n).length * tickDigitWidth + 6, step = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500].find(s => s * band >= room) ?? Math.ceil(room / band);
  const ticks: number[] = [];
  for (let k = 0; k <= n; k += step) ticks.push(k);
  if (ticks.at(-1) !== n) { if ((n - ticks.at(-1)!) * band < room) ticks.pop(); ticks.push(n); }
  return new Set(ticks);
}

/** Lipids by how many samples detect them (Team's preview): kept in blue under left out in gray, with its table twin. */
function histogram(preview: DatasetPreview) {
  const W = 332, H = 150, L = 28, T = 14, B = 30, n = preview.histogram.length - 1;
  const R = Math.max(4, String(n).length * tickDigitWidth / 2), band = (W - L - R) / (n + 1);
  const bw = Math.min(24, band - Math.min(4, band / 2));
  const max = Math.max(10, Math.ceil(Math.max(...preview.histogram.map(h => h.kept + h.leftOut)) / 10) * 10), y = (v: number) => T + (H - T - B) * (1 - v / max), base = y(0);
  const ticks = axisTicks(n, band), top = preview.histogram.reduce((a, h, k) => h.kept + h.leftOut > preview.histogram[a].kept + preview.histogram[a].leftOut ? k : a, 0);
  return <>
    <p className="ctitle">{p.chart}</p>
    <div className="legend"><span><i className="dot kept"/>{p.keptKey}</span><span><i className="dot off"/>{p.leftOutKey}</span></div>
    <svg className="chart" viewBox={`0 0 ${W} ${H}`} role="group" aria-label={p.chartLabel}>
      {[0, max / 2, max].map(v => <g key={v}><line className={v ? 'grid' : 'ax'} x1={L} x2={W - R} y1={y(v)} y2={y(v)}/><text x={L - 6} y={y(v) + 4} textAnchor="end">{v}</text></g>)}
      {preview.histogram.map((h, k) => { const x = L + band * k + (band - bw) / 2, tip = p.bar(h.detectedIn, n, h.kept, h.leftOut);
        return <g key={k}>
          {h.kept > 0 && <rect className="kept" x={x} y={y(h.kept)} width={bw} height={base - y(h.kept)}/>}
          {h.leftOut > 0 && <rect className="off" x={x} y={y(h.kept + h.leftOut)} width={bw} height={y(h.kept) - y(h.kept + h.leftOut)}/>}
          {k === top && h.kept + h.leftOut > 0 && <text className="lbl" x={x + bw / 2} y={y(h.kept + h.leftOut) - 4} textAnchor="middle">{h.kept + h.leftOut}</text>}
          {ticks.has(h.detectedIn) && <text x={x + bw / 2} y={base + 13} textAnchor="middle">{h.detectedIn}</text>}
          <rect className="hit" x={L + band * k} y={T - 10} width={band} height={base - T + 10} tabIndex={0} role="img" aria-label={tip}><title>{tip}</title></rect>
        </g>; })}
      <text x={L + (W - L - R) / 2} y={H - 2} textAnchor="middle">{p.axis(n)}</text>
    </svg>
    <details className="tbl"><summary>{p.table}</summary><table className="mini"><thead><tr>{p.tableHead.map(h => <th key={h} scope="col">{h}</th>)}</tr></thead>
      <tbody>{preview.histogram.map(h => <tr key={h.detectedIn}><td>{`${h.detectedIn} of ${n}`}</td><td>{h.kept + h.leftOut}</td><td>{h.kept}</td><td>{h.leftOut}</td></tr>)}</tbody></table></details>
  </>;
}

/** A typed day: a whole or decimal number of days in ±100 years; blank is no day; anything else is refused (undefined). */
const typedDay = (text: string): number | null | undefined => { const t = text.trim(); if (!t) return null; const n = Number(t); return Number.isFinite(n) && Math.abs(n) <= 36500 ? n : undefined; };

/** What this Prepare confirmed (back from the check): its samples, then each setting of the form it sent. */
function fromSaved(choices: PreparationChoices, saved: DatasetSettings): PrepareState {
  let state = prepareState(choices);
  if (Array.isArray(saved.samples)) state = setSamples(state, saved.samples as string[]);
  for (const field of state.fields) {
    const value = (saved as Record<string, unknown>)[field.name];
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') state = setValue(state, field.name, value);
  }
  return state;
}
const savedSeed = (saved: DatasetSettings | undefined) => {
  const value = (saved as Record<string, unknown> | undefined)?.imputationSeed;
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? String(value) : teamSeed;
};

/** Scene 3 · Prepare the data (nexo-entry-build.md C6): the 422's samples by group and Team's settings with Team's defaults, the
 *  live preview (C3; without it the settings alone, never blocking), and "Prepare and check", which opens the prepared session,
 *  confirms the study design when both answers are given, and hands the session on (the third argument; the contract names two).
 *  With two or more time points in the Metadata sheet it asks the patient follow-up (ui/followUp.ts): confirmed, the design is
 *  paired and its time point order goes to Team with the design. saved: what this Prepare confirmed (back from the check). */
export function PrepareScreen({ dataset, choices, saved, onPrepared, onCancel }: {
  dataset: { adminDatasetId: string; orderCode?: string; version?: number }; choices: PreparationChoices; saved?: DatasetSettings;
  onPrepared: (settings: DatasetSettings, sessionId: string, session: DatasetSession) => void; onCancel: () => void;
}) {
  const id = useId();
  // W4c: the lab's QC exclusions start unticked (the person may tick them again); Reset comes back to them. Review ASTR11:
  // back from the check, the samples this Prepare confirmed (saved.samples) are ticked again, not the lab's choice.
  const excluded = qcExclusionsOf(choices), initial = () => withQcExclusions(prepareState(choices), excluded);
  // Round-2 review ASTR19: and the preparation values and seed it confirmed; Team's defaults come back only with Reset.
  const [state, setState] = useState(() => saved ? fromSaved(choices, saved) : initial()), [seed, setSeed] = useState(() => savedSeed(saved));
  const savedDesign = validateSavedDesign(saved?.design), fields: SampleFields = choices.sampleFields ?? {};
  const [unit, setUnit] = useState(savedDesign?.unit ?? ''), [chosenRelationship, setRelationship] = useState<string | undefined>(savedDesign?.type);
  // The follow-up over every sample of the dataset (coverage counts the ticked ones); null without two time points.
  const [followUp, setFollowUp] = useState<FollowUp | null>(() => initialFollowUp(fields, state.samples, settingsFollowUp(saved)));
  const [followConfirmed, setFollowConfirmed] = useState(!!settingsFollowUp(saved) && !!followUp), [before, setBefore] = useState('');
  const reason = followUp?.patientField === PATIENT_FIELD ? deduceDesign(fields, state.selected) : undefined;
  const relationship = chosenRelationship ?? (reason ? 'paired' : '');
  const suggested = chosenRelationship === undefined && !!reason;
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<DatasetPreview | null>(null), [refused, setRefused] = useState('');
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [signIn, setSignIn] = useState(false);
  const has = (name: string) => state.fields.some(f => f.name === name), value = (name: string) => state.values[name];
  const detection = { adminDatasetId: dataset.adminDatasetId, samples: state.selected, minDetectionPct: value('minDetectionPct'), detectionScope: value('detectionScope'), dropNonDetected: value('dropNonDetected') };
  const detectionKey = JSON.stringify(detection);
  // Asked again once the slider (or any detection choice) has been still for 300 ms; an answer for older choices is dropped.
  useEffect(() => {
    if (!detection.samples.length) { setPreview(null); return; }
    const controller = new AbortController();
    // W4e review ASTR3: a refusal of the preparation itself (lab_prepares) is said in its sentence, not lost as "no counts".
    const timer = setTimeout(() => void datasetPreview(detection, controller.signal).then(answer => { if (!controller.signal.aborted) { setPreview(answer); setRefused(''); } },
      (e: unknown) => { if (!controller.signal.aborted) { setPreview(null); setRefused(e instanceof Error ? e.message : String(e)); } }), 300);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [detectionKey]);
  const seedChanged = /^\d+$/.test(seed) && seed !== teamSeed;
  const settings = (): DatasetSettings => ({ ...settingsBody(state), ...(seedChanged && { imputationSeed: Number(seed) }) });
  const changes = changeCount(state) + (seedChanged ? 1 : 0);
  const moreChanges = ['dropNonDetected', 'imputeZerosPerFile', 'imputeRemainingNAtoZero'].filter(name => state.fields.some(f => f.name === name && state.values[name] !== f.default)).length + (seedChanged ? 1 : 0);
  const reset = () => { setState(initial()); setSeed(teamSeed); };
  // ASTR11: Reset shows whenever the form is not where it starts (the lab's QC choice and Team's defaults), even when the
  // count is 0 (the excluded sample ticked again: Team's default, not the lab's).
  const start = initial(), differs = seedChanged || state.selected.join('\u0000') !== start.selected.join('\u0000') || state.fields.some(f => state.values[f.name] !== start.values[f.name]);
  async function prepare() {
    if (!canConfirm(state)) return;
    const body = settings();
    setBusy(true); setError(''); setSignIn(false);
    try {
      const result = await openDatasetSession(dataset.adminDatasetId, body);
      if (result.status !== 'ready') throw new Error(result.choices.message);
      let session = result.session;
      // Optional here: a refused design is asked again on the Canvas. A confirmed one travels in the settings, so the
      // board's own session (the sidecar's, or one prepared again) confirms it too.
      const follow = (followConfirmed || suggested) && followUp && relationship === 'paired'
        ? withVisitSamples(followUp, fields, body.samples) : undefined;
      if (unit && relationship) session = await (follow
        ? confirmDesign(session.sessionId, unit, relationship, timepointOrder(follow), follow)
        : confirmDesign(session.sessionId, unit, relationship)).then(design => ({ ...session, design }), () => session);
      const design = unit && relationship && session.design?.confirmed ? { design: { unit, type: relationship, confirmed: true, ...(follow && { followUp: follow }) } } : {};
      onPrepared({ ...body, ...design }, session.sessionId, session);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); setSignIn(e instanceof AdminSignInRequired); }
    finally { setBusy(false); }
  }
  const groups = sampleGroups(state), ticked = (name: string) => state.selected.includes(name);
  const segment = (name: string, words: Record<string, string>, label: string, stack = false) => {
    const field = state.fields.find(f => f.name === name)!;
    return <div className={stack ? 'seg stack' : 'seg'} role="group" aria-label={label}>{(field.choices ?? []).map(choice =>
      <button key={choice} type="button" aria-pressed={value(name) === choice} onClick={() => setState(prev => setValue(prev, name, choice))}>{words[choice] ?? choice}</button>)}</div>;
  };
  const check = (name: keyof typeof p & string) => has(name) && <label className="ck" key={name}><input type="checkbox" checked={!!value(name)} onChange={e => setState(prev => setValue(prev, name, e.target.checked))}/><span>{p[name] as string}</span></label>;
  const changed = (className: string) => <p className={className}>{changes ? p.changes(changes) : p.defaults}{differs && <button type="button" className="link" onClick={reset}>{p.reset}</button>}</p>;
  // Confirming the follow-up sets the relationship to paired (undo puts back the one before); choosing independent undoes it.
  const confirmFollowUp = (on: boolean) => { setFollowConfirmed(on); if (on) { setBefore(relationship); setRelationship('paired'); } else setRelationship(before); };
  const chooseRelationship = (value: string) => { setRelationship(value); if (value !== 'paired') setFollowConfirmed(false); };
  const commitDay = (label: string) => {
    const text = drafts[label]; if (text === undefined) return;
    const day = typedDay(text); setDrafts(prev => { const { [label]: _gone, ...rest } = prev; return rest; });
    if (day !== undefined) setFollowUp(prev => prev && { ...prev, timepoints: setDay(prev.timepoints, label, day) });
  };
  const stats = followUp && patientStats(fields, followUp.patientField, state.selected), cover = followUp && coverage(fields, followUp, state.selected);
  const scopeWords = p.scope[String(value('detectionScope'))] ?? String(value('detectionScope'));
  const facts: [string, string][] = [
    [p.factSamples, `${state.selected.length} of ${state.samples.length}${groups.length > 1 ? ` · ${groups.map(([g, names]) => `${names.filter(ticked).length} ${g}`).join(' · ')}` : ''}`],
    [p.factDetection, `${Number(value('minDetectionPct')) ? p.threshold(value('minDetectionPct'), scopeWords) : p.noThreshold}${value('dropNonDetected') ? p.neverDetected : ''}`],
    ...preview ? [[p.factLeftOut, preview.leftOut.length ? p.more3(preview.leftOut.slice(0, 3), Math.max(0, preview.leftOut.length - 3)) : p.noLipid] as [string, string]] : [],
    [p.factMissing, preview ? `${p.missingCount(preview.missing.values, preview.missing.cells)} · ${p.handling(!!value('useImputation'), !!value('imputeRemainingNAtoZero'))}`
      : p.handling(!!value('useImputation'), !!value('imputeRemainingNAtoZero')).replace(/^./, c => c.toUpperCase())],
    [p.factNormalization, p.method[String(value('normalizationMethod'))] ?? String(value('normalizationMethod'))],
    [p.factDesign, relationship === 'paired' ? p.pairedDesign(unit)
      : unit && relationship ? `${unit} · ${p.relationships[relationship].toLowerCase()}` : p.designNotSet],
    ...cover ? [[p.factFollowUp, followConfirmed ? p.coverage(cover.patients, cover.timepoints, cover.missing) : p.followUpNotSet] as [string, string]] : []
  ];
  const name = dataset.orderCode && dataset.version !== undefined ? d.projectTitle(dataset.orderCode, dataset.version) : null;
  const signed = signersLine(choices.signers), qcNote = (sample: string) => `${id}-qc-${state.samples.indexOf(sample)}`;
  return <div className="entry entry-step">
    <div className="prep">
      <section className="sheet form" aria-labelledby={`${id}-title`}>
        <button type="button" className="crumb" onClick={onCancel}><Icon name="left"/>{p.start}</button>
        <h1 id={`${id}-title`}>{name ? p.title(name) : p.untitled}</h1>
        {signed && <p className="signers">{signed}</p>}
        <p className="lede">{p.lede(preview?.total ?? null, state.samples.length)}</p>
        <form id={`${id}-form`} noValidate onSubmit={e => { e.preventDefault(); if (!busy) return prepare(); }}>
          <fieldset disabled={busy}>
            <div className="frow" role="group" aria-labelledby={`${id}-samples`}><div><h2 id={`${id}-samples`}>{p.samples}</h2><p>{p.samplesHelp}</p></div><div className="ctl">
              {groups.map(([group, names], i) => <div className="grp" role="group" aria-label={group} key={group}><b><i className="dot" style={{ background: groupColour(i) }}/>{group}</b>
                <div className="chips">{names.map(sample => <label className={excluded.has(sample) ? 'chipck qcx' : 'chipck'} key={sample} title={excluded.has(sample) ? qc.note(sample, excluded.get(sample)!) : undefined}><input type="checkbox" checked={ticked(sample)} aria-describedby={excluded.has(sample) ? qcNote(sample) : undefined} onChange={e => setState(prev => setSample(prev, sample, e.target.checked))}/>{sample}</label>)}</div></div>)}
              <div className="sampletools"><span aria-live="polite">{p.selected(state.selected.length, state.samples.length)}</span>
                <button type="button" className="link" onClick={() => setState(prev => setSamples(prev, prev.samples))}>{p.selectAll}</button>
                <button type="button" className="link" onClick={() => setState(prev => setSamples(prev, []))}>{p.clear}</button></div>
              {excluded.size > 0 && <ul className="qcnotes" aria-label={qc.notesLabel}>{[...excluded].map(([sample, why]) => <li key={sample} id={qcNote(sample)}>{qc.note(sample, why)}</li>)}</ul>}
              {!state.selected.length && <p className="err" role="alert"><span>{p.noSamples}</span></p>}
            </div></div>
            {has('minDetectionPct') && <div className="frow" role="group" aria-labelledby={`${id}-detection`}><div><h2 id={`${id}-detection`}>{p.detection}</h2><p>{p.detectionHelp}</p></div><div className="ctl">
              <label className="lab" htmlFor={`${id}-threshold`}>{p.keep}</label>
              <div className="slider"><input id={`${id}-threshold`} type="range" min={state.fields.find(f => f.name === 'minDetectionPct')!.min ?? 0} max={state.fields.find(f => f.name === 'minDetectionPct')!.max ?? 100}
                step={state.fields.find(f => f.name === 'minDetectionPct')!.step ?? 5} value={value('minDetectionPct') as number} onChange={e => setState(prev => setValue(prev, 'minDetectionPct', e.target.value))}/>
                <output htmlFor={`${id}-threshold`}>{`${value('minDetectionPct')} %`}</output><div className="ticks" aria-hidden="true"><span>0</span><span>50</span><span>100 %</span></div></div>
              {has('detectionScope') && <div className="ofrow"><span className="lab">{p.of}</span>{segment('detectionScope', p.scope, p.scopeLabel, true)}</div>}
            </div></div>}
            {has('useImputation') && <div className="frow"><div><h2>{p.missing}</h2><p>{p.missingHelp}</p></div><div className="ctl">
              <label className="switch"><input type="checkbox" role="switch" checked={!!value('useImputation')} aria-describedby={`${id}-qrilc`} onChange={e => setState(prev => setValue(prev, 'useImputation', e.target.checked))}/><span>{p.qrilc}</span></label>
              <p className="help" id={`${id}-qrilc`}>{p.qrilcHelp}</p></div></div>}
            {has('normalizationMethod') && <div className="frow"><div><h2>{p.normalization}</h2><p>{p.normalizationHelp}</p></div><div className="ctl">{segment('normalizationMethod', p.method, p.normalizationLabel)}</div></div>}
            {followUp && stats && cover && <div className="frow followup" role="group" aria-labelledby={`${id}-followup`}><div><h2 id={`${id}-followup`}>{p.followUp}</h2><p>{p.followUpHelp}</p></div><div className="ctl">
              <div className="pair">
                <label>{p.patient}<select className="input" value={followUp.patientField} onChange={e => setFollowUp(prev => prev && { ...prev, patientField: e.target.value })}>{patientFields(fields).map(f => <option key={f}>{f}</option>)}</select></label>
                <p className="help patients" aria-live="polite">{p.patients(stats.patients, stats.followed)}</p>
              </div>
              <table className="mini times"><thead><tr>{p.timeHead.map(h => <th key={h} scope="col">{h}</th>)}</tr></thead>
                <tbody>{followUp.timepoints.map(t => <tr key={t.label}><td>{t.label}</td><td>
                  <input className="input day" type="number" step="any" inputMode="decimal" aria-label={p.dayLabel(t.label)} value={drafts[t.label] ?? (t.day === null ? '' : String(t.day))}
                    onChange={e => { const text = e.target.value; setDrafts(prev => ({ ...prev, [t.label]: text })); }} onBlur={() => commitDay(t.label)}
                    onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); commitDay(t.label); } }}/></td></tr>)}</tbody></table>
              <p className="help">{p.dayHelp}</p>
              <p className="coverage" aria-live="polite">{p.coverage(cover.patients, cover.timepoints, cover.missing, cover.several)}</p>
              {!followConfirmed && undated(followUp).length > 0 && <p className="help undated">{p.undated(undated(followUp))}</p>}
              {followConfirmed ? <p className="msg ok confirmed">{p.followUpConfirmed} <button type="button" className="link" onClick={() => confirmFollowUp(false)}>{p.undo}</button></p>
                : <button type="button" className="btn secondary" onClick={() => confirmFollowUp(true)}>{p.confirmFollowUp}</button>}
              {followConfirmed && !unit && <p className="help">{p.followUpUnit}</p>}
            </div></div>}
            <div className="frow"><div><h2>{p.design}</h2><p>{p.designHelp}</p></div><div className="ctl">
              <div className={reason ? "pair inferred-design" : "pair"}>
                <label>{p.unit}<select className="input" value={unit} onChange={e => setUnit(e.target.value)}><option value="">{p.chooseUnit}</option>{p.units.map(u => <option key={u}>{u}</option>)}</select></label>
                <label>{p.relationship}<select className="input" aria-label={p.relationship} aria-describedby={suggested ? `${id}-design-suggested ${id}-design-note` : `${id}-design-note`} value={relationship} onChange={e => chooseRelationship(e.target.value)}><option value="">{p.chooseRelationship}</option>{Object.keys(p.relationships).map(v => <option key={v} value={v}>{relationshipLabel(v, !!reason)}</option>)}</select></label>
              </div>
              {suggested && <p className="help" id={`${id}-design-suggested`}>{p.designSuggested}</p>}
              <p className="help" id={`${id}-design-note`}>{suggested ? reason : p.designNote}</p></div></div>
            <details className="more"><summary>{p.more} <span>{moreChanges ? p.moreChanged(moreChanges) : p.moreDefault}</span></summary><div className="in">
              {check('dropNonDetected')}{check('imputeZerosPerFile')}{check('imputeRemainingNAtoZero')}
              <div className="pair"><label>{p.seed}<input className="input seed" type="number" min="0" step="1" value={seed} onChange={e => setSeed(e.target.value)}/></label></div>
            </div></details>
          </fieldset>
          {changed('formfoot changed')}
        </form>
      </section>
      <aside className="card side" aria-label={p.sideLabel}>
        <h2>{p.side}</h2>
        {refused && <p className="msg bad" role="alert">{refused}</p>}
        {preview && <div className="hero" aria-live="polite"><b>{preview.kept}</b><span>{p.kept(preview.kept, preview.total)}</span></div>}
        {preview && preview.kept < 2 && <p className="msg bad" role="alert">{p.tooFew}</p>}
        {preview && histogram(preview)}
        <dl className="facts">{facts.map(([term, text]) => <div key={term}><dt>{term}</dt><dd>{text}</dd></div>)}</dl>
      </aside>
    </div>
    <div className="stickybar"><div className="in">
      <p className="stat">{preview ? <><b>{preview.kept}</b> {p.barKept(preview.kept, preview.total)}</> : p.barSamples(state.selected.length, state.samples.length)}</p>
      {error ? <p className="grow err" role="alert">{error}{signIn && <> <a className="link" href={adminSignInUrl(location.href)}>{p.signIn}</a></>}</p> : changed('grow changed')}
      <button type="button" className="btn secondary" disabled={busy} onClick={onCancel}>{p.cancel}</button>
      <button type="submit" form={`${id}-form`} className="btn primary" disabled={busy || !canConfirm(state)} aria-busy={busy || undefined}>{busy ? p.preparing : p.go}</button>
    </div></div>
  </div>;
}
