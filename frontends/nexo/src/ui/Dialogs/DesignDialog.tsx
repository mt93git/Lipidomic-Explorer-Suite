import { useContext, useEffect, useId, useRef, useState } from 'react';
import { confirmDesign, type Design } from '../../api';
import { CanvasHandleContext } from '../../canvas/handle';
import type { SavedDesign } from '../../state/nexo';
import { ui } from '../model';
import { strings as s } from '../strings';
import { relationshipLabel, relationshipLabels } from '../designLabels';
const UNITS = ['Animal', 'Human', 'Cell line', 'Donor'];

/** saved: the design the checkpoint was saved with (Nexo's member, Steph review rows 2/12): prefilled, one click. */
export function DesignDialog({ sessionId, onConfirmed, onClose, saved }: {
  sessionId: string; onConfirmed: (design: Design) => void; onClose: () => void; saved?: SavedDesign;
}) {
  const ref = useRef<HTMLDialogElement>(null), title = useId(), handle = useContext(CanvasHandleContext);
  // Reopened on the Canvas (Analysis settings → Study design…): start from the design confirmed on the board.
  const live = handle?.getSession?.().design, current = live?.confirmed && live.unit && live.type && live.type in relationshipLabels ? { unit: live.unit, type: live.type } : saved;
  const [unit, setUnit] = useState(current?.unit ?? 'Animal'), [type, setType] = useState<string>(current?.type ?? 'independent');
  const units = current && !UNITS.includes(current.unit) ? [...UNITS, current.unit] : UNITS;
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  useEffect(() => {
    const previous = document.activeElement as HTMLElement;
    const dialog = ref.current!; dialog.showModal();
    return () => { dialog.close(); previous?.focus(); };
  }, []);
  async function confirm() {
    setBusy(true); setError('');
    try {
      // A saved patient follow-up (Prepare) stays with a paired design, its time point order confirmed with it.
      const followUp = type === 'paired' ? saved?.followUp : undefined;
      const design = await confirmDesign(sessionId, unit, type, ...(followUp ? [followUp.timepoints.map(t => t.label)] : []));
      // Kept in Nexo's member, so whoever reopens the checkpoint is offered this design (not confirmed for them).
      if (type === 'independent' || type === 'paired') handle?.saveDesign?.({ unit, type, ...(followUp && { followUp }) });
      ui({ design }); onConfirmed(design); window.dispatchEvent(new CustomEvent('nexo-design-confirmed')); onClose();
    } catch (error) { setError(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  }
  return <dialog ref={ref} aria-labelledby={title} onCancel={e => { e.preventDefault(); if (!busy) onClose(); }}>
    <form onSubmit={e => { e.preventDefault(); if (!busy) void confirm(); }}>
      <h2 id={title}>Confirm study design</h2>
      {saved && <p className="field-help design-saved">{s.designSaved}</p>}
      <label>Experimental unit <select value={unit} disabled={busy} onChange={e => setUnit(e.target.value)}>
        {units.map(value => <option key={value}>{value}</option>)}
      </select></label>
      <label>Sample relationship <select value={type} disabled={busy} onChange={e => setType(e.target.value)}>
        {Object.keys(relationshipLabels).map(value => <option key={value} value={value}>{relationshipLabel(value, !!saved?.followUp)}</option>)}
      </select></label>
      <p role="alert">{error}</p>
      <footer><button type="button" disabled={busy} onClick={onClose}>Cancel</button><button disabled={busy}>Confirm study design</button></footer>
    </form>
  </dialog>;
}
