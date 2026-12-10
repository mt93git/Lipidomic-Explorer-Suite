import "server-only";
import { after } from "next/server";
import { demoClients, demoClientSession, demoOrders } from "../demo";
import { getEnvironment } from "../environment";
import type { AppSession } from "../models";
import {
  AUDIENCE_PAGE, DEMO_OFF_REASON, SEND_GAP_MS, defaultRules, isNotificationKind, loggedError, loggedSubject, matrixRows, normalizeRule, notifyConfig, notificationKinds, resendTransport, runNotification,
  runOutboxRow, storedRule, switchesFor,
  type AudiencePerson, type Checkin, type LogEntry, type LogKind, type NotificationEvent, type NotificationKind, type NotificationRule, type NotifyConfig, type NotifyDeps, type OutboxDeps, type OutboxResult, type OutboxRow, type Transport,
} from "../notifications";
import { runDeclineRow, type DeclineOutboxRow } from "../activation";
import { demoPeopleSeed } from "../people";
import { clientRoleNames } from "../roles";
import { conditionLabels, DataError, type Condition } from "../samples";
import { createAdminClient } from "../supabase/server";
import { createServiceClient } from "../supabase/service";
import { applyDemoState } from "../samples-demo";
import { readDemoNotifications, readDemoPeople, readDemoState, writeDemoNotifications } from "./demo-store";

// The server side of email notifications (0028; the outbox since 0085, risk 9). notify() is called by the data
// functions right after the event's RPC succeeded: live, it queues the event in admin.notification_outbox
// (admin.queue_notification, service role) before the response, and only the send runs in after(). A restart (every
// deploy) between the two no longer loses the email: the server's timer (POST /api/cron/notification-outbox,
// frontends/deploy/notification-outbox) sends what is left. Some events are queued by the database itself, in the
// event's own transaction (a withdrawn dataset, a file shown to the client, the results check, a refused clinical
// session). 0086 (ASTR1): the events this database writes (a release, an order request and its answer, an access
// request, a shipment's arrival and receipt) are queued by the event's own function, in its transaction, with a stable
// key; notify() is left for the events the app still queues itself (a run's failed gate) and for the demo. 0087 (ASTR1,
// ASTR9): a batch acquired and an applied clinical workbook are queued by the database too (acquire_batch_notify,
// sync_clinical_workbook_notify, and triggers behind the old signatures), and the access declined email
// (decline_access_request_notify). The worker (drainOutbox) takes one row at a time with a 15-minute reservation, reads the
// audience a page at a time and each recipient again right before their email, emails each recipient with an
// idempotency key per row and person, and logs each recipient right after its send. Nothing it does can fail the
// action. The demo sends nothing: it writes skipped rows to the browser's demo log at once (no network, and after()
// could not set the demo cookie).
const live = () => !getEnvironment().mock;
const DEMO_LOG_LIMIT = 100;

function serviceOrThrow() {
  const service = createServiceClient();
  if (!service) throw new Error("this server has no service key");
  return service;
}

// admin.queue_notification: the event as the email builder reads it; the outbox row's id.
async function queueEvent(event: NotificationEvent): Promise<string> {
  const { data, error } = await serviceOrThrow().rpc("queue_notification", { p_event: event });
  if (error) throw new Error(`queue_notification failed (${error.code ?? "no code"})`);
  return String(data);
}

export async function notify(event: NotificationEvent): Promise<void> {
  try {
    if (!live()) { await demoNotify(event); return; }
    const id = await queueEvent(event);
    sendSoon(id);
  } catch (error) {
    console.error(`[notifications] ${event.kind}: not queued (${error instanceof Error ? error.message : error})`);
  }
}

// After the response: the given outbox row (or any due row) is sent by this process, if it still runs. Never throws.
// The outbox ids an event's function answered (one, several or none): each is sent after the response.
export function sendQueued(ids: unknown): void {
  for (const id of (Array.isArray(ids) ? ids : [ids])) if (typeof id === "string" && id) sendSoon(id);
}
export function sendSoon(only: string | null = null): void {
  if (!live()) return;
  try {
    after(async () => {
      try {
        await drainOutbox({ only });
      } catch (error) {
        console.error(`[notifications] outbox: not sent now (${error instanceof Error ? error.message : error}); the timer sends it`);
      }
    });
  } catch (error) {
    console.error(`[notifications] outbox: not scheduled (${error instanceof Error ? error.message : error}); the timer sends it`);
  }
}

// ---------------------------------------------------------------- the outbox worker (0085, 0086)

export const OUTBOX_MAX_ROWS = 50;
export const OUTBOX_MAX_MS = 90_000;
export const OUTBOX_EXPIRE_BATCH = 100;
// 0086 (ASTR12): what SQL did with each row this run took (admin.close_notification_outbox's answer): done (every
// recipient sent or skipped, or nobody to email), retry (left for a later run), postponed (a results reminder while
// sending is off, or one that reached nobody yet), released (given back: the reservation no longer held, the run ran
// out of time, or the event changed under it), lost (another worker holds it now). failed (the timer's run only,
// admin.expire_notification_outbox, 0087): every row given up or expired and not yet acknowledged, and every release or
// withdrawal email still undelivered after six attempts or a day ("<outbox id>:gave_up", ":expired" or ":overdue"), by
// id only, each at most once an hour until acknowledged or delivered (ASTR12, ASTR19, round 2), whoever closed it.
export type OutboxRun = { claimed: number; done: number; retry: number; postponed: number; released: number; lost: number; failed: string[] };
type TakenRow = { id: string; kind: string; event: unknown; attempts: number; claim_token: string; claimed_until: string; done_users: string[] | null; idem_key: string | null };
const emptyRun = (): OutboxRun => ({ claimed: 0, done: 0, retry: 0, postponed: 0, released: 0, lost: 0, failed: [] });
export class OutboxUnconfigured extends Error {
  constructor(message: string) { super(message); this.name = "OutboxUnconfigured"; }
}

// One run: takes one row at a time (only: that row, once), sends, logs, closes; stops after maxRows rows or maxMs, also
// in the middle of a row (ASTR15: the row is given back with its attempt); then (expire: the timer's run only) closes
// the exhausted rows and reports what is pending alert, the rows this run gave up included. Throws OutboxUnconfigured when this
// server cannot reach its database (no Supabase settings, no service key), and an Error when a take fails; a row's own
// failures are reported and retried later.
export async function drainOutbox(options: { only?: string | null; maxRows?: number; maxMs?: number; now?: () => number; expire?: boolean } = {}): Promise<OutboxRun> {
  const run = emptyRun();
  if (!live()) {
    if (options.expire) throw new OutboxUnconfigured(getEnvironment().adminMock === true ? "this is the example workspace" : "this server's Supabase settings are incomplete");
    return run;
  }
  const { only = null, maxRows = OUTBOX_MAX_ROWS, maxMs = OUTBOX_MAX_MS, now = Date.now } = options;
  const service = createServiceClient();
  if (!service) throw new OutboxUnconfigured("this server has no service key");
  const deps = liveDeps(service);
  const pause = deps.pause ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)));
  // Resend's pace across rows: the gap counts from the last request actually made.
  let lastSend = -Infinity;
  const transport: Transport = mail => { lastSend = Date.now(); return deps.transport(mail); };
  const paced = async () => { const left = lastSend + SEND_GAP_MS - Date.now(); if (left > 0) await pause(left); };
  const started = now();
  const deadline = started + maxMs;
  // The alert runs even when a take fails (that failure is still thrown after it).
  let failure: unknown = null;
  try {
    while (run.claimed < (only ? 1 : maxRows) && now() < deadline) {
      const { data, error } = await service.rpc("take_notification_outbox_row", { p_id: only });
      if (error) throw new Error(`take_notification_outbox_row failed (${error.code ?? "no code"})`);
      const taken = ((data ?? []) as TakenRow[])[0];
      if (!taken) break;
      run.claimed++;
      let result: OutboxResult = "retry";
      const event = taken.event as NotificationEvent | null;
      const held = { claimToken: taken.claim_token, claimedUntil: Date.parse(taken.claimed_until), idemKey: taken.idem_key ?? taken.id };
      if (isNotificationKind(taken.kind) && event && event.kind === taken.kind) {
        const row: OutboxRow = { id: taken.id, kind: taken.kind, event, attempts: taken.attempts, doneUsers: taken.done_users ?? [], ...held };
        ({ result } = await runOutboxRow(row, { ...deps, transport, now, deadline, record: recordFor(service), paced }));
      } else if (taken.kind === "access_declined" && event && (event as { kind?: unknown }).kind === "access_declined") {
        // 0087: the answer to a declined access requester, by reference (the note and the address read when it is sent).
        const row: DeclineOutboxRow = { id: taken.id, event: event as unknown as DeclineOutboxRow["event"], ...held };
        ({ result } = await runDeclineRow(row, {
          config: deps.config, transport, now, deadline, paced, record: recordFor(service),
          requester: async () => {
            const answer = await service.rpc("notification_outbox_requester", { p_id: row.id, p_token: row.claimToken, p_event: taken.event });
            if (answer.error) throw new Error(`notification_outbox_requester failed (${answer.error.code ?? "no code"})`);
            const [first] = (answer.data ?? []) as { held: boolean; fresh: boolean | null; done: boolean | null; email: string | null }[];
            if (!first?.held) return { held: false };
            if (!first.fresh) return { held: true, fresh: false };
            return { held: true, fresh: true, done: first.done === true, email: first.email };
          },
        }));
      } else {
        console.error(`[notifications] outbox: a row of an unknown kind is left for a newer Admin (${taken.kind})`);
      }
      const closed = await service.rpc("close_notification_outbox", { p_id: taken.id, p_token: taken.claim_token, p_result: result === "stale" ? "release" : result });
      const state = closed.error ? null : closed.data;
      if (state === "done") run.done++;
      else if (state === "retry") run.retry++;
      else if (state === "postponed") run.postponed++;
      else if (state === "released") {
        // Given back with its attempt. Stale: the next take builds the row again (or cancels it), in this run. Otherwise
        // the reservation lapsed or the run is out of time (ASTR15): the row is free for the next run, and this run stops.
        run.released++;
        if (result !== "stale") break;
      }
      else if (state === "gave_up") {
        // Pending alert in the database (0087, ASTR12): the timer's run reports it, hourly, until acknowledged.
        console.error(`[notifications] outbox: row ${taken.id} (${taken.kind}) given up after its last attempt`);
      } else if (state === "lost") {
        run.lost++;
        console.error(`[notifications] outbox: row ${taken.id} (${taken.kind}) is held by another worker; this run's result was not recorded`);
      } else {
        run.lost++;
        console.error(`[notifications] ${taken.kind}: the outbox row could not be closed (${closed.error?.code ?? "unexpected answer"}); its reservation runs out`);
      }
    }
  } catch (error) {
    failure = error;
  }
  if (options.expire) {
    try {
      const expired = await service.rpc("expire_notification_outbox", { p_limit: OUTBOX_EXPIRE_BATCH });
      if (expired.error) throw new Error(`expire_notification_outbox failed (${expired.error.code ?? "no code"})`);
      for (const row of (expired.data ?? []) as { id: string; kind: string; outcome: string }[]) {
        run.failed.push(`${row.id}:${row.outcome}`);
        console.error(`[notifications] outbox: row ${row.id} (${row.kind}) ${row.outcome === "gave_up" ? "given up after its last attempt" : row.outcome === "overdue" ? "still undelivered (a release or withdrawal email)" : "expired unsent"}`);
      }
    } catch (error) {
      if (!failure) throw error;
      console.error(`[notifications] outbox: the alert was not read (${error instanceof Error ? error.message : error})`);
    }
  }
  if (failure) throw failure;
  return run;
}

// The recipient's log row, with its outbox row (service role). 23505: that person already has a sent or skipped row
// for it (logged by another worker): nothing to add.
function recordFor(service: NonNullable<ReturnType<typeof createServiceClient>>) {
  return async (entry: LogEntry, outboxId: string): Promise<"recorded" | "duplicate"> => {
    const { error } = await service.from("notification_log").insert({ ...logRow(entry), outbox_id: outboxId });
    if (!error) return "recorded";
    if (error.code === "23505") return "duplicate";
    throw new Error(`insert failed (${error.code ?? "no code"})`);
  };
}

type AudienceRow = { user_id: string; email: string | null; lab_role: string | null; client_role: string | null; off: string[] | null };
const logRow = (entry: LogEntry) => ({
  kind: entry.kind, user_id: entry.userId, email: entry.email, subject: loggedSubject(entry.subject), status: entry.status, error: entry.error === null ? null : loggedError(entry.error),
  client_id: entry.clientId, order_id: entry.orderId, dataset_id: entry.datasetId, reference: entry.reference,
});

// Configuration, transport and log of every email (the account emails of data/activation.ts too). Live: Resend and the
// service role's insert; the demo: sending off, a transport that never runs, the browser's demo log.
export function mailDeps(): { config: NotifyConfig; transport: Transport; log: (entries: LogEntry[]) => Promise<void> } {
  if (!live()) return { config: { ...notifyConfig({}), send: false, offReason: DEMO_OFF_REASON }, transport: async () => { throw new Error(DEMO_OFF_REASON); }, log: demoLog };
  const config = notifyConfig();
  const service = createServiceClient();
  return {
    config, transport: resendTransport(config.apiKey ?? ""),
    log: async entries => {
      if (!service) throw new Error("this server has no service key");
      const { error } = await service.from("notification_log").insert(entries.map(logRow));
      if (error) throw new Error(`insert failed (${error.code ?? "no code"})`);
    },
  };
}

type RuleRow = { kind: string; lab_roles: string[] | null; step_owner: boolean; client_admin: boolean; requester: boolean; client_members: boolean; days: number | null };
const fromRow = (row: RuleRow) => normalizeRule({
  kind: row.kind, labRoles: row.lab_roles ?? [], stepOwner: row.step_owner, clientAdmin: row.client_admin, requester: row.requester, clientMembers: row.client_members, days: row.days,
});
const RULE_COLUMNS = "kind, lab_roles, step_owner, client_admin, requester, client_members, days";

const person = (row: AudienceRow): AudiencePerson => ({ userId: row.user_id, email: row.email ?? "", labRole: row.lab_role, clientRole: row.client_role, off: row.off ?? [] });
type Service = NonNullable<ReturnType<typeof createServiceClient>>;

function liveDeps(service: Service): Omit<OutboxDeps, "record" | "paced" | "now"> & { pause?: NotifyDeps["pause"] } {
  const { config, transport } = mailDeps();
  return {
    config, transport,
    // The event's row of the matrix (0036); a read failure sends nothing rather than guess who wanted the email.
    rule: async kind => {
      const { data, error } = await service.from("notification_rule").select(RULE_COLUMNS).eq("kind", kind).maybeSingle();
      if (error) throw new Error(`notification_rule failed (${error.code ?? "no code"})`);
      return (data && fromRow(data as RuleRow)) || defaultRules[kind];
    },
    // 0086 (ASTR5): a page of the audience by user id.
    audiencePage: async (clientId, after) => {
      const { data, error } = await service.rpc("notification_audience_page", { p_client_id: clientId, p_after: after, p_limit: AUDIENCE_PAGE });
      if (error) throw new Error(`notification_audience_page failed (${error.code ?? "no code"})`);
      return ((data ?? []) as AudienceRow[]).map(person);
    },
    // 0087 (ASTR5, ASTR6, ASTR15, ASTR21): right before each email, while the reservation holds: the event as the rows
    // are now, the matrix row in force and the person.
    recipient: async (row, clientId, userId) => {
      const { data, error } = await service.rpc("notification_outbox_person", { p_id: row.id, p_token: row.claimToken, p_event: row.event, p_client_id: clientId, p_user_id: userId });
      if (error) throw new Error(`notification_outbox_person failed (${error.code ?? "no code"})`);
      const rows = (data ?? []) as (Partial<AudienceRow> & { held: boolean; fresh: boolean | null; rule: RuleRow | null })[];
      if (!rows.length || rows.some(item => item.held === false)) return { held: false };
      if (rows.some(item => item.fresh === false)) return { held: true, fresh: false };
      const rule = rows[0].rule ? fromRow(rows[0].rule) ?? null : null;
      return { held: true, fresh: true, rule, rows: rows.filter(item => item.user_id).map(item => person(item as AudienceRow)) };
    },
  };
}

// ---------------------------------------------------------------- demo

const clientRoleKey = (label: string | undefined) => Object.entries(clientRoleNames).find(([, name]) => name === label)?.[0] ?? null;

// The demo's people (People's records, else the seed) and the example client user, as notification_audience returns them.
export async function demoAudience(clientId: string | null): Promise<AudiencePerson[]> {
  const { off } = await readDemoNotifications();
  const people = ((await readDemoPeople()) ?? demoPeopleSeed()).people.filter(person => !person.archivedAt && person.email);
  const rows: AudiencePerson[] = people.filter(person => person.kind === "lab_staff" || (clientId && person.clientId === clientId)).map(person => ({
    userId: person.userId, email: person.email as string, off: off[person.userId] ?? [],
    labRole: person.kind === "lab_staff" ? person.role : null, clientRole: person.kind === "client_member" ? person.role : null,
  }));
  const example = demoClientSession.clients.find(client => client.id === clientId);
  if (example) rows.push({ userId: demoClientSession.userId, email: demoClientSession.displayName, labRole: null, clientRole: clientRoleKey(example.role), off: off[demoClientSession.userId] ?? [] });
  return rows;
}

// The demo records who asked by name or email (the example client user's name is its email); the person's id, if any.
export async function demoRequesterId(requestedBy: string | null | undefined): Promise<string | null> {
  if (!requestedBy) return null;
  if (requestedBy === demoClientSession.displayName) return demoClientSession.userId;
  const people = ((await readDemoPeople()) ?? demoPeopleSeed()).people;
  return people.find(person => person.kind === "client_member" && (person.name === requestedBy || person.email === requestedBy))?.userId ?? null;
}

async function demoRule(kind: NotificationKind): Promise<NotificationRule> {
  return storedRule(kind, (await readDemoNotifications()).rules?.[kind]);
}
async function demoNotify(event: NotificationEvent) {
  const { log, ...deps } = mailDeps();
  await log(await runNotification(event, { ...deps, rule: demoRule, audience: demoAudience, log: async () => undefined }));
}
async function demoLog(entries: LogEntry[]) {
  if (!entries.length) return;
  const state = await readDemoNotifications();
  const at = new Date().toISOString();
  const rows = entries.map(entry => ({ ...entry, id: crypto.randomUUID(), at }));
  await writeDemoNotifications({ ...state, log: [...rows, ...state.log].slice(0, DEMO_LOG_LIMIT) });
}

// ---------------------------------------------------------------- the screen

async function admin() {
  const client = await createAdminClient();
  if (!client) throw new DataError("Your session is not available. Sign in again.");
  return client.schema("admin");
}

// The person's own switches for the kinds that apply to their view (no row = on).
export async function myNotificationSwitches(session: AppSession) {
  if (!live()) return switchesFor(session.view, (await readDemoNotifications()).off[session.userId] ?? []);
  const { data, error } = await (await admin()).from("notification_pref").select("kind, enabled").eq("user_id", session.userId);
  if (error) throw new Error(`Your notification settings could not be read: ${error.message}`);
  return switchesFor(session.view, ((data ?? []) as { kind: string; enabled: boolean }[]).filter(row => !row.enabled).map(row => row.kind));
}

// admin.set_my_notification_pref(p_kind, p_enabled): for the signed-in person only.
export async function setMyNotification(session: AppSession, kind: NotificationKind, enabled: boolean): Promise<void> {
  if (!live()) {
    const state = await readDemoNotifications();
    const mine = (state.off[session.userId] ?? []).filter(item => item !== kind);
    await writeDemoNotifications({ ...state, off: { ...state.off, [session.userId]: enabled ? mine : [...mine, kind] } });
    return;
  }
  const { error } = await (await admin()).rpc("set_my_notification_pref", { p_kind: kind, p_enabled: enabled });
  if (error) throw new DataError(error.code === "42501" ? "Sign in again to change your notifications." : "Your notification setting could not be saved. Try again.");
}

// Lab Owner and Admin read the send log (RLS: is_lab_manager); the example workspace shows the demo log to its lab view.
export const mayReadNotificationLog = (session: AppSession) => session.view === "staff" && (session.mock || session.role === "Owner" || session.role === "Admin");

export type NotificationLogRow = { id: string; at: string; kind: LogKind; email: string; subject: string; status: LogEntry["status"]; error: string | null; reference: string | null };
export const LOG_ROWS = 50;

export async function recentNotificationLog(): Promise<NotificationLogRow[]> {
  if (!live()) return (await readDemoNotifications()).log.slice(0, LOG_ROWS).map(row => ({ id: row.id, at: row.at, kind: row.kind, email: row.email, subject: row.subject, status: row.status, error: row.error, reference: row.reference }));
  const { data, error } = await (await admin()).from("notification_log").select("id, created_at, kind, email, subject, status, error, reference")
    .order("created_at", { ascending: false }).limit(LOG_ROWS);
  if (error) throw new Error(`The send log could not be read: ${error.message}`);
  return ((data ?? []) as { id: string; created_at: string; kind: LogKind; email: string; subject: string; status: LogEntry["status"]; error: string | null; reference: string | null }[])
    .map(row => ({ id: row.id, at: row.created_at, kind: row.kind, email: row.email, subject: row.subject, status: row.status, error: row.error, reference: row.reference }));
}

// ---------------------------------------------------------------- the matrix (0036)

// Lab Owner and Admin change the matrix (admin.set_notification_rule: is_lab_manager); the example workspace lets its
// lab view try it, in this browser only.
export const mayEditNotificationRules = (session: AppSession) => session.view === "staff" && (session.mock || session.role === "Owner" || session.role === "Admin");

// Every row of the matrix in display order (lab staff read admin.notification_rule; a missing row is at its default).
export async function notificationMatrix(): Promise<NotificationRule[]> {
  if (!live()) {
    const stored = (await readDemoNotifications()).rules ?? {};
    return matrixRows(notificationKinds.filter(kind => stored[kind]).map(kind => storedRule(kind, stored[kind])));
  }
  const { data, error } = await (await admin()).from("notification_rule").select(RULE_COLUMNS);
  if (error) throw new Error(`Who gets which email could not be read: ${error.message}`);
  return matrixRows(((data ?? []) as RuleRow[]).map(fromRow).filter((row): row is NotificationRule => !!row));
}

// admin.set_notification_rule: one whole row (Owner or Admin; the database checks it again).
export async function setNotificationRule(row: NotificationRule): Promise<void> {
  if (!live()) {
    const state = await readDemoNotifications();
    await writeDemoNotifications({ ...state, rules: { ...state.rules, [row.kind]: row } });
    return;
  }
  const { error } = await (await admin()).rpc("set_notification_rule", {
    p_kind: row.kind, p_lab_roles: row.labRoles, p_step_owner: row.stepOwner, p_client_admin: row.clientAdmin, p_requester: row.requester, p_client_members: row.clientMembers, p_days: row.days,
  });
  if (error) throw new DataError(error.code === "42501" ? "Only a lab Owner or Admin changes who gets which email." : "This row could not be saved. Try again.");
}

// ---------------------------------------------------------------- the orders an event is about

export type OrderFact = { orderId: string; code: string; title: string | null; clientId: string; clientName: string; requestedBy: string | null };
type OrderFactRow = { id: string; code: string; title: string | null; client_id: string; requested_by: string | null; client: { name: string } | { name: string }[] | null };

// The orders by code, with what an email needs (lab staff read every order). Demo: the example orders, and the
// requester as the demo records them.
// by "id": admin.order's uuid live (the demo's order id is its code).
export async function orderFacts(codes: readonly string[], by: "code" | "id" = "code"): Promise<OrderFact[]> {
  if (!codes.length) return [];
  if (!live()) {
    const orders = applyDemoState(demoOrders, await readDemoState()).filter(order => codes.includes(order.code));
    return Promise.all(orders.map(async order => ({
      orderId: order.code, code: order.code, title: order.description || null, clientId: order.clientId,
      clientName: demoClients.find(client => client.id === order.clientId)?.name ?? "the client", requestedBy: await demoRequesterId(order.request?.requestedBy),
    })));
  }
  const { data, error } = await (await admin()).from("order").select("id, code, title, client_id, requested_by, client:client(name)").in(by, [...codes]);
  if (error) throw new Error(`The orders could not be read: ${error.message}`);
  return ((data ?? []) as OrderFactRow[]).map(row => ({
    orderId: row.id, code: row.code, title: row.title, clientId: row.client_id, requestedBy: row.requested_by,
    clientName: (Array.isArray(row.client) ? row.client[0]?.name : row.client?.name) ?? "the client",
  }));
}

// gate: what failed, for the lab's email.
type GateExtra = { gate: string; stepOwner: string | null };
// A batch event: once to the lab (scope "lab", the batch and its order codes) and, for an acquired batch, once per order
// to its client (scope "client"), so a client's email never names another client's order. A failed gate is lab-only
// (0040): the lab's email only. Never throws (notify reports).
export async function notifyBatch(kind: "batch_acquired", batch: string, codes: readonly string[]): Promise<void>;
export async function notifyBatch(kind: "gate_failed", batch: string, codes: readonly string[], extra: GateExtra): Promise<void>;
export async function notifyBatch(kind: "batch_acquired" | "gate_failed", batch: string, codes: readonly string[], extra?: GateExtra): Promise<void> {
  if (kind === "gate_failed") {
    const { gate, stepOwner } = extra!;
    await notify({ kind, scope: "lab", gate: `${gate} (batch ${batch})`, stepOwner, orderId: null, code: batch, clientId: null, clientName: null });
    return;
  }
  let facts: OrderFact[] = [];
  try {
    facts = await orderFacts(codes);
  } catch (error) {
    console.error(`[notifications] ${kind}: the batch's orders could not be read (${error instanceof Error ? error.message : error})`);
  }
  await notify({ kind, scope: "lab", batch, orderId: null, code: batch, clientId: null, clientName: null, orders: [...codes] });
  for (const fact of facts) await notify({ kind, scope: "client", batch, ...fact });
}

// ---------------------------------------------------------------- the scheduled check: no results TXT N days after acquisition

// Runs from the hourly timer (POST /api/cron/results-missing with ADMIN_CRON_SECRET, frontends/deploy/results-check) and
// when lab staff open the Pipeline (checkResultsMissing, at most once every 10 minutes per server process, after the
// response). 0085 (ASTR2, ASTR4): admin.queue_results_missing (service role) marks each due order announced and queues
// its own outbox row in one statement (an expired claim of an older Admin only while still due under the current
// rule); the run then drains the outbox, which claims each row right before its send, with an idempotency key per
// order and recipient, and retries a failed send (outbox rules). While sending is off on this server
// (ADMIN_NOTIFY_ENABLED is not true) a run queues nothing: the reminders stay due and go out on the first run after
// sending is turned on (ASTR3, 2026-12-08). Live only: the example workspace has no acquisition dates.
export const RESULTS_CHECK_EVERY_MS = 10 * 60 * 1000;
let lastResultsCheck = 0;
// claimed: orders queued by this run; sent and retry: the outbox rows this run finished and left for later (any kind).
// sendingOff: the run did not queue anything because sending is off on this server.
export type ResultsCheck = { claimed: number; sent: number; retry: number; sendingOff?: true };

// One run, awaited: queues, then drains the outbox. Throws when queueing or a claim fails.
export async function runResultsMissingCheck(): Promise<ResultsCheck> {
  if (!live()) return { claimed: 0, sent: 0, retry: 0 };
  if (!notifyConfig().send) return { claimed: 0, sent: 0, retry: 0, sendingOff: true };
  const { data, error } = await serviceOrThrow().rpc("queue_results_missing");
  if (error) throw new Error(`queue_results_missing failed (${error.code ?? "no code"})`);
  const run = await drainOutbox();
  return { claimed: typeof data === "number" ? data : 0, sent: run.done, retry: run.retry };
}

// 0075 (risk 32): the email log keeps no address older than 12 months. admin.pseudonymise_notification_addresses
// (service role only) replaces each by a stable pseudonym, and each address in an old delivery error by "[address
// removed]"; the server's daily timer calls it through POST /api/cron/pseudonymise-notifications. 0076 (review ASTR5):
// by batches of PSEUDONYMISE_BATCH rows, each call its own short transaction (oldest first, SKIP LOCKED, so two runs at
// once never wait for each other), again while a batch was full, at most PSEUDONYMISE_MAX_BATCHES per run; more: rows
// are still due (the next run goes on). ASTR8: a server missing its Supabase settings is "incomplete_configuration",
// one without a service key "no_service_key", and an answer that is not a count of at most one batch is an error, never
// zero. Round 2 (0077): the demo (ADMIN_MOCK=1) is "demo", never a success, since it reads no database; and a batch
// that was not full ends the run only when admin.notification_addresses_due says no old row is left, also none locked
// by another run (which may still fail and leave them): otherwise more is true.
export const PSEUDONYMISE_BATCH = 500;
export const PSEUDONYMISE_MAX_BATCHES = 200;
export type PseudonymiseOutcome = { pseudonymised: number; more: boolean } | "no_service_key" | "incomplete_configuration" | "demo";
export async function pseudonymiseOldNotificationAddresses(): Promise<PseudonymiseOutcome> {
  const environment = getEnvironment();
  if (environment.adminMock === true) return "demo";
  if (environment.mock) return "incomplete_configuration";
  const service = createServiceClient();
  if (!service) return "no_service_key";
  let pseudonymised = 0;
  for (let batch = 0; batch < PSEUDONYMISE_MAX_BATCHES; batch++) {
    const { data, error } = await service.rpc("pseudonymise_notification_addresses", { p_limit: PSEUDONYMISE_BATCH });
    if (error) throw new Error(`pseudonymise_notification_addresses failed (${error.code ?? "no code"})`);
    if (typeof data !== "number" || !Number.isSafeInteger(data) || data < 0 || data > PSEUDONYMISE_BATCH) {
      throw new Error("pseudonymise_notification_addresses answered an invalid count");
    }
    pseudonymised += data;
    if (data < PSEUDONYMISE_BATCH) {
      const due = await service.rpc("notification_addresses_due");
      if (due.error) throw new Error(`notification_addresses_due failed (${due.error.code ?? "no code"})`);
      if (typeof due.data !== "boolean") throw new Error("notification_addresses_due answered an invalid value");
      return { pseudonymised, more: due.data };
    }
  }
  return { pseudonymised, more: true };
}

export function checkResultsMissing(now = Date.now()): boolean {
  if (!live() || now - lastResultsCheck < RESULTS_CHECK_EVERY_MS) return false;
  lastResultsCheck = now;
  try {
    after(async () => {
      try {
        await runResultsMissingCheck();
      } catch (error) {
        console.error(`[notifications] results_missing: check failed (${error instanceof Error ? error.message : error})`);
      }
    });
  } catch (error) {
    console.error(`[notifications] results_missing: not scheduled (${error instanceof Error ? error.message : error})`);
  }
  return true;
}
// Tests start each case with a fresh throttle.
export const resetResultsCheck = () => { lastResultsCheck = 0; };

// A recorded shipment (receive_shipment): "Shipment received" for the order, and "Gate failed" when it did not arrive
// intact (the arrival gate turns red; the owner of the step is who recorded it). Never throws.
export async function notifyShipment(orderId: string, shipment: { boxCount: number | null; condition: Condition }, stepOwner: string | null): Promise<void> {
  try {
    const [fact] = await orderFacts([orderId], "id");
    if (!fact) return;
    const { title, ...order } = fact;
    await notify({ kind: "shipment_received", ...order, title, boxes: shipment.boxCount, condition: conditionLabels[shipment.condition].toLowerCase() });
    if (shipment.condition !== "ok") {
      await notify({ kind: "gate_failed", ...order, gate: `arrived ${conditionLabels[shipment.condition].toLowerCase()}, condition review`, stepOwner });
    }
  } catch (error) {
    console.error(`[notifications] shipment_received: not scheduled (${error instanceof Error ? error.message : error})`);
  }
}

// A receipt confirmed with tubes missing or not intact (confirm_shipment_receipt): the order's client hears about it
// under the Shipment received row (and its lab cells), with the counts and the lab's note. Never throws.
export async function notifyReceiptDiscrepancy(orderCode: string, checkin: Checkin): Promise<void> {
  if (!checkin.missing && !checkin.notIntact) return;
  try {
    const [fact] = await orderFacts([orderCode]);
    if (!fact) return;
    await notify({ kind: "shipment_received", ...fact, boxes: null, condition: null, checkin });
  } catch (error) {
    console.error(`[notifications] shipment_received: receipt not scheduled (${error instanceof Error ? error.message : error})`);
  }
}

// The order's requester for an event that did not read it (a released dataset); null when it cannot be read.
export async function requesterOf(order: string, by: "code" | "id"): Promise<string | null> {
  try {
    return (await orderFacts([order], by))[0]?.requestedBy ?? null;
  } catch {
    return null;
  }
}
