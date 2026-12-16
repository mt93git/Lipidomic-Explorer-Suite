"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { saveAtlasExclusionAction, type ExclusionActionInput, type ExclusionState } from "@/app/(workspace)/patients/[pseudonym]/actions";
import { currentExclusion, earlierExclusions, EXCLUSION_REASONS, exclusionProblem, exclusionReasonLabels, NOTE_KEPT_IN_ADMIN, NOTE_MAX, type AtlasExclusion, type ExclusionReason } from "@/lib/atlas-exclusion";
import { SAVE_NOT_CONFIRMED } from "@/lib/atlas-request";
import { formatLabInstant } from "@/lib/lab-time";
import styles from "./study.module.css";

export type SaveExclusion = (input: ExclusionActionInput) => Promise<ExclusionState>;
type Props = {
  client: string; patient: string; visit: string; heading: string;
  // The tube has an Atlas request (only then can it be excluded).
  requested: boolean;
  history: readonly AtlasExclusion[];
  // Who may have written a mark (user id to name), as the page's requesters.
  names: ReadonlyMap<string, string>;
  save?: SaveExclusion;
  // Shown under "Exclude from the Atlas" / "Include again" while no step is open: the quiet "Remove the Atlas request".
  quiet?: ReactNode;
  // The tube's other rare actions (merge, set day): they share the one closed More actions with this panel's action.
  edit?: ReactNode;
};
type Step = "closed" | "note" | "confirm";

const reasonLabel = (reason: ExclusionReason | null) => reason ? exclusionReasonLabels[reason] : "No reason recorded";

// A tube's exclusion from the Atlas on the patient page (0055, U3): the token stays, and since 0075 (bridge contract
// v1.8) the Atlas reads the exclusion as a warning on that tube (admin_exclusion) and never excludes it by itself. "Exclude from the Atlas" asks for a reason and a note, then a second step to confirm; the tube then
// shows the reason, the note, who and when, and "Include again" (a note, then confirm). Earlier marks are listed under it.
// Focus follows each step (the first field, the question, the action after Cancel). Review fixes (2026-12-04): Confirm
// sends once (a synchronous guard, as Receive a tube); an answer moves focus (to the result, or to the field after a
// refusal) only if focus is still in this panel, otherwise the outcome is announced (the live region, or the refusal's
// alert) and focus stays where the person is; "already excluded" or "not excluded" shows the stored marks, read again,
// with the editor closed. save: for tests only (the panel calls the server action). P6 of the visual proposal
// (2026-12-04): what a person reads (the mark, who and when, Earlier marks) stays in view; what a person does (the
// steps, the quiet removal) waits behind the tube's closed More actions (2026-12-16; "Edit" before), opened again by a refusal.
export function AtlasExclusionPanel({ client, patient, visit, heading, requested, history: initial, names, save, quiet, edit }: Props) {
  const id = useId();
  const [history, setHistory] = useState<AtlasExclusion[]>([...initial]);
  const [step, setStep] = useState<Step>("closed");
  const [reason, setReason] = useState<ExclusionReason | "">("");
  const [note, setNote] = useState("");
  // 0077 (round 2, ASTR1): showing the note in the Atlas is an explicit choice, off until ticked.
  const [noteForAtlas, setNoteForAtlas] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // One confirmation at a time: set before the call, so a second click in the same moment sends nothing.
  const inFlight = useRef(false);
  // The outcome in words, in the panel's live region: read out only when focus is elsewhere; shown too when the store
  // answered with a state other than the one the page showed.
  const [said, setSaid] = useState<{ text: string; shown: boolean }>({ text: "", shown: false });
  const panel = useRef<HTMLDivElement>(null);
  // Where focus goes once a step has rendered: its first field, the question to confirm, the action again, the result.
  const [focus, setFocus] = useState<"field" | "confirm" | "action" | "result" | null>(null);
  const result = useRef<HTMLElement>(null);
  const field = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const question = useRef<HTMLParagraphElement>(null);
  const actionButton = useRef<HTMLButtonElement>(null);
  const editor = useRef<HTMLDetailsElement>(null);
  // A refusal is said next to the step it stopped: the Edit it sits in opens again if it was closed meanwhile.
  const reopen = () => { if (editor.current) editor.current.open = true; };
  const current = currentExclusion(history);
  const excluded = current?.excluded === true;
  const who = (mark: AtlasExclusion) => `${mark.by ? names.get(mark.by) ?? "Someone no longer listed" : "Someone no longer listed"} · ${formatLabInstant(mark.at) || "time not recorded"}`;

  useEffect(() => {
    if (!focus) return;
    ({ field, confirm: question, action: actionButton, result } as const)[focus].current?.focus();
    setFocus(null);
  }, [focus]);

  function open() { setStep("note"); setReason(""); setNote(""); setNoteForAtlas(false); setError(null); setSaid({ text: "", shown: false }); setFocus("field"); }
  function close() { setStep("closed"); setError(null); setFocus("action"); }
  function back() { setStep("note"); setFocus("field"); }
  const input = (): ExclusionActionInput => ({ client, patient, visit, excluded: !excluded, reason: excluded ? null : reason || null, note, noteForAtlas: !excluded && noteForAtlas });

  function next() {
    const problem = exclusionProblem(input());
    setError(problem);
    if (!problem) { setStep("confirm"); setFocus("confirm"); }
  }

  // Focus is still in this tube's panel (the person waited for the answer here).
  const focusHere = () => typeof document !== "undefined" && Boolean(panel.current?.contains(document.activeElement));
  const stateText = (mark: AtlasExclusion) => mark.excluded ? `Excluded from the Atlas: ${reasonLabel(mark.reason)}` : "Included again";

  async function submit() {
    if (inFlight.current) return;
    inFlight.current = true;
    setError(null);
    setSaid({ text: "", shown: false });
    setSaving(true);
    try {
      const send = save ?? ((value: ExclusionActionInput) => saveAtlasExclusionAction(value));
      const answer = await send(input());
      const here = focusHere();
      if (!answer.ok && answer.history) {
        // Someone wrote first: the stored marks, the editor closed, and why (never a draft of the opposite action).
        setHistory([...answer.history]);
        setStep("closed");
        setSaid({ text: answer.error, shown: true });
        if (here) setFocus(currentExclusion(answer.history) ? "result" : "action");
        return;
      }
      if (!answer.ok) { setError(answer.error); setStep("note"); reopen(); if (here) setFocus("field"); return; }
      const saved: AtlasExclusion = { seq: answer.seq, excluded: answer.excluded, reason: answer.reason, note: answer.note, by: answer.by, at: answer.at,
        ...(typeof answer.noteForAtlas === "boolean" ? { noteForAtlas: answer.noteForAtlas } : {}) };
      setHistory(items => [...items, saved]);
      setStep("closed");
      if (here) setFocus("result");
      else setSaid({ text: `${heading}: ${stateText(saved)}`, shown: false });
    } catch {
      setError(SAVE_NOT_CONFIRMED);
      reopen();
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  const editDetails = (children: ReactNode) => <details ref={editor} className={styles.edit}><summary>More actions</summary>{children}{edit}</details>;
  // Nothing to show or do: no request and never excluded. The tube's other rare actions stay behind More actions.
  if (!requested && !current) return edit ? editDetails(null) : null;
  const earlier = earlierExclusions(history);
  const action = excluded ? "Include again" : "Exclude from the Atlas";

  return <div ref={panel} className={`${styles.exclusion} ${styles.wrap}`} role="group" aria-label={`Atlas exclusion of ${heading}`}>
    {/* The mark in words (never by colour alone), in the notice panel: a warning while excluded. */}
    {current && <div className={`notice${excluded ? " warning" : ""} ${styles.exclusionState}`}>
      <strong ref={result} tabIndex={-1}>{stateText(current)}</strong>
      <p>{current.note}</p>
      {current.excluded && current.noteForAtlas === false && <p>{NOTE_KEPT_IN_ADMIN}</p>}
      <small>{who(current)}</small>
    </div>}
    {/* Always in the page (a live region announces what changes in it), as the comment's "Saved". */}
    <p className={said.shown && step === "closed" ? styles.exclusionNotice : "sr-only"} aria-live="polite" aria-atomic="true" data-exclusion-status="">{step === "closed" ? said.text : ""}</p>
    {earlier.length > 0 && <details className={styles.exclusionHistory}>
      <summary>Earlier marks</summary>
      <ol aria-label={`Earlier Atlas marks of ${heading}`}>{earlier.map(mark => <li key={mark.seq}>
        {mark.excluded ? `Excluded: ${reasonLabel(mark.reason)} · ` : "Included again: "}{`${mark.note} · ${who(mark)}`}
      </li>)}</ol>
    </details>}
    {editDetails(<div className={styles.exclusionActions}>
      {step === "closed" && (excluded || requested) && <button type="button" ref={actionButton} className="button secondary" onClick={open}>{action}</button>}
      {step === "closed" && quiet}
      {step === "note" && <div className={styles.exclusionForm}>
        {!excluded && <fieldset className="field radio-group" role="radiogroup" aria-label="Reason">
          <legend className="field-label">Reason</legend>
          <div className="radio-options">
            {EXCLUSION_REASONS.map((item, index) => <label key={item} className="radio">
              <input type="radio" ref={index === 0 ? field : undefined} name={`${id}-reason`} value={item} checked={reason === item} onChange={() => { setReason(item); setError(null); }} />
              <span>{exclusionReasonLabels[item]}</span>
            </label>)}
          </div>
        </fieldset>}
        <label className="field-label" htmlFor={`${id}-note`}>Note</label>
        <textarea id={`${id}-note`} ref={excluded ? field : undefined} rows={2} maxLength={NOTE_MAX} value={note} aria-describedby={`${id}-hint`}
          onChange={event => { setNote(event.target.value); setError(null); }} />
        <small id={`${id}-hint`}>At least 10 characters. No names, record numbers or email addresses.</small>
        {!excluded && <label style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <input type="checkbox" style={{ width: "auto" }} checked={noteForAtlas} onChange={event => { setNoteForAtlas(event.target.checked); setError(null); }} />
          <span>Show this note in the Atlas</span>
        </label>}
        <div className={styles.commentActions}>
          <button type="button" className="button" onClick={next}>Continue</button>
          <button type="button" className="button secondary" onClick={close}>Cancel</button>
        </div>
      </div>}
      {step === "confirm" && <div className={styles.exclusionForm} role="group" aria-label={`Confirm the ${excluded ? "inclusion" : "exclusion"} of ${heading}`}>
        <p ref={question} tabIndex={-1}>{excluded
          ? `Include ${heading} in the Atlas again?`
          : `Exclude ${heading} from the Atlas? Reason: ${reasonLabel(reason || null)}. The token stays; the Atlas shows ${noteForAtlas ? "the reason and the note" : "the reason (the note stays in the Admin)"} as a warning on this tube and does not exclude it by itself.`}</p>
        {/* aria-disabled, not disabled, while saving: a disabled button would drop focus out of the panel. */}
        <div className={styles.commentActions}>
          <button type="button" className="button" aria-disabled={saving || undefined} onClick={() => { void submit(); }}>{excluded ? "Include again" : "Exclude"}</button>
          <button type="button" className="button secondary" aria-disabled={saving || undefined} onClick={() => { if (!inFlight.current) back(); }}>Back</button>
        </div>
      </div>}
      {error && <p className="field-error" role="alert">{error}</p>}
    </div>)}
  </div>;
}
