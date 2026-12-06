import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import Link from "@/components/app-link";
import { PatientRoster, PatientsEmpty, type RosterRow } from "@/components/patient-roster";
import { getPatientRoster } from "@/lib/data/study-intake";
import { parseFilters } from "@/lib/pipeline-filters";
import { personKey, personParts } from "@/lib/sample-label";
import { plural } from "@/lib/samples";
import { requireWorkspace } from "@/lib/session";
import { kindLabel, patientKind } from "@/lib/study-intake";
import { patientHref, statusLabel } from "@/lib/study-view";

export const metadata: Metadata = { title: "Patients" };

type Search = Record<string, string | string[] | undefined>;

// Patients (U1, 2026-12-04; step 3 of the prototype plan, same day): every patient and donor of the clients in scope in
// one list, with a search and client chips, for lab staff, guarded as the patient page is. The client scope is in the
// URL (?client=…, as on Pipeline); rows are by client in the Clients order (by name), then by code.
export default async function PatientsPage({ searchParams }: { searchParams: Promise<Search> }) {
  const session = await requireWorkspace("staff");
  const params = await searchParams;
  const clients = [...session.clients].sort((a, b) => a.name.localeCompare(b.name));
  const chosen = parseFilters(params, clients).clients;
  // A client id that is not one of the session's clients is not found (parseFilters drops it; the page would show all).
  const asked = [params.client ?? []].flat().flatMap(value => value.split(",")).map(value => value.trim()).filter(Boolean);
  if (asked.some(id => !chosen.includes(id))) notFound();
  const scope = chosen.length ? clients.filter(client => chosen.includes(client.id)) : clients;
  const roster = (await getPatientRoster(scope)).filter(item => item.patients.length > 0);
  const rows: RosterRow[] = roster.flatMap(item => item.patients.map(patient => ({
    code: patient.code, href: patientHref(item.client.id, patient.code), kind: kindLabel(patientKind(patient.code)),
    client: item.client, days: [...patient.days].sort((a, b) => a - b), pending: patient.pending, lastReceived: patient.lastReceived,
    status: statusLabel(patient.status), complete: patient.status === "complete",
  })));
  // A3-06 (auditoría del 2026-12-04): ?q= llega desde "Find patient" del Pipeline. Un código que nombra a un solo paciente
  // de los clientes en vista abre ese paciente; si no, la lista se abre con la búsqueda ya escrita (como la escribe la lista:
  // el código sin distinguir mayúsculas, o la misma persona escrita de otra forma, P-31 por P-031).
  const query = ([params.q ?? []].flat()[0] ?? "").trim().slice(0, 200);
  const key = query && personParts(query) ? personKey(query) : null;
  const named = query ? rows.filter(row => row.code.toLowerCase() === query.toLowerCase() || (key !== null && personKey(row.code) === key)) : [];
  if (named.length === 1) redirect(named[0].href);
  const only = scope.length === 1 && chosen.length ? scope[0] : null;
  const receive = only ? `/receive?client=${encodeURIComponent(only.id)}` : "/receive";

  return <>
    <div className="page-heading">
      <div>
        <h1>Patients</h1>
        <p>{rows.length === 1 ? "1 patient or donor" : `${rows.length} patients and donors`} · {only ? <>{only.name} · <Link href="/patients">All clients</Link></> : plural(roster.length, "client")}</p>
      </div>
      <div className="heading-actions"><Link className="button" href={receive}>Receive a tube</Link></div>
    </div>
    {rows.length ? <PatientRoster rows={rows} clients={roster.map(item => item.client)} initialQuery={query} /> : <PatientsEmpty clientId={only?.id} action={false} />}
  </>;
}
