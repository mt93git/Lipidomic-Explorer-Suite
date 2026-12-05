// Print label (2026-12-04): what a tube's label says and how it fits the label chosen. Pure, so the server page, the
// client sheet and the tests share it.

// The code as a person types it back into Receive a tube (lib/sample-label.ts reads "<patient>-D<day>" as that patient
// and day): the stored patient code, plus the day when the tube has one; a pending day prints the code alone.
export function tubeLabelText(patient: string, day: number | null): string {
  return day === null ? patient : `${patient}-D${day}`;
}

// The label sizes of the desktop label printers in use, in millimetres (width x height); 57 x 32 by default.
export type LabelSize = { id: string; width: number; height: number };
export const LABEL_SIZES: readonly LabelSize[] = [
  { id: "57x32", width: 57, height: 32 }, { id: "89x28", width: 89, height: 28 }, { id: "89x36", width: 89, height: 36 },
  { id: "54x25", width: 54, height: 25 }, { id: "25x25", width: 25, height: 25 },
];
export const DEFAULT_LABEL_SIZE = "57x32";
// The size chosen, remembered in this browser (localStorage).
export const LABEL_SIZE_KEY = "admin.tube-label-size";
export const labelSize = (id: string | null | undefined): LabelSize => LABEL_SIZES.find(size => size.id === id) ?? LABEL_SIZES[0];
export const sizeName = (size: LabelSize) => `${size.width} × ${size.height} mm`;

export const PADDING_MM = 2;
export const PT_PER_MM = 72 / 25.4;
// The advance of one character of the monospace face, in em: 0.6 for IBM Plex Mono and the system monospace faces,
// with a little room so a line never touches the padding.
export const CHAR_EM = 0.62;
export const MIN_CODE_PT = 8;
const MAX_CODE_PT = 40;
const CODE_LINE_HEIGHT = 1.1;
const META_MAX_PT = 8;
const META_MIN_PT = 5;
const META_LINE_HEIGHT = 1.25;
// The meta line's height at its largest and the gap above it, kept free under the code.
const META_RESERVE_PT = META_MAX_PT * META_LINE_HEIGHT + 1 * PT_PER_MM;

export const innerMm = (size: LabelSize) => ({ width: size.width - 2 * PADDING_MM, height: size.height - 2 * PADDING_MM });
const floor1 = (pt: number) => Math.floor(pt * 10) / 10;
const widest = (lines: readonly string[]) => Math.max(...lines.map(line => line.length), 1);

// The code's lines and font size (pt) on a label: as large as fits, on one line down to 8 pt; only below that it wraps
// once, after the last hyphen, so no token is ever cut. If even that does not fit at 8 pt (or there is no hyphen), the
// font goes on shrinking: the code is never clipped.
export function fitCode(text: string, size: LabelSize): { lines: string[]; pt: number } {
  const inner = innerMm(size);
  const width = inner.width * PT_PER_MM;
  const height = inner.height * PT_PER_MM - META_RESERVE_PT;
  const fit = (lines: string[]) => floor1(Math.min(MAX_CODE_PT, width / (widest(lines) * CHAR_EM), height / (lines.length * CODE_LINE_HEIGHT)));
  const one = fit([text]);
  const hyphen = text.lastIndexOf("-");
  if (one >= MIN_CODE_PT || hyphen <= 0 || hyphen === text.length - 1) return { lines: [text], pt: one };
  const two = [text.slice(0, hyphen + 1), text.slice(hyphen + 1)];
  return { lines: two, pt: fit(two) };
}

// The meta line's font size (pt): as large as fits one line, between 5 and 8 pt.
export function fitMeta(text: string, size: LabelSize): number {
  const width = innerMm(size).width * PT_PER_MM;
  return floor1(Math.max(META_MIN_PT, Math.min(META_MAX_PT, width / (Math.max(text.length, 1) * CHAR_EM))));
}
