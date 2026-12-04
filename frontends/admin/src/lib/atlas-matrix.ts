import { plural } from "./samples";

// The automatic path (0049, 0051): once an order's samples are linked to their visits, its live neutrophil samples are
// marked for the Behaviour Atlas, which also requests their visit for the Atlas (and issues its token). The database
// never aborts the registration for this: auto_mark_atlas_samples returns {marked, skipped: [{sample_id, reason}]},
// and the sample registry says why each skipped sample's visit was not requested.
export function goesToAtlasByMatrix(matrix: string | null | undefined): boolean {
  const words = (matrix ?? "").trim().toLowerCase().split(/[\s()-]+/).filter(Boolean).sort();
  return words.length === 2 && words[0] === "live" && /^(neutrophils?|pmns?)$/.test(words[1]);
}

// The refusals of 0051 the automatic path reports (admin.guard_atlas_visit), by a short key that travels in an address.
const REASONS = {
  code: { match: /not an Atlas bridge code/i, text: "the patient code is not an Atlas bridge code" },
  date: { match: /reception date/i, text: "the visit has no reception date" },
  day: { match: /day must be between/i, text: "the visit day is not between 0 and 999" },
  other: { match: /$^/, text: "the database refused the request" },
} as const;
export type AtlasSkipReason = keyof typeof REASONS;
export type AtlasSkip = { sampleCode: string; reason: AtlasSkipReason };
// A decoded address may end with how many more samples did not fit in it.
export type AtlasSkipLine = AtlasSkip | { sampleCode: null; reason: "more"; count: number };

const SAMPLE = /^ORD\d{3,}-S\d{3,}$/;
const MAX_IN_ADDRESS = 50;
const byCode = (a: AtlasSkip, b: AtlasSkip) => a.sampleCode.localeCompare(b.sampleCode, "en", { numeric: true });

export function atlasSkipReason(reason: string): AtlasSkipReason {
  return (Object.keys(REASONS) as AtlasSkipReason[]).find(key => REASONS[key].match.test(reason)) ?? "other";
}

// The skipped samples of the order (by its sample codes), sorted by code.
export function atlasSkips(skipped: readonly { sample_id: string; reason: string }[], codes: ReadonlyMap<string, string>): AtlasSkip[] {
  return skipped.flatMap(item => {
    const sampleCode = codes.get(item.sample_id);
    return sampleCode ? [{ sampleCode, reason: atlasSkipReason(String(item.reason ?? "")) }] : [];
  }).sort(byCode);
}

// "code.ORD061-S001,date.ORD061-S002" (at most 50, then "more.<n>"). The first sample of each distinct reason always
// travels, so a reason that only one sample has is never lost behind the limit; the rest follow by code.
export function encodeAtlasSkips(skips: readonly AtlasSkip[]): string {
  const sorted = [...skips].sort(byCode);
  const firsts = (Object.keys(REASONS) as AtlasSkipReason[]).flatMap(key => sorted.find(item => item.reason === key) ?? []);
  const kept = [...firsts, ...sorted.filter(item => !firsts.includes(item)).slice(0, Math.max(0, MAX_IN_ADDRESS - firsts.length))].sort(byCode);
  const listed = kept.map(item => `${item.reason}.${item.sampleCode}`);
  if (skips.length > kept.length) listed.push(`more.${skips.length - kept.length}`);
  return listed.join(",");
}

export function decodeAtlasSkips(param: string | string[] | undefined): AtlasSkipLine[] {
  if (typeof param !== "string" || !param) return [];
  const lines: AtlasSkipLine[] = [];
  for (const part of param.split(",").slice(0, MAX_IN_ADDRESS + 1)) {
    const [reason, value] = [part.slice(0, part.indexOf(".")), part.slice(part.indexOf(".") + 1)];
    if (reason === "more" && /^\d{1,6}$/.test(value)) lines.push({ sampleCode: null, reason: "more", count: Number(value) });
    else if (Object.hasOwn(REASONS, reason) && SAMPLE.test(value)) lines.push({ sampleCode: value, reason: reason as AtlasSkipReason });
  }
  return lines;
}

// "2 live neutrophil samples not requested for the Atlas: <why> (ORD061-S001, ORD061-S003); <why> (ORD061-S002)".
export function atlasSkipMessage(lines: readonly AtlasSkipLine[]): string | null {
  const more = lines.reduce((sum, line) => sum + (line.sampleCode === null ? line.count : 0), 0);
  const skips = lines.filter((line): line is AtlasSkip => line.sampleCode !== null);
  if (!skips.length && !more) return null;
  const groups = (Object.keys(REASONS) as AtlasSkipReason[])
    .map(key => ({ key, codes: skips.filter(item => item.reason === key).map(item => item.sampleCode) }))
    .filter(group => group.codes.length)
    .map(group => `${REASONS[group.key].text} (${group.codes.join(", ")})`);
  return `${plural(skips.length + more, "live neutrophil sample")} not requested for the Atlas: ${groups.join("; ")}${more ? ` and ${more} more` : ""}`;
}
