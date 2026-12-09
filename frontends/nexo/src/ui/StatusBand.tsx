import { strings as s } from './strings';
import { useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { currentRole, subscribeRole } from '../collab/roles';
import { isReadOnly, readOnlyReason } from '../state/readonly';
import { CanvasHandleContext } from '../canvas/handle';
import { FollowUpControls } from './FollowUpControls';
// Journey review 6.3: the hint follows the mode (Draft or Figure page).
// Notices are the toast's alone (review R15: the band repeated each one, and screen readers heard it twice).
// View only keeps the board notice and follow-up controls; its banner explains the mode.
// A dataset session leads with what was prepared (76 lipids · 5 samples), for every role; a checkpoint session has no summary.
// `notice`: a dataset board's "Prepared by X · settings" and undecided-sample banner (ui/entry/BoardNotice), for everyone.
// `behaviour`: a behaviour board has no Figure page (G7.3), so its hint names the card's Data and Export tabs instead.
export function StatusBand({figureMode=false, summary, notice, behaviour=false}:{figureMode?:boolean; summary?:string; notice?:ReactNode; behaviour?:boolean}) {
  const role = useSyncExternalStore(subscribeRole, currentRole, currentRole);
  const handle = useContext(CanvasHandleContext), [, refresh] = useState(0);
  useEffect(() => handle?.onChange(() => refresh(n => n + 1)), [handle]);
  const followUp = handle?.followUpView?.();
  const details = <>{summary && <span className="dataset-summary">{summary}</span>}
    <FollowUpControls {...followUp} onChange={selection => handle?.setFollowUpView?.(selection)}/></>;
  if (readOnlyReason() === 'role') return <div className="status-band" role="status">{details}<span>{role?.role === 'commenter' ? s.commentRole : s.viewOnlyRole}</span>{notice}</div>;
  if (isReadOnly()) return notice || followUp?.index ? <div className="status-band">{followUp?.index && details}{notice}</div> : null;
  return <div className="status-band">{details}{notice}<span>{behaviour ? s.behaviourHint : figureMode ? s.figureHint : s.hint}</span></div>;
}
