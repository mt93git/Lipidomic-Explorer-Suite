// Mock mode only (no R): a synthetic significance ledger in the shape the API serves (cards.R api_card_table), for 6
// paired patients at T0, T1 and T2. Made-up metrics and p values; never a real study.
import type { LedgerTable } from './model';
const metrics: [string, string, number, number][] = [
  ['lipid_class', 'PC', 0.0021, 0.41], ['lipid_class', 'PE', 0.0137, 0.08], ['lipid_class', 'SM', 0.2650, 0.73],
  ['lipid_class', 'TG', 0.00004, 0.0049], ['lipid_class_hyper', 'LPC', 0.0412, 0.5520], ['structural_features', 'Mean chain length', 0.1180, 0.0318],
  ['indexes', 'PUFA/SFA', 0.0009, 0.9100],
];
export const mockLedger = (): LedgerTable => ({
  columns: ['Metric_Category', 'Metric_Name', 'Comparison', 'P_Value', 'Significance', 'Direction'],
  rows: metrics.flatMap(([category, name, p1, p2], i) => ([['T0_vs_T1', p1], ['T1_vs_T2', p2]] as [string, number][]).map(([comparison, p], j) => ({
    Metric_Category: category, Metric_Name: name, Comparison: comparison, P_Value: p,
    Significance: p < 0.001 ? '***' : p < 0.01 ? '**' : p < 0.05 ? '*' : 'ns', Direction: (i + j) % 2 ? 'Down' : 'Up',
  }))),
  sort: { column: 'P_Value', direction: 'asc' },
});
