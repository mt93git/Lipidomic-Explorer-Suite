"use client";

import { useSyncExternalStore } from "react";
import { PrintButton } from "@/components/print-button";
import { DEFAULT_LABEL_SIZE, fitCode, fitMeta, LABEL_SIZE_KEY, LABEL_SIZES, labelSize, sizeName } from "./label-layout";
import styles from "./label.module.css";

// The size chosen, kept in this browser's localStorage (and in memory where storage is refused, for this page only).
// The server and the first render use the default, so they agree; the saved size follows on the client.
const listeners = new Set<() => void>();
let unsaved: string | null = null;
function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => { listeners.delete(listener); window.removeEventListener("storage", listener); };
}
function chosenSize(): string {
  try { return labelSize(localStorage.getItem(LABEL_SIZE_KEY)).id; } catch { return labelSize(unsaved).id; }
}
function choose(id: string) {
  try { localStorage.setItem(LABEL_SIZE_KEY, id); } catch { unsaved = id; }
  for (const listener of listeners) listener();
}

// Print label (2026-12-04): the size choice (remembered in this browser), Print and one line of help, then the label
// at its real size. Only the label goes on paper: the printed page is set to the label's size with no margin (@page,
// injected for the size chosen), the tools and the app's chrome are hidden (label.module.css), and the sheet is always
// light. A code that cannot be read at 6 pt on the size chosen is not shown and cannot be printed on it (review of the
// label): a notice takes the preview's place and Print is disabled until a larger size is chosen.
export function LabelSheet({ code, receivedOn, clientCode }: { code: string; receivedOn: string | null; clientCode: string | null }) {
  const size = labelSize(useSyncExternalStore(subscribe, chosenSize, () => DEFAULT_LABEL_SIZE));
  const fit = fitCode(code, size);
  const meta = [receivedOn, clientCode].filter(Boolean).join(" · ");
  return <div className={`${styles.sheet} paper`}>
    <style>{`@page { size: ${size.width}mm ${size.height}mm; margin: 0; }`}</style>
    <div className={styles.tools}>
      <div className="eyebrow">Receive a tube / Print label</div>
      <h1 className={styles.title}>Print label</h1>
      <div className={styles.row}>
        <div className="field">
          <label className="field-label" htmlFor="label-size">Label size</label>
          <select id="label-size" value={size.id} onChange={event => choose(event.target.value)}>
            {LABEL_SIZES.map(item => <option key={item.id} value={item.id}>{sizeName(item)}</option>)}
          </select>
        </div>
        {fit.fits ? <PrintButton /> : <button type="button" className="button" disabled>Print</button>}
      </div>
      <p className={styles.help}>Choose the label printer and &apos;Actual size&apos; in the print dialog.</p>
    </div>
    {!fit.fits ? <p className="notice warning" role="status">{`This code does not fit a ${size.width} x ${size.height} mm label. Choose a larger size.`}</p> : <div className={styles.preview}>
      <figure className={styles.label} aria-label={`Tube label ${code}`} style={{ width: `${size.width}mm`, height: `${size.height}mm` }}>
        <div className={styles.code} data-testid="label-code" style={{ fontSize: `${fit.pt}pt` }}>
          {fit.lines.map((line, index) => <span className={styles.line} key={index}>{line}</span>)}
        </div>
        {meta && <div className={styles.meta} data-testid="label-meta" style={{ fontSize: `${fitMeta(meta, size)}pt` }}>{meta}</div>}
      </figure>
    </div>}
  </div>;
}
