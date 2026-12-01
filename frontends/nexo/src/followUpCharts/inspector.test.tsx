import { expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChartFields } from '../ui/Inspector/FollowUpSection';
import { chartOptions } from './model';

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
