import { expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { DatasetVersionNotice } from './DatasetVersionNotice';

it('renders one non-blocking notice and leaves redraw and dismiss to their buttons', () => {
  const redraw = vi.fn(), dismiss = vi.fn();
  const props = { version: 2, message: 'Version 2 adds 8 samples (2 new visits: P01 Day 28, P02 Day 28). Plots still show version 1.', redraw, dismiss, busy: false };
  const html = renderToStaticMarkup(<DatasetVersionNotice {...props}/>);
  expect(html).toContain(props.message);
  expect(html).toContain('aria-label="Redraw plots with version 2"');
  expect(html).toContain('aria-label="Dismiss"');
  expect(redraw).not.toHaveBeenCalled();
  const [,apply,close] = DatasetVersionNotice(props).props.children.props.children;
  close.props.onClick();
  expect(dismiss).toHaveBeenCalledOnce();
  expect(redraw).not.toHaveBeenCalled();
  apply.props.onClick();
  expect(redraw).toHaveBeenCalledOnce();
});
