import type { Metadata } from "next";
import Link from "@/components/app-link";
import map from "@/components/visual-map.module.css";
import { freezerCatalog } from "@/lib/data/freezers";
import { listBox, listBoxOccupants } from "@/lib/data/storage";
import { boxHolders, holderPosition, occupantName } from "@/lib/storage";
import { placeLabel, placeOf } from "@/lib/freezers";
import { formatLabInstant } from "@/lib/lab-time";
import { plural } from "@/lib/samples";
import { requireWorkspace } from "@/lib/session";
import { boxGrid, colourSlots, normalPosition } from "@/lib/visual-map";
import { PrintButton } from "./print-button";
import styles from "./print.module.css";

export const metadata: Metadata = { title: "Print box map" };
type Params = { box?: string; slot?: string };

// a09 "Print box map": one box on paper. A header with the box, its freezer and rack (0041) when set, and when it was printed (lab time), the grid with each
// aliquot's code in its cell coloured by client, the legend with the free count, and every position as a list. On screen
// it has a Print button and a way back; printed, the app's bar, sidebar and those buttons are hidden (print.module.css).
// Lab staff only, like Storage.
export default async function PrintBoxPage({ searchParams }: { searchParams: Promise<Params> }) {
  await requireWorkspace("staff");
  const raw = await searchParams;
  const box = raw.box?.trim() || undefined;
  const slot = box && raw.slot?.trim() ? raw.slot.trim().slice(0, 12) : undefined;
  const back = `/storage${box ? `?${new URLSearchParams({ box, ...(slot ? { slot } : {}) }).toString()}` : ""}`;
  const toolbar = <div className={styles.toolbar}>
    <Link className="button secondary" href={back}>{box ? `← Back to box ${box}` : "← Back to storage"}</Link>
    {box && <PrintButton />}
  </div>;
  // A1-22 (auditoría 2026-12-04): sin caja, la página conserva su encabezado principal.
  if (!box) return <div className={`${styles.sheet} paper`}>{toolbar}<h1 className={styles.title}>Print box map</h1><p className="empty-state">Choose a box in Storage first.</p></div>;

  // 0084 (ASTR16): the box's tubes of Receive shipment and Receive a tube take their cells too (never counted free).
  const [slots, others, catalog] = await Promise.all([listBox(box), listBoxOccupants(box), freezerCatalog()]);
  const place = placeOf(catalog, box);
  const printed = formatLabInstant(new Date().toISOString());
  if (!slots.length && !others.length) return <div className={`${styles.sheet} paper`}>{toolbar}<h1 className={styles.title}>Box <span className="mono">{box}</span></h1><p className="empty-state">Box {box} holds no aliquot.</p></div>;

  const holders = boxHolders(slots, others);
  const grid = boxGrid(holders, holderPosition);
  const clients = colourSlots(slots.map(item => item.clientName));
  const selected = slot ? normalPosition(slot) : undefined;
  return <div className={`${styles.sheet} paper`}>
    {toolbar}
    <header className={styles.header}>
      <div>
        <div className={styles.eyebrow}>Lipidomic Explorer Admin · Storage</div>
        <h1 className={styles.title}>Box <span className="mono">{box}</span></h1>
        {place && <p className={styles.meta}><strong>{placeLabel(place)}</strong>{place.temperature ? ` · ${place.temperature}` : ""}</p>}
        <p className={styles.meta}>{grid.rows.length} × {grid.columns.length} · {holders.length - grid.offGrid.length} taken · {grid.free} free</p>
      </div>
      <p className={styles.printed}>Printed {printed}</p>
    </header>
    <table className={`${map.map} ${styles.grid}`} aria-label={`Box ${box} map`}>
      <thead><tr><td aria-hidden="true" />{grid.columns.map(column => <th key={column} scope="col">{column}</th>)}</tr></thead>
      <tbody>{grid.cells.map((row, index) => <tr key={grid.rows[index]}>
        <th scope="row">{grid.rows[index]}</th>
        {row.map(cell => <td key={cell.position} aria-current={cell.position === selected ? "true" : undefined}
          className={`${styles.cell} ${cell.item?.aliquot ? map[`c${clients.get(cell.item.aliquot.clientName) ?? 0}`] : cell.item?.other ? map.other : styles.free}`}>
          <span className={styles.position}>{cell.position}</span>
          {cell.item?.aliquot && <span className={styles.code}> {cell.item.aliquot.code}</span>}
          {cell.item?.other && <span className={styles.code}> {cell.item.other.label ?? "Received tube"}</span>}
        </td>)}
      </tr>)}</tbody>
    </table>
    <ul className={`${map.legend} ${styles.legend}`} aria-label="Box map legend">
      {[...clients].map(([client, colour]) => <li key={client}><span className={`${map.swatch} ${map[`c${colour}`]}`} aria-hidden="true" />{client} · {slots.filter(item => item.clientName === client).length}</li>)}
      {others.length > 0 && <li><span className={`${map.swatch} ${map.other}`} aria-hidden="true" />Tubes of Receive shipment and Receive a tube · {others.length}</li>}
      <li className={map.muted}>{plural(grid.free, "position")} free</li>
    </ul>
    <table className={styles.list} aria-label={`Positions in box ${box}`}>
      <thead><tr><th scope="col">Position</th><th scope="col">Aliquot</th><th scope="col">Client</th><th scope="col">Order</th><th scope="col">Since</th></tr></thead>
      <tbody>{slots.map(item => <tr key={item.id}>
        <td className="mono">{item.location?.position}</td><td className="mono">{item.code}</td><td>{item.clientName}</td>
        <td className="mono">{item.orderCode}</td><td>{item.location ? formatLabInstant(item.location.placedAt) : ""}</td>
      </tr>)}
      {others.map(item => <tr key={`${item.kind}-${item.position}`}>
        <td className="mono">{item.position}</td><td>{occupantName(item)}</td><td>{item.clientName}</td><td /><td>{item.placedAt ? formatLabInstant(item.placedAt) : ""}</td>
      </tr>)}</tbody>
    </table>
  </div>;
}
