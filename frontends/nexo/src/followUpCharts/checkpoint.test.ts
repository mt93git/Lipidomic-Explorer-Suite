import { expect, it } from 'vitest';
import { splitFollowUpPlots, joinFollowUpPlots } from './checkpoint';
import { initial, addTab, moveNode } from '../state/tabs';
import type { CanvasState, Node } from '../state/document';
it('keeps follow-up geometry, tab membership, figure order and settings in the Nexo checkpoint member', () => {
  const node: Node = {kind:'plot',id:'nexo_abc-patient_trajectories',label:'PC',x:5,y:6,width:500,height:320,visual:{},finished:null};
  const other = {...node,id:'results_dashboard-plot_pca'};
  const tabs = initial([node.id,other.id]); const second = addTab(tabs,'Follow-up').id!;
  moveNode(tabs,node.id,second); tabs.figure.order=[node.id,other.id];
  const state: CanvasState = {version:'1',nodes:[node,other],tabs,libraryHidden:false};
  const saved = splitFollowUpPlots(state, {version:1,nodes:{[node.id]:{inputs:{feature:'PC'}}}});
  expect(JSON.stringify(saved.state)).not.toContain(node.id);
  expect(saved.member?.nodes[node.id].followUpPlot?.controls?.feature).toBe('PC');
  expect(joinFollowUpPlots(saved.state,saved.member)).toEqual(state);
});

it('keeps shared boards and their Team export free of Nexo plots while another observer can reopen them', async () => {
  const [{toDoc}, {createDocumentHistory}, {createStore}, {addNode}, {setNexoInputs}, {toTeamCanvasV1,toNexoV1}] = await Promise.all([
    import('../collab/schema'),import('../collab/history'),import('../state/store'),import('../state/commands'),import('../state/nexo'),import('../collab/export'),
  ]);
  const node: Node = {kind:'plot',id:'nexo_abc-paired_change',label:'PC',x:5,y:6,width:500,height:320,visual:{},finished:null};
  const state = {version:'1' as const,libraryHidden:false,nodes:[] as Node[],tabs:initial([]),nexo:{version:1 as const,nodes:{}}};
  const doc = toDoc(state,state.tabs,state.nexo);
  const store = createStore(state), history = createDocumentHistory(store,doc);
  history.dispatch(addNode(node)); history.dispatch(setNexoInputs(node.id,{feature:'PE'}));
  expect(toTeamCanvasV1(doc).nodes).toEqual([]);
  expect(joinFollowUpPlots(toTeamCanvasV1(doc),toNexoV1(doc)).nodes[0]).toMatchObject(node);
  const peer = createStore(state); createDocumentHistory(peer,doc);
  expect(peer.get().nodes[0]).toMatchObject(node);
  expect(peer.get().nexo.nodes).toMatchObject({[node.id]:{inputs:{feature:'PE'}}});
});
