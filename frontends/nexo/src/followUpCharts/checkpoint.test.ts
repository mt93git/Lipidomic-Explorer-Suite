import { expect, it } from 'vitest';
import { packCharts, unpackCharts } from './checkpoint';
import { initial } from '../state/tabs';
import type { CanvasState } from '../state/document';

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
