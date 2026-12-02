// The "Time course · significance ledger" card: Team's longitudinal Significance Ledger (R/modules/11_longitudinal_module.R
// ledgerData, rendered there by output$ledger_table) as the API serves it (frontends/nexo-api/cards.R api_card_table).
// Presentation only: the rows and their values are the module's; this file orders them by p and formats them for display.
// The CSV is the module's own export (the card's Data downloads, downloadCSV).
export type SortDirection = 'asc' | 'desc';
export type LedgerRow = Record<string, unknown>;
export interface LedgerTable { columns: string[]; rows: LedgerRow[]; sort?: { column: string; direction: SortDirection } | null }
export interface Figure { data: Record<string, unknown>[]; layout: Record<string, unknown> }

/** Readable headers for the module's column names; a column the module adds later keeps its own name. */
const LABELS: Record<string, string> = {
  Metric_Category: 'Metric category', Metric_Name: 'Metric', Comparison: 'Transition', N: 'n pairs',
  Mean_Diff: 'Mean difference', Test: 'Test', P_Value: 'p value', Significance: 'Significance', Direction: 'Direction',
};
export const columnLabel = (column: string) => LABELS[column] ?? column.replace(/_/g, ' ');
/** Team's ledger colours for Direction (DT::formatStyle in the module). */
export const DIRECTION_COLORS: Record<string, string> = { Up: '#FC4E2A', Down: '#1D91C0' };
export const LEDGER_GREY = '#6b7280';
export const LEDGER_INK = '#1f2937';
const P = 'P_Value';

export function ledgerTable(value: unknown): LedgerTable {
  const v = value as Partial<LedgerTable> | null;
  if (!v || typeof v !== 'object' || !Array.isArray(v.columns) || !Array.isArray(v.rows) || !v.columns.every(c => typeof c === 'string'))
    throw new Error('Expected the significance ledger table');
  const sort = v.sort && typeof v.sort.column === 'string' && v.columns.includes(v.sort.column)
    ? { column: v.sort.column, direction: v.sort.direction === 'desc' ? 'desc' as const : 'asc' as const } : null;
  return { columns: v.columns, rows: v.rows.filter(r => r && typeof r === 'object') as LedgerRow[], sort };
}

const pOf = (row: LedgerRow, column: string) => { const x = row[column]; return typeof x === 'number' && Number.isFinite(x) ? x : null; };
/** Rows ordered by p value (Team's table opens on P_Value ascending); a missing p stays last either way. A copy. */
export function sortedRows(table: LedgerTable, direction: SortDirection = table.sort?.direction ?? 'asc'): LedgerRow[] {
  const column = table.columns.includes(P) ? P : table.sort?.column;
  if (!column) return [...table.rows];
  const sign = direction === 'desc' ? -1 : 1;
  return table.rows.map((row, i) => ({ row, i })).sort((a, b) => {
    const x = pOf(a.row, column), y = pOf(b.row, column);
    if (x === null || y === null) return x === y ? a.i - b.i : x === null ? 1 : -1;
    return x === y ? a.i - b.i : sign * (x - y);
  }).map(e => e.row);
}

export function formatCell(column: string, value: unknown): string {
  if (value === null || value === undefined || (typeof value === 'number' && !Number.isFinite(value))) return 'NA';
  if (typeof value !== 'number') return String(value);
  if (column === P) return value !== 0 && value < 1e-4 ? value.toExponential(2) : value.toFixed(4);
  return Number.isInteger(value) ? String(value) : value.toPrecision(4);
}

export function ledgerFigure(table: LedgerTable, direction: SortDirection = 'asc', width = 620): Figure {
  const rows = sortedRows(table, direction);
  const arrow = direction === 'desc' ? ' ↓' : ' ↑';
  const header = table.columns.map(c => `<b>${columnLabel(c)}${c === P ? arrow : ''}</b>`);
  const values = table.columns.map(c => rows.map(r => formatCell(c, r[c])));
  const color = table.columns.map(c => rows.map(r => c === 'Direction' ? DIRECTION_COLORS[String(r[c])] ?? LEDGER_INK : LEDGER_INK));
  const widths: Record<string, number> = { Metric_Category: 1.7, Metric_Name: 2, Comparison: 2, Significance: 1.25 };
  const layout: Record<string, unknown> = { width, margin: { l: 8, r: 8, t: 8, b: 8 }, paper_bgcolor: '#ffffff' };
  if (!rows.length) layout.annotations = [{ text: 'No paired results: design at least one time course with two or more paired patients.',
    showarrow: false, xref: 'paper', yref: 'paper', x: 0.5, y: 0.5, font: { size: 13, color: LEDGER_GREY } }];
  return {
    data: [{
      type: 'table', columnwidth: table.columns.map(c => widths[c] ?? 1),
      header: { values: header, align: 'left', fill: { color: '#f3f4f6' }, line: { color: '#e5e7eb' }, font: { size: 12, color: '#111827' }, height: 28 },
      cells: { values, align: table.columns.map(c => c === P || c === 'N' || c === 'Mean_Diff' ? 'right' : 'left'),
        line: { color: '#e5e7eb' }, fill: { color: '#ffffff' }, font: { size: 11, color }, height: 24 },
    }],
    layout,
  };
}
