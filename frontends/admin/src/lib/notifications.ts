// Email notifications (decision of 2026-11-10, migration 0028; the event x audience matrix of 2026-11-13, migration
// 0036): after each event below the Admin app server emails the people its matrix row names, through Resend's HTTP API.
// Pure and injectable: the rule, the audience, the log and the transport are passed in, so tests never reach Resend
// (the server wiring is data/notifications.ts).
//
// The matrix (admin.notification_rule, edited by a lab Owner or Admin on the Notifications page): one row per event,
// one cell per audience. Lab staff by lab role (Owner, Admin, Operator); the owner of the step (a failed gate: who
// recorded the step); the client's admins; the requester (the client member who asked for the order); every member of the
// order's client (0040, viewers too). The lab-only events never reach a client's people (0040). Everyone may still
// turn a kind off for themselves (no row in admin.notification_pref = on). Sending happens only with
// ADMIN_NOTIFY_ENABLED=true; ADMIN_NOTIFY_ALLOW (comma-separated email domains, or whole addresses for one mailbox
// each) limits who receives mail, on staging say;
// every recipient gets one log row: sent, failed or skipped, with why.
import { BASE_PATH } from "./base-path";
import type { View } from "./models";

// In the order the matrix shows them: the five pipeline events with a withdrawn dataset and a shared file after a
// released one (0085), then the 0028 requests, then the clinical workbook (0045).
export const notificationKinds = [
  "shipment_received", "gate_failed", "batch_acquired", "results_missing", "dataset_released", "dataset_withdrawn", "files_shared", "order_requested",
  "request_answered", "access_requested", "clinical_workbook_changed",
] as const;
export type NotificationKind = (typeof notificationKinds)[number];
export const isNotificationKind = (value: unknown): value is NotificationKind => notificationKinds.includes(value as NotificationKind);

// Written for the lab (lab wording, links to lab pages): no client cell, and no switch for a client's people (0040).
export const labOnlyKinds: readonly NotificationKind[] = ["order_requested", "gate_failed", "results_missing", "access_requested", "clinical_workbook_changed"];
const isLabOnly = (kind: NotificationKind) => labOnlyKinds.includes(kind);

// label: the person's own switch; event: the matrix row; views: who may have a switch for it (a client's people or lab
// staff), depending on the matrix's audiences.
export const kindInfo: Record<NotificationKind, { label: string; event: string; description: string; views: View[] }> = {
  shipment_received: { label: "A shipment is received", event: "Shipment received", description: "When the lab records the arrival of samples for an order, and when tubes are missing or not intact at the check-in.", views: ["staff", "client"] },
  gate_failed: { label: "A gate fails", event: "Gate failed", description: "When a step's check turns red: a shipment arrived not intact, or injections were recorded Failed in the run monitor.", views: ["staff"] },
  batch_acquired: { label: "A batch is acquired", event: "Batch acquired", description: "When a batch with an order's samples is marked acquired on the instrument.", views: ["staff", "client"] },
  results_missing: { label: "Results are late", event: "No results TXT N days after acquisition", description: "When an order is still waiting for its results TXT some days after it was acquired.", views: ["staff"] },
  dataset_released: { label: "A dataset is released", event: "Dataset released", description: "When the lab releases a dataset to a client.", views: ["staff", "client"] },
  dataset_withdrawn: { label: "A dataset is withdrawn", event: "Dataset withdrawn", description: "When the lab withdraws a released dataset, with its reason and whether the order's other files were hidden too.", views: ["staff", "client"] },
  files_shared: { label: "Files are shared", event: "Files shared with the client", description: "When the lab makes files visible to the client on an order: files shared within a few minutes go in one email, at most one an hour per order.", views: ["staff", "client"] },
  order_requested: { label: "A client requests an order", event: "Order requested", description: "When a client asks for a new order. You accept or decline it on the order.", views: ["staff"] },
  request_answered: { label: "My order request is answered", event: "Order request answered", description: "When the lab accepts or declines an order you asked for. A decline gives the lab's reason; an accept links to the shipping instructions.", views: ["staff", "client"] },
  access_requested: { label: "Someone requests access", event: "Access requested", description: "When someone asks for access on the public Request access page. A lab Owner or Admin answers it in People.", views: ["staff"] },
  clinical_workbook_changed: { label: "A clinical workbook changes", event: "Clinical workbook changed", description: "When the hourly sync applies a new version of a client's clinical workbook (listing the patients made complete and the conflicts it left for you), or cannot read it because the RTX browser must sign in again.", views: ["staff"] },
};
// The matrix's event label; the results check names its delay ("No results TXT 3 days after acquisition").
export const eventLabel = (kind: NotificationKind, days: number | null = null) =>
  kind === "results_missing" ? `No results TXT ${days ?? 3} ${(days ?? 3) === 1 ? "day" : "days"} after acquisition` : kindInfo[kind].event;

// ---------------------------------------------------------------- the matrix (admin.notification_rule)

export const ruleLabRoles = ["operator", "admin", "owner"] as const;
export type RuleLabRole = (typeof ruleLabRoles)[number];
export const ruleLabRoleNames: Record<RuleLabRole, string> = { operator: "Operator", admin: "Admin", owner: "Owner" };
export type NotificationRule = { kind: NotificationKind; labRoles: RuleLabRole[]; stepOwner: boolean; clientAdmin: boolean; requester: boolean; clientMembers: boolean; days: number | null };
export const DEFAULT_RESULTS_DAYS = 3;
const rule = (kind: NotificationKind, labRoles: RuleLabRole[], stepOwner: boolean, clientAdmin: boolean, requester: boolean, days: number | null = null, clientMembers = false): NotificationRule =>
  ({ kind, labRoles, stepOwner, clientAdmin, requester, clientMembers, days });
// The defaults of 0036 (the prototype's "Analyst" is the lab's Operator role), with 0040's Client members on for a
// released dataset (every member of the client, as before 0036).
export const defaultRules: Record<NotificationKind, NotificationRule> = {
  shipment_received: rule("shipment_received", ["admin"], false, true, true),
  gate_failed: rule("gate_failed", [], true, false, false),
  batch_acquired: rule("batch_acquired", ["operator"], false, false, true),
  results_missing: rule("results_missing", ["operator", "admin"], false, false, false, DEFAULT_RESULTS_DAYS),
  dataset_released: rule("dataset_released", ["operator"], false, true, true, null, true),
  // 0085: the release email's audience.
  dataset_withdrawn: rule("dataset_withdrawn", ["operator"], false, true, true, null, true),
  files_shared: rule("files_shared", ["operator"], false, true, true, null, true),
  order_requested: rule("order_requested", ["operator", "admin", "owner"], false, false, false),
  request_answered: rule("request_answered", [], false, false, true),
  access_requested: rule("access_requested", ["operator", "admin", "owner"], false, false, false),
  clinical_workbook_changed: rule("clinical_workbook_changed", ["operator", "admin"], false, false, false),
};
// Which cells a row may have: only a failed gate has a step owner; the lab-only events have no client cell (0040).
export const ruleAllows = (kind: NotificationKind) => ({ stepOwner: kind === "gate_failed", client: !isLabOnly(kind), days: kind === "results_missing" });

// The lab staff cell as the matrix writes it: "Operator, Admin", "owner of the step", or "—" when nobody.
export function labCell(value: NotificationRule): string {
  const names = ruleLabRoles.filter(role => value.labRoles.includes(role)).map(role => ruleLabRoleNames[role]);
  if (value.stepOwner) names.unshift(names.length ? "Owner of the step" : "owner of the step");
  return names.length ? names.join(", ") : "—";
}
// Every row of the matrix, the stored ones over the defaults, in display order.
export const matrixRows = (stored: readonly NotificationRule[]) =>
  notificationKinds.map(kind => stored.find(item => item.kind === kind) ?? defaultRules[kind]);

// A row as the database or the form gives it, checked like admin.set_notification_rule; null when it is not valid.
export function normalizeRule(input: { kind: unknown; labRoles: unknown; stepOwner: unknown; clientAdmin: unknown; requester: unknown; clientMembers?: unknown; days: unknown }): NotificationRule | null {
  if (!isNotificationKind(input.kind)) return null;
  const kind = input.kind;
  const allows = ruleAllows(kind);
  const roles = Array.isArray(input.labRoles) ? input.labRoles.map(String) : [];
  if (roles.some(role => !ruleLabRoles.includes(role as RuleLabRole))) return null;
  const labRoles = ruleLabRoles.filter(role => roles.includes(role));
  const stepOwner = input.stepOwner === true, clientAdmin = input.clientAdmin === true, requester = input.requester === true, clientMembers = input.clientMembers === true;
  if (stepOwner && !allows.stepOwner) return null;
  if (!allows.client && (clientAdmin || requester || clientMembers)) return null;
  const days = input.days === null || input.days === undefined || input.days === "" ? null : Number(input.days);
  if (allows.days !== (days !== null)) return null;
  if (days !== null && (!Number.isInteger(days) || days < 1 || days > 60)) return null;
  return { kind, labRoles, stepOwner, clientAdmin, requester, clientMembers, days };
}
// A row the example workspace stored, checked again: one saved before 0040 takes the new column's default, and one
// that 0040 no longer allows (a client cell on a lab-only event) falls back to the default row.
export const storedRule = (kind: NotificationKind, stored: Partial<NotificationRule> | null | undefined): NotificationRule =>
  (stored && normalizeRule({ ...defaultRules[kind], ...stored, kind })) || defaultRules[kind];

// The person's own switches, for their view: lab staff get a switch for every kind; a client's people for the kinds
// their client may hear about. A kind is on unless the person turned it off.
export const kindsFor = (view: View): NotificationKind[] => notificationKinds.filter(kind => kindInfo[kind].views.includes(view));
export const switchesFor = (view: View, off: readonly string[]) => kindsFor(view).map(kind => ({ kind, ...kindInfo[kind], enabled: !off.includes(kind) }));

// ---------------------------------------------------------------- events

// The order an event is about. requestedBy: admin.order.requested_by (the client member who asked; for an order the
// lab opened, the lab person, who is then no requester).
type OrderFacts = { orderId: string; code: string; clientId: string; clientName: string; requestedBy?: string | null };
// scope: an event about many orders (a batch) is sent once to the lab ("lab") and once per order to its client
// ("client"), so no client reads another client's order; an event about one order reaches both (no scope).
export type Scope = "lab" | "client";
// A receipt confirmed tube by tube with a discrepancy (confirm_shipment_receipt): sent under the Shipment received row.
export type Checkin = { expected: number; checkedIn: number; missing: number; notIntact: number; note: string | null };
export type NotificationEvent =
  | ({ kind: "request_answered"; title: string | null; accepted: boolean; reason: string | null } & OrderFacts & { requestedBy: string | null })
  | ({ kind: "dataset_released"; datasetId: string; version: number } & OrderFacts)
  // 0085 (risk 24): a released version withdrawn, with the lab's reason; filesHidden: the order's own files were hidden too.
  // 0086 (ASTR7): scope "lab" for a version the client's people may not read (not pseudonymised).
  | ({ kind: "dataset_withdrawn"; datasetId: string; version: number; reason: string; filesHidden: boolean; scope?: Scope } & OrderFacts)
  // 0085 (F12): files made visible to the client on an order (titles: the first 20; count: all of them).
  | ({ kind: "files_shared"; title: string | null; files: string[]; count: number } & OrderFacts)
  | ({ kind: "order_requested"; title: string | null } & OrderFacts)
  | { kind: "access_requested"; reference: string; fullName: string; organisation: string }
  | ({ kind: "shipment_received"; title: string | null; boxes: number | null; condition: string | null; checkin?: Checkin } & OrderFacts)
  | ({ kind: "gate_failed"; gate: string; stepOwner: string | null; scope?: Scope } & (OrderFacts | { orderId: null; code: string; clientId: null; clientName: null; requestedBy?: null }))
  | ({ kind: "batch_acquired"; batch: string; scope: Scope } & (OrderFacts | { orderId: null; code: string; clientId: null; clientName: null; requestedBy?: null; orders: string[] }))
  | ({ kind: "results_missing"; title: string | null; days: number; acquiredAt: string } & OrderFacts)
  // 0045-0047: the client's clinical metadata source (its hospital workbook); code is the client's name (the log's
  // reference). The hourly sync applied a new workbook: counts, the pseudonyms made complete and, per pseudonym, the
  // names of the fields left as they were (conflicts); never a workbook value. Or it could not read the workbook because
  // SharePoint refused the RTX browser's session.
  | ({ kind: "clinical_workbook_changed"; orderId: null; code: string; clientId: string; clientName: string; requestedBy?: null }
    // 0087 (ASTR9): built when sent from the outbox row's patient ids (at most 200 completed and 50 with conflicts, 12
    // field names each); completedMore and conflictsMore count the rest.
    & ({ sync: "applied"; patients: number; visits: number; times: number; completed: string[]; conflicts: { patient: string; fields: string[] }[]; completedMore?: number; conflictsMore?: number }
      | { sync: "session_refused" }));

// The client whose members may be recipients (admin.notification_audience's argument); none for an access request or
// for the lab's copy of a batch event.
export const eventClientId = (event: NotificationEvent): string | null => event.kind === "access_requested" ? null : event.clientId;

// A row of admin.notification_audience: active lab staff (labRole) and active members of the event's client
// (clientRole), with the kinds they turned off.
export type AudiencePerson = { userId: string; email: string; labRole: string | null; clientRole: string | null; off: readonly string[] };
export type Recipient = { userId: string; email: string; enabled: boolean };

// Who gets an email for the event under its matrix row, once each, with whether their own switch for it is on.
export function selectRecipients(event: NotificationEvent, people: readonly AudiencePerson[], row: NotificationRule = defaultRules[event.kind]): Recipient[] {
  const scope = "scope" in event ? event.scope : undefined;
  const requestedBy = event.kind === "access_requested" ? null : event.requestedBy ?? null;
  const stepOwner = event.kind === "gate_failed" ? event.stepOwner : null;
  const picked = (person: AudiencePerson) => {
    if (person.labRole && scope !== "client") {
      if (row.labRoles.includes(person.labRole as RuleLabRole)) return true;
      if (row.stepOwner && stepOwner && person.userId === stepOwner && person.labRole !== "member") return true;
    }
    if (person.clientRole && scope !== "lab" && event.kind !== "access_requested") {
      if (row.clientAdmin && person.clientRole === "client_admin") return true;
      if (row.requester && requestedBy && person.userId === requestedBy) return true;
      if (row.clientMembers) return true;
    }
    return false;
  };
  const out = new Map<string, Recipient>();
  for (const person of people) {
    const email = person.email.trim();
    if (!email || !picked(person) || out.has(person.userId)) continue;
    out.set(person.userId, { userId: person.userId, email, enabled: !person.off.includes(event.kind) });
  }
  return [...out.values()];
}

// ---------------------------------------------------------------- configuration (environment)

export const SENDER_NAME = "Lipidomics · Libreros Lab";
export const OFF_REASON = "Sending is off (ADMIN_NOTIFY_ENABLED is not true)";
// The example workspace sends nothing: every email it would send is logged as skipped with this reason.
export const DEMO_OFF_REASON = "Example workspace: no email is sent";
export type NotifyConfig = { send: boolean; offReason: string; allow: string[] | null; apiKey: string | null; from: string | null; origin: string | null };
type Env = Record<string, string | undefined>;

// ADMIN_MAIL_FROM is an address (lab@lipidomics.example.org), shown as from "Lipidomics · Libreros Lab"; a value that
// already names a sender ("Name <address>") is used as it is.
export function senderFrom(value: string | undefined): string | null {
  const from = value?.trim();
  if (!from) return null;
  return from.includes("<") ? from : `${SENDER_NAME} <${from}>`;
}
// ADMIN_PUBLIC_ORIGIN: the origin people open Admin on (https://lipidomics.example.org). Without it emails carry no link.
export function publicOrigin(value: string | undefined): string | null {
  const text = value?.trim();
  if (!text) return null;
  try {
    const url = new URL(text);
    return (url.protocol === "https:" || url.protocol === "http:") && url.origin !== "null" ? url.origin : null;
  } catch {
    return null;
  }
}
// The allowlist's entries: a domain ("lab.example.test", "@lab.example.test") lets every address of it through; a whole
// address ("desk@lab.example.test") lets that one mailbox through and no one else of its domain (F8: a test mailbox on
// staging, whose database also holds real people of common domains).
export function allowedDomains(value: string | undefined): string[] | null {
  const domains = (value ?? "").split(",").map(item => item.trim().toLowerCase().replace(/^@/, "")).filter(Boolean);
  return domains.length ? domains : null;
}
export const domainAllowed = (email: string, allow: readonly string[] | null) => {
  if (!allow) return true;
  const address = email.trim().toLowerCase();
  return allow.includes(address.slice(address.lastIndexOf("@") + 1)) || (address.includes("@") && allow.includes(address));
};

export function notifyConfig(env: Env = process.env): NotifyConfig {
  return {
    send: env.ADMIN_NOTIFY_ENABLED?.trim() === "true", offReason: OFF_REASON, allow: allowedDomains(env.ADMIN_NOTIFY_ALLOW),
    apiKey: env.RESEND_API_KEY?.trim() || null, from: senderFrom(env.ADMIN_MAIL_FROM), origin: publicOrigin(env.ADMIN_PUBLIC_ORIGIN),
  };
}

// ---------------------------------------------------------------- the email

export type Message = { subject: string; text: string; html: string };
export type Part = string | { href: string };

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch] as string);
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
const withTitle = (code: string, title: string | null) => title?.trim() ? `${code} (${oneLine(title)})` : code;

// Short, plain English; the same paragraphs as plain text and as simple HTML. Links open Admin on its public origin
// under the base path (/admin, /admin-staging).
export function buildMessage(event: NotificationEvent, origin: string | null, basePath: string = BASE_PATH): Message {
  const link = (path: string): Part[] => origin ? [{ href: `${origin}${basePath}${path}` }] : [];
  let subject: string;
  let body: Part[][];
  switch (event.kind) {
    case "request_answered":
      subject = `Your order request ${event.code} was ${event.accepted ? "accepted" : "declined"}`;
      body = event.accepted
        ? [[`The lab accepted your order request ${withTitle(event.code, event.title)} for ${event.clientName}.`],
          [origin ? "How and when to ship the samples is on the request:" : "How and when to ship the samples is on the request in Lipidomics Admin."], link(`/orders/${encodeURIComponent(event.code)}`)]
        : [[`The lab declined your order request ${withTitle(event.code, event.title)} for ${event.clientName}.`],
          [`The lab's reason: ${(event.reason ?? "").trim() || "none given"}`]];
      break;
    case "dataset_released":
      subject = `Dataset released: ${event.code} version ${event.version}`;
      body = [[`The lab released version ${event.version} of the dataset for order ${event.code} to ${event.clientName}.`],
        [origin ? "Open it in Lipidomics Admin:" : "Open it in Lipidomics Admin."], link(`/orders/${encodeURIComponent(event.code)}`)];
      break;
    case "dataset_withdrawn":
      subject = `Dataset withdrawn: ${event.code} version ${event.version}`;
      body = [[`The lab withdrew version ${event.version} of the dataset for order ${event.code} of ${event.clientName}. It can no longer be opened.`],
        [`The lab's reason: ${oneLine(event.reason ?? "") || "none given"}`],
        // 0086 (ASTR7): the choice hides the order's own files, those not part of a dataset version.
        event.filesHidden ? ["The order's own files (those not part of a dataset version) are hidden from the client as well, until the lab shares them again."] : [],
        [origin ? "See the order in Lipidomics Admin:" : "See the order in Lipidomics Admin."], link(`/orders/${encodeURIComponent(event.code)}`)];
      break;
    case "files_shared": {
      const more = event.count - event.files.length;
      subject = event.count === 1 ? `New file on ${event.code}` : `${event.count} new files on ${event.code}`;
      body = [[`The lab shared ${event.count === 1 ? "a file" : `${event.count} files`} on order ${withTitle(event.code, event.title)} of ${event.clientName}: `
        + `${event.files.map(oneLine).join(", ")}${more > 0 ? ` and ${more} more` : ""}.`],
        [origin ? "Open them on the order:" : "Open them on the order in Lipidomics Admin."], link(`/orders/${encodeURIComponent(event.code)}`)];
      break;
    }
    case "order_requested":
      subject = `New order request ${event.code} from ${oneLine(event.clientName)}`;
      body = [[`${event.clientName} asked for a new order: ${withTitle(event.code, event.title)}.`],
        [origin ? "Accept or decline it on the order:" : "Accept or decline it on the order in Lipidomics Admin."], link(`/orders/${encodeURIComponent(event.code)}`)];
      break;
    case "shipment_received":
      if (event.checkin) {
        const c = event.checkin;
        subject = `Receipt of ${event.code}: ${c.missing} ${c.missing === 1 ? "tube" : "tubes"} missing, ${c.notIntact} not intact`;
        body = [[`The lab checked in the samples of order ${withTitle(event.code, event.title)} for ${event.clientName}, tube by tube, and found a difference from your manifest.`],
          [`Tubes expected: ${c.expected}. Checked in: ${c.checkedIn}. Missing: ${c.missing}. Not intact: ${c.notIntact}.`],
          c.note?.trim() ? [`The lab's note: ${c.note.trim()}`] : [],
          [origin ? "See the receipt on your order:" : "See the receipt on your order in Lipidomics Admin."], link(`/orders/${encodeURIComponent(event.code)}`)];
        break;
      }
      subject = `Shipment received for ${event.code}`;
      body = [[`The lab received the samples for order ${withTitle(event.code, event.title)} of ${event.clientName}${event.boxes ? ` (${event.boxes} ${event.boxes === 1 ? "box" : "boxes"})` : ""}${event.condition ? `, ${event.condition}` : ""}.`],
        [origin ? "Follow the order in Lipidomics Admin:" : "Follow the order in Lipidomics Admin."], link(`/orders/${encodeURIComponent(event.code)}`)];
      break;
    case "gate_failed":
      subject = `Gate failed: ${event.code}`;
      body = [[event.clientName ? `A check failed on order ${event.code} of ${event.clientName}: ${oneLine(event.gate)}.` : `A check failed on ${event.code}: ${oneLine(event.gate)}.`],
        [origin ? "See what needs review:" : "See what needs review in Lipidomics Admin."], link(event.orderId ? `/orders/${encodeURIComponent(event.code)}` : `/batch-run/${encodeURIComponent(event.code)}#monitor`)];
      break;
    case "batch_acquired":
      subject = event.orderId ? `Samples of ${event.code} acquired` : `Batch acquired: ${event.batch}`;
      body = event.orderId
        ? [[`The samples of order ${event.code} for ${event.clientName} were acquired on the instrument (batch ${event.batch}). Processing the results comes next.`],
          [origin ? "Follow the order in Lipidomics Admin:" : "Follow the order in Lipidomics Admin."], link(`/orders/${encodeURIComponent(event.code)}`)]
        : [[`Batch ${event.batch} was marked acquired${"orders" in event && event.orders.length ? `, with orders ${event.orders.join(", ")}` : ""}. Its results TXT is next.`],
          [origin ? "Open the batch:" : "Open the batch in Lipidomics Admin."], link(`/batch-run/${encodeURIComponent(event.batch)}`)];
      break;
    case "results_missing":
      subject = `No results TXT for ${event.code} after ${event.days} ${event.days === 1 ? "day" : "days"}`;
      body = [[`Order ${withTitle(event.code, event.title)} of ${event.clientName} was acquired ${event.days} or more ${event.days === 1 ? "day" : "days"} ago and has no accepted results TXT yet.`],
        [origin ? "Ingest the results:" : "Ingest the results in Lipidomics Admin."], link("/ingest-results")];
      break;
    case "clinical_workbook_changed":
      if (event.sync === "session_refused") {
        subject = "Clinical workbook: sign in again in the RTX browser";
        body = [[`The hourly sync could not read the clinical workbook of ${event.clientName}: SharePoint refused the session of the browser on the RTX.`],
          ["Sign in again in the RTX browser (the Chrome window kept open for the workbook). The next hourly run reads it; until then, the workbook can be uploaded on the client's clinical page."],
          [origin ? "The client's clinical page:" : "The client's clinical page is in Lipidomics Admin."], link(`/clients/${encodeURIComponent(event.clientId)}/clinical`)];
        break;
      }
      subject = `Clinical workbook synced for ${oneLine(event.clientName)}`;
      body = [[`The hourly sync read a new version of the clinical workbook of ${event.clientName} and applied what did not conflict: `
        + `${event.patients} ${event.patients === 1 ? "patient" : "patients"} updated, ${event.visits} ${event.visits === 1 ? "visit got its" : "visits got their"} day, ${event.times} ${event.times === 1 ? "collection time" : "collection times"} set.`]];
      const more = (n: number | undefined) => n && n > 0 ? `, and ${n} more` : "";
      if (event.completed.length) body.push([`Now complete: ${event.completed.map(oneLine).join(", ")}${more(event.completedMore)}.`]);
      if (event.conflicts.length || (event.conflictsMore ?? 0) > 0) body.push([`Not applied, for you to decide (two different values in the workbook, or a value already stored): ${event.conflicts.map(item => `${oneLine(item.patient)} (${item.fields.map(oneLine).join(", ")})`).join("; ")}${more(event.conflictsMore)}.`]);
      body.push([origin ? "The client's clinical page:" : "The client's clinical page is in Lipidomics Admin."], link(`/clients/${encodeURIComponent(event.clientId)}/clinical`));
      break;
    case "access_requested":
      subject = `New access request ${event.reference}`;
      body = [[`${oneLine(event.fullName)} (${oneLine(event.organisation)}) asked for access to Lipidomics Admin. Reference ${event.reference}.`],
        [origin ? "A lab Owner or Admin approves or declines it in People:" : "A lab Owner or Admin approves or declines it in People, in Lipidomics Admin."], link("/people")];
      break;
  }
  const footer: Part[][] = [[SENDER_NAME], [origin ? "You can turn these emails off under Notifications:" : "You can turn these emails off under Notifications in Lipidomics Admin."], link("/notifications")];
  return renderMessage(subject, [...body, ...footer]);
}

// The same paragraphs as plain text and as simple HTML (links written out); empty paragraphs are dropped.
export function renderMessage(subject: string, paragraphs: Part[][], greeting = "Hello,"): Message {
  const kept = paragraphs.filter(parts => parts.length > 0);
  const text = kept.map(parts => parts.map(part => typeof part === "string" ? part : part.href).join("")).join("\n\n");
  const html = kept.map(parts => `<p>${parts.map(part => typeof part === "string" ? escapeHtml(part) : `<a href="${escapeHtml(part.href)}">${escapeHtml(part.href)}</a>`).join("")}</p>`).join("\n");
  return { subject: oneLine(subject).slice(0, 300), text: `${greeting}\n\n${text}\n`, html: `<p>${escapeHtml(greeting)}</p>\n${html}\n` };
}

// ---------------------------------------------------------------- delivery and the log

// idempotencyKey (0085): "<outbox row>:<user>", sent as Resend's Idempotency-Key header, so a retry of an email the
// provider already accepted is answered without sending it again (Resend keeps a key 24 hours).
export type Mail = { from: string; to: string; subject: string; text: string; html: string; idempotencyKey?: string };
// Sends one email; throws with a short reason when it was not accepted.
export type Transport = (mail: Mail) => Promise<void>;
export type LogStatus = "sent" | "failed" | "skipped";
// The log also records the account emails (0029), which have no switch: an invitation (to an email with no account
// yet, so no user) and an activation email; 0069 (risk 34): the email to a declined access requester (no account either).
export type LogKind = NotificationKind | "invitation" | "activation" | "access_declined";
export const logKindLabels: Record<LogKind, string> = {
  ...Object.fromEntries(notificationKinds.map(kind => [kind, kindInfo[kind].label])) as Record<NotificationKind, string>,
  invitation: "Invitation", activation: "Activation email", access_declined: "Access request declined",
};
export type LogEntry = {
  kind: LogKind; userId: string | null; email: string; subject: string; status: LogStatus; error: string | null;
  clientId: string | null; orderId: string | null; datasetId: string | null; reference: string | null;
};

const RESEND_URL = "https://api.resend.com/emails";
export const SEND_TIMEOUT_MS = 5000;
// Resend accepts 2 requests a second by default, so emails of one event go one after the other with this gap.
export const SEND_GAP_MS = 600;
// Every address in a text becomes "[address removed]" (review ASTR2, 0076; round 2, 0077): also a quoted local part
// ("x"@example.test), a plus address, a non-ASCII one and a full-width or small at sign. The log keeps a subject and an
// error longer than an address may be kept (12 months). The same pattern as admin.notification_text_clean (0077), which
// also cleans every new row and the old ones.
export const ADDRESS_REMOVED = "[address removed]";
const ADDRESS = /(?:"[^"\r\n]*"|[^\s@＠﹫<>()",]+)[@＠﹫][^\s@＠﹫<>()",]+/gu;
export const withoutAddresses = (text: string): string => text.replace(ADDRESS, ADDRESS_REMOVED);
// A delivery error is one of these controlled texts (round 2, ASTR2): never a provider's or an exception's own words.
export const SEND_TIMEOUT_ERROR = `No answer from Resend within ${SEND_TIMEOUT_MS / 1000} s`;
export const SEND_FAILED = "Sending failed";
// 0086 (ASTR17): Resend answered 409 invalid_idempotent_request: the key was already used within 24 hours by a request
// with another body (an earlier attempt of this email, accepted, then the address or text changed): nothing is sent
// again. 0087 (ASTR17, round 2): a 409 concurrent_idempotent_requests (the first request is still in flight and may
// still fail) or any other 409 is a failed send, retried later with the same key.
export const ALREADY_ACCEPTED = "Already accepted by Resend under this idempotency key";
export const ACTIVATION_LINK_FAILED = "The activation link could not be created";
const CONTROLLED_ERRORS = new Set([OFF_REASON, DEMO_OFF_REASON, "Not on ADMIN_NOTIFY_ALLOW", "RESEND_API_KEY or ADMIN_MAIL_FROM is not set",
  "Turned off by the recipient", SEND_TIMEOUT_ERROR, SEND_FAILED, ALREADY_ACCEPTED, ACTIVATION_LINK_FAILED, "ADMIN_PUBLIC_ORIGIN is not set, so the email would have no link"]);
// The error as the log keeps it: a controlled text as it is, "Resend answered <status>" (without what followed), or
// SEND_FAILED for anything else.
export function loggedError(error: string): string {
  if (CONTROLLED_ERRORS.has(error)) return error;
  const resend = /^Resend answered ([1-5][0-9]{2})(?![0-9])/.exec(error);
  if (resend) return `Resend answered ${resend[1]}`;
  if (error.startsWith(`${ACTIVATION_LINK_FAILED}:`)) return ACTIVATION_LINK_FAILED;
  return SEND_FAILED;
}
// The subject as the log keeps it: the subject of order_requested carries the client's free name (ASTR13).
export const loggedSubject = (subject: string): string => withoutAddresses(subject).slice(0, 300);
const reasonOf = (error: unknown) => {
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) return SEND_TIMEOUT_ERROR;
  return error instanceof Error ? loggedError(error.message) : SEND_FAILED;
};

export class IdempotencyConflict extends Error {
  constructor() { super(ALREADY_ACCEPTED); this.name = "IdempotencyConflict"; }
}

// Resend's error name (https://resend.com/docs/api-reference/errors), or null when the body is not its JSON.
async function resendErrorName(response: Response): Promise<string | null> {
  try {
    const body = await response.json() as { name?: unknown };
    return typeof body?.name === "string" ? body.name : null;
  } catch {
    return null;
  }
}

// POST https://api.resend.com/emails with the API key; no SDK. fetchImpl is injected by tests.
export function resendTransport(apiKey: string, fetchImpl: typeof fetch = fetch, timeoutMs = SEND_TIMEOUT_MS): Transport {
  return async mail => {
    const response = await fetchImpl(RESEND_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", ...(mail.idempotencyKey ? { "Idempotency-Key": mail.idempotencyKey } : {}) },
      body: JSON.stringify({ from: mail.from, to: [mail.to], subject: mail.subject, text: mail.text, html: mail.html }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.ok) return;
    if (response.status === 409 && mail.idempotencyKey && await resendErrorName(response) === "invalid_idempotent_request") throw new IdempotencyConflict();
    // The status only: Resend's own message often repeats the recipient (ASTR2).
    throw new Error(`Resend answered ${response.status}`);
  };
}

const related = (event: NotificationEvent) => ({
  clientId: event.kind === "access_requested" ? null : event.clientId,
  orderId: event.kind === "access_requested" ? null : event.orderId,
  datasetId: event.kind === "dataset_released" || event.kind === "dataset_withdrawn" ? event.datasetId : null,
  // 0086 (ASTR13): a clinical workbook's reference is its client id, never the client's free name.
  reference: (event.kind === "access_requested" ? event.reference : event.kind === "clinical_workbook_changed" ? event.clientId : event.code).slice(0, 40),
});
const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

// Why an email to this address would not go out with this configuration (skipped: sending off, not on the allowlist;
// failed: no key or sender), or null when it can be sent.
export function blocked(email: string, config: NotifyConfig): { status: "skipped" | "failed"; error: string } | null {
  if (!config.send) return { status: "skipped", error: config.offReason };
  if (!domainAllowed(email, config.allow)) return { status: "skipped", error: "Not on ADMIN_NOTIFY_ALLOW" };
  if (!config.apiKey || !config.from) return { status: "failed", error: "RESEND_API_KEY or ADMIN_MAIL_FROM is not set" };
  return null;
}

// One email, after blocked() said yes: sent, or failed with a short reason (skipped when the provider already holds
// its idempotency key). Never throws.
export async function sendOne(to: string, message: Message, config: NotifyConfig, transport: Transport, idempotencyKey?: string): Promise<{ status: "sent" | "failed" | "skipped"; error: string | null }> {
  try {
    await transport({ from: config.from as string, to, subject: message.subject, text: message.text, html: message.html, ...(idempotencyKey ? { idempotencyKey } : {}) });
    return { status: "sent", error: null };
  } catch (error) {
    if (error instanceof IdempotencyConflict) return { status: "skipped", error: ALREADY_ACCEPTED };
    return { status: "failed", error: reasonOf(error) };
  }
}

// One log entry per recipient. Turned off, sending off and outside the allowlist are skipped (in that order); a
// missing key or sender, a refusal or a timeout is failed. Never throws.
export async function deliver(event: NotificationEvent, recipients: readonly Recipient[], deps: { config: NotifyConfig; transport: Transport; pause?: (ms: number) => Promise<void> }): Promise<LogEntry[]> {
  const { config, transport, pause = wait } = deps;
  const message = buildMessage(event, config.origin);
  const entries: LogEntry[] = [];
  let sent = 0;
  for (const recipient of recipients) {
    const entry = { kind: event.kind, userId: recipient.userId, email: recipient.email, subject: message.subject, ...related(event) };
    if (!recipient.enabled) { entries.push({ ...entry, status: "skipped", error: "Turned off by the recipient" }); continue; }
    const stop = blocked(recipient.email, config);
    if (stop) { entries.push({ ...entry, ...stop }); continue; }
    if (sent++ > 0) await pause(SEND_GAP_MS);
    entries.push({ ...entry, ...await sendOne(recipient.email, message, config, transport) });
  }
  return entries;
}

export type NotifyDeps = {
  // The event's matrix row (admin.notification_rule); without it, the 0036 defaults.
  rule?: (kind: NotificationKind) => Promise<NotificationRule>;
  audience: (clientId: string | null) => Promise<AudiencePerson[]>;
  log: (entries: LogEntry[]) => Promise<void>;
  config: NotifyConfig;
  transport: Transport;
  pause?: (ms: number) => Promise<void>;
  report?: (message: string) => void;
};

// The whole step after an event: audience → recipients → send → log. A failure anywhere is reported (without any
// address) and never thrown, so the person's action is never failed by an email.
export async function runNotification(event: NotificationEvent, deps: NotifyDeps): Promise<LogEntry[]> {
  return (await runNotificationOutcome(event, deps)).entries;
}

// The same, saying whether the event is done with (0040, the results check): done only when at least one email was
// actually sent (with some sent and some failed it is done, so nobody gets the email twice). Skipped-only (sending off,
// not on the allowlist, turned off), nobody to email, every send failed, or the rule or audience not read: not done, so
// the reminder stays due and a later run, once its 15-minute claim runs out, tries again (risk 35, 2026-12-08). With
// sending off on the server the results check does not even claim (data/notifications.ts runResultsMissingCheck), so
// the append-only log gets no skipped rows from it (ASTR3).
export const reminderSent = (entries: readonly Pick<LogEntry, "status">[]) => entries.some(entry => entry.status === "sent");
export async function runNotificationOutcome(event: NotificationEvent, deps: NotifyDeps): Promise<{ entries: LogEntry[]; done: boolean }> {
  const report = deps.report ?? (message => console.error(message));
  try {
    const row = deps.rule ? await deps.rule(event.kind) : defaultRules[event.kind];
    const recipients = selectRecipients(event, await deps.audience(eventClientId(event)), row);
    if (!recipients.length) return { entries: [], done: false };
    const entries = await deliver(event, recipients, deps);
    try {
      await deps.log(entries);
    } catch (error) {
      report(`[notifications] ${event.kind}: the send log could not be written (${error instanceof Error ? error.message : error})`);
    }
    return { entries, done: reminderSent(entries) };
  } catch (error) {
    report(`[notifications] ${event.kind}: nothing sent (${error instanceof Error ? error.message : error})`);
    return { entries: [], done: false };
  }
}

// ---------------------------------------------------------------- the outbox (0085, risk 9)

// A row of admin.notification_outbox as admin.take_notification_outbox_row (0087, 0088) hands it out: reserved for 15 minutes for
// this worker (claimToken, claimedUntil: epoch ms), its event built from the database's rows at that moment, with the
// recipients already logged sent or skipped for it (doneUsers), and its logical identity (idemKey: the event's key, a
// results reminder's order, else the row's id), which a row recreated for the same event keeps (ASTR17, round 2).
export type OutboxRow = { id: string; kind: NotificationKind; event: NotificationEvent; attempts: number; claimToken: string; claimedUntil: number; doneUsers: readonly string[]; idemKey: string };
// Resend's Idempotency-Key: the row's logical identity and the person (1 to 256 characters).
export const idempotencyKey = (identity: string, userId: string) => `${identity}:${userId}`.slice(0, 256);
// 0086 (ASTR5): the audience is read a page of people at a time, by user id.
export const AUDIENCE_PAGE = 200;
// 0086 (ASTR15): no email is started with less than this left on the reservation (the database checks the same).
export const HOLD_MARGIN_MS = 60_000;
// admin.notification_outbox_person (0087), right before each email: held false (the reservation no longer holds for a
// minute), fresh false (the event built now is no longer the one taken: a file hidden, a dataset withdrawn, a clinical
// session no longer refused; ASTR6, ASTR21), else the matrix row in force (null: the default; ASTR5) and the person as
// the audience has them now (no row: no longer in it).
export type HeldRecipient = { held: false } | { held: true; fresh: false } | { held: true; fresh: true; rule: NotificationRule | null; rows: AudiencePerson[] };
export type OutboxDeps = Omit<NotifyDeps, "log" | "pause" | "audience"> & {
  // admin.notification_audience_page: the people after `after` (AUDIENCE_PAGE of them, every row of each), by user id.
  audiencePage: (clientId: string | null, after: string | null) => Promise<AudiencePerson[]>;
  // admin.notification_outbox_person: see HeldRecipient.
  recipient: (row: OutboxRow, clientId: string | null, userId: string) => Promise<HeldRecipient>;
  // Writes one recipient's log row with the outbox row's id; "duplicate" when that person already has a sent or skipped
  // row for it (another worker logged it first). Throws when it could not be written.
  record: (entry: LogEntry, outboxId: string) => Promise<"recorded" | "duplicate">;
  // Called before each email that is actually sent (the worker keeps Resend's pace across rows).
  paced?: () => Promise<void>;
  now?: () => number;
  // The run's end (epoch ms, ASTR15): no email starts after it; the row is given back.
  deadline?: number;
};
// What the worker asks admin.close_notification_outbox to do with the row: done; retry later (a send or log row
// failed, or the audience could not be read); postpone (a results reminder while sending is off on this server: the
// attempt is given back and nothing is logged, ASTR3); release (the reservation no longer holds, or the run is out of
// time: stop at once, the attempt given back, ASTR15); stale (the event changed under the worker: the row is given back,
// attempt included, and the next take builds it again or cancels it; ASTR6, ASTR21).
export type OutboxResult = "done" | "retry" | "postpone" | "release" | "stale";

// One outbox row: its matrix row as it is now, the audience a page at a time, each recipient read again right before
// their email (still in the audience, their address, their switch) while the reservation holds, sent with its
// idempotency key and logged right after its send (so a stop loses at most the log row of the email in flight, and the
// provider answers its retry without sending). Never throws; reports without any address.
export async function runOutboxRow(row: OutboxRow, deps: OutboxDeps): Promise<{ entries: LogEntry[]; result: OutboxResult }> {
  const report = deps.report ?? (message => console.error(message));
  const now = deps.now ?? Date.now;
  const event = row.event;
  const entries: LogEntry[] = [];
  if (event.kind === "results_missing" && !deps.config.send) return { entries, result: "postpone" };
  const clientId = eventClientId(event);
  let matrixRow: NotificationRule;
  try {
    matrixRow = deps.rule ? await deps.rule(event.kind) : defaultRules[event.kind];
  } catch (error) {
    report(`[notifications] ${event.kind}: nothing sent (${error instanceof Error ? error.message : error})`);
    return { entries, result: "retry" };
  }
  const message = buildMessage(event, deps.config.origin);
  let done = true;
  let after: string | null = null;
  for (;;) {
    let page: AudiencePerson[];
    try {
      page = await deps.audiencePage(clientId, after);
    } catch (error) {
      report(`[notifications] ${event.kind}: the audience could not be read (${error instanceof Error ? error.message : error})`);
      return { entries, result: "retry" };
    }
    const users = [...new Set(page.map(person => person.userId))];
    for (const candidate of selectRecipients(event, page, matrixRow).filter(person => !row.doneUsers.includes(person.userId))) {
      const outOfTime = () => now() > row.claimedUntil - HOLD_MARGIN_MS || (deps.deadline !== undefined && now() > deps.deadline);
      if (outOfTime()) return { entries, result: "release" };
      // Resend's pace first, then everything is checked again after the wait (ASTR15, round 2).
      await deps.paced?.();
      if (outOfTime()) return { entries, result: "release" };
      let current: Recipient | undefined;
      try {
        const taken = await deps.recipient(row, clientId, candidate.userId);
        if (!taken.held) return { entries, result: "release" };
        if (!taken.fresh) return { entries, result: "stale" };
        // The matrix row in force with this person (ASTR5, round 2): a rule changed during the run applies at once.
        current = selectRecipients(event, taken.rows, taken.rule ?? defaultRules[event.kind])[0];
      } catch (error) {
        done = false;
        report(`[notifications] ${event.kind}: a recipient could not be read again (${error instanceof Error ? error.message : error})`);
        continue;
      }
      if (!current) continue; // no longer in the audience, without an address, or no longer named by the matrix
      const base = { kind: event.kind, userId: current.userId, email: current.email, subject: message.subject, ...related(event) };
      let outcome: Pick<LogEntry, "status" | "error">;
      const stop = current.enabled ? blocked(current.email, deps.config) : { status: "skipped" as const, error: "Turned off by the recipient" };
      if (stop) outcome = stop;
      else outcome = await sendOne(current.email, message, deps.config, deps.transport, idempotencyKey(row.idemKey, current.userId));
      const entry: LogEntry = { ...base, ...outcome };
      entries.push(entry);
      if (entry.status === "failed") done = false;
      try {
        await deps.record(entry, row.id);
      } catch (error) {
        done = false;
        report(`[notifications] ${event.kind}: the send log could not be written (${error instanceof Error ? error.message : error})`);
      }
    }
    if (users.length < AUDIENCE_PAGE) break;
    after = users[users.length - 1];
  }
  return { entries, result: done ? "done" : "retry" };
}
