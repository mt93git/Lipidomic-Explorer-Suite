import {describe,expect,it} from 'vitest';
import type {Node} from '../api';
import type {Figure} from '../editor/applyEditor';
import {A4} from './a4Pdf';
import {figure1Page} from './figure1';
import {reportDate,titleBlock} from './report';
// Review 2026-11-30: four PCA score comparisons (for example live vs dead E. coli, live vs dead S. aureus, bacteria vs
// their TLR agonist, apoptotic cells vs dead bacteria) all in panel B, 2 × 2, each tall enough to read. Synthetic board.
const groups=['Alpha','Beta','Gamma','Delta','Epsilon','Zeta'];
const colour=(i:number)=>`#${['4E79A7','F28E2B','E15759','76B7B2','59A14F','EDC948'][i]}`;
const node=(id:string,source:string,label:string):Node=>({id,kind:'plot',label,x:0,y:0,width:420,height:320,instance:{instanceId:id,source}});
const score=(gs:string[]):Figure=>({data:gs.map(g=>({type:'box',name:g,x:[g,g],y:[groups.indexOf(g),groups.indexOf(g)+1],marker:{color:colour(groups.indexOf(g))}})),layout:{xaxis:{type:'category',categoryorder:'array',categoryarray:gs},yaxis:{title:{text:'PC1 score (19.9% of variance)'}},shapes:[],annotations:[]}});
const sets:Record<string,string[]>={b1:['Alpha','Beta'],b2:['Gamma','Delta'],b3:['Alpha','Beta','Epsilon','Gamma','Delta','Zeta'],b4:['Epsilon','Beta','Delta']};
const figures:Record<string,Figure>={
 pca:{data:groups.map((g,i)=>({type:'scatter',mode:'markers',name:g,x:[i],y:[i],marker:{color:colour(i)}})),layout:{}},
 ...Object.fromEntries(Object.entries(sets).map(([k,v])=>[k,score(v)])),
 c1:{data:['SM','LPC','PE'].map((c,i)=>({type:'bar',name:c,x:groups,y:groups.map(()=>10),marker:{color:colour(i)}})),layout:{}},
 c2:{data:['PG','CE','PC','PS','PA','LPE','PI','CL','LACCER','LPA','LPG','GLCCER'].map((c,i)=>({type:'bar',name:c,x:groups,y:groups.map(()=>10),marker:{color:colour(i)}})),layout:{}},
 heat:{data:[{type:'heatmap',x:groups,y:['L1','L2'],z:[groups.map(()=>0),groups.map(()=>1)]}],layout:{}},
 v:{data:groups.map((g,i)=>({type:'violin',name:g,x:[g,g],y:[i,i+1],fillcolor:colour(i)})),layout:{title:{text:'PC 30:0'}}}};
const labels:Record<string,string>={b1:'E. coli live vs dead',b2:'S. aureus live vs dead',b3:'Bacteria vs their TLR agonist',b4:'Apoptotic Jurkat vs dead bacteria'};
const cards=[node('pca','results_dashboard-plot_pca','Principal components'),...Object.keys(sets).map(k=>node(k,'results_dashboard-plot_pcascore',labels[k])),
 node('c1','results_dashboard-plot_comp','Major lipid classes'),node('c2','results_dashboard-plot_comp','Minor lipid classes'),
 node('heat','results_dashboard-plot_heat','Abundance heatmap'),...[1,2,3,4].map(i=>node(`v${i}`,'results_dashboard-plot_violin',`Feature ${i}`))];
describe('Figure 1 panel B with four PCA score cards',()=>{
 it('draws all four in the right column as a 2 × 2 grid, each at least 100 pt high, the letter once, no overlap',async()=>{
  const titles:string[]=[];
  const page=(await figure1Page(cards,{source:async n=>({figure:figures[n.id.startsWith('v')?'v':n.id]}),render:async f=>{if(f.data[0]?.type==='box')titles.push(f.layout.title?.text);return 'data:image/png;base64,AA';},
   title:()=>titleBlock({title:'Synthetic',date:reportDate(new Date(2026,10,30))})}))!;
  const b=['b1','b2','b3','b4'].map(id=>page.items.find(i=>i.node?.id===id)!);
  expect(b.every(Boolean)).toBe(true);
  expect(b.map(i=>i.letter)).toEqual(['B',undefined,undefined,undefined]);
  const cw=(A4[0]-68-12)/2;
  for(const i of b){expect(i.x).toBeGreaterThanOrEqual(34+cw);expect(i.x+i.width).toBeLessThanOrEqual(A4[0]-34+1e-6);expect(i.height).toBeGreaterThanOrEqual(100);}
  // 2 × 2: first row b1 b2, second row b3 b4.
  expect(b[0].y).toBeCloseTo(b[1].y);expect(b[2].y).toBeCloseTo(b[3].y);expect(b[2].y).toBeGreaterThanOrEqual(b[0].y+b[0].height-1e-6);
  expect(b[1].x).toBeGreaterThanOrEqual(b[0].x+b[0].width-1e-6);expect(b[3].x).toBeGreaterThanOrEqual(b[2].x+b[2].width-1e-6);
  expect(titles).toEqual(Object.values(labels));
  // The legend names all four comparisons.
  for(const l of Object.values(labels))expect(page.caption!.paragraphs.join(' ')).toContain(l);
  // Staging export 2026-11-30: with B in two rows, C is shorter and the minor-classes legend ran down into E. Each
  // C legend stays within its own plot's height (more columns, smaller text if it must).
  for(const id of ['c1','c2']){const item=page.items.find(i=>i.node?.id===id)!,l=page.legends!.find(x=>x.nodeId===id)!;
   expect(l.y+l.height).toBeLessThanOrEqual(item.y+item.height+1e-6);expect(l.fontSize).toBeGreaterThanOrEqual(5);}
  const eTop=Math.min(...page.items.filter(i=>/^v/.test(i.node?.id??'')).map(i=>i.y));
  for(const l of page.legends!.filter(x=>/^c/.test(x.nodeId)))expect(l.y+l.height).toBeLessThanOrEqual(eTop);
  // The comparisons are not PCA clusters: the legend says "one plot per comparison".
  expect(page.caption!.paragraphs.join(' ')).toMatch(/one plot per comparison/);expect(page.caption!.paragraphs.join(' ')).not.toMatch(/PCA cluster/);
  // Row 2 (C and D) starts below the whole of B.
  const below=page.items.filter(i=>['c1','heat'].includes(i.node?.id??''));for(const i of below)expect(i.y).toBeGreaterThanOrEqual(b[3].y+b[3].height-1e-6);
 });
});
