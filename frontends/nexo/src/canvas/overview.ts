import type { Rect } from '../tiers';
/** Nexo v0 zoom range starts here (canvas zoom() clamps to it). */
export const ZOOM_MIN = .1;
/** The selection camera (Fit selection): the cards centred as large as fits with a margin, never above 100 %;
 *  below ZOOM_MIN when the cards are that far apart (FIX-PROD-A: every card in view). */
export function overviewCamera(view: { width: number; height: number }, b: Rect, margin = 30) {
  const scale = Math.min(1, (view.width - 2 * margin) / b.width, (view.height - 2 * margin) / b.height);
  return { scale, x: view.width / 2 - (b.x + b.width / 2) * scale, y: view.height / 2 - (b.y + b.height / 2) * scale };
}
/** The board's margin: the report's A4 page margin (34 pt) in CSS px. */
export const BOARD_MARGIN_PX = 34 * 96 / 72;
/** Fit and the opening view: the board from its corner (0, 0) (or a card left of or above it) to its last card, one
 *  A4 margin on every side, as large as fits and never above 100 %, anchored top-left (not centred): no empty band
 *  opens on the left or top where no card can go. */
export function boardCamera(view: { width: number; height: number }, b: Rect, margin = BOARD_MARGIN_PX) {
  const x0 = Math.min(0, b.x), y0 = Math.min(0, b.y), w = b.x + b.width - x0, h = b.y + b.height - y0;
  const scale = Math.min(1, view.width / (w + 2 * margin), view.height / (h + 2 * margin));
  return { scale, x: (margin - x0) * scale, y: (margin - y0) * scale };
}
/** The least size text may show at on a behaviour board on a phone (P5BNEON-7, decision G7.7). */
export const READABLE_PX = 11;
/** The phone's opening zoom for a behaviour board: its smallest text (behaviourCharts/style.ts MIN_FONT, 10 px) at 11 px. */
export const PHONE_ZOOM = 1.1;
/** Fit and the opening view of a behaviour board: on a phone (`phone`), its first card (the one nearest the board's
 *  top left corner) at the top left at PHONE_ZOOM, so its text is readable and its plot stays live (a fit of the whole
 *  board drew 10 px text at about 3 px); the rest of the board is a pan away. On a wider screen, the board fit every
 *  board has. */
export function behaviourCamera(view: { width: number; height: number }, b: Rect, phone: boolean, cards: Rect[] = [b], margin = 12) {
  if (!phone) return boardCamera(view, b);
  const first = [...cards].sort((p, q) => Math.hypot(p.x - b.x, p.y - b.y) - Math.hypot(q.x - b.x, q.y - b.y))[0] ?? b;
  return { scale: PHONE_ZOOM, x: margin - first.x * PHONE_ZOOM, y: margin - first.y * PHONE_ZOOM };
}
type Cam = { x: number; y: number; scale: number };
type Size = { width: number; height: number };
/** The opening fit holds through a resize until the person moves the camera: fit again when the camera is still the one
 *  the opening fit set (`fitted`) and the window is no longer the size it was fitted in. */
export function refitOnResize(fitted: { camera: Cam; view: Size } | null, camera: Cam, view: Size) {
  return !!fitted && camera.x === fitted.camera.x && camera.y === fitted.camera.y && camera.scale === fitted.camera.scale
    && (view.width !== fitted.view.width || view.height !== fitted.view.height);
}
