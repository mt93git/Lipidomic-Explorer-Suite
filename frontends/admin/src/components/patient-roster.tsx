"use client";

import { useId, useState } from "react";
import Link from "@/components/app-link";
import directory from "@/components/directory.module.css";
import { plural } from "@/lib/samples";

// One row of the Patients page, written on the server: the patient page link, the tubes as Receive a tube's side
// panel writes them, and the status as the patient page words it.
export type RosterRow = { code: string; href: string; tubes: string; status: string };
export type RosterSection = { client: { id: string; name: string }; rows: RosterRow[] };

// Above this many patients in view, a filter by patient code.
export const FILTER_FROM = 21;

// "No patients yet" with the next step: Receive a tube, for this client when there is one.
export function PatientsEmpty({ clientId }: { clientId?: string }) {
  return <div className="empty-state">
    <p>No patients yet. The first tube received creates one.</p>
    <Link className="button secondary" href={clientId ? `/receive?client=${encodeURIComponent(clientId)}` : "/receive"}>Receive a tube</Link>
  </div>;
}

// The Patients page's list (U1, 2026-12-04): one section per client, and a filter by patient code once more than 20
// patients are in view (case is ignored; a section with no match is left out).
export function PatientRoster({ sections }: { sections: RosterSection[] }) {
  const [query, setQuery] = useState("");
  const id = useId();
  const total = sections.reduce((sum, section) => sum + section.rows.length, 0);
  const wanted = query.trim().toLowerCase();
  const shown = sections.map(section => ({ ...section, matches: wanted ? section.rows.filter(row => row.code.toLowerCase().includes(wanted)) : section.rows }))
    .filter(section => section.matches.length > 0);
  return <>
    {total >= FILTER_FROM && <div className="field">
      <label className="field-label" htmlFor={`${id}-filter`}>Filter by patient code</label>
      <input id={`${id}-filter`} type="search" value={query} autoComplete="off" spellCheck={false} onChange={event => setQuery(event.target.value)} />
    </div>}
    {wanted && !shown.length && <p className="muted" role="status">No patient matches.</p>}
    {shown.map(({ client, rows, matches }) => <section className={`${directory.card} ${directory.roster}`} aria-labelledby={`${id}-${client.id}`} key={client.id}>
      <h2 className={directory.boxTitle}><span id={`${id}-${client.id}`}>{client.name}</span> <span className={`muted ${directory.count}`}>{plural(rows.length, "patient")}</span></h2>
      <div className={`${directory.inset} ${directory.rosterScroll}`}><table className={directory.table} aria-label={`Patients of ${client.name}`}>
        <thead><tr><th scope="col">Patient</th><th scope="col">Tubes</th><th scope="col">Status</th></tr></thead>
        <tbody>{matches.map(row => <tr key={row.code}>
          <td className={`${directory.mono} ${directory.code}`}><Link href={row.href}>{row.code}</Link></td>
          <td>{row.tubes}</td>
          <td>{row.status}</td>
        </tr>)}</tbody>
      </table></div>
    </section>)}
  </>;
}
