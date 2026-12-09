import { describe, expect, it } from 'vitest';
import { BOARD_MARGIN_PX, boardCamera, overviewCamera, refitOnResize, ZOOM_MIN } from './overview';
const view = { width: 1200, height: 800 };
const centre = (cam: { x: number; y: number; scale: number }, b: { x: number; y: number; width: number; height: number }) =>
  [cam.x + (b.x + b.width / 2) * cam.scale, cam.y + (b.y + b.height / 2) * cam.scale];
describe('overviewCamera (opening zoom and Fit)', () => {
  it('a board that fits opens at 100 %, centred', () => {
    const b = { x: 40, y: 40, width: 900, height: 500 }, cam = overviewCamera(view, b);
    expect(cam.scale).toBe(1); expect(centre(cam, b)).toEqual([600, 400]);
  });
  it('a large board opens lower so every card is in view', () => {
    const b = { x: 0, y: 0, width: 5000, height: 3000 }, cam = overviewCamera(view, b);
    expect(cam.scale).toBeCloseTo((1200 - 60) / 5000, 6);
    expect(cam.x).toBeCloseTo(30, 6); expect(cam.y).toBeGreaterThanOrEqual(30);
  });
  // FIX-PROD-A: a row of 20 cards far above a few others opened (and fitted) at 10 % on the empty middle, 4 cards in view.
  it('a board spread far apart frames every card, below the minimum zoom if it must', () => {
    const row = Array.from({ length: 20 }, (_, i) => ({ x: i * 900, y: -40000, width: 480, height: 360 }));
    const rest = [{ x: 0, y: 0, width: 480, height: 360 }, { x: 600, y: 0, width: 480, height: 360 }, { x: 0, y: 500, width: 480, height: 360 }];
    const cards = [...row, ...rest], x = Math.min(...cards.map(c => c.x)), y = Math.min(...cards.map(c => c.y));
    const b = { x, y, width: Math.max(...cards.map(c => c.x + c.width)) - x, height: Math.max(...cards.map(c => c.y + c.height)) - y };
    const cam = overviewCamera(view, b);
    expect(cam.scale).toBeLessThan(ZOOM_MIN);
    for (const c of cards) {
      const left = cam.x + c.x * cam.scale, top = cam.y + c.y * cam.scale;
      expect(left).toBeGreaterThanOrEqual(0); expect(top).toBeGreaterThanOrEqual(0);
      expect(left + c.width * cam.scale).toBeLessThanOrEqual(view.width); expect(top + c.height * cam.scale).toBeLessThanOrEqual(view.height);
    }
  });
  it('centres a board that does not start at the origin', () => {
    const b = { x: -3000, y: 9000, width: 800, height: 400 }, cam = overviewCamera(view, b);
    expect(cam.scale).toBe(1); expect(centre(cam, b)).toEqual([600, 400]);
  });
});
// FIX-JOINER-PHONE: a board fitted on opening at a desktop width kept 100 % when its viewport became a phone's (390 px),
// its only card off-screen to the right. The opening fit holds through a window resize until the person moves the camera.
describe('refitOnResize (the opening fit through a resize)', () => {
  const fitted = { camera: { x: 270, y: 120, scale: 1 }, view: { width: 1440, height: 900 } };
  it('a board still at its opening fit fits again when the window changes size', () => {
    expect(refitOnResize(fitted, { x: 270, y: 120, scale: 1 }, { width: 390, height: 844 })).toBe(true);
  });
  it('a camera the person moved keeps its place', () => {
    expect(refitOnResize(fitted, { x: 200, y: 120, scale: 1 }, { width: 390, height: 844 })).toBe(false);
  });
  it('the same size does not fit again', () => {
    expect(refitOnResize(fitted, { x: 270, y: 120, scale: 1 }, { width: 1440, height: 900 })).toBe(false);
  });
  it('a board not fitted yet waits for its opening fit', () => {
    expect(refitOnResize(null, { x: 24, y: 24, scale: 1 }, { width: 390, height: 844 })).toBe(false);
  });
});
// Review 2026-11-30: Fit centred the board, so a wide band of empty space opened on its left and top, space where no card
// can go (cards stay at x, y >= 0). Fit and the opening view now put the board's corner (0, 0) one A4 page margin
// from the view's top-left corner, the same margin as the report's A4 pages (34 pt), not more and not less.
describe('boardCamera (Fit and the opening view)', () => {
  const M = BOARD_MARGIN_PX;
  it('uses the A4 page margin of the report (34 pt)', () => { expect(M).toBeCloseTo(34 * 96 / 72, 6); });
  it('a board that fits stays at 100 % with its corner one margin from the top-left, not centred', () => {
    const cam = boardCamera(view, { x: 40, y: 40, width: 600, height: 300 });
    expect(cam.scale).toBe(1); expect(cam.x).toBeCloseTo(M, 6); expect(cam.y).toBeCloseTo(M, 6);
  });
  it('a large board scales down so every card fits with one margin on each side, anchored top-left', () => {
    const b = { x: 24, y: 40, width: 5000, height: 3000 }, cam = boardCamera(view, b);
    expect(cam.scale).toBeCloseTo(Math.min(1, view.width / (b.x + b.width + 2 * M), view.height / (b.y + b.height + 2 * M)), 6);
    expect(cam.x).toBeCloseTo(M * cam.scale, 6); expect(cam.y).toBeCloseTo(M * cam.scale, 6);
    expect(cam.x + (b.x + b.width) * cam.scale).toBeLessThanOrEqual(view.width - M * cam.scale + 1e-6);
    expect(cam.y + (b.y + b.height) * cam.scale).toBeLessThanOrEqual(view.height - M * cam.scale + 1e-6);
  });
  it('a legacy card left of or above the origin stays in view, the margin outside it', () => {
    const b = { x: -300, y: -200, width: 800, height: 400 }, cam = boardCamera(view, b);
    expect(cam.x + b.x * cam.scale).toBeCloseTo(M * cam.scale, 6); expect(cam.y + b.y * cam.scale).toBeCloseTo(M * cam.scale, 6);
  });
});

// P5b review fix (P5BNEON-7, decision G7.7): on a phone a behaviour board opens at a readable zoom from its first card,
// not at ~30 % from the board's corner: its smallest text (10 px, behaviourCharts/style.ts MIN_FONT) shows at 11 px.
describe('behaviourCamera (a behaviour board on a phone)', () => {
  it('opens at a zoom that draws 10 px text at 11 px or more, with the first card at the top left', async () => {
    const { behaviourCamera, READABLE_PX } = await import('./overview');
    const { MIN_FONT } = await import('../behaviourCharts/style');
    const b = { x: 520, y: 200, width: 440, height: 440 }, phone = { width: 334, height: 700 };
    expect(boardCamera(phone, b).scale * MIN_FONT).toBeLessThan(READABLE_PX);
    const cam = behaviourCamera(phone, b, true);
    expect(cam.scale * MIN_FONT).toBeGreaterThanOrEqual(READABLE_PX);
    const left = cam.x + b.x * cam.scale, top = cam.y + b.y * cam.scale;
    expect(left).toBeGreaterThanOrEqual(0); expect(left).toBeLessThanOrEqual(16);
    expect(top).toBeGreaterThanOrEqual(0); expect(top).toBeLessThanOrEqual(16);
  });
  it('starts from the card nearest the board’s top left corner, not from an empty corner', async () => {
    const { behaviourCamera } = await import('./overview');
    const cards = [{ x: 852, y: 261, width: 440, height: 380 }, { x: 212, y: 414, width: 440, height: 440 }, { x: 72, y: 894, width: 440, height: 440 }];
    const x = 72, y = 261, b = { x, y, width: 1292 - x, height: 1334 - y }, cam = behaviourCamera({ width: 334, height: 700 }, b, true, cards);
    expect([cam.x + 212 * cam.scale, cam.y + 414 * cam.scale].map(Math.round)).toEqual([12, 12]);
  });
  it('keeps the board fit on a wider screen, as a lipid board has it', async () => {
    const { behaviourCamera } = await import('./overview');
    const b = { x: 520, y: 200, width: 440, height: 440 };
    expect(behaviourCamera(view, b, false)).toEqual(boardCamera(view, b));
  });
});
