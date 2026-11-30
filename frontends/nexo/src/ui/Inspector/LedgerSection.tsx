// The Stats tab of the "Time course · significance ledger" card: the p-value order of its rows. Kept in Nexo's own card
// style (tableSort); Team's node and the module's results are not changed. The CSV is the module's (Data downloads).
import type {Node} from '../../api';
import type {CanvasHandle} from '../../canvas/handle';
import type {SortDirection} from '../../ledger/model';
export const LEDGER_SOURCE = 'longitudinal_tab-ledger_table';
export const ORDERS: Record<SortDirection, string> = {asc: 'Smallest p first', desc: 'Largest p first'};
export function LedgerSection({node, handle}: {node: Node; handle: Pick<CanvasHandle, 'nexoStyle' | 'setNexoStyle'>}) {
  const style = handle.nexoStyle(node.id) ?? {}, value: SortDirection = style.tableSort ?? 'asc';
  return <section aria-label="Significance ledger" className="stats-tab">
    <h3 className="stats-heading">Significance ledger</h3>
    <p>The longitudinal module’s paired results for each metric and designed transition, exactly as it computes them. Nexo only orders and formats the rows; download the module’s CSV from Data.</p>
    <label className="stats-field">Order by p value<select aria-label="Order by p value" value={value}
      onChange={e => handle.setNexoStyle(node.id, {...style, tableSort: e.target.value === 'desc' ? 'desc' : 'asc'})}>
      {Object.entries(ORDERS).map(([v, t]) => <option key={v} value={v}>{t}</option>)}
    </select></label>
  </section>;
}
