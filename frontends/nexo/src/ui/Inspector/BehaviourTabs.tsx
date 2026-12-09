// The Data and Stats tabs of a behaviour card (phase P5b item 4); its Style and Export tabs are every card's.
import { useEffect, useState } from 'react';
import type { Node } from '../../api';
import type { CanvasHandle } from '../../canvas/handle';
import { behaviourInfo, type BehaviourKind } from '../../behaviour/catalog';
import { behaviourCard, type BehaviourCard, type BehaviourInputs, type StatsTable } from '../../behaviour/cards';
import { behaviourSummary } from '../../behaviour/session';
import { changedInputs, dataFields, statsLines, STATS_NOTE } from '../../behaviour/inspector';
import type { BehaviourSummary } from '../../behaviourCharts/types';
import { csvFile } from '../../followUpCharts/model';
import '../entry/BehaviourScreens.css';

/** Keeps a behaviour tab current with the canvas lens and the card's saved settings. */
function useLensRefresh(handle: CanvasHandle) {
  const [, refresh] = useState(0);
  useEffect(() => handle.onChange(() => refresh(n => n + 1)), [handle]);
  return handle.followUpView?.()?.selection ?? {};
}
const inputsOf = (handle: CanvasHandle, node: Node) => ((handle.getSession().canvas.nodes.find(n => n.id === node.id) ?? node).instance?.inputs ?? {}) as BehaviourInputs;

export function BehaviourDataTab({ node, handle, kind }: { node: Node; handle: CanvasHandle; kind: BehaviourKind }) {
  const selection = useLensRefresh(handle), session = handle.getSession();
  const [summary, setSummary] = useState<BehaviourSummary>(), [error, setError] = useState('');
  useEffect(() => { let live = true; behaviourSummary(session).then(s => { if (live) setSummary(s); }, e => { if (live) setError(String(e instanceof Error ? e.message : e)); }); return () => { live = false; }; }, [session]);
  if (error) return <p className="field-help" role="alert">{error}</p>;
  if (!summary) return <p className="field-help" role="status">Loading the dataset…</p>;
  const inputs = inputsOf(handle, node), fields = dataFields(kind, inputs, summary, selection);
  return <section className="inspector-section" data-section="plotted"><h3>Plotted data</h3>
    <p className="field-help">{behaviourInfo[kind].description}</p>
    {fields.map(f => <label className="stats-field" key={f.id}>{f.label}<select aria-label={f.label} value={f.value}
      onChange={e => handle.updateCardInputs(node.id, changedInputs(inputs, f.id, e.target.value) as Record<string, string>)}>
      {f.options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}</select></label>)}
    {!fields.length && <p className="field-help">This card draws the whole dataset.</p>}
  </section>;
}

/** The card as it draws now (the lens included): its Stats table and its CSV rows. */
function useCard(node: Node, handle: CanvasHandle, kind: BehaviourKind) {
  const selection = useLensRefresh(handle), inputs = inputsOf(handle, node), session = handle.getSession();
  const [card, setCard] = useState<BehaviourCard>(), [error, setError] = useState('');
  const key = JSON.stringify([inputs, selection.day ?? null, selection.patient ?? null]);
  useEffect(() => { let live = true; setError('');
    behaviourCard(session, kind, inputs, selection).then(c => { if (live) setCard(c); }, e => { if (live) setError(String(e instanceof Error ? e.message : e)); });
    return () => { live = false; }; }, [key, session, kind]);
  return { card, error };
}

export function BehaviourStatsTab({ node, handle, kind }: { node: Node; handle: CanvasHandle; kind: BehaviourKind }) {
  const { card, error } = useCard(node, handle, kind);
  if (error) return <p className="field-help" role="alert">{error}</p>;
  if (!card) return <p className="field-help" role="status">Loading the summary…</p>;
  if (!card.stats) return <p className="field-help">This card has no summary table.</p>;
  return <BehaviourStatsTable stats={card.stats}/>;
}

/** The median and range table: n, the low mark of a row with a low sample, then the API's notes and what is counted
 *  apart (Diagnosis pending), the low-sample rule and the units note. Names and ranges wrap; nothing is cut off. */
export function BehaviourStatsTable({ stats }: { stats: StatsTable }) {
  const lines = statsLines(stats), notes = [...new Set([...lines.map(l => l.note).filter(Boolean), ...stats.notes])];
  return <section className="inspector-section behaviour-stats" data-section="behaviour-stats"><h3>{stats.title}</h3>
    <p className="field-help">{STATS_NOTE}</p>
    <div className="behaviour-stats-scroll"><table className="mini behaviour-stats-table"><thead><tr><th scope="col">{stats.keyLabel}</th><th scope="col">n</th><th scope="col">Median</th><th scope="col">Range</th></tr></thead>
      <tbody>{lines.map(l => <tr key={l.key}><th scope="row">{l.key}{l.low && <span className="behaviour-low"> · low sample</span>}</th><td>{l.n}</td><td>{l.median}</td><td>{l.range}</td></tr>)}</tbody></table></div>
    {notes.map(n => <p className="field-help" key={n}>{n}</p>)}
  </section>;
}

/** The rows of a behaviour card for its Export tab's CSV (what the builders drew, from the API's answers). */
export async function behaviourCsv(handle: CanvasHandle, node: Node, kind: BehaviourKind) {
  const card = await behaviourCard(handle.getSession(), kind, inputsOf(handle, node), handle.followUpView?.()?.selection ?? {});
  // Named for what this card draws (its title), so two cards of one kind never export the same file name (P5BNEON-15).
  return csvFile(card.title.replace(/[\\/:*?"<>|]/g, '-') || node.label, card.csv.columns, card.csv.rows);
}
