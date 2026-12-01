import { afterEach, expect, it, vi } from 'vitest';
// b11 chart audit (pathwayVisNetwork #7): a live network card draws Team's vis-network on a canvas, not an <img>.
// Download PNG/PDF from the Inspector produced no file ("Wait for the figure to load."): the export looked for an img only.
const png = 'data:image/png;base64,iVBORw0KGgo=';
const node = { kind: 'plot', id: 'net1', label: 'Interactive pathway network', width: 620, height: 520, visual: {}, x: 0, y: 0 };
function mountCard(body: { img?: { src: string }; canvas?: { toDataURL: () => string } }) {
  const card = { dataset: { id: 'net1' }, querySelector: (sel: string) => sel === 'img' ? body.img ?? null : sel === '.network canvas' ? body.canvas ?? null : null };
  vi.stubGlobal('document', { querySelectorAll: () => [card] });
}
afterEach(() => vi.unstubAllGlobals());
it('takes the image of a live network card from its canvas', async () => {
  mountCard({ canvas: { toDataURL: () => png } });
  const { imageSource } = await import('./ExportDialog');
  expect(imageSource(node as never)).toBe(png);
});
it('still prefers the rendered image of an image card', async () => {
  mountCard({ img: { src: 'blob:card-png' }, canvas: { toDataURL: () => png } });
  const { imageSource } = await import('./ExportDialog');
  expect(imageSource(node as never)).toBe('blob:card-png');
});

it('exports the filtered figure and caption when Plotly is in a frozen canvas card', async () => {
  mountCard({});
  const toImage = vi.fn(async () => 'data:image/svg+xml,%3Csvg%2F%3E');
  vi.stubGlobal('window', { Plotly: { toImage } });
  const { plotImage } = await import('./ExportDialog');
  const figure = { data: [{ x: [null, 2], y: [null, 4] }], layout: {} };
  const file = await plotImage({ ...node, kind: 'plot' }, 'svg', 120, 90, 300, {
    presented: { figure, caption: 'Day D7 only · Patient P01 highlighted' },
  });
  expect(file.blob.type).toBe('image/svg+xml');
  expect(toImage).toHaveBeenCalledWith(expect.objectContaining({
    data: figure.data,
    layout: expect.objectContaining({ annotations: [expect.objectContaining({ text: 'Day D7 only · Patient P01 highlighted' })] }),
  }), expect.objectContaining({ format: 'svg' }));
});
