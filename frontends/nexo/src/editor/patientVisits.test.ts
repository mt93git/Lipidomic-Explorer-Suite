import { expect, it } from 'vitest';
import { connectPatientVisits, hasVisitScores, scoreVisitMap } from './patientVisits';
import { scoreFollowUp } from '../pcaDesign';
import { withVisitSamples } from '../ui/followUp';
import type { Figure } from './applyEditor';

const visits = scoreVisitMap({
  patientField: 'Subject', timepoints: [{label:'BL',day:0},{label:'Relapse',day:null},{label:'D7',day:7},{label:'Day 28',day:28}],
  samples: { a:['P01','BL'], b:['P01','D7'], c:['P01','Day 28'], d:['P01','Relapse'], e:['P02','D7'], f:['P02','D7'] },
});
const trace = { type:'scatter', mode:'markers', legendgroup:'Arm', marker:{color:'#377EB8',size:8},
  customdata:['d','b','e','c','a','f','missing'], x:[4,2,5,3,1,6,7], y:[-4,2,-5,-3,-1,-6,-7] };

it('connects only existing visits, below their unmodified scores, with undated segments last and dashed', () => {
  const figure: Figure = {data:[trace],layout:{annotations:[{text:'Original'}]}}, original=structuredClone(figure);
  const drawn = connectPatientVisits(figure, visits);
  const paths = drawn.data.slice(0,-1);
  expect(paths.map(t=>[t.x,t.y,t.line.dash])).toEqual([
    [[1,2,null,2,3],[-1,2,null,2,-3],'solid'], [[3,4],[-3,-4],'dash'],
  ]);
  for (const t of paths) {
    expect(t).toMatchObject({hoverinfo:'skip',showlegend:false,line:{color:trace.marker.color,width:1},marker:{symbol:'arrow',angleref:'previous'}});
    expect(t.opacity).toBeGreaterThan(0); expect(t.opacity).toBeLessThan(1);
  }
  expect(drawn.data.at(-1)).toBe(trace);
  expect(drawn.layout).toEqual(original.layout); expect(figure).toEqual(original);
});

it('uses exact sample labels and all three coordinates for 3D, ignoring hidden series and unidentified points', () => {
  const points = { ...trace, type:'scatter3d', customdata:undefined, text:['c','a','merged label'], x:[3,1,9],y:[-3,-1,9],z:[2,4,9] };
  const figure={data:[points,{...trace,visible:'legendonly'}],layout:{}};
  const drawn=connectPatientVisits(figure,visits);
  expect(drawn.data.slice(0,-2)).toMatchObject([
    {type:'scatter3d',x:[1,3],y:[-1,-3],z:[4,2],hoverinfo:'skip'},
    {type:'cone',anchor:'tip',u:[2],v:[-2],w:[-2],showscale:false,hoverinfo:'skip'},
  ]);
  expect(connectPatientVisits({data:[{...trace,customdata:['e','f']}],layout:{}},visits).data).toHaveLength(1);
});

it('uses the confirmed patient field and the assigned days for selected samples on score scatters', () => {
  const followUp = withVisitSamples({patientField:'Subject',timepoints:[{label:'Review',day:null},{label:'Start',day:0}]},
    {Subject:{s1:'P08',s2:'P07'},PatientNumber:{s1:'other'},TimePoint:{s1:'Review',s2:'Start'}}, ['s1','unknown']);
  const design={unit:'Human',type:'paired' as const,followUp};
  expect([...scoreVisitMap(followUp)]).toEqual([['s1',{patient:'P08',order:1,undated:true}]]);
  for (const source of ['results_dashboard-plot_pca','qc_pca_tab-pca3dPlot']) {
    expect(scoreFollowUp(source,design)).toBe(followUp);
    expect(scoreFollowUp(source,{unit:'Human',type:'independent'})).toBeUndefined();
  }
  const scene={data:[{type:'scatter3d',text:['s1']}],layout:{}};
  expect(hasVisitScores(scene,followUp)).toBe(true);
  expect(hasVisitScores({...scene,layout:{title:{text:'3D PCA Score (Merged Samples)'}}},followUp)).toBe(false);
  expect(hasVisitScores({data:[{type:'scatter3d',text:['group label']}],layout:{}},followUp)).toBe(false);
  expect(scoreFollowUp('results_dashboard-plot_loadings',design)).toBeUndefined();
});
