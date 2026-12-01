import { useEffect, useId, useState, useSyncExternalStore } from 'react';
import { followUpChange, followUpInfo, type FollowUpInfo, type Level } from '../../api/followUp';
import { analysisGeneration, onAnalysisChange } from '../../analysisGeneration';
import type { CanvasHandle } from '../../canvas/handle';
import type { Node } from '../../api';
import { chartOptions, chooseFeature, featuresOf, levelsFor, selectedDay, showsOneFeature, showsOneVisit,
  changesOnly, patientNote, summarisesPatients, type ChartOptions, type ChartKind } from '../../followUpCharts/model';

const levelNames: Record<Level,string> = {category:'Category', class:'Class', subclass:'Subclass', lipid:'Lipid'};
interface Fields {
  kind: ChartKind; options: ChartOptions; days: string[]; day: string; inference: boolean;
  /** The levels the API offers; the card may draw fewer. */
  levels?: Level[];
  /** One-feature cards: the API's features at the chosen level and the one drawn. */
  features?: string[]; feature?: string;
  change: (patch: Partial<ChartOptions>) => void;
}
/** A searchable feature list: a choice is sent only when it names a feature of the level. Any other name keeps the
 *  drawn feature and says so under the field (on leaving it, or on Enter, which keeps the text to correct). */
export function FeatureField({features,feature,change}:{features:string[];feature:string;change:Fields['change']}) {
  const [query,setQuery] = useState(feature), [missing,setMissing] = useState(''), id = useId();
  useEffect(() => { setQuery(feature); setMissing(''); },[feature]);
  const check = () => { const name = query.trim(); setMissing(name && !features.includes(name) ? name : ''); };
  return <>
    <label className="stats-field">Feature<input aria-label="Feature" list={id + 'list'} value={query} autoComplete="off"
      aria-invalid={missing ? true : undefined} aria-describedby={id + 'note'}
      onFocus={e => e.target.select()} onBlur={() => { check(); setQuery(feature); }} onKeyDown={e => { if (e.key === 'Enter') check(); }}
      onChange={e => { const value = e.target.value; setQuery(value); setMissing(''); if (features.includes(value)) change({feature:value}); }}/></label>
    <datalist id={id + 'list'}>{features.map(f => <option key={f} value={f}/>)}</datalist>
    <p id={id + 'note'} className="field-error" aria-live="polite">{missing && 'No feature called ‘' + missing + '’ at this level'}</p>
  </>;
}
/** The Plotted data section of every follow-up card. */
export function ChartFields({kind,options:o,days,day,inference,levels,features = [],feature = '',change}: Fields) {
  const offered = levelsFor(kind).filter(l => !levels || levels.includes(l));
  return <section className="inspector-section" data-section="plotted"><h3>Plotted data</h3>
    {showsOneVisit(kind) && <label className="stats-field">Time point<select aria-label="Time point" value={days.includes(o.timepoint) ? o.timepoint : ''}
      onChange={e=>change({timepoint:e.target.value})}><option value="">Follow canvas · {day}</option>{days.map(d=><option key={d}>{d}</option>)}</select></label>}
    <label className="stats-field">Level<select aria-label="Level" value={o.level} onChange={e=>change({level:e.target.value as Level,feature:''})}>
      {offered.map(l => <option key={l} value={l}>{levelNames[l]}</option>)}</select></label>
    {showsOneFeature(kind) && <FeatureField features={features} feature={feature} change={change}/>}
    {kind !== 'trajectories' && <label className="stats-field">Test<select aria-label="Test" value={o.test} disabled={!inference} onChange={e=>change({test:e.target.value as ChartOptions['test']})}>
      <option value="t">Paired t-test</option><option value="wilcoxon">Wilcoxon signed-rank test</option></select></label>}
    {kind === 'trajectories' && <div className="export-formats" role="group" aria-label="Trajectory scale">
      {(['value','change'] as const).map(mode => { const label = mode === 'value' ? 'Value' : 'Change from baseline';
        return <button type="button" className="tc-chip" key={mode} aria-pressed={mode === o.mode} onClick={() => change({mode})}>{label}</button>; })}
    </div>}
    {kind === 'volcano' && inference && <>
      <label className="stats-field">Significance axis<select aria-label="Significance axis" value={o.axis} onChange={e=>change({axis:e.target.value as ChartOptions['axis']})}>
        <option value="q">q value (BH)</option><option value="p">p value</option></select></label>
      <h3>Highlight thresholds</h3>
      {(['change','q'] as const).map(key => { const label = key === 'change' ? 'Absolute change' : 'q threshold';
        return <label className="stats-field" key={key}>{label}<input key={o[key]} aria-label={label} type="number" min="0" max={key === 'q' ? 1 : undefined}
          step="any" defaultValue={o[key]} onKeyDown={e=>{if(e.key==='Enter') e.currentTarget.blur();}}
          onBlur={e=>{const field=e.currentTarget; if(field.value && field.validity.valid) change({[key]:field.valueAsNumber}); else field.value=String(o[key]);}}/></label>;})}
    </>}
    {!inference && kind !== 'trajectories' && <p className="field-help">{changesOnly}</p>}
    {kind === 'heatmap' && inference && <p className="field-help">A dot marks q &lt; 0.05.</p>}
    {summarisesPatients(kind) && <p className="field-help">{patientNote}</p>}
  </section>;
}
export function FollowUpSection({node,kind,handle}:{node:Node;kind:ChartKind;handle:CanvasHandle}) {
  const session = handle.getSession();
  const generation = useSyncExternalStore(cb => onAnalysisChange(session.sessionId,cb), () => analysisGeneration(session.sessionId), () => 0);
  const inputs = node.instance?.inputs ?? {}, options = chartOptions(kind,inputs);
  const [info,setInfo] = useState<FollowUpInfo>(), [features,setFeatures] = useState<string[]>(), [feature,setFeature] = useState('');
  const [error,setError] = useState('');
  useEffect(()=>{let active=true; setError(''); setInfo(undefined);
    void followUpInfo(session).then(next=>{if(active)setInfo(next);},e=>{if(active)setError(String(e));});
    return ()=>{active=false;};},[session,generation]);
  // One-feature cards list the features of the chosen level from the same change rows the card draws.
  useEffect(()=>{let active=true; setFeatures(undefined);
    if (showsOneFeature(kind) && info?.available) void followUpChange(session,options.level,options.test).then(({changes})=>{
      if(active){setFeatures(featuresOf(changes.rows)); setFeature(chooseFeature(changes.rows,options.feature));}},e=>{if(active)setError(String(e));});
    return ()=>{active=false;};},[session,info,kind,options.level,options.test,options.feature]);
  if (error) return <p className="field-help" role="alert">{error}</p>;
  if (!info?.available) return <p className="field-help" role="status">{info?.reason || 'Loading follow-up…'}</p>;
  if (showsOneFeature(kind) && !features) return <p className="field-help" role="status">Loading follow-up…</p>;
  const day = selectedDay(info.timepoints,info.reference,{...options,timepoint:''},handle.followUpView?.()?.selection.day);
  return <ChartFields kind={kind} options={options} days={info.timepoints.filter(v=>v.label!==info.reference).map(v=>v.label)}
    day={day} inference={info.inference} levels={info.levels} features={features} feature={feature}
    change={patch=>handle.updateCardInputs(node.id,{...options,...patch})}/>;
}
