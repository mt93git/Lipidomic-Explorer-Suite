import { useEffect, useState } from 'react';
import { followUpInfo, type FollowUpInfo } from '../../api/followUp';
import { analysisGeneration } from '../../analysisGeneration';
import type { CanvasHandle } from '../../canvas/handle';
import type { Node } from '../../api';
import { chartOptions, selectedDay, changesOnly, patientNote, type ChartOptions, type ChartKind } from '../../followUpCharts/model';

interface Fields {
  kind: ChartKind; options: ChartOptions; days: string[]; day: string; inference: boolean;
  change: (patch: Partial<ChartOptions>) => void;
}
export function ChartFields({kind,options:o,days,day,inference,change}: Fields) {
  return <section className="inspector-section" data-section="plotted"><h3>Plotted data</h3>
    {kind === 'volcano' && <label className="stats-field">Time point<select aria-label="Time point" value={days.includes(o.timepoint) ? o.timepoint : ''}
      onChange={e=>change({timepoint:e.target.value})}><option value="">Follow canvas · {day}</option>{days.map(d=><option key={d}>{d}</option>)}</select></label>}
    <label className="stats-field">Level<select aria-label="Level" value={o.level} onChange={e=>change({level:e.target.value as ChartOptions['level']})}>
      <option value="class">Class</option><option value="subclass">Subclass</option>{kind === 'volcano' && <option value="lipid">Lipid</option>}</select></label>
    <label className="stats-field">Test<select aria-label="Test" value={o.test} disabled={!inference} onChange={e=>change({test:e.target.value as ChartOptions['test']})}>
      <option value="t">Paired t-test</option><option value="wilcoxon">Wilcoxon signed-rank</option></select></label>
    {kind === 'volcano' && inference && <>
      <label className="stats-field">Significance axis<select aria-label="Significance axis" value={o.axis} onChange={e=>change({axis:e.target.value as ChartOptions['axis']})}>
        <option value="q">q value (BH)</option><option value="p">p value</option></select></label>
      <h3>Highlight thresholds</h3>
      {(['change','q'] as const).map(key => { const label = key === 'change' ? 'Absolute change' : 'q threshold';
        return <label className="stats-field" key={key}>{label}<input key={o[key]} aria-label={label} type="number" min="0" max={key === 'q' ? 1 : undefined}
          step="any" defaultValue={o[key]} onKeyDown={e=>{if(e.key==='Enter') e.currentTarget.blur();}}
          onBlur={e=>{const field=e.currentTarget; if(field.value && field.validity.valid) change({[key]:field.valueAsNumber}); else field.value=String(o[key]);}}/></label>;})}
    </>}
    {!inference && <p className="field-help">{changesOnly}</p>}
    {kind === 'heatmap' && inference && <p className="field-help">A dot marks q &lt; 0.05.</p>}
    <p className="field-help">{patientNote}</p>
  </section>;
}
export function FollowUpSection({node,kind,handle}:{node:Node;kind:ChartKind;handle:CanvasHandle}) {
  const session = handle.getSession(), generation = analysisGeneration(session.sessionId);
  const [info,setInfo] = useState<FollowUpInfo>(), [error,setError] = useState('');
  useEffect(()=>{let active=true; setError(''); setInfo(undefined);
    void followUpInfo(session).then(next=>{if(active)setInfo(next);},e=>{if(active)setError(String(e));});
    return ()=>{active=false;};},[session,generation]);
  if (!info?.available) return <p className="field-help">{error || info?.reason || 'Loading follow-up…'}</p>;
  const options = chartOptions(kind,node.instance?.inputs ?? {});
  const day = selectedDay(info.timepoints,info.reference,{...options,timepoint:''},handle.followUpView?.()?.selection.day);
  return <ChartFields kind={kind} options={options} days={info.timepoints.filter(v=>v.label!==info.reference).map(v=>v.label)}
    day={day} inference={info.inference} change={patch=>handle.updateCardInputs(node.id,{...options,...patch})}/>;
}
