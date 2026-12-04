"use client";

import { useActionState } from "react";
import { setAtlasAction, type AtlasState } from "@/app/(workspace)/patients/[pseudonym]/actions";
import type { AtlasCode } from "@/lib/study-view";
import styles from "./study.module.css";

type Props = { client: string; patient: string; sample: string; marked: boolean; atlas: AtlasCode };

// One derived sample's Atlas mark: off, an outlined "Send to Atlas"; on, a filled "● Goes to the Atlas · SYN-002-D7" (the
// visit's computed Atlas code), aria-pressed either way. A visit without a valid code cannot be marked (the visit row
// says why); a sample already marked can always be unmarked. Marking also requests the visit for the Atlas (0051);
// unmarking never removes that request. The Atlas's status is the visit's (the unit is the draw), not the sample's.
export function AtlasToggle({ client, patient, sample, marked, atlas }: Props) {
  const [state, action, pending] = useActionState<AtlasState, FormData>(setAtlasAction, {});
  const blocked = !marked && atlas.error !== null;
  return <form action={action} aria-label={`Atlas mark of ${sample}`}>
    <input type="hidden" name="client" value={client} />
    <input type="hidden" name="patient" value={patient} />
    <input type="hidden" name="sample" value={sample} />
    <input type="hidden" name="on" value={marked ? "false" : "true"} />
    <button className={styles.toggle} aria-pressed={marked} disabled={pending || blocked} title={blocked ? atlas.error ?? undefined : undefined}>
      {marked
        ? <><span className={styles.atlas} aria-hidden="true" />Goes to the Atlas{atlas.code ? <> · <span className="mono">{atlas.code}</span></> : null}</>
        : "Send to Atlas"}
    </button>
    {state.error && <span className={styles.error} role="alert">{state.error}</span>}
  </form>;
}
