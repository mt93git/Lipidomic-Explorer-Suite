"use client";

import { useActionState } from "react";
import { addToStudyAction, type StudyState } from "@/app/(workspace)/orders/[code]/actions";
import Link from "@/components/app-link";
import { CopyAtlasCodes } from "@/components/copy-atlas-codes";
import { FormAlert } from "@/components/error-summary";
import { plural } from "@/lib/samples";
import type { Study } from "@/lib/study";
import type { AtlasLine } from "@/lib/study-view";

type Value = { study: Study | null; choices: Study[]; linked: { samples: number; visits: number } };

// The order's follow-up study (0043), in the lab's Order facts: "Study: none · Add to study" (one of the client's
// studies, or a new one), or the study's code and title with how many of the order's samples point at a visit ("Study
// added · 0 samples linked yet" right after Add to study, added), and its samples going to the Behaviour Atlas (0044) to copy.
export function OrderStudyLine({ code, value, atlas = [], added = false }: { code: string; value: Value; atlas?: AtlasLine[]; added?: boolean }) {
  const [state, action, pending] = useActionState<StudyState, FormData>(addToStudyAction, {});
  const { study, choices, linked } = value;
  if (study) {
    return <div className="study-line" role="group" aria-label="Study">
      <p><strong>Study:</strong> <Link className="mono" href={`/studies/${study.code}`}>{study.code}</Link> · {study.title}</p>
      {linked.samples > 0
        ? <p className="muted"><small>{plural(linked.samples, "sample")} linked to {plural(linked.visits, "visit")}</small></p>
        : added && <p className="notice success" role="status">Study added · 0 samples linked yet</p>}
      {linked.samples > 0 && <CopyAtlasCodes lines={atlas} />}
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
