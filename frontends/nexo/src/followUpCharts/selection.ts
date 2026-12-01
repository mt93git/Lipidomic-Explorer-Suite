import type { ChangeRow, FollowUpLevel, PairedTest } from '../api/followUp';
export function chooseFeature(rows: ChangeRow[], saved?: unknown): string {
  if (rows.some(r => r.feature === saved)) return saved as string;
  const sorted = [...rows].sort((a,b) => (b.meanChange === null ? -1 : Math.abs(b.meanChange)) - (a.meanChange === null ? -1 : Math.abs(a.meanChange)));
  return sorted[0]?.feature ?? '';
}
export function settings(inputs: Record<string,unknown>) {
  const level: FollowUpLevel = inputs.level === 'lipid' || inputs.level === 'subclass' ? inputs.level : 'class';
  const test: PairedTest = inputs.test === 'wilcoxon' ? 'wilcoxon' : 't';
  return { level, test, mode: inputs.mode === 'change' ? 'change' as const : 'value' as const };
}
