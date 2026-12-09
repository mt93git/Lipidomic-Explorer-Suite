// F1 (sample sync risks): a dataset link opened by a client member who cannot prepare, before the lab prepared it,
// shows Start's "Waiting for the lab", never an error or the raw code.
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { WaitingForLab } from './WaitingForLab';
import { startStrings } from './StartScreen';
import { labPreparesStrings as w } from '../strings';
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
it('says Waiting for the lab in Start’s words, with the dataset and a way back to Start', () => {
  const html = renderToStaticMarkup(<WaitingForLab name="ORD041 · v1" onStart={() => {}}/>), out = text(html);
  expect(out).toContain('ORD041 · v1');
  expect(out).toContain(startStrings.waiting);
  expect(html).toContain('class="start-waiting"');
  expect(out).toContain(w.sentence);
  expect(out).toContain(w.start);
  expect(html).not.toContain('role="alert"');
  expect(out).not.toContain('lab_prepares');
});
it('names a released dataset when its row could not be read', () => {
  expect(text(renderToStaticMarkup(<WaitingForLab onStart={() => {}}/>))).toContain(startStrings.dataset);
});
// W4e review ASTR7: the button is wired to the page's Back to Start (main.tsx backToStart, tested in main.test.tsx).
it('Back to Start calls the page\'s callback', () => {
  const onStart = () => {};
  const find = (node: unknown): { type?: unknown; props?: { onClick?: unknown; children?: unknown } }[] => {
    const value = node as { props?: { children?: unknown } } | null;
    if (!value || typeof value !== 'object') return [];
    if (Array.isArray(value)) return value.flatMap(find);
    return [value, ...find(value.props?.children)];
  };
  const button = find(WaitingForLab({ onStart })).find(e => e.type === 'button');
  expect(button?.props?.onClick).toBe(onStart);
  expect(button?.props?.children).toBe(w.start);
});
