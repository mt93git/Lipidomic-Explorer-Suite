import type { ChangeRow, FollowUpLevel, PairedTest } from '../api/followUp';
export function chooseFeature(rows: ChangeRow[], saved?: unknown): string {
  if (rows.some(r => r.feature === saved)) return saved as string;
  let feature = rows[0]?.feature ?? '', largest = -1;
  for (const row of rows) {
    if (row.meanChange === null || Math.abs(row.meanChange) <= largest) continue;
    feature = row.feature; largest = Math.abs(row.meanChange);
  }
  return feature;
}
export function settings(inputs: Record<string,unknown>) {
  const level: FollowUpLevel = inputs.level === 'lipid' || inputs.level === 'subclass' ? inputs.level : 'class';
  const test: PairedTest = inputs.test === 'wilcoxon' ? 'wilcoxon' : 't';
  return { level, test, mode: inputs.mode === 'change' ? 'change' as const : 'value' as const };
}
