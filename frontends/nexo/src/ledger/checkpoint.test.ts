// Save -> reopen of a significance ledger card: it comes back on its tab with its order by p (Nexo's member,
// nexo.nodes[id].style.tableSort). The API keeps the card out of Team's saved canvas and puts it back on reopen
// (frontends/nexo-api/nexo_store.R; tests/dual-ui/test_api_ledger_checkpoint.R checks that half against Team itself).
// Here: what the client saves, and what it rebuilds from the reopened session (main.tsx show -> canvas.ts mountCanvas).
import { afterEach, expect, it, vi } from 'vitest';
import checkpoints from '../mock/checkpoints.json';
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.resetModules(); });

it('a ledger card saved ordered by p descending reopens on its tab, still descending', async () => {
  vi.stubEnv('VITE_API_MOCK', '1'); vi.stubGlobal('window', {});
  const memory = new Map<string, string>();
  vi.stubGlobal('sessionStorage', { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => memory.set(k, v) });
  vi.resetModules();
  const api = await import('../api');
  const { toCanvasV1, fromCanvasV1 } = await import('../state/serialize');
  const { initial, addTab, moveNode } = await import('../state/tabs');
  const { validateNexo, setNexoStyle } = await import('../state/nexo');
  const { ledgerFigure, ledgerTable } = await import('./model');
  const { mockLedger } = await import('./fixture');
  const session = await api.openSession(checkpoints[0].id);
  const source = 'longitudinal_tab-ledger_table', instance = 'tcinstance_ledger01';
  const card = await api.createCard(session.sessionId, source, {}, instance);
  const ledger = { kind: 'plot' as const, id: card.nodeId, label: 'Significance ledger', x: 700, y: 40, width: 620, height: 720,
    visual: {}, finished: null, instance: { id: instance, source, inputs: card.inputs } };
  const nodes = [...session.canvas.nodes.filter(n => n.kind === 'plot'), ledger];
  const tabs = initial(nodes.map(n => n.id)); const followUp = addTab(tabs, 'Follow-up').id!; moveNode(tabs, ledger.id, followUp);
  // The order by p chosen on the card (Inspector, LedgerSection): Nexo's own style for the node.
  const nexo = setNexoStyle(ledger.id, { tableSort: 'desc' }).apply({ nodes, nexo: validateNexo(session.nexo, nodes.map(n => n.id)) } as never) as unknown as { nexo: import('../state/nexo').Nexo };
  const state = toCanvasV1({ nodes, libraryHidden: false }, tabs);
  const ack = await api.validateCanvas(session.sessionId, 'ledger-save', state); expect(ack.ok).toBe(true);
  const record = await api.saveCheckpoint(session.sessionId, 'Follow-up board', { token: 'ledger-save', state: ack.state }, nexo.nexo);

  // A new page opens the checkpoint, as main.tsx show() and canvas.ts mountCanvas() do.
  vi.resetModules();
  const reopened = await (await import('../api')).openSession(record.id);
  const canvas = fromCanvasV1(reopened.canvas);
  const back = canvas.nodes.find(n => n.id === ledger.id);
  expect(back?.instance).toMatchObject({ id: instance, source });
  expect(canvas.tabs.tabs.find(t => t.id === followUp)?.nodes).toEqual([ledger.id]);
  const member = validateNexo(reopened.nexo, canvas.nodes.map(n => n.id));
  expect(member.nodes[ledger.id]?.style?.tableSort).toBe('desc');
  // The card draws its rows in that order (cards.ts tableFigure), not Team's opening order (P_Value ascending).
  const table = ledgerTable(mockLedger()); expect(table.sort?.direction).toBe('asc');
  const shown = ledgerFigure(table, member.nodes[ledger.id]?.style?.tableSort ?? table.sort!.direction).data[0] as { cells: { values: string[][] } };
  const p = shown.cells.values[table.columns.indexOf('P_Value')].map(Number);
  expect(p).toEqual([...p].sort((a, b) => b - a));
  expect(p[0]).toBeGreaterThan(p[p.length - 1]);
});
