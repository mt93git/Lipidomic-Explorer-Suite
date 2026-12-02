import {describe,expect,it} from 'vitest';
import type {Node} from '../api';
import type {Figure} from '../editor/applyEditor';
import {figure1Caption,figure1Figure,figure1Panels} from './figure1';
// Review 2026-11-30: a PCA score card can compare each group against chosen reference groups only ("Compare against",
// pcs_ref: for example each microbe against each TLR agonist). Not every pair is tested, so compact letters would claim
// equalities nobody tested: Figure 1 draws the significant tested pairs as brackets instead, and the legend says
// which groups were the references. Synthetic groups.
const lev=['Microbe_A','Microbe_B','Agonist_1','Agonist_2'];
const tested:[string,string,string][]=[['Microbe_A','Agonist_1','**'],['Microbe_A','Agonist_2','ns'],['Microbe_B','Agonist_1','*'],['Microbe_B','Agonist_2','ns']];
const score:Figure={data:lev.map((g,i)=>({type:'box',name:g,x:[g,g],y:[i,i+1],marker:{color:'#111111'}})),layout:{xaxis:{type:'category',categoryorder:'array',categoryarray:lev},yaxis:{range:[-1,20]},
 shapes:tested.map(([a,b],i)=>{const x1=lev.indexOf(a),x2=lev.indexOf(b),y0=5+.6*i,y1=y0+.1;return {type:'path',path:`M ${x1},${y0} L ${x1},${y1} L ${x2},${y1} L ${x2},${y0}`,line:{color:'#000000'}};}),
 annotations:tested.map(([a,b,s],i)=>({x:(lev.indexOf(a)+lev.indexOf(b))/2,y:5+.6*i+.1,text:s,showarrow:false}))}};
describe('Figure 1 panel B when only some pairs are tested',()=>{
 it('draws the significant tested pairs as brackets with their stars, and no letters',()=>{
  const b=figure1Figure('pcascore',score,new Map(),lev,{width:260,height:200});
  expect(b.layout.shapes).toHaveLength(2);
  expect(b.layout.annotations.map((a:{text:string})=>a.text).sort()).toEqual(['*','**']);
  expect(b.layout.annotations.some((a:{text:string})=>/^[a-z]+$/.test(a.text))).toBe(false);
  expect(b.layout.yaxis.range[1]).toBeGreaterThan(Math.max(...b.layout.annotations.map((a:{y:number})=>a.y)));
 });
 it('still uses letters when every pair is tested',()=>{
  const all:[string,string,string][]=[];for(let i=0;i<lev.length;i++)for(let j=i+1;j<lev.length;j++)all.push([lev[i],lev[j],i<2&&j>=2?'*':'ns']);
  const f:Figure={...score,layout:{...score.layout,shapes:all.map(([a,c],i)=>{const x1=lev.indexOf(a),x2=lev.indexOf(c),y0=5+.6*i,y1=y0+.1;return {type:'path',path:`M ${x1},${y0} L ${x1},${y1} L ${x2},${y1} L ${x2},${y0}`};}),
   annotations:all.map(([a,c,s],i)=>({x:(lev.indexOf(a)+lev.indexOf(c))/2,y:5+.6*i+.1,text:s,showarrow:false}))}};
  const b=figure1Figure('pcascore',f,new Map(),lev,{width:260,height:200});
  expect(b.layout.shapes).toEqual([]);expect(b.layout.annotations.every((a:{text:string})=>/^[a-z]+$/.test(a.text))).toBe(true);
 });
 it('says in the legend which groups were the references',()=>{
  const node:Node={id:'s',kind:'plot',label:'Bacteria vs their TLR agonist',x:0,y:0,width:420,height:320,instance:{instanceId:'s',source:'results_dashboard-plot_pcascore',inputs:{pcs_ref:['Agonist_1','Agonist_2']}}};
  const text=figure1Caption(figure1Panels([node]),new Map([['s',{figure:score}]])).paragraphs[0];
  expect(text).toMatch(/against Agonist_1, Agonist_2/);expect(text).toMatch(/brackets/);expect(text).not.toMatch(/share a letter/);
 });
});
