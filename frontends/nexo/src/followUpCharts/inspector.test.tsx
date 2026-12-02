import { expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChartFields } from '../ui/Inspector/FollowUpSection';
import { chartOptions, featuresOf } from './model';
import { mockFollowUpChange, mockFollowUpInfo } from '../mock/followUp';
import { mockDatasets } from '../mock/dataset';
import type { Session } from '../api/types';

it('shows the visit, test and thresholds on the volcano, and aggregate levels on the heatmap', () => {
  const fields = (kind: 'volcano'|'heatmap') => renderToStaticMarkup(<ChartFields kind={kind} options={chartOptions(kind,{})}
    days={['D7','Day 28','Relapse']} day="Day 28" inference={true} change={()=>{}}/>);
  const volcano = fields('volcano');
  for (const label of ['Time point','Level','Test','Significance axis','Absolute change','q threshold']) expect(volcano).toContain('aria-label="'+label+'"');
  expect(volcano).toContain('Relapse');
  expect(volcano).toContain('0.58');
  expect(fields('heatmap')).toContain('Subclass');
  expect(fields('heatmap')).not.toContain('Lipid');
});

it('lists the levels as the rest of Nexo names them, category first, and keeps a saved category level', () => {
  const session = {sessionId:'mock-followup', dataset:{adminDatasetId:mockDatasets[1].adminDatasetId}} as Session;
  const info = mockFollowUpInfo(session);
  expect(info.levels).toEqual(['category','class','subclass','lipid']);
  const levels = (kind: 'volcano'|'heatmap'|'trajectories'|'paired', level?: string) => {
    const html = renderToStaticMarkup(<ChartFields kind={kind} options={chartOptions(kind,level ? {level} : {})} days={['D7']} day="D7"
      inference={true} levels={info.levels} features={['PC']} feature="PC" change={() => {}}/>);
    const select = html.match(/<select aria-label="Level"[^>]*>(.*?)<\/select>/)![1];
    return [...select.matchAll(/<option value="(\w+)"[^>]*>([^<]*)<\/option>/g)].map(m => m[1] + ':' + m[2]);
  };
  expect(levels('heatmap')).toEqual(['category:Category','class:Class','subclass:Subclass']);
  for (const kind of ['volcano','trajectories','paired'] as const)
    expect(levels(kind)).toEqual(['category:Category','class:Class','subclass:Subclass','lipid:Lipid']);
  expect(chartOptions('heatmap',{level:'category'}).level).toBe('category');
  expect(chartOptions('heatmap',{}).level).toBe('class');
  expect(mockFollowUpChange(info,{level:'category',test:'t',reference:'BL'}).rows.map(r => r.feature))
    .toEqual(expect.arrayContaining(['GP','SP','GL']));
});

it('offers searchable features from the chosen level and the non-reference visits for paired changes', () => {
  const session = {sessionId:'mock-followup', dataset:{adminDatasetId:mockDatasets[1].adminDatasetId}} as Session;
  const info = mockFollowUpInfo(session);
  const rows = mockFollowUpChange(info,{level:'lipid',test:'t',reference:'BL'}).rows;
  const days = info.timepoints.filter(v => v.label !== info.reference).map(v => v.label);
  const html = renderToStaticMarkup(<ChartFields kind="paired" options={chartOptions('paired',{level:'lipid'})} days={days} day="Day 28"
    inference={info.inference} levels={info.levels} features={featuresOf(rows)} feature="PC 34:1" change={() => {}}/>);
  expect(html).toContain('aria-label="Feature"');
  expect(html).toMatch(/<datalist[^>]*>.*PC 34:1/);
  expect(html).toMatch(/aria-label="Time point".*D7.*Day 28.*Relapse/);
  expect(html).not.toContain('<option value="BL"');
  expect(html).toContain('aria-label="Test"');
});

it('switches trajectories between values and changes from baseline without a test', () => {
  const html = renderToStaticMarkup(<ChartFields kind="trajectories" options={chartOptions('trajectories',{mode:'change'})} days={['D7']} day="D7"
    inference={true} features={['PC','PE']} feature="PC" change={() => {}}/>);
  expect(html).toContain('aria-label="Trajectory scale"');
  expect(html).toMatch(/aria-pressed="true"[^>]*>Change from baseline/);
  expect(html).not.toContain('aria-label="Test"');
  expect(html).not.toContain('aria-label="Time point"');
});
