// The significance ledger card's Stats tab: the p order is Nexo's own card style (tableSort), never Team's node.
import { expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Node } from '../../api';
import type { NexoStyle } from '../../state/nexo';
import { LedgerSection, LEDGER_SOURCE } from './LedgerSection';
import { hasStatistics, tabsFor } from './inspectorTabs';

const node = { kind: 'plot', id: 'tcinstance_ledger-ledger_table', label: 'Time course · significance ledger', x: 0, y: 0, width: 620, height: 720, visual: {},
  instance: { id: 'tcinstance_ledger', source: LEDGER_SOURCE, inputs: {} } } as unknown as Node;
const handleWith = (style: NexoStyle | undefined) => { const calls: [string, NexoStyle][] = [];
  return { calls, handle: { nexoStyle: () => style, setNexoStyle: (id: string, s: NexoStyle) => { calls.push([id, s]); } } }; };

it('the ledger card has a Stats tab', () => {
  expect(hasStatistics(node)).toBe(true);
  expect(tabsFor(node)).toEqual(['Data', 'Style', 'Stats', 'Export']);
});

it('shows the p order, smallest first by default, and says the values are the module\'s', () => {
  const html = renderToStaticMarkup(createElement(LedgerSection, { node, handle: handleWith(undefined).handle as never }));
  expect(html).toContain('Order by p value');
  expect(html).toMatch(/<option value="asc" selected="">Smallest p first<\/option>/);
  expect(html).toContain('exactly as it computes them');
  const desc = renderToStaticMarkup(createElement(LedgerSection, { node, handle: handleWith({ tableSort: 'desc' }).handle as never }));
  expect(desc).toMatch(/<option value="desc" selected="">Largest p first<\/option>/);
});

it('choosing an order writes only tableSort into the card\'s Nexo style, keeping its other style', () => {
  const { calls, handle } = handleWith({ heatSymmetric: true });
  const element = LedgerSection({ node, handle: handle as never });
  const select = (element.props.children as { props: { children: unknown[] } }[])[2].props.children[1] as { props: { onChange: (e: { target: { value: string } }) => void } };
  select.props.onChange({ target: { value: 'desc' } });
  select.props.onChange({ target: { value: 'nonsense' } });
  expect(calls).toEqual([[node.id, { heatSymmetric: true, tableSort: 'desc' }], [node.id, { heatSymmetric: true, tableSort: 'asc' }]]);
});
