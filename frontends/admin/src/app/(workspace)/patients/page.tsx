import type { Metadata } from "next";
import { notFound } from "next/navigation";
import Link from "@/components/app-link";
import { PatientRoster, PatientsEmpty, type RosterSection } from "@/components/patient-roster";
import { getPatientRoster } from "@/lib/data/study-intake";
import { parseFilters } from "@/lib/pipeline-filters";
import { requireWorkspace } from "@/lib/session";
import { tubeSummary } from "@/lib/study-intake";
import { patientHref, statusLabel } from "@/lib/study-view";

export const metadata: Metadata = { title: "Patients" };

type Search = Record<string, string | string[] | undefined>;

// Patients (U1, 2026-12-04): every client's patients with their tubes and clinical status, for lab staff, guarded as
// the patient page is. The client scope is in the URL (?client=…, as on Pipeline): one client's section, or one
// section per client that has patients, in the Clients order (by name).
export default async function PatientsPage({ searchParams }: { searchParams: Promise<Search> }) {
  const session = await requireWorkspace("staff");
  const params = await searchParams;
  const clients = [...session.clients].sort((a, b) => a.name.localeCompare(b.name));
  const chosen = parseFilters(params, clients).clients;
  // A client id that is not one of the session's clients is not found (parseFilters drops it; the page would show all).
  const asked = [params.client ?? []].flat().flatMap(value => value.split(",")).map(value => value.trim()).filter(Boolean);
  if (asked.some(id => !chosen.includes(id))) notFound();
  const scope = chosen.length ? clients.filter(client => chosen.includes(client.id)) : clients;
  const roster = await getPatientRoster(scope);
  const sections: RosterSection[] = roster.filter(item => item.patients.length > 0).map(item => ({
    client: item.client,
    rows: item.patients.map(patient => ({ code: patient.code, href: patientHref(item.client.id, patient.code), tubes: tubeSummary(patient), status: statusLabel(patient.status) })),
  }));
  const only = scope.length === 1 && chosen.length ? scope[0] : null;

  return <>
    <div className="page-heading">
      <div>
        <h1>Patients</h1>
        <p>{only ? <>{only.name} · <Link href="/patients">All clients</Link></> : "All clients"}</p>
      </div>
    </div>
    {sections.length ? <PatientRoster sections={sections} /> : <PatientsEmpty clientId={only?.id} />}
  </>;
}
