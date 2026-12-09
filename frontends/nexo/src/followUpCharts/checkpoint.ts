import type { CanvasState, DocumentItem, Node } from '../state/document';
import type { Nexo } from '../state/nexo';
import { validateState } from '../state/validate';
import { isLocalChart } from '../localCharts';
import { behaviourKind } from '../behaviour/catalog';

/** The dataset kind of the board being saved or reopened (decision G7.5: kinds never mix in a checkpoint). */
export type BoardKind = 'behaviour' | 'lipidomics';
const ofKind = (node: Node, kind: BoardKind) => node.kind !== 'plot' || !!behaviourKind(node.instance?.source) === (kind === 'behaviour');
/** The board without the plot cards of the other kind: a behaviour board keeps only its behaviour cards (and its
 *  illustrations), a lipid board never keeps a behaviour card. Tabs, figure order and page items follow. */
export function onlyKind(canvas: CanvasState, kind?: BoardKind): CanvasState {
  if (!kind || canvas.nodes.every(n => ofKind(n, kind))) return canvas;
  const state = structuredClone(canvas), keep = new Set(state.nodes.filter(n => ofKind(n, kind)).map(n => n.id)), kept = (id: string) => keep.has(id);
  state.nodes = state.nodes.filter(n => kept(n.id));
  for (const tab of state.tabs?.tabs ?? []) tab.nodes = tab.nodes.filter(kept);
  if (state.tabs?.figure) for (const key of ['deselected','order'] as const) state.tabs.figure[key] = state.tabs.figure[key].filter(kept);
  if (state.document) state.document.items = state.document.items.filter(item => item.type !== 'figure' || kept(item.nodeId));
  return state;
}

interface Placed<T> { at: number; value: T }
export interface SavedChart {
  node: Node; at: number; tab?: string; tabAt: number; order: number; deselected: number; items: Placed<DocumentItem>[];
}
/** The ledger's placement convention. Keep the node and its figure references in Nexo's member. */
export function packCharts(whole: CanvasState, member?: Nexo, kind?: BoardKind) {
  const canvas = onlyKind(whole, kind);
  if (!canvas.nodes.some(n => isLocalChart(n.instance?.source))) return {state:canvas,nexo:member};
  const state = structuredClone(canvas);
  const nexo: Nexo = {...member,version:1,nodes:{...member?.nodes}};
  const owned = new Set<string>();
  state.nodes.forEach((node,at) => {
    if (!node.instance || !isLocalChart(node.instance.source)) return;
    const instance = node.instance as typeof node.instance & {instanceId?:string};
    node.instance = {id:instance.id ?? instance.instanceId!,source:instance.source,inputs:instance.inputs};
    const id = node.id, tab = state.tabs?.tabs.find(t => t.nodes.includes(id)), figure = state.tabs?.figure;
    const items = (state.document?.items ?? []).flatMap((value,at) => value.type === 'figure' && value.nodeId === id ? [{at,value}] : []);
    nexo.nodes[id] = {...nexo.nodes[id],followUpCard:{node,at,tab:tab?.id,tabAt:tab?.nodes.indexOf(id) ?? -1,
      order:figure?.order.indexOf(id) ?? -1,deselected:figure?.deselected.indexOf(id) ?? -1,items}};
    owned.add(id);
  });
  const team = (id:string) => !owned.has(id);
  state.nodes = state.nodes.filter(n => team(n.id));
  for (const tab of state.tabs?.tabs ?? []) tab.nodes = tab.nodes.filter(team);
  if (state.tabs?.figure) for (const key of ['deselected','order'] as const) state.tabs.figure[key] = state.tabs.figure[key].filter(team);
  if (state.document) state.document.items = state.document.items.filter(item => item.type !== 'figure' || team(item.nodeId));
  return {state,nexo};
}
function insert<T>(list: T[], positions: Placed<T>[]) {
  for (const {at,value} of positions.filter(p=>p.at >= 0).sort((a,b)=>a.at-b.at)) list.splice(at,0,value);
}
/** A malformed optional member must never prevent opening the Team board. */
export function unpackCharts(saved: CanvasState, nexo?: Nexo | null, kind?: BoardKind): CanvasState {
  const state = onlyKind(saved, kind);
  try {
    const cards = Object.entries(nexo?.nodes ?? {}).flatMap(([id,entry]) => {
      const card = entry.followUpCard;
      return card?.node.id === id && isLocalChart(card.node.instance?.source) && (!kind || ofKind(card.node, kind)) ? [card] : [];
    });
    if (!cards.length) return state;
    const canvas = structuredClone(state);
    insert(canvas.nodes,cards.map(c=>({at:c.at,value:c.node})));
    for (const tab of canvas.tabs?.tabs ?? []) insert(tab.nodes,cards.filter(c=>c.tab===tab.id).map(c=>({at:c.tabAt,value:c.node.id})));
    if (canvas.tabs?.figure) for (const key of ['deselected','order'] as const)
      insert(canvas.tabs.figure[key],cards.map(c=>({at:c[key],value:c.node.id})));
    if (canvas.document) insert(canvas.document.items,cards.flatMap(c=>c.items));
    // A live shared board may carry an unsaved Team instance with instanceId instead of id.
    const nodes = canvas.nodes.map(n => {
      const instance = n.instance as (typeof n.instance & {instanceId?:string});
      return instance && !instance.id ? {...n,instance:{...instance,id:instance.instanceId}} : n;
    });
    return validateState({...canvas,nodes}).ok ? canvas : state;
  } catch { return state; }
}
/** The live board keeps follow-up cards on the canvas: drop their saved copies (and the empty slots a shared board
 *  keeps after an undo) from Nexo's member, so a removed card never comes back from a stale copy. */
export function liveMember<T extends Nexo | null | undefined>(nexo: T): T {
  if (!nexo?.nodes || !Object.values(nexo.nodes).some(entry => entry && 'followUpCard' in entry)) return nexo;
  const nodes = {...nexo.nodes};
  for (const [id,entry] of Object.entries(nodes)) if (entry && 'followUpCard' in entry) {
    const {followUpCard:_,...rest} = entry;
    if (Object.keys(rest).length) nodes[id] = rest; else delete nodes[id];
  }
  return {...nexo,nodes};
}
