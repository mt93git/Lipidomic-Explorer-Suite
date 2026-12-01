import { expect, it } from 'vitest';
import { liveMember, packCharts, unpackCharts } from './checkpoint';
import { initial, addTab, moveNode } from '../state/tabs';
import type { CanvasState, Node } from '../state/document';

it('keeps follow-up nodes, settings, tab membership and figure items in the Nexo member through reopen', () => {
  const node = {kind:'plot' as const,id:'tcinstance_123-volcano',label:'Day vs baseline',x:12,y:34,width:620,height:420,visual:{},
    instance:{id:'tcinstance_123',source:'nexo_followup-volcano',inputs:{timepoint:'Relapse',test:'wilcoxon'}}};
  const team = {...node,id:'results_dashboard-plot_pca',instance:undefined};
  const tabs = initial([team.id]); tabs.tabs.push({id:'tab-2',name:'Visits',nodes:[node.id]});
  tabs.figure.order=[node.id,team.id]; tabs.figure.deselected=[node.id];
  const state: CanvasState = {version:'1',libraryHidden:false,nodes:[node,team],tabs,document:{version:'1',layout:'free',orientation:'portrait',paper:'a4',
    items:[{type:'figure',id:'item_1',z:0,x:0,y:0,width:120,height:80,nodeId:node.id,caption:'Paired changes'}]}};
  const split = packCharts(state,{version:1,nodes:{}});
  expect(JSON.stringify(split.state)).not.toContain(node.id);
  expect(unpackCharts(split.state,split.nexo)).toEqual(state);
});

it('shares a local card through Nexo, including edits and undo, without creating a Team instance', async () => {
  const {Doc,encodeStateAsUpdate,applyUpdate} = await import('yjs');
  const {seedDoc,fromDoc} = await import('../collab/schema');
  const {createDocumentHistory} = await import('../collab/history');
  const {createStore} = await import('../state/store');
  const {addNode,moveNodes} = await import('../state/commands');
  const blank = {version:'1' as const,libraryHidden:false,nodes:[],tabs:initial([]),nexo:{version:1 as const,nodes:{}}};
  const doc = new Doc(); seedDoc(doc,blank);
  const store = createStore(blank), history = createDocumentHistory(store,doc);
  const node = {kind:'plot',id:'tcinstance_ab-heatmap',label:'Heatmap',x:22,y:0,width:640,height:450,visual:{},
    instance:{instanceId:'tcinstance_ab',source:'nexo_followup-heatmap',inputs:{level:'subclass'}}};
  history.dispatch(addNode(node));
  expect(fromDoc(doc).state.nodes).toEqual([]);
  history.dispatch(moveNodes([node.id],12,0));
  const other = new Doc(); applyUpdate(other,encodeStateAsUpdate(doc));
  const peer = createStore({...blank,nodes:[] as typeof node[]});
  createDocumentHistory(peer,other);
  expect(peer.get().nodes[0]).toMatchObject({id:node.id,x:34,instance:{inputs:{level:'subclass'}}});
  history.undo(); expect(store.get().nodes[0]).toMatchObject({x:22});
});

it('keeps follow-up geometry, tab membership, figure order and settings in the Nexo checkpoint member', () => {
  const node: Node = {kind:'plot',id:'tcinstance_abcabcabcabc-trajectories',label:'PC',x:5,y:6,width:500,height:320,visual:{},finished:null,
    instance:{id:'tcinstance_abcabcabcabc',source:'nexo_followup-trajectories',inputs:{feature:'PC',mode:'change'}}};
  const other: Node = {...node,id:'results_dashboard-plot_pca',instance:undefined};
  const tabs = initial([node.id,other.id]); const second = addTab(tabs,'Follow-up').id!;
  moveNode(tabs,node.id,second); tabs.figure.order=[node.id,other.id];
  const state: CanvasState = {version:'1',nodes:[node,other],tabs,libraryHidden:false};
  const saved = packCharts(state, {version:1,nodes:{}});
  expect(JSON.stringify(saved.state)).not.toContain(node.id);
  expect(saved.nexo?.nodes[node.id].followUpCard?.node.instance?.inputs?.feature).toBe('PC');
  expect(unpackCharts(saved.state,saved.nexo)).toEqual(state);
  // The live member holds no saved copy, so a card removed after reopening is not saved back.
  expect(liveMember({...saved.nexo!,nodes:{...saved.nexo!.nodes,[other.id]:{style:{}}}}).nodes).toEqual({[other.id]:{style:{}}});
});

it('keeps shared boards and their Team export free of Nexo plots while another observer can reopen them', async () => {
  const [{toDoc}, {createDocumentHistory}, {createStore}, {addNode,removeNodes,setNodeInputs}, {toTeamCanvasV1,toNexoV1}] = await Promise.all([
    import('../collab/schema'),import('../collab/history'),import('../state/store'),import('../state/commands'),import('../collab/export'),
  ]);
  const node = {kind:'plot' as const,id:'tcinstance_abcabcabcabc-paired',label:'PC',x:5,y:6,width:500,height:320,visual:{},finished:null,
    instance:{instanceId:'tcinstance_abcabcabcabc',source:'nexo_followup-paired',inputs:{}}};
  const state = {version:'1' as const,libraryHidden:false,nodes:[] as Node[],tabs:initial([]),nexo:{version:1 as const,nodes:{}}};
  const doc = toDoc(state,state.tabs,state.nexo);
  const store = createStore(state), history = createDocumentHistory(store,doc);
  history.dispatch(addNode(node)); history.dispatch(setNodeInputs(node.id,{feature:'PE'}));
  const saved = {id:node.id,kind:'plot',x:5,y:6,instance:{source:'nexo_followup-paired',inputs:{feature:'PE'}}};
  expect(toTeamCanvasV1(doc).nodes).toEqual([]);
  expect(unpackCharts(toTeamCanvasV1(doc),toNexoV1(doc)).nodes[0]).toMatchObject(saved);
  const peer = createStore(state); createDocumentHistory(peer,doc);
  expect(peer.get().nodes[0]).toMatchObject(saved);
  // Removing it empties its slot: the collab sidecar refuses a client that deletes a nexo.nodes entry.
  history.dispatch(removeNodes([node.id]));
  expect(peer.get().nodes).toEqual([]);
  expect((doc.getMap('nexo').get('nodes') as Map<string,unknown>).has(node.id)).toBe(true);
});
