import { useEffect, useId, useState, useSyncExternalStore } from 'react';
import type { ChangeRow, FollowUpInfo } from '../api/followUp';
import type { Inputs, Node } from '../api/types';
import type { CanvasHandle } from '../canvas/handle';
import { analysisGeneration, onAnalysisChange } from '../analysisGeneration';
import { chartOptions, chooseVisit } from './load';
import { chooseFeature, settings } from './selection';
import { isTrajectory } from './catalog';

export function FollowUpChartControls({node,handle}:{node:Node;handle:CanvasHandle}) {
  const inputs = handle.nexoInputs(node.id) ?? {};
  const {level,test} = settings(inputs);
  const session = handle.getSession();
  const generation = useSyncExternalStore(cb => onAnalysisChange(session.sessionId,cb), () => analysisGeneration(session.sessionId), () => 0);
  const [options,setOptions] = useState<Awaited<ReturnType<typeof chartOptions>>>();
  const [error,setError] = useState('');
  useEffect(() => {
    let active = true;
    setError(''); setOptions(undefined);
    void chartOptions(session,{level,test}).then(next => { if (active) setOptions(next); },
      e => { if (active) setError(String(e)); });
    return () => { active = false; };
  },[session,level,test,generation]);
  if (!options) return error ? <p role="alert">{error}</p> : <p role="status">Loading controls…</p>;
  return <ChartFields paired={!isTrajectory(node.id)} inputs={inputs} info={options.info} rows={options.change.rows}
    set={patch => handle.updateCardInputs(node.id,{...inputs,...patch})}/>;
}

export function ChartFields({paired,inputs,info,rows,set}:{paired:boolean;inputs:Inputs;info:FollowUpInfo;rows:ChangeRow[];set:(patch:Inputs)=>void}) {
  const {level,test,mode} = settings(inputs);
  const feature = chooseFeature(rows,inputs.feature), features = [...new Set(rows.map(r => r.feature))];
  const [query,setQuery] = useState(feature);
  useEffect(() => setQuery(feature),[feature]);
  const list = useId();
  return <section className="inspector-section" data-section="plotted"><h3>Plotted data</h3>
    <label className="stats-field">Level<select aria-label="Level" value={level} onChange={e => set({level:e.target.value,feature:''})}>
      {info.levels.map(l => <option key={l} value={l}>{l[0].toUpperCase()+l.slice(1)}</option>)}</select></label>
    <label className="stats-field">Feature<input aria-label="Feature" list={list} value={query} autoComplete="off"
      onFocus={e => e.target.select()} onChange={e => {const value=e.target.value; setQuery(value); if(features.includes(value)) set({feature:value});}}
      onBlur={() => setQuery(feature)}/></label>
    <datalist id={list}>{features.map(f => <option key={f} value={f}/>)}</datalist>
    {paired ? <>
      <label className="stats-field">Time point<select aria-label="Time point" value={chooseVisit(info.timepoints,info.reference,inputs.timepoint)}
        onChange={e => set({timepoint:e.target.value})}>{info.timepoints.filter(v => v.label !== info.reference).map(v => <option key={v.label}>{v.label}</option>)}</select></label>
      <label className="stats-field">Test<select aria-label="Test" value={test} onChange={e => set({test:e.target.value})}>
        <option value="t">Paired t-test</option><option value="wilcoxon">Wilcoxon signed-rank test</option></select></label>
    </> : <div className="export-formats" role="group" aria-label="Trajectory scale">
      {(['value','change'] as const).map(v => {const label=v === 'value' ? 'Value' : 'Change from baseline'; return <button type="button" className="tc-chip" key={v}
        aria-label={label} aria-pressed={v === mode} onClick={() => set({mode:v})}>{label}</button>;})}
    </div>}
  </section>;
}
