"use client";

import { useActionState } from "react";
import { createReceiveStudyAction, type NewStudyState } from "@/app/(workspace)/receive/actions";
import { FormAlert } from "@/components/error-summary";

// "Or a new study" on /receive: the study's title only, as the order page's "Add to study".
export function NewReceiveStudy({ client }: { client: string }) {
  const [state, action, pending] = useActionState<NewStudyState, FormData>(createReceiveStudyAction, {});
  return <form action={action} className="record-form" aria-label="New study">
    <input type="hidden" name="client" value={client} />
    <div className="field">
      <label className="field-label" htmlFor="receive-new-study">Or a new study</label>
      <input id="receive-new-study" name="title" maxLength={200} placeholder="Study title (no patient names or dates)" defaultValue={state.title ?? ""} disabled={pending} />
    </div>
    {state.error && <FormAlert>{state.error}</FormAlert>}
    <div className="form-actions"><button className="button secondary" disabled={pending}>{pending ? "Creating…" : "Create study"}</button></div>
  </form>;
}
