"use client";

import { useId, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "@/components/app-link";
import directory from "@/components/directory.module.css";

// One row of the Patients list, written on the server.
export type RosterRow = {
  code: string; href: string; kind: string; client: { id: string; name: string };
  days: number[]; pending: number; lastReceived: string | null; status: string; complete: boolean;
};

// "No patients yet" with the next step: Receive a tube, for this client when there is one.
export function PatientsEmpty({ clientId }: { clientId?: string }) {
  return <div className="empty-state">
    <p>No patients yet. The first tube received creates one.</p>
    <Link className="button secondary" href={clientId ? `/receive?client=${encodeURIComponent(clientId)}` : "/receive"}>Receive a tube</Link>
  </div>;
}

const tick = <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M3.5 8.5l3 3 6-7" /></svg>;
const clock = <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><circle cx="8" cy="8" r="6" /><path d="M8 4.5V8.5l2.5 1.5" /></svg>;

// The Patients list (step 3 of the prototype plan, 2026-12-04): one table for every client in view, a search over code,
// client, type and clinical status always shown, client chips when more than one client is in view, the count of what
// is shown, and a box of fixed height that scrolls inside with its column names in view. A row opens the patient.
export function PatientRoster({ rows, clients }: { rows: RosterRow[]; clients: { id: string; name: string }[] }) {
  const [query, setQuery] = useState("");
  const [client, setClient] = useState<string | null>(null);
  const router = useRouter();
  const id = useId();
  const wanted = query.trim().toLowerCase();
  const shown = rows.filter(row => (!client || row.client.id === client)
    && (!wanted || [row.code, row.client.name, row.kind, row.status].some(text => text.toLowerCase().includes(wanted))));
  return <section className={`${directory.card} ${directory.roster}`} aria-label="Patients list">
    <div className={directory.rosterTools}>
      <input id={`${id}-search`} type="search" value={query} autoComplete="off" spellCheck={false} aria-label="Search patients"
        placeholder="Search code, client or status" onChange={event => setQuery(event.target.value)} />
      {clients.length > 1 && <div className="chips-row" role="group" aria-label="Filter by client">
        {[{ id: null, name: "All clients" }, ...clients].map(item => <button key={item.id ?? "all"} type="button" className="chip"
          aria-pressed={client === item.id} onClick={() => setClient(item.id)}>{item.name}</button>)}
      </div>}
    </div>
    <div className={directory.rosterScroll}><table className={directory.table} aria-label="Patients">
      <thead><tr><th scope="col">Code</th><th scope="col">Type</th><th scope="col">Client</th><th scope="col">Tubes</th><th scope="col">Last received</th><th scope="col">Clinical</th></tr></thead>
      <tbody>{shown.map(row => <tr key={`${row.client.id}-${row.code}`} className={directory.rowLink}
        onClick={event => { if (!(event.target as HTMLElement).closest("a")) router.push(row.href); }}>
        <td className={`${directory.mono} ${directory.code}`}><Link href={row.href}>{row.code}</Link><span className={directory.rowMeta}>{row.kind} · {row.client.name} · last {row.lastReceived ?? "not recorded"}</span></td>
        <td>{row.kind}</td>
        <td>{row.client.name}</td>
        <td><span className="day-chips">{row.days.map(day => <span className="day-chip" key={day}>D{day}</span>)}
          {row.pending > 0 && <span className="day-chip pending">{row.pending} pending</span>}
          {!row.days.length && !row.pending && <span className="muted">No tube yet</span>}</span></td>
        <td className={directory.mono}>{row.lastReceived ?? "Not recorded"}</td>
        <td><span className="status-pill" data-tone={row.complete ? "ok" : "wait"}>{row.complete ? tick : clock}{row.status}</span></td>
      </tr>)}</tbody>
    </table>
    {!shown.length && <p className="empty-state" role="status">No patient matches.</p>}</div>
    <div className={directory.rosterFoot}><span>{shown.length} of {rows.length}</span></div>
  </section>;
}
