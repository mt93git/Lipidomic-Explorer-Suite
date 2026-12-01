import { renderToStaticMarkup } from 'react-dom/server';
import { it, expect } from 'vitest';
import { ChartFields } from './Controls';
import { mockChange, mockFollowUp } from '../mock/followUpTrajectories';
it('offers searchable features from the chosen level and the non-reference visits for paired changes', () => {
  const html = renderToStaticMarkup(<ChartFields paired inputs={{level:'lipid'}} info={mockFollowUp(true,true)}
    rows={mockChange({level:'lipid',test:'t',reference:'BL'},true).rows} set={() => {}}/>);
  expect(html).toContain('aria-label="Feature"');
  expect(html).toMatch(/<datalist[^>]*>.*PC 34:1/);
  expect(html).toMatch(/aria-label="Time point".*D7.*Day 28.*Relapse/);
  expect(html).not.toContain('<option value="BL"');
  expect(html).toContain('aria-label="Test"');
});
