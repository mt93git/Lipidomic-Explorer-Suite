import './BoardNotice.css';

export function DatasetVersionNotice({ version, message, redraw, dismiss, busy }: {
  version: number; message: string; redraw?: () => void; dismiss: () => void; busy: boolean;
}) {
  const label = `Redraw cards with version ${version}`;
  return <div className="board-notice version-notice"><div className="notice-banner" role="status">
    <span>{message}</span>
    {redraw && <button type="button" className="notice-link" aria-label={label} disabled={busy} onClick={redraw}>{busy ? 'Redrawing…' : label}</button>}
    <button type="button" className="notice-link" aria-label="Dismiss" disabled={busy} onClick={dismiss}>Dismiss</button>
  </div></div>;
}
