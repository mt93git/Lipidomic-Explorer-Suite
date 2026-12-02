import type { FollowUp } from '../state/nexo';
import type { Figure, PlotObject } from './applyEditor';

interface Visit { patient: string; order: number; undated: boolean }
export function scoreVisitMap(followUp: FollowUp): Map<string, Visit> {
  const ordered = [...followUp.timepoints].sort((a, b) => (a.day ?? Infinity) - (b.day ?? Infinity));
  const times = new Map(ordered.map((t, order) => [t.label, { order, undated: t.day === null }]));
  const visits = new Map<string, Visit>();
  for (const [sample, [patient, timepoint]] of Object.entries(followUp.samples ?? {})) {
    const time = times.get(timepoint);
    if (time) visits.set(sample, { patient, ...time });
  }
  return visits;
}

// 3D QC can draw group centroids or labels assembled from several fields. Only
// offer a trajectory for individual sample scores that the figure identifies.
export function hasVisitScores(figure: Figure, followUp?: FollowUp): boolean {
  const samples = followUp?.samples;
  if (!samples || String(figure.layout.title?.text ?? figure.layout.title).includes('3D PCA Score (Merged Samples)')) return false;
  return figure.data.some(trace => {
    const ids = trace.customdata ?? (trace.type === 'scatter3d' ? trace.text : undefined);
    return (Array.isArray(ids) ? ids : [ids]).some(id => typeof id === 'string' && Object.hasOwn(samples, id));
  });
}

interface Point { x: number; y: number; z?: number; color: string; size: number; trace: PlotObject; visit: Visit }

/** Style the drawn figure last, so series visibility and palette edits already apply to the points.
 * All shaft endpoints are scores from the figure. 3D cone vectors describe only the arrow direction. */
export function connectPatientVisits(figure: Figure, visits: ReadonlyMap<string, Visit>): Figure {
  const patients = new Map<string, Point[]>();
  for (const trace of figure.data) {
    const threeD = trace.type === 'scatter3d';
    if ((!threeD && (trace.type ?? 'scatter') !== 'scatter') || !trace.mode?.includes('markers') ||
        trace.meta?.teamLegendProxy || trace.meta?.teamNoEdit || trace.visible === false || trace.visible === 'legendonly') continue;
    // The dashboard supplies the sample in customdata. The QC 3D view supplies display labels:
    // only accept a label that is itself an exact sample ID.
    const ids = trace.customdata ?? (threeD ? trace.text : undefined);
    if (!ids) continue;
    for (let i = 0; i < trace.x?.length; i++) {
      const sample = Array.isArray(ids) ? ids[i] : trace.x.length === 1 ? ids : undefined;
      const visit = visits.get(sample), x = trace.x[i], y = trace.y?.[i], z = threeD ? trace.z?.[i] : undefined;
      if (!visit || !Number.isFinite(x) || !Number.isFinite(y) || (threeD && !Number.isFinite(z))) continue;
      const marker = trace.marker ?? {};
      const color = Array.isArray(marker.color) ? marker.color[i] : marker.color;
      if (typeof color !== 'string') continue;
      const size = (Array.isArray(marker.size) ? marker.size[i] : marker.size) ?? 6;
      const points = patients.get(visit.patient) ?? [];
      points.push({ x, y, z, color, size, trace, visit });
      patients.set(visit.patient, points);
    }
  }

  // Batch disconnected segments with the same appearance. The number of Plotly traces stays small
  // even when there are many patients. Original traces remain above these hover-skipped layers.
  const lines = new Map<string, PlotObject>(), cones = new Map<string, PlotObject>();
  const groups = new Map<PlotObject, string>();
  for (const points of patients.values()) {
    points.sort((a, b) => a.visit.order - b.visit.order);
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i];
      if (a.visit.order === b.visit.order) continue;
      const { trace, color } = b, group = trace.legendgroup || trace.name;
      if (!trace.legendgroup && group) groups.set(trace, group);
      const style = { legendgroup: group, meta: { nexoPatientVisits: true, teamNoEdit: true }, opacity: 0.45, showlegend: false, hoverinfo: 'skip' };
      const dash = b.visit.undated ? 'dash' : 'solid', threeD = b.z !== undefined;
      const key = JSON.stringify([group, color, dash]);
      let line = lines.get(key);
      if (!line) {
        line = { ...style, type: trace.type ?? 'scatter', mode: threeD ? 'lines' : 'lines+markers',
          line: { color, width: 1, dash }, x: [], y: [], ...(threeD ? { z: [], scene: trace.scene } : {
            xaxis: trace.xaxis, yaxis: trace.yaxis, marker: { color, symbol: 'arrow', angleref: 'previous', size: [], standoff: [] },
          }) };
        lines.set(key, line);
      }
      if (line.x.length) {
        line.x.push(null); line.y.push(null);
        if (threeD) line.z.push(null);
        else { line.marker.size.push(0); line.marker.standoff.push(0); }
      }
      line.x.push(a.x, b.x); line.y.push(a.y, b.y);
      if (!threeD) {
        line.marker.size.push(0, 9); line.marker.standoff.push(0, b.size / 2);
        continue;
      }
      line.z.push(a.z, b.z);
      const coneKey = JSON.stringify([group, color]);
      let cone = cones.get(coneKey);
      if (!cone) {
        cone = { ...style, type: 'cone', scene: trace.scene, anchor: 'tip', sizemode: 'scaled', sizeref: 0.2,
          colorscale: [[0, color], [1, color]], showscale: false, x: [], y: [], z: [], u: [], v: [], w: [] };
        cones.set(coneKey, cone);
      }
      cone.x.push(b.x); cone.y.push(b.y); cone.z.push(b.z);
      cone.u.push(b.x - a.x); cone.v.push(b.y - a.y); cone.w.push(b.z! - a.z!);
    }
  }
  if (!lines.size) return figure;
  const points = figure.data.map(t => groups.has(t) ? { ...t, legendgroup: groups.get(t) } : t);
  return { ...figure, data: [...lines.values(), ...cones.values(), ...points] };
}
