"use client";

import { useActionState } from "react";
import { setAtlasAction, type AtlasState } from "@/app/(workspace)/studies/[code]/patients/[pseudonym]/actions";
import type { AtlasCode } from "@/lib/study-view";
import styles from "./study.module.css";

type Props = { study: string; patient: string; sample: string; marked: boolean; atlas: AtlasCode };

// "Goes to the Atlas" for one derived sample, with the draw's computed Atlas code. A draw without a valid code cannot be
// marked (the visit row says why); a sample already marked can always be unmarked.
export function AtlasToggle({ study, patient, sample, marked, atlas }: Props) {
  const [state, action, pending] = useActionState<AtlasState, FormData>(setAtlasAction, {});
  const blocked = !marked && atlas.error !== null;
  return <form action={action} aria-label={`Atlas mark of ${sample}`}>
    <input type="hidden" name="study" value={study} />
    <input type="hidden" name="patient" value={patient} />
    <input type="hidden" name="sample" value={sample} />
    <input type="hidden" name="on" value={marked ? "false" : "true"} />
    <button className={styles.toggle} aria-pressed={marked} disabled={pending || blocked} title={blocked ? atlas.error ?? undefined : undefined}>
      {marked && <span className={styles.atlas} aria-hidden="true" />}Goes to the Atlas{atlas.code && atlas.error === null ? <> <span className="mono">{atlas.code}</span></> : null}
    </button>
    {state.error && <span className={styles.error} role="alert">{state.error}</span>}
  </form>;
}
