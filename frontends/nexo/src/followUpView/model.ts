import type { Figure } from '../editor/applyEditor';
import type { FollowUp } from '../state/nexo';
import { TIME_FIELD, type SampleFields } from '../ui/followUp';

export interface FollowUpIndex {
  days: string[];
  patients: string[];
  samples: ReadonlyMap<string, { patient?: string; day?: string }>;
}
export interface FollowUpSelection { day?: string }

export function followUpIndex(followUp: FollowUp, fields: SampleFields, sampleIds: readonly string[]): FollowUpIndex {
  const days = followUp.timepoints.map(point => point.label);
  const samples = new Map<string, { patient?: string; day?: string }>();
  const patients = new Set<string>();
  for (const id of sampleIds) {
    const patient = fields[followUp.patientField]?.[id];
    const day = fields[TIME_FIELD]?.[id];
    const visit = {
      ...(typeof patient === 'string' && patient.trim() && { patient }),
      ...(days.includes(day) && { day }),
    };
    samples.set(id, visit);
    if (visit.patient) patients.add(visit.patient);
  }
  return { days, patients: [...patients].sort(), samples };
}

type Trace = Figure['data'][number];

function sampleNames(value: unknown, index: FollowUpIndex): string[] {
  if (Array.isArray(value)) return value.flatMap(item => sampleNames(item, index));
  if (typeof value !== 'string') return [];
  if (index.samples.has(value)) return [value];
  // Team often includes the sample on its own line in the Plotly hover text.
  return value.split(/<br\s*\/?>|\r?\n/i).flatMap(line => {
    const match = /^\s*sample(?:\s+(?:id|name))?\s*:\s*(.+?)\s*$/i.exec(line.replace(/<\/?(?:b|strong)>/gi, ''));
    return match && index.samples.has(match[1]) ? [match[1]] : [];
  });
}

function pointSamples(trace: Trace, index: FollowUpIndex) {
  // Histograms, box/violin plots and other computed series must keep their original distributions.
  const type = trace.type ?? 'scatter';
  const axes = type === 'scatter3d' ? ['x', 'y', 'z']
    : ['scatter', 'scattergl', 'bar'].includes(type) ? ['x', 'y'] : [];
  const coordinates = axes.filter(axis => Array.isArray(trace[axis]));
  const count = Math.max(0, ...coordinates.map(axis => trace[axis].length));
  if (!count) return;
  const ids = Array.from({ length: count }, (_, point) => {
    const names = new Set(['ids', 'customdata', 'text', 'x'].flatMap(field => {
      const value = trace[field];
      return sampleNames(Array.isArray(value) ? value[point] : count === 1 ? value : undefined, index);
    }));
    return names.size === 1 ? index.samples.get([...names][0]) : undefined;
  });
  if (!ids.some(Boolean)) return;
  const partial = ids.some((visit, point) => !visit && coordinates.every(axis => trace[axis][point] != null));
  return { ids, coordinates, partial };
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

/** Mask only the drawing coordinates, preserving array positions, hover metadata and the original figure. */
export function viewFigure(figure: Figure, index?: FollowUpIndex, selection: FollowUpSelection = {}) {
  const { day } = selection;
  if (!index || !day) return { figure, showsAllDays: false };
  const traces = figure.data.map(trace => pointSamples(trace, index));
  if (!traces.some(Boolean) || traces.some(trace => trace?.partial)) return { figure, showsAllDays: true };
  const data = figure.data.map((trace, i) => {
    const points = traces[i];
    return points ? mask(trace, points.coordinates, point => points.ids[point]?.day !== day) : trace;
  });
  return { figure: { ...figure, data }, showsAllDays: false, caption: `Day ${day} only` };
}
