import type { ChangeRow, Test, TrajectoryPoint } from '../api/followUp';
import type { Figure } from '../editor/applyEditor';
import { DIRECTION_COLORS } from '../ledger/model';
import type { FollowUpSelection } from '../followUpView/model';
import { testName } from './model';
import { empty, subtitle, withLensNotes } from './frame';

export function pairsFor(points: TrajectoryPoint[], reference: string, timepoint: string) {
  const baseline = new Map(points.filter(p => p.timepoint === reference).map(p => [p.patient,p.value]));
  return points.flatMap(p => {
    const ref = baseline.get(p.patient);
    return p.timepoint === timepoint && ref != null && p.change !== null
      ? [{patient:p.patient, reference:ref, value:p.value, change:p.change}] : [];
  }).sort((a,b) => a.change - b.change || a.patient.localeCompare(b.patient));
}
const probability = (v: number|null) => v === null ? 'unavailable' : Number(v.toPrecision(3)).toString();
export function pairedChange(pairs: ReturnType<typeof pairsFor>, row: ChangeRow|undefined, inference: boolean,
  test: Test, reference: string, timepoint: string, neutral: string): Figure {
  const name = testName(test);
  const note = !inference ? 'Statistics are off for this design' : !row ? 'No paired results' :
    name + ' p = ' + probability(row.p) + ' · q = ' + probability(row.q) + ' · ' + row.nPairs + ' pairs';
  return pairedFigure(pairs, note, reference, timepoint, neutral);
}
/** One patient's two values and their change, in the caller's order. */
export interface Pair { patient: string; reference: number; value: number; change: number }
/** How one end of the pairs is drawn, over the default (behaviour: the end's shape and low-sample mark, its hover). */
export interface PairEnd { marker?: Record<string, unknown>; customdata?: unknown[]; hovertemplate?: string }
/** The paired drawing alone: a line per patient from the reference value to the later one, coloured by the sign of the
 *  change, with the caller's note under the title. The lipid card passes its test line; the behaviour cards pass their
 *  median and range (behaviourCharts), never a test. Without `ends` the lipid drawing is unchanged. Presentation only. */
export function pairedFigure(pairs: Pair[], note: string, reference: string, timepoint: string, neutral: string,
  axis = 'Value (log2)', none = 'No complete pairs at this visit', ends: {reference?: PairEnd; value?: PairEnd} = {}): Figure {
  const patients = pairs.map(p => p.patient);
  const colours = pairs.map(p => p.change > 0 ? DIRECTION_COLORS.Up : p.change < 0 ? DIRECTION_COLORS.Down : neutral);
  const data: Figure['data'] = pairs.map((p,i) => ({type:'scatter',mode:'lines',x:[p.reference,p.value],y:[p.patient,p.patient],
    line:{color:colours[i],width:3}, hoverinfo:'skip', showlegend:false}));
  for (const [i, key] of (['reference','value'] as const).entries()) {
    const end = ends[key];
    data.push({type:'scatter',mode:'markers',
      name:i ? timepoint : reference, x:pairs.map(p => p[key]), y:patients, marker:{color:colours,size:10,symbol:i ? 'circle' : 'circle-open',...end?.marker},
      ...(end?.customdata ? {customdata:end.customdata} : {}),
      hovertemplate:end?.hovertemplate ?? '%{y}<br>%{x:.3g}<extra>%{fullData.name}</extra>'});
  }
  return {data, layout:{margin:{l:52,r:20,t:46,b:68}, annotations:[subtitle(note),...(!pairs.length ? [empty(none)] : [])],
    legend:{orientation:'h',y:-.22},xaxis:{title:axis},yaxis:{type:'category',categoryorder:'array',categoryarray:patients}}};
}

/** The canvas Patient lens on the paired card: the chosen patient's pair stays, the others take the lens's muted opacity.
 *  A patient without a pair at this visit leaves every pair as drawn, and a lens note under the subtitle says why. */
export function pairedLens(figure: Figure, selection: FollowUpSelection, muted: number): {figure: Figure; showsAllDays: boolean; caption: string} {
  const patient = selection.patient;
  const paired = !!patient && figure.data.some(t => t.mode === 'lines' && t.y?.[0] === patient);
  if (!patient) return {figure, showsAllDays:false, caption:''};
  if (!paired) return {figure:withLensNotes(figure, [patient + ' has no pair at this visit (Patient lens not applied)']), showsAllDays:false, caption:''};
  const opacity = (p: unknown) => p === patient ? 1 : muted;
  return {figure:{layout:figure.layout, data:figure.data.map(t => t.mode === 'lines' ? {...t,opacity:opacity(t.y[0])}
    : {...t,marker:{...t.marker,opacity:(t.y as unknown[]).map(opacity)}})}, showsAllDays:false, caption:'Patient ' + patient + ' highlighted'};
}
