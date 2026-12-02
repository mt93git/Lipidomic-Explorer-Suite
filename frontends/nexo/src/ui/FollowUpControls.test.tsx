import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { FollowUpControls } from './FollowUpControls';

it('renders the canvas day options in confirmed order and only for a confirmed follow-up', () => {
  expect(renderToStaticMarkup(<FollowUpControls onChange={() => {}}/>)).toBe('');
  const html = renderToStaticMarkup(<FollowUpControls index={{ days: ['BL', 'D7', 'Day 28', 'Relapse'], patients: ['P01', 'P02'], samples: new Map() }}
    selection={{ day: 'D7', patient: 'P01' }} onChange={() => {}}/>);
  expect(html).toContain('aria-label="Day"');
  expect(html).toContain('aria-label="Patient"');
  expect(html).toMatch(/All patients.*P01.*P02/);
  expect(html).toContain('<option selected="">P01</option>');
  expect(html).toMatch(/All days.*BL.*D7.*Day 28.*Relapse/);
  expect(html).toContain('<option selected="">D7</option>');
});
