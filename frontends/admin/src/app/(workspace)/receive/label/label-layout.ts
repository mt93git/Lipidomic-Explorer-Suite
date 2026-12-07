import { donorWithoutDay } from "@/lib/study-intake";

// Print label (2026-12-04): what a tube's label says and how it fits the label chosen. Pure, so the server page, the
// client sheet and the tests share it.

// The code as a person types it back into Receive a tube (lib/sample-label.ts reads "<patient>-D<day>" as that patient
// and day): the stored patient code, plus the day when the tube has one; a pending day prints the code alone. Step 4
// (0065): the tube's conditions follow, joined by hyphens ("P-91-D5-Vehicle-TL0259"); read back, the label offers
// its patient and day ("Unrecognised text after the label", one click).
export function tubeLabelText(patient: string, day: number | null, conditions: readonly string[] = []): string {
  return [day === null ? patient : `${patient}-D${day}`, ...conditions].join("-");
}

// The accessible name of a "Print label" link (review of the label): which tube it prints, by the patient's code and the
// day ("Print label of SYN-001 day 5"), or for a pending day by the reception date ("Print label of SYN-001, received
// 2099-03-01"). Its visible text stays "Print label".
// A3-18: a donor's tube has no day: "no day", never "day pending".
export function printLabelName(patient: string | null, day: number | null, receivedOn: string | null | undefined): string {
  const tube = patient || "this tube";
  if (day !== null) return `Print label of ${tube} day ${day}`;
  return receivedOn ? `Print label of ${tube}, received ${receivedOn}` : `Print label of ${tube}, ${patient && donorWithoutDay(patient, day) ? "no day" : "day pending"}`;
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
// Below this a printed code cannot be read: the size is refused (review of the label, 2026-12-04).
export const MIN_READABLE_PT = 6;
const MAX_CODE_PT = 40;
const CODE_LINE_HEIGHT = 1.1;
const META_MAX_PT = 8;
const META_MIN_PT = 5;
const META_LINE_HEIGHT = 1.25;
// The meta line's height at its largest and the gap above it, kept free under the code.
const META_RESERVE_PT = META_MAX_PT * META_LINE_HEIGHT + 1 * PT_PER_MM;

export const innerMm = (size: LabelSize) => ({ width: size.width - 2 * PADDING_MM, height: size.height - 2 * PADDING_MM });
const floor1 = (pt: number) => Math.floor(pt * 10) / 10;
// A line's width in em: CHAR_EM for each printable ASCII character; any other character (an accent, a full-width or
// CJK glyph, which a fallback face may draw wider) counts as a full em, so the estimate never comes out too narrow.
export const lineEm = (line: string) => [...line].reduce((sum, char) => sum + (/^[\x20-\x7e]$/.test(char) ? CHAR_EM : 1), 0);
const widest = (lines: readonly string[]) => Math.max(...lines.map(lineEm), CHAR_EM);

// The code's lines and font size (pt) on a label: as large as fits, on one line down to 8 pt; only below that it wraps
// once, after the last hyphen, so no token is ever cut (and only when the wrap gives a larger size). fits: false when
// even then the full code needs less than 6 pt: that size is refused, never printed and never clipped.
export type CodeFit = { lines: string[]; pt: number; fits: boolean };
export function fitCode(text: string, size: LabelSize): CodeFit {
  const inner = innerMm(size);
  const width = inner.width * PT_PER_MM;
  const height = inner.height * PT_PER_MM - META_RESERVE_PT;
  const fit = (lines: string[]): CodeFit => {
    const pt = floor1(Math.min(MAX_CODE_PT, width / widest(lines), height / (lines.length * CODE_LINE_HEIGHT)));
    return { lines, pt, fits: pt >= MIN_READABLE_PT };
  };
  const one = fit([text]);
  const hyphen = text.lastIndexOf("-");
  if (one.pt >= MIN_CODE_PT || hyphen <= 0 || hyphen === text.length - 1) return one;
  const two = fit([text.slice(0, hyphen + 1), text.slice(hyphen + 1)]);
  return two.pt >= one.pt ? two : one;
}

// The meta line's font size (pt): as large as fits one line, between 5 and 8 pt.
export function fitMeta(text: string, size: LabelSize): number {
  const width = innerMm(size).width * PT_PER_MM;
  return floor1(Math.max(META_MIN_PT, Math.min(META_MAX_PT, width / Math.max(lineEm(text), CHAR_EM))));
}
