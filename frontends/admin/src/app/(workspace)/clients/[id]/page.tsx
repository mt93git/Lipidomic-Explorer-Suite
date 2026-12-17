import type { Metadata } from "next";
import { notFound } from "next/navigation";
import Link from "@/components/app-link";
import { ClinicalSourceCard } from "@/components/clinical-source-card";
import { PatientsEmpty } from "@/components/patient-roster";
import directory from "@/components/directory.module.css";
import type { SyncState } from "@/lib/clinical-source";
import { getClinicalSyncState } from "@/lib/data/clinical-source";
import { billingLabels, clientPermissions, getClient, kindLabels, memberRoleLabels } from "@/lib/data/clients";
import { listClientDocuments, type ClientDocument } from "@/lib/data/deliverables";
import { getPatientRoster } from "@/lib/data/study-intake";
import { deliverableKinds } from "@/lib/deliverables";
import { personDisplay } from "@/lib/sample-label";
import { lastActive, lowerFirst, personLabel, stageTone } from "@/lib/directory";
import { formatLabDay, formatLabInstant } from "@/lib/lab-time";
import { plural } from "@/lib/samples";
import type { RosterPatient } from "@/lib/study-intake";
import { patientHref } from "@/lib/study-view";
import { requireWorkspace } from "@/lib/session";
import { ActionForm } from "../../release/action-form";
import { archiveClientAction, setMembersPrepareAction, setNexoAccessAction, updateClientAction } from "../actions";
import { ClientFields, DemoActor } from "../client-fields";
import styles from "../clients.module.css";

export const metadata: Metadata = { title: "Client details" };
// The Patients card lists the patients with the latest tubes, this many, then See all.
const PATIENT_LINKS = 5;
// Step 5 of the prototype plan (2026-12-05): the page's sections as tabs in the URL (?tab=), Overview first.
const TABS = [["overview", "Overview"], ["clinical", "Clinical source"], ["people", "People"], ["settings", "Settings"]] as const;
type Tab = (typeof TABS)[number][0];
// "8 Mar 2099" for a reception date (an ISO day, read as that calendar day).
const dayFormat = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const showDay = (iso: string) => { const value = new Date(`${iso}T00:00:00Z`); return Number.isNaN(value.getTime()) ? iso : dayFormat.format(value); };

// Client detail (prototype a18): who the client's people are, its orders, and three cards: Nexo access (the
// prototype's "Team workspace": Team is retired, Nexo is where released datasets open), Documents and Billing.
// Editing the client and archiving it follow. No two-step column: two-step sign-in is off for everyone (2026-11-11).
// Step 5 of the prototype plan (2026-12-05, the project owner's yes to the mock-up): four numbers at the top (open orders,
// patients, the last tube received, the clinical sync), then tabs: Overview (orders, the latest tubes, Nexo access,
// documents), Clinical source, People and Settings (edit, billing, archive). New order is the one filled button. A
// save returns to its tab (saved: Settings; source: Clinical source); ?tab= chooses one.
export default async function ClientPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ saved?: string; created?: string; nexo?: string; prepare?: string; source?: string; tab?: string }> }) {
  await requireWorkspace("staff");
  const { id } = await params;
  const [client, permissions, query] = await Promise.all([getClient(id), clientPermissions(), searchParams]);
  if (!client) notFound();
  const [documents, clinical, patients] = await Promise.all([
    listClientDocuments(client.id).catch((): ClientDocument[] | null => null),
    getClinicalSyncState(client.id).catch((): SyncState | null => null),
    getPatientRoster([{ id: client.id, name: client.name }]).then(([roster]) => roster.patients, (): RosterPatient[] | null => null),
  ]);
  const canEdit = permissions.canEdit && !client.archivedAt;
  const billing = client.billingMethod ? billingLabels[client.billingMethod] ?? client.billingMethod : null;
  const facts = [client.code, kindLabels[client.kind] ?? client.kind, billing ? `billing by ${lowerFirst(billing)}` : "billing not set"].filter(Boolean).join(" · ");
  const active = !client.archivedAt;
  const tab: Tab = TABS.some(([key]) => key === query.tab) ? query.tab as Tab : query.saved === "1" ? "settings" : query.source ? "clinical" : "overview";
  const tabHref = (key: Tab) => `/clients/${encodeURIComponent(client.id)}${key === "overview" ? "" : `?tab=${key}`}`;
  const received = (patients ?? []).filter(patient => patient.lastReceived).sort((a, b) => (b.lastReceived ?? "").localeCompare(a.lastReceived ?? ""));
  const lastSync = clinical ? [clinical.checkedAt, clinical.syncAppliedAt].filter((value): value is string => !!value).sort((a, b) => Date.parse(b) - Date.parse(a))[0] ?? null : null;
  const sync = !clinical ? { value: "Not read", note: "clinical sync" } : !clinical.source ? { value: "Not set up", note: "clinical sync" }
    : !clinical.source.enabled ? { value: "Off", note: "clinical sync" } : clinical.refusedSince ? { value: "Stopped", note: "clinical sync: sign in again" }
    : { value: lastSync ? formatLabDay(lastSync) : "Not yet", note: "last clinical sync, hourly" };
  return <>
    <div className={directory.heading}>
      <div>
        <h1><span className="color-square" data-color={client.color ?? "shared"} aria-hidden="true" />{client.name}</h1>
        <p>{facts}</p>
      </div>
      {active && <div className={directory.actions}>
        <Link className="button" href={`/new-order?client=${encodeURIComponent(client.id)}`}>New order</Link>
      </div>}
    </div>
    {query.created === "1" && <p className="notice success" role="status">Client created.</p>}
    {query.saved === "1" && <p className="notice success" role="status">Client details saved.</p>}
    {(query.nexo === "on" || query.nexo === "off") && <p className="notice success" role="status">Nexo access turned {query.nexo} for {client.name}.</p>}
    {(query.prepare === "on" || query.prepare === "off") && <p className="notice success" role="status">{client.name}&apos;s members {query.prepare === "on" ? "may now" : "may no longer"} prepare datasets in Nexo.</p>}
    {(query.source === "on" || query.source === "off") && <p className="notice success" role="status">Clinical metadata source saved; the hourly sync is {query.source}.</p>}
    {client.archivedAt && <p className="notice">Archived {formatLabInstant(client.archivedAt)} · {client.archivedReason}</p>}

    <ul className={styles.stats} aria-label={`${client.name} in numbers`}>
      <li><Link href={tabHref("overview")}><strong>{client.openOrders}</strong><span>open {client.openOrders === 1 ? "order" : "orders"}</span></Link></li>
      <li><Link href={`/patients?client=${encodeURIComponent(client.id)}`}><strong>{patients === null ? "Not read" : patients.length}</strong><span>{patients?.length === 1 ? "patient" : "patients"}</span></Link></li>
      <li><Link href={`/patients?client=${encodeURIComponent(client.id)}`}><strong>{received[0]?.lastReceived ? showDay(received[0].lastReceived) : "None yet"}</strong><span>last tube received</span></Link></li>
      <li><Link href={tabHref("clinical")}><strong>{sync.value}</strong><span>{sync.note}</span></Link></li>
    </ul>
    <nav className={styles.tabs} aria-label="Client sections">
      {TABS.map(([key, label]) => <Link key={key} href={tabHref(key)} aria-current={tab === key ? "page" : undefined}>{label}</Link>)}
    </nav>

    {tab === "overview" && <div className={styles.overview}>
      <section className={directory.card} aria-labelledby="orders"><h2 id="orders" className={directory.boxTitle}>Orders</h2>
        {client.orders.length
          ? <div className={`${directory.inset} ${directory.scroll}`}><table className={directory.table} aria-label="Client orders">
            <thead><tr><th scope="col">Order</th><th scope="col">Panel</th><th scope="col" className={directory.num}>Samples</th><th scope="col">Stage</th></tr></thead>
            <tbody>{client.orders.map(order => <tr key={order.code}>
              <td className={directory.mono}>{order.archivedAt ? order.code : <Link href={`/orders/${encodeURIComponent(order.code)}`} title={order.title || undefined}>{order.code}</Link>}</td>
              <td>{order.panel ?? <span className={directory.dash}>—</span>}</td>
              <td className={directory.num}>{order.samples ?? <span className={directory.dash}>—</span>}</td>
              <td><span className={directory.pill} data-tone={order.archivedAt ? "superseded" : stageTone(order.stage)}>{lowerFirst(order.stage)}{order.archivedAt ? " · archived" : ""}</span></td>
            </tr>)}</tbody>
          </table></div>
          : <p className={`${directory.boxBody} muted`}>No orders for this client yet.</p>}
      </section>
      <div className={styles.side}>
      <section className={directory.card} aria-labelledby="patients"><h2 id="patients" className={directory.boxTitle}>Patients</h2>
        <div className={directory.boxBody}>
          {patients === null ? <p className="muted">Patients could not be read.</p>
            : patients.length
            ? <>
              <p>{plural(patients.length, "patient")}</p>
              <ul className={`${directory.list} ${styles.latest}`} aria-label="Latest patients">{(received.length ? received : patients).slice(0, PATIENT_LINKS).map(patient => <li className={directory.code} key={patient.code}>
                {client.archivedAt ? <span className="mono">{personDisplay(patient.code)}</span>
                  : <Link className="mono" href={patientHref(client.id, patient.code)}>{personDisplay(patient.code)}</Link>}
                {patient.lastReceived && <span className="muted">{showDay(patient.lastReceived)}</span>}</li>)}</ul>
              {!client.archivedAt && <p><Link href={`/patients?client=${encodeURIComponent(client.id)}`}>See all {plural(patients.length, "patient")}</Link></p>}
            </>
            // An archived client's card is read-only: the count and the codes, no link and no Receive a tube.
            : client.archivedAt ? <p className="muted">No patients.</p> : <PatientsEmpty clientId={client.id} />}
        </div>
      </section>
      <section className={directory.card} aria-labelledby="nexo-access"><h2 id="nexo-access" className={directory.boxTitle}>Nexo access</h2>
        <div className={directory.boxBody}>
          <div className={directory.switchRow}>
            <p>When on, {client.name}&apos;s people see Open in Nexo on their released datasets (where this environment lets clients open Nexo). Off by default; the lab decides per client.</p>
            <span className={`pill ${client.nexoAccess ? "ok" : "pending"}`} style={{ marginTop: 0 }} data-testid="nexo-state">{client.nexoAccess ? "On" : "Off"}</span>
          </div>
          {canEdit
            ? <ActionForm action={setNexoAccessAction} submit={client.nexoAccess ? "Turn Nexo access off" : "Turn Nexo access on"} pendingLabel="Saving…" secondary className={styles.form}>
              <input type="hidden" name="clientId" value={client.id} /><input type="hidden" name="enabled" value={String(!client.nexoAccess)} /><DemoActor actors={permissions.demoActors} id="nexo-actor" />
            </ActionForm>
            : active && <p className="notice">Only a lab Owner or Admin can change Nexo access.</p>}
          {client.nexoAccess && <>
            <div className={directory.switchRow} style={{ marginTop: 14 }}>
              <p>Members of this client may prepare datasets and upload their own Excel in Nexo.</p>
              <span className={`pill ${client.membersPrepare ? "ok" : "pending"}`} style={{ marginTop: 0 }} data-testid="prepare-state">{client.membersPrepare ? "On" : "Off"}</span>
            </div>
            {canEdit && <ActionForm action={setMembersPrepareAction} submit={client.membersPrepare ? "Stop members preparing in Nexo" : "Let members prepare in Nexo"} pendingLabel="Saving…" secondary={client.membersPrepare} className={styles.form}>
              <input type="hidden" name="clientId" value={client.id} /><input type="hidden" name="enabled" value={String(!client.membersPrepare)} /><DemoActor actors={permissions.demoActors} id="prepare-actor" />
            </ActionForm>}
          </>}
        </div>
      </section>
      <section className={directory.card} aria-labelledby="documents"><h2 id="documents" className={directory.boxTitle}>Documents</h2>
        <div className={directory.boxBody}>
          {documents === null ? <p className="muted">Documents could not be read.</p>
            : documents.length
              ? <ul className={directory.list} aria-label="Client documents">{documents.map(item => <li key={item.id}>
                <Link href={`/orders/${encodeURIComponent(item.orderCode)}#deliverables`}>{item.title}</Link>
                <span className="muted"> · {item.orderCode} · {deliverableKinds[item.kind]}{item.visibleToClient ? "" : " · not shared yet"}</span></li>)}</ul>
              : <p className="muted">No documents yet. Files for the client are added on each order&apos;s Deliverables.</p>}
        </div>
      </section>
      </div>
    </div>}

    {tab === "clinical" && <ClinicalSourceCard clientId={client.id} clientName={client.name} state={clinical} canEdit={canEdit} className="panel" formClassName={styles.form} />}

    {tab === "people" && <div className={styles.narrowCards}>
      <section className={directory.card} aria-labelledby="members"><h2 id="members" className={directory.boxTitle}>Users</h2>
        {client.members.length
          ? <div className={`${directory.inset} ${directory.scroll}`}><table className={directory.table} aria-label="Client members">
            <thead><tr><th scope="col">Person</th><th scope="col">Role</th><th scope="col">Last active</th></tr></thead>
            <tbody>{client.members.map(member => <tr key={member.userId}>
              <td>{personLabel(member)}{member.name && member.email && member.email !== member.name && <span className={directory.sub}>{member.email}</span>}</td>
              <td>{memberRoleLabels[member.role] ?? member.role}</td>
              <td className={directory.mono}>{member.lastSignInAt === undefined ? <span className={directory.dash}>—</span> : lastActive(member.lastSignInAt)}</td>
            </tr>)}</tbody>
          </table></div>
          : <p className={`${directory.boxBody} muted`}>No active members.{permissions.canInvite && active && " Invite someone with Invite user."}</p>}
        {permissions.canInvite && active && <p className={directory.boxBody}><Link className="button secondary" href={`/people?client=${encodeURIComponent(client.id)}#invite-title`}>Invite user</Link></p>}
      </section>
    </div>}

    {tab === "settings" && <div className={directory.manage}>
      <section className="panel" aria-labelledby="edit-client"><h2 id="edit-client">{canEdit ? "Edit client" : "Client details"}</h2>
        {canEdit
          ? <ActionForm action={updateClientAction} submit="Save details" pendingLabel="Saving…" secondary className={styles.form}><ClientFields client={client} actors={permissions.demoActors} /></ActionForm>
          : <><dl className="facts"><div className="fact-row"><dt>Name</dt><dd>{client.name}</dd></div><div className="fact-row"><dt>Kind</dt><dd>{kindLabels[client.kind]}</dd></div><div className="fact-row"><dt>Billing method</dt><dd>{billing ?? "Not set"}</dd></div><div className="fact-row"><dt>Notes</dt><dd>{client.notes ?? "None"}</dd></div></dl>{active && <p className="notice">Only a lab Owner or Admin can edit client details.</p>}</>}
      </section>
      <div className={styles.side}>
      <section className={directory.card} aria-labelledby="billing"><h2 id="billing" className={directory.boxTitle}>Billing</h2>
        <div className={directory.boxBody}>
          <p>{billing ? <>Billed by <strong>{lowerFirst(billing)}</strong>.</> : "No billing method set yet."} Each order carries its own billing reference.</p>
          <p className="muted">Invoicing stays outside Admin.</p>
        </div>
      </section>
      {canEdit && <section className={`panel ${styles.danger}`} aria-labelledby="archive-client"><h2 id="archive-client">Archive client</h2><p className="muted">A client can be archived once every order is released or archived. The record and its history are kept.</p>
        {client.openOrders > 0 && <p className="notice">This client has {client.openOrders} open orders. Release or archive them first.</p>}
        <ActionForm action={archiveClientAction} submit="Archive client" pendingLabel="Archiving…" disabled={client.openOrders > 0} secondary className={styles.form}>
          <input type="hidden" name="clientId" value={client.id} /><label className="field"><span className="field-label">Reason for archiving</span><input name="reason" required /></label><DemoActor actors={permissions.demoActors} id="archive-actor" />
        </ActionForm>
      </section>}
      </div>
    </div>}
  </>;
}
