import type { Metadata } from "next";
import Link from "@/components/app-link";
import styles from "@/components/directory.module.css";
import { listStudies } from "@/lib/data/studies";
import { requireWorkspace } from "@/lib/session";

export const metadata: Metadata = { title: "Studies" };

// Índice de estudios (A1-08 de la auditoría del 2026-12-04): cada estudio de los clientes de la sesión, con su título y su
// cliente; el código abre el estudio. Solo personal del laboratorio, como la página de un estudio.
export default async function StudiesPage() {
  const session = await requireWorkspace("staff");
  const clients = new Map(session.clients.map(client => [client.id, client]));
  const studies = (await listStudies()).filter(study => clients.has(study.clientId));
  return <>
    <div className={styles.heading}>
      <div><h1>Studies</h1><p>Follow-up studies of the lab&apos;s clients. A study opens with its orders, its patients and their days.</p></div>
    </div>
    {studies.length ? <div className={styles.card}><div className={styles.scroll}><table className={styles.table} aria-label="Studies">
      <thead><tr><th scope="col">Study</th><th scope="col">Title</th><th scope="col">Client</th></tr></thead>
      <tbody>{studies.map(study => <tr key={study.id}>
        <td className={styles.mono}><Link href={`/studies/${study.code}`}>{study.code}</Link></td>
        <td>{study.title}</td>
        <td>{clients.get(study.clientId)?.name}</td>
      </tr>)}</tbody>
    </table></div></div> : <p className="empty-state">No studies yet. An order&apos;s page adds it to a new or an existing study.</p>}
  </>;
}
