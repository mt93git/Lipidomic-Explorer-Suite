import type { CanvasState, DocumentItem, Node } from '../state/document';
import type { Nexo } from '../state/nexo';
import { validate, prune, moveNode } from '../state/tabs';
import { validateState } from '../state/validate';
import { followUpEntry } from './catalog';

export interface SavedFollowUpPlot {
  controls?: Record<string,unknown>; node: Node; at: number; tab: string; order: number; deselected: boolean; items: DocumentItem[];
}
// The API owns the ledger's "cards" field. Keep these client-rendered plots in
// their own node entries in the same nexo-canvas-v1.json member.
export function splitFollowUpPlots(state: CanvasState, member?: Nexo) {
  if (!state.nodes.some(node => followUpEntry(node.id))) return {state,member};
  const ids = state.nodes.map(n => n.id);
  const tabs = validate(state.tabs, ids);
  const plots = state.nodes.flatMap((node,at) => followUpEntry(node.id) ? [{
    node:{...node,visual:node.visual ?? {}}, controls:member?.nodes[node.id]?.inputs, at, tab:tabs.tabs.find(t => t.nodes.includes(node.id))!.id, order:tabs.figure.order.indexOf(node.id),
    deselected:tabs.figure.deselected.includes(node.id),
    items:state.document?.items.filter(i => i.type === 'figure' && i.nodeId === node.id) ?? [],
  }] : []);
  const nodes = state.nodes.filter(n => !followUpEntry(n.id));
  const packed: Nexo = {...member,version:1,nodes:{...member?.nodes}};
  for (const plot of plots) {
    const {inputs: _inputs,...entry} = packed.nodes[plot.node.id] ?? {};
    packed.nodes[plot.node.id] = {...entry,followUpPlot:plot};
  }
  return {state:{...state,nodes,tabs:state.tabs && prune(tabs,nodes.map(n => n.id)),
    ...(state.document && {document:{...state.document,items:state.document.items.filter(i => i.type !== 'figure' || !followUpEntry(i.nodeId))}})},
    member:packed};
}
export function joinFollowUpPlots(state: CanvasState, member?: Nexo|null): CanvasState {
  const plots = Object.entries(member?.nodes ?? {}).flatMap(([id,entry]) =>
    entry?.followUpPlot?.node?.id === id && followUpEntry(id) ? [entry.followUpPlot] : []);
  if (!plots.length) return state;
  const result = structuredClone(state);
  const tabs = validate(result.tabs,result.nodes.map(n => n.id));
  const admitted: SavedFollowUpPlot[] = [];
  for (const saved of plots.sort((a,b) => a.at-b.at).slice(0,40)) {
    const node = saved?.node;
    if (node.kind !== 'plot' || node.instance || result.nodes.some(n => n.id === node.id)) continue;
    if (!validateState({version:'1',libraryHidden:false,nodes:[node]}).ok || result.nodes.length >= 40) continue;
    result.nodes.splice(saved.at,0,node);
    tabs.tabs[0].nodes.push(node.id); moveNode(tabs,node.id,saved.tab);
    if (saved.deselected) tabs.figure.deselected.push(node.id);
    if (result.document && Array.isArray(saved.items)) {
      const items = saved.items.filter(i => i?.type === 'figure' && i.nodeId === node.id);
      const document = {...result.document,items:[...result.document.items,...items]};
      if (validateState({...result,document}).ok) result.document = document;
    }
    admitted.push(saved);
  }
  for (const saved of admitted.sort((a,b) => a.order-b.order)) if (saved.order >= 0) tabs.figure.order.splice(saved.order,0,saved.node.id);
  result.tabs = tabs;
  return result;
}

/** On the live canvas the inspector uses the usual per-card input store. */
export function liveFollowUpMember(member: Nexo): Nexo {
  const nodes = {...member.nodes};
  for (const [id,entry] of Object.entries(nodes)) {
    if (!entry?.followUpPlot || !followUpEntry(id)) continue;
    const {followUpPlot,...rest} = entry;
    nodes[id] = {...rest,inputs:followUpPlot.controls ?? {}};
  }
  return {...member,nodes};
}
