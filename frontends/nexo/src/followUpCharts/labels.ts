// Point labels that do not collide, for the follow-up volcano. Pure and deterministic: each wanted label, in the order
// given (the most important first), takes the first nearby spot where its box stays inside the plot, clear of every
// point and of the labels already placed; a label with no free spot is left out. Pixels, y downward, plot origin at the
// top left. Presentation only.

export interface Mark { x: number; y: number; text: string }
export interface Box { left: number; top: number; right: number; bottom: number }
/** A label's centre, offset from its point in pixels (Plotly's annotation ax/ay: the text box is centred on them). */
export interface Offset { dx: number; dy: number }
export interface Placed extends Offset { index: number }

/** Label text size: the cards' 10 px figure text. */
export const LABEL_FONT = 10;
/** The volcano's plot area on a standard card (440 × 360, less the figure's margins and the card header). Its axis
 *  ranges are fixed (volcano.ts), so a point's pixel is known before Plotly draws it; a larger card only spreads them. */
export const PLOT_AREA = {width:330, height:210};
/** Half the side of the square kept clear around each point: the 8 px marker and a pixel. */
const POINT = 5;
/** Gap between a point and its label, and the step out to the farther ring of spots. */
const GAP = 3, FAR = 16;

/** The box of a label at its offset, sized from its text (about 0.6 em per character, one line at 1.3 em). */
export function labelBox(mark: Mark, at: Offset, font = LABEL_FONT): Box {
  const width = mark.text.length * font * .6 + 4, height = font * 1.3 + 2;
  const x = mark.x + at.dx, y = mark.y + at.dy;
  return {left:x - width / 2, right:x + width / 2, top:y - height / 2, bottom:y + height / 2};
}
export const overlaps = (a: Box, b: Box) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/** The spots tried for one label, nearest first: above, right, below, left, then the corners, then the same farther out. */
function spots(mark: Mark, font: number): Offset[] {
  const box = labelBox(mark, {dx:0, dy:0}, font);
  const w = (box.right - box.left) / 2 + POINT + GAP, h = (box.bottom - box.top) / 2 + POINT + GAP;
  const ring = (d: number): Offset[] => [{dx:0, dy:-h - d}, {dx:w + d, dy:0}, {dx:0, dy:h + d}, {dx:-w - d, dy:0},
    {dx:w + d, dy:-h - d}, {dx:-w - d, dy:-h - d}, {dx:w + d, dy:h + d}, {dx:-w - d, dy:h + d}];
  return [...ring(0), ...ring(FAR)];
}

/** Places the wanted labels (indices into marks, most important first). Every mark is an obstacle, labelled or not. */
export function placeLabels(marks: Mark[], wanted: number[], area: {width: number; height: number}, font = LABEL_FONT): Placed[] {
  const points = marks.map(m => ({left:m.x - POINT, right:m.x + POINT, top:m.y - POINT, bottom:m.y + POINT}));
  const placed: Placed[] = [], boxes: Box[] = [];
  for (const index of wanted) {
    const mark = marks[index];
    if (!mark?.text) continue;
    for (const spot of spots(mark, font)) {
      const box = labelBox(mark, spot, font);
      if (box.left < 0 || box.top < 0 || box.right > area.width || box.bottom > area.height) continue;
      if (points.some(p => overlaps(box, p)) || boxes.some(b => overlaps(box, b))) continue;
      placed.push({index, ...spot}); boxes.push(box);
      break;
    }
  }
  return placed;
}

/** Longest label drawn whole; a longer name is cut with an ellipsis (the full name is on hover). */
export const LABEL_CHARS = 18;
export const shortLabel = (text: string) => text.length > LABEL_CHARS ? text.slice(0, LABEL_CHARS - 1) + '…' : text;
/** A p or q value as the hover prints it: three significant digits, scientific below 0.001, the API's zero as 0. The
 *  value itself is untouched (the CSV keeps it whole). */
export function readable(value: number | null): string {
  if (value === null) return '—';
  if (value === 0) return '0';
  return Math.abs(value) < 1e-3 ? value.toExponential(2) : String(Number(value.toPrecision(3)));
}
