import type { Figure } from '../editor/applyEditor';
import type { FollowUp } from '../state/nexo';
import { TIME_FIELD, type SampleFields } from '../ui/followUp';

export interface FollowUpIndex {
  days: string[];
  patients: string[];
  samples: ReadonlyMap<string, { patient?: string; day?: string; group?: string }>;
}
export interface FollowUpSelection { day?: string; patient?: string }
export interface LensStyle { mutedOpacity: number; outline: string }
export interface FollowUpPlot { figure: Figure; caption: string }

export function followUpIndex(followUp: FollowUp, fields: SampleFields, sampleIds: readonly string[], groups?: Record<string,string>): FollowUpIndex {
  const days = followUp.timepoints.map(point => point.label);
  const samples = new Map<string, { patient?: string; day?: string }>();
  const patients = new Set<string>();
  for (const id of sampleIds) {
    const patient = fields[followUp.patientField]?.[id];
    const day = fields[TIME_FIELD]?.[id];
    const visit = {
      ...(groups?.[id] && {group:groups[id]}),
      ...(typeof patient === 'string' && patient.trim() && { patient }),
      ...(days.includes(day) && { day }),
    };
    samples.set(id, visit);
    if (visit.patient) patients.add(visit.patient);
  }
  return { days, patients: [...patients].sort(), samples };
}

type Trace = Figure['data'][number];
const position: Record<string, string[]> = {
  scatter: ['x', 'y'], scattergl: ['x', 'y'], scatter3d: ['x', 'y', 'z'], bar: ['x', 'y'], box: ['x', 'y'], violin: ['x', 'y'],
  scatterpolar: ['r', 'theta'], scatterpolargl: ['r', 'theta'], scatterternary: ['a', 'b', 'c'],
  scattergeo: ['lat', 'lon', 'locations'], scattercarpet: ['a', 'b'],
};

function sampleNames(value: unknown, index: FollowUpIndex): string[] {
  if (Array.isArray(value)) return value.flatMap(item => sampleNames(item, index));
  if (value && typeof value === 'object') return Object.entries(value).flatMap(([key, item]) =>
    /^(?:id|sample(?:[_ ]?(?:id|name))?)$/i.test(key) ? sampleNames(item, index) : []);
  if (typeof value !== 'string') return [];
  if (index.samples.has(value)) return [value];
  // Team often includes the sample on its own line in the Plotly hover text.
  return value.split(/<br\s*\/?>|\r?\n/i).flatMap(line => {
    const match = /^\s*sample(?:\s+(?:id|name))?\s*:\s*(.+?)\s*$/i.exec(line.replace(/<\/?(?:b|strong)>/gi, ''));
    return match && index.samples.has(match[1]) ? [match[1]] : [];
  });
}

function pointSamples(trace: Trace, index: FollowUpIndex, normalized: boolean) {
  // Stacked lines and computed transforms could change values when a point is masked.
  if (trace.stackgroup || trace.transforms?.length) return;
  const type = trace.type ?? 'scatter';
  const axes = position[type] ?? [];
  const category = trace.orientation === 'h' ? 'y' : 'x';
  // Every component of a normalized stack must share the sample's category to keep its denominator.
  if (type === 'bar' && normalized && (!Array.isArray(trace[category]) || !trace[category].every((id: string) => index.samples.has(id)))) return;
  const coordinates = axes.filter(axis => Array.isArray(trace[axis]));
  const count = Math.max(0, ...coordinates.map(axis => trace[axis].length));
  if (!count) return;
  const ids = Array.from({ length: count }, (_, point) => {
    const names = new Set(['ids', 'customdata', 'text', category].flatMap(field => {
      const value = trace[field];
      return sampleNames(Array.isArray(value) ? value[point] : count === 1 ? value : undefined, index);
    }));
    return names.size === 1 ? index.samples.get([...names][0]) : undefined;
  });
  if (!ids.some(Boolean)) return;
  const partial = ids.some((visit, point) => !visit && coordinates.every(axis => trace[axis][point] != null));
  const distribution = type === 'box' || type === 'violin';
  // A whole box or violin can be hidden as-is when every measurement belongs to the same sample.
  if (distribution && (partial || new Set(ids.filter(Boolean)).size !== 1)) return;
  return { ids, coordinates, partial, distribution };
}

function mask(trace: Trace, coordinates: string[], hide: (point: number) => boolean): Trace {
  const axes = trace.type === 'bar' ? [trace.orientation === 'h' ? 'x' : 'y'] : coordinates;
  return {
    ...trace,
    ...Object.fromEntries(axes.filter(axis => Array.isArray(trace[axis])).map(axis =>
      [axis, trace[axis].map((value: unknown, point: number) => hide(point) ? null : value)])),
    ...((trace.type ?? 'scatter').startsWith('scatter') && { connectgaps: false }),
  };
}

function dayAxes(layout: Figure['layout'], index: FollowUpIndex, day: string) {
  const result = { ...layout };
  const sampleLabels = (values: unknown): values is string[] =>
    Array.isArray(values) && values.length > 0 && values.every(id => index.samples.has(id));
  const shown = (id: string) => index.samples.get(id)?.day === day;
  for (const [key, axis] of Object.entries(layout)) {
    if (!/^[xy]axis\d*$/.test(key) || !axis) continue;
    const { tickvals, ticktext, categoryarray } = axis;
    if (sampleLabels(tickvals)) {
      result[key] = { ...axis, tickvals: tickvals.filter(shown) };
      if (Array.isArray(ticktext)) result[key].ticktext = ticktext.filter((_, i) => shown(tickvals[i]));
    }
    if (sampleLabels(categoryarray)) result[key] = { ...result[key], categoryarray: categoryarray.filter(shown) };
  }
  return result;
}

function markPoints(trace: Trace, hits: boolean[], style: LensStyle): Trace {
  const line = trace.marker?.line;
  const at = (value: unknown, point: number) => Array.isArray(value) ? value[point] : value;
  return {
    ...trace,
    opacity: 1,
    marker: {
      ...trace.marker,
      opacity: hits.map(hit => hit ? 1 : style.mutedOpacity),
      line: {
        ...line,
        width: hits.map((hit, i) => hit ? Math.max(2, Number(at(line?.width, i)) || 0) : at(line?.width, i) ?? 0),
        color: hits.map((hit, i) => hit ? style.outline : at(line?.color, i) ?? style.outline),
      },
    },
  };
}

/** Change drawing attributes only. Every point keeps its original array position and hover metadata. */
export function viewFigure(figure: Figure, index?: FollowUpIndex, selection: FollowUpSelection = {}, style?: LensStyle) {
  const { day, patient } = selection;
  if (!index || !(day || patient && style)) return { figure, showsAllDays: false };
  const traces = figure.data.map(trace => pointSamples(trace, index, !!figure.layout.barnorm));
  if (!traces.some(Boolean) || traces.some(trace => trace?.partial)) return { figure, showsAllDays: !!day };

  let highlighted = false;
  const overlays: Trace[] = [];
  const data = figure.data.map((trace, i) => {
    const points = traces[i];
    if (!points) return trace;
    const shown = (point: number) => !day || points.ids[point]?.day === day;
    if (points.distribution) {
      const sample = points.ids.find(Boolean)!;
      if (day && sample.day !== day) return { ...trace, visible: false };
      if (!patient || !style) return trace;
      if (sample.patient !== patient) return { ...trace, opacity: style.mutedOpacity };
      if (trace.visible !== false && trace.visible !== 'legendonly') highlighted = true;
      return { ...trace, opacity: 1, line: { ...trace.line, color: style.outline, width: Math.max(2, trace.line?.width ?? 0) } };
    }
    const drawn = day ? mask(trace, points.coordinates, point => !shown(point)) : trace;
    if (!patient || !style) return drawn;

    const hits = points.ids.map((visit, point) => shown(point) && visit?.patient === patient);
    const any = hits.some(Boolean);
    if (any && trace.visible !== false && trace.visible !== 'legendonly') highlighted = true;
    const type = trace.type ?? 'scatter';
    if (type === 'bar' || type !== 'scatter3d' && trace.mode === 'markers') return markPoints(drawn, hits, style);
    if (!any) return { ...drawn, opacity: style.mutedOpacity };

    // A connected series keeps its original path. A marker layer draws the outline without joining the highlighted visits.
    const legendgroup = drawn.legendgroup || `nexo-follow-up-${i}`;
    const overlay = mask(drawn, points.coordinates, point => !hits[point]);
    overlays.push({
      ...overlay, legendgroup, showlegend: false, mode: 'markers', fill: 'none', opacity: 1,
      marker: { ...drawn.marker, opacity: 1, line: { ...drawn.marker?.line, color: style.outline, width: 2 } },
    });
    return { ...drawn, legendgroup, opacity: style.mutedOpacity };
  });
  const caption = [
    day && `Day ${day} only`,
    patient && style && (highlighted ? `Patient ${patient} highlighted` : `Patient ${patient} has no samples shown`),
  ].filter(Boolean).join(' · ');
  return { figure: { ...figure, data: [...data, ...overlays], layout: day ? dayAxes(figure.layout, index, day) : figure.layout }, showsAllDays: false, caption };
}

const escapeText = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/** Caption a figure export without changing the plot drawn on the canvas. */
export function withFollowUpCaption(figure: Figure, caption: string): Figure {
  // No caption (the follow-up cards' title and note rows say it all): no line kept for one under the plot.
  if (!caption.trim()) return figure;
  const { layout } = figure, bottom = layout.margin?.b ?? 80;
  return { ...figure, layout: {
    ...layout, margin: { ...layout.margin, b: bottom + 24 },
    annotations: [...(layout.annotations ?? []), {
      text: escapeText(caption), showarrow: false, xref: 'paper', yref: 'paper', x: 0, y: 0,
      xanchor: 'left', yanchor: 'top', yshift: -(bottom + 4),
    }],
  } };
}
