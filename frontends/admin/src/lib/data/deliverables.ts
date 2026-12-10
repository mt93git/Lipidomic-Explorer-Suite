import "server-only";
import { createHash } from "node:crypto";
import { demoOrders } from "../demo";
import {
  addResult, clientMaySee, deliverablePath, demoVersionLive, downloadDecision, forClient, type CheckedUpload, type ClientDeliverable, type Deliverable, type DeliverableKind,
} from "../deliverables";
import { getEnvironment } from "../environment";
import { currentReleased } from "../release";
import { labRoleKey } from "../roles";
import { applyDemoState } from "../samples-demo";
import { DataError } from "../samples";
import { getAppSession, requireWorkspace } from "../session";
import { createAdminClient } from "../supabase/server";
import { createServiceClient } from "../supabase/service";
import { readDemoDeliverables, readDemoState, writeDemoDeliverables, type DemoDeliverable } from "./demo-store";
import { notify, orderFacts } from "./notifications";
import { uploadThenRecord } from "./upload-then-record";

// Deliverables (0021). Live mode works with the signed-in user's own token only: the lab writer uploads to admin-files
// and calls add_deliverable / set_deliverable_visibility / retire_deliverable; a client reads the rows RLS lets them
// read, and a file's bytes only through the download route (0063: no direct Storage access for clients). Demo mode keeps the files of this browser in
// the demo store (memory), 5 MB each at most.
const BUCKET = "admin-files";
export const DEMO_MAX_BYTES = 5 * 1024 * 1024;
const DEMO_MAX_FILES = 40;
const live = () => !getEnvironment().mock;
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

async function db() {
  const client = await createAdminClient();
  if (!client) throw new DataError("Your session is not available. Sign in again.");
  return client;
}

type Row = {
  id: string; order_id: string; client_id: string; dataset_id: string | null; title: string; kind: DeliverableKind; file_name: string; content_type: string;
  size_bytes: number | string; sha256: string; storage_path: string; visible_to_client: boolean; added_at: string; added_by: string | null;
  archived_at: string | null; archived_reason: string | null; confirmed_at?: string | null;
};
const rowSelect = "id, order_id, client_id, dataset_id, title, kind, file_name, content_type, size_bytes, sha256, storage_path, visible_to_client, added_at, added_by, archived_at, archived_reason, confirmed_at";
// pseudonymised: the versions built with pseudonyms (0058's admin.dataset_privacy, lab staff read it); undefined: not known.
const fromRow = (row: Row, orderCode: string, versions: Map<string, number>, pseudonymised?: Set<string>): Deliverable => ({
  id: row.id, orderCode, clientId: row.client_id, datasetVersion: row.dataset_id ? versions.get(row.dataset_id) ?? null : null, title: row.title, kind: row.kind,
  fileName: row.file_name, contentType: row.content_type, sizeBytes: Number(row.size_bytes), sha256: row.sha256, storagePath: row.storage_path,
  visibleToClient: row.visible_to_client, addedAt: row.added_at, addedBy: row.added_by, retiredAt: row.archived_at, retiredReason: row.archived_reason,
  confirmedAt: row.confirmed_at ?? null, versionPseudonymised: row.dataset_id && pseudonymised ? pseudonymised.has(row.dataset_id) : null,
});

// The order a deliverable is added to: its id, client, whether it takes files, and its current released dataset (with
// whether it was built with pseudonyms, 0058); pseudonymised: every version of the order built with them. released
// (revisión u21, hallazgo 5): cada versión publicada y no archivada del pedido, por id, para la copia automática que nombra
// su propia versión.
type Version = { id: string; version: number; pseudonymised: boolean };
type Target = { id: string; clientId: string; code: string; open: boolean; dataset: Version | null; versions: Map<string, number>; pseudonymised: Set<string>; released: Map<string, Version> };
async function target(code: string): Promise<Target | null> {
  if (!live()) {
    const state = await readDemoState();
    const order = applyDemoState(demoOrders, state).find(item => item.code === code);
    if (!order) return null;
    // The demo's versions are built with pseudonyms. A3-17: el número de la versión vigente sale del registro del demo
    // (las versiones de ejemplo sembradas, sin registro, son la v1).
    const current = order.released && !order.retired ? order.currentDatasetId : undefined;
    const version = (state.datasets ?? []).find(item => item.id === current)?.version ?? 1;
    const dataset = current ? { id: current, version, pseudonymised: true } : null;
    const live = (state.datasets ?? []).filter(item => item.orderCode === code && item.status === "released" && !item.archivedAt)
      .map(item => ({ id: item.id, version: item.version, pseudonymised: true }));
    const released = new Map([...(dataset ? [dataset] : []), ...live].map(item => [item.id, item]));
    return { id: order.code, clientId: order.clientId, code: order.code, open: (order.request?.status ?? "accepted") === "accepted", dataset,
      versions: new Map(dataset ? [[dataset.id, dataset.version]] : []), pseudonymised: new Set(dataset ? [dataset.id] : []), released };
  }
  const { data, error } = await (await db()).schema("admin").from("order")
    .select("id, client_id, code, review, archived_at, dataset(id, version, status, archived_at)").eq("code", code).maybeSingle();
  if (error) throw new DataError(`The order could not be read: ${error.message}`);
  if (!data) return null;
  const row = data as unknown as { id: string; client_id: string; code: string; review: string; archived_at: string | null; dataset: { id: string; version: number; status: string; archived_at: string | null }[] | null };
  const datasets = row.dataset ?? [];
  // A3-17: con dos versiones publicadas a la vez (antes de marcar la anterior como superseded), la vigente es la última
  // (revisión u21: la misma regla que las fichas del pedido, currentReleased).
  const current = currentReleased(datasets);
  const privacy = datasets.length ? await (await db()).schema("admin").from("dataset_privacy").select("dataset_id, pseudonymised").in("dataset_id", datasets.map(item => item.id)) : { data: [], error: null };
  if (privacy.error) throw new DataError(`The order could not be read: ${privacy.error.message}`);
  const pseudonymised = new Set(((privacy.data ?? []) as { dataset_id: string; pseudonymised: boolean }[]).filter(item => item.pseudonymised).map(item => item.dataset_id));
  const version = (item: { id: string; version: number }): Version => ({ id: item.id, version: item.version, pseudonymised: pseudonymised.has(item.id) });
  return { id: row.id, clientId: row.client_id, code: row.code, open: !row.archived_at && row.review === "accepted",
    dataset: current ? version(current) : null, versions: new Map(datasets.map(item => [item.id, item.version])), pseudonymised,
    released: new Map(datasets.filter(item => item.status === "released" && !item.archived_at).map(item => [item.id, version(item)])) };
}

async function requireLabWriter() {
  const session = await requireWorkspace("staff");
  const role = labRoleKey(session.role);
  if (role !== "owner" && role !== "admin" && role !== "operator") throw new DataError("Only lab Owner, Admin or Operator may change deliverables.");
  return session;
}

// ---------------------------------------------------------------- reads

// 0062 en el demo: los archivos del demo con versionLive puesto (demoVersionLive), para las lecturas del cliente.
async function demoClientItems(): Promise<DemoDeliverable[]> {
  const state = await readDemoState();
  const orders = new Map(applyDemoState(demoOrders, state).map(order => [order.code, order]));
  return ((await readDemoDeliverables()) ?? []).map(item => ({ ...item, versionLive: demoVersionLive(item, state.datasets ?? [], orders.get(item.orderCode)) }));
}

const withoutBytes = (item: DemoDeliverable): Deliverable => {
  const copy: Partial<DemoDeliverable> = { ...item };
  delete copy.data;
  return copy as Deliverable;
};

// The lab's list for an order: every deliverable, retired ones last.
export async function listOrderDeliverables(code: string): Promise<{ items: Deliverable[]; dataset: Target["dataset"]; open: boolean }> {
  await requireWorkspace("staff");
  const order = await target(code);
  if (!order) return { items: [], dataset: null, open: false };
  let items: Deliverable[];
  if (!live()) {
    items = ((await readDemoDeliverables()) ?? []).filter(item => item.orderCode === code).map(withoutBytes);
  } else {
    const { data, error } = await (await db()).schema("admin").from("deliverable").select(rowSelect).eq("order_id", order.id).order("added_at", { ascending: false });
    if (error) throw new DataError(`Deliverables could not be read: ${error.message}`);
    items = ((data ?? []) as unknown as Row[]).map(row => fromRow(row, code, order.versions, order.pseudonymised));
  }
  items.sort((a, b) => Number(Boolean(a.retiredAt)) - Number(Boolean(b.retiredAt)) || b.addedAt.localeCompare(a.addedAt));
  return { items, dataset: order.dataset, open: order.open };
}

// A client's list for one of its orders: only live, visible deliverables (RLS in live mode, the same rule in demo).
export async function listClientDeliverables(code: string, clientIds: string[]): Promise<ClientDeliverable[]> {
  if (!clientIds.length) return [];
  if (!live()) {
    return (await demoClientItems()).filter(item => item.orderCode === code && clientIds.includes(item.clientId) && clientMaySee(item))
      .sort((a, b) => b.addedAt.localeCompare(a.addedAt)).map(forClient);
  }
  const client = (await db()).schema("admin");
  const order = await client.from("order").select("id").eq("code", code).in("client_id", clientIds).maybeSingle();
  if (order.error) throw new DataError(`The order could not be read: ${order.error.message}`);
  if (!order.data) return [];
  const { data, error } = await client.from("deliverable").select("id, title, kind, file_name, content_type, size_bytes, added_at")
    .eq("order_id", (order.data as { id: string }).id).order("added_at", { ascending: false });
  if (error) throw new DataError(`Your files could not be read: ${error.message}`);
  return ((data ?? []) as { id: string; title: string; kind: DeliverableKind; file_name: string; content_type: string; size_bytes: number | string; added_at: string }[])
    .map(row => ({ id: row.id, title: row.title, kind: row.kind, fileName: row.file_name, contentType: row.content_type, sizeBytes: Number(row.size_bytes), addedAt: row.added_at }));
}

// Client home's Datasets rows: how many files the client sees, by order code (the same read rule as above).
export async function countClientDeliverables(clientId: string): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  const add = (code: string) => counts.set(code, (counts.get(code) ?? 0) + 1);
  if (!live()) {
    for (const item of await demoClientItems()) if (item.clientId === clientId && clientMaySee(item)) add(item.orderCode);
    return counts;
  }
  const client = (await db()).schema("admin");
  const { data, error } = await client.from("deliverable").select("order_id").eq("client_id", clientId);
  if (error) throw new DataError(`Your files could not be read: ${error.message}`);
  const orderIds = [...new Set(((data ?? []) as { order_id: string }[]).map(row => row.order_id))];
  if (!orderIds.length) return counts;
  const orders = await client.from("order").select("id, code").in("id", orderIds);
  if (orders.error) throw new DataError(`Your orders could not be read: ${orders.error.message}`);
  const codes = new Map(((orders.data ?? []) as { id: string; code: string }[]).map(row => [row.id, row.code]));
  for (const row of (data ?? []) as { order_id: string }[]) { const code = codes.get(row.order_id); if (code) add(code); }
  return counts;
}

// Client detail's Documents card (lab staff): the client's current deliverables across its orders, newest first; retired
// ones stay out. visibleToClient says whether the client can read each one yet.
export type ClientDocument = { id: string; orderCode: string; title: string; kind: DeliverableKind; visibleToClient: boolean; addedAt: string };
export async function listClientDocuments(clientId: string): Promise<ClientDocument[]> {
  await requireWorkspace("staff");
  if (!live()) {
    return ((await readDemoDeliverables()) ?? []).filter(item => item.clientId === clientId && !item.retiredAt)
      .map(item => ({ id: item.id, orderCode: item.orderCode, title: item.title, kind: item.kind, visibleToClient: item.visibleToClient, addedAt: item.addedAt }))
      .sort((a, b) => b.addedAt.localeCompare(a.addedAt));
  }
  const { data, error } = await (await db()).schema("admin").from("deliverable").select("id, title, kind, visible_to_client, added_at, dataset_id, confirmed_at, order:order(code)")
    .eq("client_id", clientId).is("archived_at", null).order("added_at", { ascending: false });
  if (error) throw new DataError(`Documents could not be read: ${error.message}`);
  type DocumentRow = { id: string; title: string; kind: DeliverableKind; visible_to_client: boolean; added_at: string; dataset_id?: string | null; confirmed_at?: string | null; order: { code: string } | { code: string }[] | null };
  return ((data ?? []) as unknown as DocumentRow[]).map(row => {
    const order = Array.isArray(row.order) ? row.order[0] : row.order;
    // 0059: a file on a version is readable once the lab confirmed it (and its version was built with pseudonyms; the
    // database decides that part).
    return { id: row.id, orderCode: order?.code ?? "", title: row.title, kind: row.kind, visibleToClient: row.visible_to_client && (!row.dataset_id || Boolean(row.confirmed_at)), addedAt: row.added_at };
  });
}

// ---------------------------------------------------------------- writes (lab writers)

export type AddResult = "added" | "added-visible" | "added-unchecked" | "added-old-version" | "attach" | "stale-version" | "duplicate" | "closed" | "failed" | "not-found" | "demo-size";
// 0059 (Review 5 and 9): an order with a released version asks whether the file is the order's own (independent of the
// dataset, shown as before) or that version's (the client sees it once a lab writer confirmed it carries no patient
// codes or patient names/terms used by the client, and only on a version built with pseudonyms). The answer says what
// the client can see now, never more. A version file names the version the form offered (file.datasetId): unless it is
// still the order's current released version, nothing is added ("stale-version"), never an order file instead;
// add_deliverable refuses a version that stopped being current in between too (0021).
// ownVersion (A3-17, revisión u21, hallazgo 5): la copia automática del libro de análisis nombra la versión exacta que se
// acaba de publicar; vale mientras esa versión siga publicada y sin archivar en este pedido, aunque otra más nueva ya sea la
// vigente (add_deliverable comprueba lo mismo: esa versión, ese pedido, publicada y no archivada).
export async function addDeliverable(code: string, file: CheckedUpload, options: { ownVersion?: boolean } = {}): Promise<AddResult> {
  const session = await requireLabWriter();
  const order = await target(code);
  if (!order) return "not-found";
  if (!order.open) return "closed";
  const named = !file.datasetId ? null : options.ownVersion ? order.released.get(file.datasetId) ?? null : order.dataset?.id === file.datasetId ? order.dataset : null;
  if (file.attach === "dataset" && !named) return "stale-version";
  if (order.dataset && !file.attach) return "attach";
  const version = file.attach === "dataset" ? named : null;
  const checked = Boolean(version && file.checked);
  const digest = sha256(file.bytes);
  const path = deliverablePath(order.clientId, order.code, digest, file.fileName);
  const ok: AddResult = addResult({ attach: version ? "dataset" : "order", visible: file.visible, checked, versionPseudonymised: version ? version.pseudonymised : null });
  if (!live()) {
    if (file.bytes.byteLength > DEMO_MAX_BYTES) return "demo-size";
    const stored = (await readDemoDeliverables()) ?? [];
    if (stored.some(item => item.storagePath === path && !item.retiredAt)) return "duplicate";
    const item: DemoDeliverable = {
      id: crypto.randomUUID(), orderCode: order.code, clientId: order.clientId, datasetVersion: version?.version ?? null, title: file.title, kind: file.kind,
      fileName: file.fileName, contentType: file.contentType, sizeBytes: file.bytes.byteLength, sha256: digest, storagePath: path, visibleToClient: file.visible,
      addedAt: new Date().toISOString(), addedBy: session.displayName, retiredAt: null, retiredReason: null, data: Buffer.from(file.bytes).toString("base64"),
      confirmedAt: checked ? new Date().toISOString() : null, versionPseudonymised: version ? version.pseudonymised : null,
    };
    await writeDemoDeliverables([item, ...stored].slice(0, DEMO_MAX_FILES));
    // F12 (0085): live, the database queues the share email when the client can see the file (grouped by order and
    // hour); the demo logs it at once.
    if (ok === "added-visible") {
      const [fact] = await orderFacts([order.code]).catch(() => []);
      if (fact) await notify({ kind: "files_shared", ...fact, files: [file.title], count: 1 });
    }
    return ok;
  }
  const client = await db();
  const bucket = client.storage.from(BUCKET);
  let unconfirmed = false;
  try {
    await uploadThenRecord([{ path }], async () => {
      const { error } = await bucket.upload(path, file.bytes, { contentType: file.contentType, upsert: false });
      if (!error) return true;
      if (!/already exists|duplicate/i.test(error.message)) throw new DataError("upload refused");
      // The same path holds these bytes only if its digest matches; anything else fails closed.
      const existing = await bucket.download(path);
      if (existing.error || !existing.data || sha256(new Uint8Array(await existing.data.arrayBuffer())) !== digest) throw new DataError("a different object holds this path");
      return false;
    }, paths => bucket.remove(paths), async () => {
      const { data, error } = await client.schema("admin").rpc("add_deliverable", {
        p_order_id: order.id, p_dataset_id: version?.id ?? null, p_title: file.title, p_kind: file.kind, p_file_name: file.fileName,
        p_content_type: file.contentType, p_size_bytes: file.bytes.byteLength, p_sha256: digest, p_visible: file.visible,
      });
      if (error) throw Object.assign(new DataError(error.message), { code: error.code });
      // The lab's check, ticked at upload (admin.confirm_deliverable, lab writers). If it fails the file stays added, waiting.
      if (checked) {
        const confirmed = await client.schema("admin").rpc("confirm_deliverable", { p_deliverable_id: data });
        if (confirmed.error) unconfirmed = true;
      }
    });
  } catch (error) {
    const sqlstate = (error as { code?: string }).code;
    if (sqlstate === "PT409") return "duplicate";
    if (sqlstate === "55000" && version && /current released version/i.test((error as Error).message)) return "stale-version";
    if (sqlstate === "55000") return "closed";
    // Counts only: the message may name the client's folder.
    console.warn(`deliverables: add failed (${sqlstate ?? "storage"})`);
    return "failed";
  }
  return unconfirmed && ok === "added-visible" ? "added-unchecked" : ok;
}

// 0059 (Review 9): a lab writer confirms that a file on a dataset version carries no patient codes or patient names/terms
// used by the client (admin.confirm_deliverable).
export async function confirmDeliverable(id: string): Promise<void> {
  await requireLabWriter();
  if (live()) {
    const { error } = await (await db()).schema("admin").rpc("confirm_deliverable", { p_deliverable_id: id });
    if (error) throw refusal(error);
    return;
  }
  const stored = (await readDemoDeliverables()) ?? [];
  const item = stored.find(entry => entry.id === id);
  if (!item) throw new DataError("File not found.");
  if (item.retiredAt) throw new DataError("Someone retired this file already. Reload the page.");
  if (item.datasetVersion === null) throw new DataError("Only a file attached to a dataset version needs this check; an order file is shown as it is.");
  if (item.confirmedAt) return;
  await writeDemoDeliverables(stored.map(entry => entry.id === id ? { ...entry, confirmedAt: new Date().toISOString() } : entry));
}

function refusal(error: { message: string; code?: string }): DataError {
  if (error.code === "PT409") return new DataError("Someone retired this file already. Reload the page.");
  return new DataError(error.message);
}

export async function setDeliverableVisibility(id: string, visible: boolean): Promise<void> {
  await requireLabWriter();
  if (live()) {
    const { error } = await (await db()).schema("admin").rpc("set_deliverable_visibility", { p_deliverable_id: id, p_visible: visible });
    if (error) throw refusal(error);
    return;
  }
  const stored = (await readDemoDeliverables()) ?? [];
  const item = stored.find(entry => entry.id === id);
  if (!item) throw new DataError("File not found.");
  if (item.retiredAt) throw new DataError("Someone retired this file already. Reload the page.");
  await writeDemoDeliverables(stored.map(entry => entry.id === id ? { ...entry, visibleToClient: visible } : entry));
}

export async function retireDeliverable(id: string, reason: string): Promise<void> {
  await requireLabWriter();
  const why = reason.trim();
  if (!why || why.length > 500) throw new DataError("Retiring a file needs a reason (500 characters at most).");
  if (live()) {
    const { error } = await (await db()).schema("admin").rpc("retire_deliverable", { p_deliverable_id: id, p_reason: why });
    if (error) throw refusal(error);
    return;
  }
  const stored = (await readDemoDeliverables()) ?? [];
  const item = stored.find(entry => entry.id === id);
  if (!item) throw new DataError("File not found.");
  if (item.retiredAt) throw new DataError("Someone retired this file already. Reload the page.");
  await writeDemoDeliverables(stored.map(entry => entry.id === id ? { ...entry, retiredAt: new Date().toISOString(), retiredReason: why } : entry));
}

// ---------------------------------------------------------------- download

// The file for the download route, after downloadDecision; null with the status to answer otherwise. Live mode reads
// the row with the user's own token (RLS decides again, 0062 included) and serves only bytes whose size and sha256 are
// the recorded ones. 0063: un cliente ya no lee objetos de Storage (con ese permiso podía firmar un enlace que seguía
// valiendo tras retirar el archivo), así que sus bytes los toma el servidor con el cliente de servicio, y solo después de
// que RLS le dejó leer esa fila: el acceso es por fila, nunca por ruta. El personal sigue leyendo con su propio token.
export async function deliverableDownload(id: string): Promise<{ item: Deliverable; bytes: Uint8Array } | { status: 401 | 403 | 404 | 502 }> {
  const session = await getAppSession();
  if (!session) return { status: 401 };
  if (!live()) {
    const item = (await demoClientItems()).find(entry => entry.id === id) ?? null;
    const decision = downloadDecision(session, item);
    if (!decision.ok) return { status: decision.status };
    return { item: withoutBytes(item!), bytes: new Uint8Array(Buffer.from(item!.data, "base64")) };
  }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) return { status: 404 };
  const client = await db();
  const { data, error } = await client.schema("admin").from("deliverable").select(rowSelect).eq("id", id).maybeSingle();
  if (error) return { status: 502 };
  const item = data ? fromRow(data as unknown as Row, "", new Map()) : null;
  const decision = downloadDecision(session, item);
  if (!decision.ok) return { status: decision.status };
  const reader = session.view === "staff" ? client : createServiceClient();
  if (!reader) {
    console.warn("deliverables: the service client is not configured; a client's file cannot be served");
    return { status: 502 };
  }
  const object = await reader.storage.from(BUCKET).download(item!.storagePath);
  if (object.error || !object.data) return { status: 404 };
  const bytes = new Uint8Array(await object.data.arrayBuffer());
  if (bytes.byteLength !== item!.sizeBytes || sha256(bytes) !== item!.sha256) {
    console.warn("deliverables: a stored object does not match its recorded digest");
    return { status: 502 };
  }
  // Revisión 0063: si el archivo se retiró (o su versión se retiró) mientras el servidor traía los bytes, el cliente ya no
  // lo recibe: se vuelve a leer la misma fila con su token justo antes de devolverlos.
  if (session.view !== "staff") {
    const again = await client.schema("admin").from("deliverable").select(rowSelect).eq("id", id).maybeSingle();
    if (again.error) return { status: 502 };
    if (!downloadDecision(session, again.data ? fromRow(again.data as unknown as Row, "", new Map()) : null).ok) return { status: 404 };
  }
  return { item: item!, bytes };
}
