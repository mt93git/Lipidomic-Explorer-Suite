import type { Metadata } from "next";
import Link from "@/components/app-link";
import { NewReceiveStudy } from "@/components/new-receive-study";
import { ReceiveTubePanel } from "@/components/receive-tube-panel";
import { getStudyIntake, listClientStudies } from "@/lib/data/study-intake";
import { requireWorkspace } from "@/lib/session";

export const metadata: Metadata = { title: "Receive a study tube" };

type Search = { client?: string | string[]; study?: string | string[] };
const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? "";
const STUDY = /^STD\d{3,}$/;

// "Receive a study tube" from the sidebar (0045): pick the client (picked already when there is only one), then one of its
// studies or a new one, then the same tube label panel as /studies/[code]/receive. Each step is a link with the choice
// in the URL (?client=…&study=…), so a choice survives a reload and the study page's link presets both.
export default async function ReceivePage({ searchParams }: { searchParams: Promise<Search> }) {
  const session = await requireWorkspace("staff");
  const params = await searchParams;
  const clients = session.clients;
  const client = clients.find(item => item.id === one(params.client)) ?? (clients.length === 1 ? clients[0] : null);
  const studyCode = one(params.study).toUpperCase();
  const intake = client && STUDY.test(studyCode) ? await getStudyIntake(studyCode) : null;
  const study = intake && intake.study.clientId === client?.id ? intake : null;
  const studies = client && !study ? await listClientStudies(client.id) : [];
  const href = (query: Record<string, string>) => `/receive?${new URLSearchParams(query).toString()}`;

  return <>
    <div className="page-heading">
      <div>
        <div className="eyebrow">Lab work / Receive a study tube{client && <> / <Link href={href({ client: client.id })}>{client.name}</Link></>}{study && <> / <Link href={`/studies/${study.study.code}`}>{study.study.code}</Link></>}</div>
        <h1>Receive a study tube</h1>
        <p>Choose the client and the study, then type or scan the patient ID on the tube and pick the study day of the visit, or leave it pending until the clinical workbook gives it. Confirm records the patient (if new) and the visit.</p>
      </div>
      {client && clients.length > 1 && <Link className="button secondary" href="/receive">Change client</Link>}
    </div>
    {!client && <section className="panel" aria-labelledby="receive-client-title">
      <div className="eyebrow">Step 1 of 3</div>
      <h2 id="receive-client-title">Client</h2>
      {clients.length
        ? <ul className="record-form" style={{ listStyle: "none", padding: 0 }} aria-label="Clients">{clients.map(item => <li key={item.id}><Link className="button secondary" href={href({ client: item.id })}>{item.name}</Link></li>)}</ul>
        : <p className="empty-state">No client yet: add one in Clients first.</p>}
    </section>}
    {client && !study && <section className="panel" aria-labelledby="receive-study-title">
      <div className="eyebrow">Step 2 of 3 · {client.name}</div>
      <h2 id="receive-study-title">Study</h2>
      {studyCode && <p className="field-error" role="alert">Study {studyCode} is not a study of {client.name}. Choose one below.</p>}
      {studies.length
        ? <ul className="record-form" style={{ listStyle: "none", padding: 0 }} aria-label="Studies">{studies.map(item => <li key={item.id}><Link className="button secondary" href={href({ client: client.id, study: item.code })}><span className="mono">{item.code}</span> · {item.title}</Link></li>)}</ul>
        : <p className="empty-state">{client.name} has no study yet.</p>}
      <NewReceiveStudy client={client.id} />
    </section>}
    {client && study && <>
      <p><Link href={href({ client: client.id })}>Change study</Link></p>
      <ReceiveTubePanel intake={study} />
    </>}
  </>;
}
