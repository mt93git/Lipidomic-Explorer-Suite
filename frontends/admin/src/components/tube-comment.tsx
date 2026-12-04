"use client";

import { useId, useRef, useState } from "react";
import { saveTubeCommentAction, type CommentInput, type CommentState } from "@/app/(workspace)/patients/[pseudonym]/actions";
import { SAVE_NOT_CONFIRMED } from "@/lib/atlas-request";
import { formatLabInstant } from "@/lib/lab-time";
import { COMMENT_MAX, commentProblem, type TubeComment } from "@/lib/study-intake";
import styles from "./study.module.css";

export type SaveComment = (input: CommentInput) => Promise<CommentState>;
type Props = {
  client: string; patient: string; visit: string;
  // "Comments" on the patient page, "Add a comment" on Receive a tube.
  label: string;
  initial: TubeComment | null | undefined;
  // Who may have written it (user id to name), as the page's requesters.
  names: ReadonlyMap<string, string>;
  save?: SaveComment;
};

// A tube's comment (0054, U2): one line growing to three, 280 characters, its own Save, then "Saved" and who wrote it
// and when. A record-number-like text is refused here before it is sent (the database refuses it too), and the refusal
// never repeats it. The same stored text on the patient page and on Receive a tube's finished state. U2's review: the
// stored text replaces the field only if it still holds what was sent (newer typing is kept); while saving, Save stays
// focusable (aria-disabled) and sends nothing more; focus stays on Save; "Saved" is said in a live region always there.
export function TubeCommentField({ client, patient, visit, label, initial, names, save }: Props) {
  const id = useId();
  const [text, setText] = useState(initial?.comment ?? "");
  const [stored, setStored] = useState<TubeComment | null>(initial?.comment ? initial : null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The field's text right now (for the answer of a save sent earlier), a save on its way, and the Save button.
  const latest = useRef(text);
  const inFlight = useRef(false);
  const button = useRef<HTMLButtonElement>(null);
  const rows = Math.min(3, Math.max(1, text.split("\n").length, Math.ceil(text.length / 48)));

  async function submit() {
    if (inFlight.current) return;
    const sent = text;
    const problem = commentProblem(sent);
    setSaved(false);
    if (problem) { setError(problem); return; }
    setError(null);
    setSaving(true);
    inFlight.current = true;
    try {
      const send = save ?? ((input: CommentInput) => saveTubeCommentAction(input));
      const result = await send({ client, patient, visit, comment: sent });
      if (!result.ok) { setError(result.error); return; }
      setStored(result.comment ? result : null);
      if (latest.current === sent) { latest.current = result.comment ?? ""; setText(latest.current); }
      setSaved(true);
    } catch {
      setError(SAVE_NOT_CONFIRMED);
    } finally {
      inFlight.current = false;
      setSaving(false);
      // Focus stays on Save (or comes back to it when it was lost), never taken from the field being typed in.
      const active = typeof document === "undefined" ? null : document.activeElement;
      if (!active || active === document.body || active === button.current) button.current?.focus();
    }
  }

  return <div className={styles.comment}>
    <label className="field-label" htmlFor={id}>{label}</label>
    <textarea id={id} rows={rows} maxLength={COMMENT_MAX} value={text} aria-describedby={`${id}-hint`}
      onChange={event => { latest.current = event.target.value; setText(event.target.value); setSaved(false); setError(null); }} />
    <small id={`${id}-hint`}>No names or record numbers.</small>
    <div className={styles.commentActions}>
      <button ref={button} type="button" className="button secondary" aria-disabled={saving || undefined} onClick={() => { void submit(); }}>Save</button>
      <span aria-live="polite" data-comment-status="">{saved ? "Saved" : ""}</span>
    </div>
    {error && <p className="field-error" role="alert">{error}</p>}
    {stored?.comment && <small>{`${stored.commentBy ? names.get(stored.commentBy) ?? "Someone no longer listed" : "Someone no longer listed"} · ${stored.commentAt ? formatLabInstant(stored.commentAt) : "time not recorded"}`}</small>}
  </div>;
}
