"use client";

import { useId, useState } from "react";
import { ATLAS_ASSAYS, atlasFileId, atlasFileName, atlasLabelNote } from "@/lib/atlas-file-name";
import styles from "./study.module.css";

// status: the Atlas's status of the token (patient page). withheld: why no file name is offered (lib/atlas-request.ts
// fileNameWithheld, one rule for Receive a tube and the patient page), so only the token is shown.
type Props = { token: string; patientCode: string; receivedOn: string | null; status?: string; withheld?: string | null;
  // The tube's registered conditions (0065): the name starts with them; they can be changed for this movie.
  registered?: readonly string[] };

// The movie's file name of a visit with an Atlas token (point 6 of docs/integration/admin-atlas-bridge.md):
// YYYYMMDD_<ID>_<assay>_<conditions>_<token>.nd2 with the position names <Condition>_<n>, and a copy button. The name
// is offered only when the Atlas's reader would store the same patient; otherwise the page says why and shows only the
// token (never a full name to copy): anything typed by hand goes before it. No day is ever part of the name.
export function AtlasFileName({ token, patientCode, receivedOn, status, withheld = null, registered = [] }: Props) {
  const id = useId();
  const [assay, setAssay] = useState<string>(ATLAS_ASSAYS[0]);
  const [conditions, setConditions] = useState(registered.join(" "));
  const [copied, setCopied] = useState(false);
  const patient = atlasFileId(patientCode);
  // 0064: un donante guardado a la antigua (D-7) se envía con su etiqueta (Donor-7): una línea lo dice.
  const labelNote = atlasLabelNote(patientCode);
  const result = atlasFileName({ token, patientCode, receivedOn, assay, conditions });
  const handWritten = <small className="field-hint">Name the file by hand: anything you type goes before the token, which is always the last part (<span className="mono">…_{token}.nd2</span>).</small>;
  const copy = async () => {
    if (!result.ok) return;
    try { await navigator.clipboard.writeText(result.name); setCopied(true); setTimeout(() => setCopied(false), 2000); }
    catch { setCopied(false); }
  };
  return <div className={styles.fileName} aria-label={`File name for ${token}`} role="group">
    <p className={styles.token}>Atlas token <span className="mono">{token}</span>{status && <> · <span className={styles.atlasStatus}>{status}</span></>}</p>
    {labelNote && <p className="field-hint">{labelNote}</p>}
    {withheld ? <p className={styles.reason} role="note">{withheld}</p> : !patient.ok
      ? <p className={styles.reason} role="note">{patient.reason} {handWritten}</p>
      : <>
        <div className={styles.fileFields}>
          <label className="field-label" htmlFor={`${id}-assay`}>Assay</label>
          <select id={`${id}-assay`} value={assay} onChange={event => { setAssay(event.target.value); setCopied(false); }}>
            {ATLAS_ASSAYS.map(item => <option key={item} value={item}>{item}</option>)}
          </select>
          <label className="field-label" htmlFor={`${id}-conditions`}>Conditions</label>
          <input id={`${id}-conditions`} value={conditions} placeholder="Vehicle TL0259" autoComplete="off"
            onChange={event => { setConditions(event.target.value); setCopied(false); }} />
        </div>
        {result.ok
          ? <p className={styles.nameLine}>
            <code className="mono" aria-label="File name">{result.name}</code>{" "}
            <button type="button" className="button secondary" onClick={copy}>Copy file name</button>
            {copied && <span role="status"> Copied</span>}
            <small className="field-hint">Positions: <span className="mono">{result.positions.join(", ")}</span></small>
          </p>
          : <p className={styles.reason} role="note">{result.reason} {handWritten}</p>}
      </>}
  </div>;
}
