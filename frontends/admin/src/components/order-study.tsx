"use client";

import { useActionState } from "react";
import { addToStudyAction, relinkOrderAction, type RelinkState, type StudyState } from "@/app/(workspace)/orders/[code]/actions";
import Link from "@/components/app-link";
import { CopyAtlasCodes } from "@/components/copy-atlas-codes";
import { FormAlert } from "@/components/error-summary";
import { plural } from "@/lib/samples";
import type { Study, UnlinkedSample } from "@/lib/study";
import type { AtlasLine } from "@/lib/study-view";

type Value = { study: Study | null; choices: Study[]; linked: { samples: number; visits: number }; unlinked?: UnlinkedSample[] };

// The order's follow-up study (0043), in the lab's Order facts: "Study: none · Add to study" (one of the client's
// studies, or a new one), or the study's code and title with how many of the order's samples point at a visit ("Study
// added · 0 samples linked yet" right after Add to study, added), and its samples going to the Behaviour Atlas (0044) to copy.
export function OrderStudyLine({ code, value, atlas = [], added = false }: { code: string; value: Value; atlas?: AtlasLine[]; added?: boolean }) {
  const [state, action, pending] = useActionState<StudyState, FormData>(addToStudyAction, {});
  // ASTR25: Link again's answer lives here, not in the list, so it is still said once the link empties the list (the
  // page read again unmounts it), e.g. a tube left pending.
  const relink = useActionState<RelinkState, FormData>(relinkOrderAction, {});
  const { study, choices, linked } = value;
  if (study) {
    return <div className="study-line" role="group" aria-label="Study">
      <p><strong>Study:</strong> <Link className="mono" href={`/studies/${study.code}`}>{study.code}</Link> · {study.title}</p>
      {linked.samples > 0
        ? <p className="muted"><small>{plural(linked.samples, "sample")} linked to {plural(linked.visits, "visit")}</small></p>
        : added && <p className="notice success" role="status">Study added · 0 samples linked yet</p>}
      {linked.samples > 0 && <CopyAtlasCodes lines={atlas} />}
      {(value.unlinked?.length ?? 0) > 0 ? <UnlinkedSamples code={code} samples={value.unlinked!} relink={relink} /> : <RelinkAnswer state={relink[0]} />}
    </div>;
  }
  return <div className="study-line" role="group" aria-label="Study">
    <details open={Boolean(state.error)}>
      <summary><strong>Study:</strong> none · <span className="link-like">Add to study</span></summary>
      <form action={action} className="record-form" aria-label="Add to study">
        <input type="hidden" name="code" value={code} />
        {choices.length > 0 && <div className="field">
          <label className="field-label" htmlFor="study-choice">One of the client&apos;s studies</label>
          <select id="study-choice" name="studyId" defaultValue="" disabled={pending}>
            <option value="">A new study (title below)</option>
            {choices.map(item => <option key={item.id} value={item.id}>{item.code} · {item.title}</option>)}
          </select>
        </div>}
        <div className="field">
          <label className="field-label" htmlFor="study-title">Or a new study</label>
          <input id="study-title" name="title" maxLength={200} placeholder="Study title (no patient names or dates)" defaultValue={state.title ?? ""} disabled={pending} />
        </div>
        {state.error && <FormAlert>{state.error}</FormAlert>}
        <div className="form-actions"><button className="button secondary" disabled={pending}>{pending ? "Adding…" : "Add to study"}</button></div>
      </form>
    </details>
  </div>;
}

// 0066 (risk 13): the order's samples not linked to a visit (no patient or no day in their terms, a link that failed
// after a save, or a sample the database refused), with "Link again" (admin.assign_order_visits for this order). The
// answer says what the link did and why a sample stayed unlinked; the list is read again. relink: the parent's action
// state (ASTR25).
type Relink = [RelinkState, (form: FormData) => void, boolean];
export function UnlinkedSamples({ code, samples, relink }: { code: string; samples: UnlinkedSample[]; relink: Relink }) {
  const [state, action, pending] = relink;
  return <section className="notice warning" aria-labelledby="unlinked-title">
    <h3 id="unlinked-title">Samples not linked to a visit ({samples.length})</h3>
    <ul aria-label="Samples not linked to a visit">{samples.map(sample => <li key={sample.code}>
      <Link className="mono" href={`/samples/${sample.code}`}>{sample.code}</Link> · Patient {sample.patientTerm?.trim() || "not given"} · Time point {sample.timePointTerm?.trim() || "not given"}
      {sample.reason && <> · Not linked: {sample.reason}{sample.keepsLink && " (it keeps its previous visit)"}</>}
    </li>)}</ul>
    <form action={action}>
      <input type="hidden" name="code" value={code} />
      <button className="button secondary" disabled={pending}>{pending ? "Linking…" : "Link again"}</button>
    </form>
    <RelinkAnswer state={state} />
  </section>;
}
function RelinkAnswer({ state }: { state: RelinkState }) {
  return <>
    {state.done && <p role="status">{state.done}</p>}
    {state.error && <FormAlert>{state.error}</FormAlert>}
  </>;
}
