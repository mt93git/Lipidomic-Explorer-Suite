import { describe, expect, it } from 'vitest';
import { columnLabel, formatCell, ledgerFigure, ledgerTable, sortedRows } from './model';
import { validateNexoStyle } from '../state/nexo';
import catalog from '../mock/catalog.json';
import { renderers } from '../cards';
import { renderKindFor } from '../catalog';
import { mockLedger } from './fixture';

// The API's reply for the "Time course · significance ledger" card (frontends/nexo-api/cards.R api_card_table): the
// columns and rows of Team's ledgerData as the module produces them, and the order Team's DT table opens with.
const reply = {
  columns: ['Metric_Category', 'Metric_Name', 'Comparison', 'P_Value', 'Significance', 'Direction'],
  rows: [
    { Metric_Category: 'lipid_class', Metric_Name: 'PC', Comparison: 'T0_vs_T1', P_Value: 0.2, Significance: 'ns', Direction: 'Down' },
    { Metric_Category: 'lipid_class', Metric_Name: 'PE', Comparison: 'T0_vs_T1', P_Value: 0.00001234, Significance: '***', Direction: 'Up' },
    { Metric_Category: 'indexes', Metric_Name: 'PUFA_SFA', Comparison: 'T1_vs_T2', P_Value: null, Significance: 'ns', Direction: 'Down' },
    { Metric_Category: 'lipid_class', Metric_Name: 'SM', Comparison: 'T1_vs_T2', P_Value: 0.0312, Significance: '*', Direction: 'Up' },
  ],
  sort: { column: 'P_Value', direction: 'asc' },
};

describe('significance ledger table card', () => {
  it('is in the mock catalog as a Longitudinal table card gated on time points', () => {
    const entry = catalog.outputs.find(e => e.id === 'longitudinal_tab-ledger_table')!;
    expect(entry).toMatchObject({ render: 'table', needs: 'time', group: 'Longitudinal', label: 'Time course · significance ledger' });
  });

  it('opens as a live Plotly table card (the Card renderer for render "table")', () => {
    expect(renderKindFor({ id: 'tcinstance_abc-ledger_table', instance: { id: 'tcinstance_abc', source: 'longitudinal_tab-ledger_table', inputs: {} } }, catalog.outputs as never)).toBe('table');
    expect(renderers.table).toEqual({ kind: 'plotly', table: true });
    const figure = ledgerFigure(ledgerTable(mockLedger()), 'asc', 620);
    expect((figure.data[0] as { cells: { values: string[][] } }).cells.values[3][0]).toBe('4.00e-5');
  });

  it('keeps the module columns, in the module order, with readable headers', () => {
    const table = ledgerTable(reply);
    expect(table.columns).toEqual(reply.columns);
    expect(table.columns.map(columnLabel)).toEqual(['Metric category', 'Metric', 'Transition', 'p value', 'Significance', 'Direction']);
    // Columns the module may add later keep their own name or a known label; nothing is invented.
    expect(columnLabel('N')).toBe('n pairs');
    expect(columnLabel('Mean_Diff')).toBe('Mean difference');
    expect(columnLabel('Some_New_Column')).toBe('Some New Column');
  });

  it('sorts by p value ascending by default, descending on request, missing p last; values unchanged', () => {
    const table = ledgerTable(reply);
    expect(sortedRows(table).map(r => r.Metric_Name)).toEqual(['PE', 'SM', 'PC', 'PUFA_SFA']);
    expect(sortedRows(table, 'desc').map(r => r.Metric_Name)).toEqual(['PC', 'SM', 'PE', 'PUFA_SFA']);
    expect(sortedRows(table).map(r => r.P_Value)).toEqual([0.00001234, 0.0312, 0.2, null]);
    expect(reply.rows.map(r => r.Metric_Name)).toEqual(['PC', 'PE', 'PUFA_SFA', 'SM']);
  });

  it('formats only for display: p to 4 decimals like Team, tiny p in scientific notation, missing as NA', () => {
    expect(formatCell('P_Value', 0.0312)).toBe('0.0312');
    expect(formatCell('P_Value', 0.00001234)).toBe('1.23e-5');
    expect(formatCell('P_Value', null)).toBe('NA');
    expect(formatCell('Metric_Name', 'PC')).toBe('PC');
  });

  it('draws a Plotly table: one column per ledger column, sorted rows, Team colours for Direction', () => {
    const figure = ledgerFigure(ledgerTable(reply), 'asc', 620);
    expect(figure.data).toHaveLength(1);
    const trace = figure.data[0] as { type: string; header: { values: string[] }; cells: { values: string[][]; font: { color: string[][] } } };
    expect(trace.type).toBe('table');
    expect(trace.header.values).toEqual(['<b>Metric category</b>', '<b>Metric</b>', '<b>Transition</b>', '<b>p value ↑</b>', '<b>Significance</b>', '<b>Direction</b>']);
    expect(trace.cells.values[1]).toEqual(['PE', 'SM', 'PC', 'PUFA_SFA']);
    expect(trace.cells.values[3]).toEqual(['1.23e-5', '0.0312', '0.2000', 'NA']);
    expect(trace.cells.font.color[5]).toEqual(['#FC4E2A', '#FC4E2A', '#1D91C0', '#1D91C0']);
    const desc = ledgerFigure(ledgerTable(reply), 'desc', 620).data[0] as { header: { values: string[] }; cells: { values: string[][] } };
    expect(desc.header.values[3]).toBe('<b>p value ↓</b>');
    expect(desc.cells.values[1]).toEqual(['PC', 'SM', 'PE', 'PUFA_SFA']);
  });

  it('an empty ledger (no designed transition) draws the header and says so', () => {
    const figure = ledgerFigure(ledgerTable({ columns: reply.columns, rows: [] }), 'asc', 620);
    expect((figure.data[0] as { cells: { values: string[][] } }).cells.values.every(c => c.length === 0)).toBe(true);
    expect(JSON.stringify(figure.layout)).toContain('No paired results');
  });

  it('refuses a reply that is not a table', () => {
    expect(() => ledgerTable({ data: [] })).toThrow();
  });

  it('keeps the chosen p order in Nexo\'s own card style (Team\'s node is not changed)', () => {
    expect(validateNexoStyle({ tableSort: 'desc' })).toEqual({ tableSort: 'desc' });
    expect(validateNexoStyle({ tableSort: 'sideways' })).toEqual({});
  });
});
