// F1 (sample sync risks): a dataset link (?dataset=) opened by a client member whose client does not prepare, before
// the lab prepared it (403 lab_prepares): Start's "Waiting for the lab" for that dataset, not an error.
import { startStrings } from './StartScreen';
import { labPreparesStrings as w } from '../strings';
import './StartScreen.css';
export function WaitingForLab({ name, onStart }: { name?: string; onStart(): void }) {
  return <div className="entry entry-art-matrix"><section className="picker" aria-labelledby="waiting-for-lab">
    <h1 id="waiting-for-lab">{name ?? startStrings.dataset}</h1>
    <p role="status"><span className="start-waiting">{startStrings.waiting}</span></p>
    <p>{w.sentence}</p>
    <button type="button" onClick={onStart}>{w.start}</button></section></div>;
}
