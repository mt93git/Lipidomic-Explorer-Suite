// P5b review fix (P5BSOL-5, decision G7.5): a checkpoint never mixes the two dataset kinds. Saving and reopening a
// behaviour board keeps only behaviour cards; saving and reopening a lipid board drops any behaviour card.
import { expect, it } from 'vitest';
import { packCharts, unpackCharts } from './checkpoint';
import { initial } from '../state/tabs';
import type { CanvasState, Node } from '../state/document';

const plot = (id: string, source?: string): Node => ({kind:'plot',id,label:id,x:0,y:0,width:440,height:380,visual:{},
  ...(source && {instance:{id:id.split('-')[0],source,inputs:{}}})});
const behaviourCard = plot('tcinstance_b1-mix-group', 'nexo_behaviour-mix-group');
const followUpCard = plot('tcinstance_f1-volcano', 'nexo_followup-volcano');
const teamCard = plot('results_dashboard-plot_pca');
const illustration: Node = {kind:'illustration',id:'ill_1',label:'Neutrophil',x:0,y:0,width:240,height:240,visual:{},assetId:'neutrophil',assetVersion:'1',color:'#336699'};
function board(nodes: Node[]): CanvasState {
  const tabs = initial(nodes.map(n => n.id)); tabs.figure.order = nodes.map(n => n.id);
  return {version:'1',libraryHidden:false,nodes,tabs,document:{version:'1',layout:'free',orientation:'portrait',paper:'a4',
    items:nodes.map((n,z) => ({type:'figure' as const,id:'item_'+(z+1),z,x:0,y:0,width:120,height:80,nodeId:n.id,caption:'Figure '+(z+1)}))}};
}
const ids = (state: CanvasState) => state.nodes.map(n => n.id);
const everywhere = (state: CanvasState) => JSON.stringify([state.tabs, state.document]);

it('saves a behaviour board with its behaviour cards only, never a lipid, Team or follow-up card', () => {
  const {state,nexo} = packCharts(board([behaviourCard, followUpCard, teamCard, illustration]), {version:1,nodes:{}}, 'behaviour');
  expect(Object.keys(nexo!.nodes)).toEqual([behaviourCard.id]);
  expect(ids(state)).toEqual([illustration.id]);
  for (const gone of [followUpCard.id, teamCard.id]) expect(everywhere(state)).not.toContain(gone);
  expect(ids(unpackCharts(state, nexo, 'behaviour'))).toEqual([behaviourCard.id, illustration.id]);
});

it('reopens a behaviour checkpoint without a lipid card that a mixed member or canvas carries', () => {
  const mixed = packCharts(board([behaviourCard, followUpCard, teamCard]), {version:1,nodes:{}});
  const reopened = unpackCharts(mixed.state, mixed.nexo, 'behaviour');
  expect(ids(reopened)).toEqual([behaviourCard.id]);
  expect(everywhere(reopened)).not.toContain(followUpCard.id);
  expect(everywhere(reopened)).not.toContain(teamCard.id);
});

it('saves and reopens a lipid board without a behaviour card, and leaves its own cards as they were', () => {
  const lipid = board([followUpCard, teamCard]);
  const plain = packCharts(lipid, {version:1,nodes:{}});
  expect(packCharts(lipid, {version:1,nodes:{}}, 'lipidomics')).toEqual(plain);
  expect(unpackCharts(plain.state, plain.nexo, 'lipidomics')).toEqual(lipid);
  const {state,nexo} = packCharts(board([followUpCard, behaviourCard, teamCard]), {version:1,nodes:{}}, 'lipidomics');
  expect(Object.keys(nexo!.nodes)).toEqual([followUpCard.id]);
  const mixed = packCharts(board([followUpCard, behaviourCard, teamCard]), {version:1,nodes:{}});
  expect(ids(unpackCharts(mixed.state, mixed.nexo, 'lipidomics'))).toEqual([followUpCard.id, teamCard.id]);
  expect(everywhere(unpackCharts(mixed.state, mixed.nexo, 'lipidomics'))).not.toContain(behaviourCard.id);
  expect(ids(state)).toEqual([teamCard.id]);
});
