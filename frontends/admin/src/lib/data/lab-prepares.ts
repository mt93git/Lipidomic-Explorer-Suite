import "server-only";
import { getEnvironment } from "../environment";
import { currentReleased } from "../release";
import { readDemoClients, readDemoState } from "./demo-store";
import { adminDb, readPaged } from "./study-intake";

// Sample sync risks, W4d review (Codex astra, ASTR2, ASTR3, ASTR5): the released versions a client opens in Nexo only
// once the lab has prepared them there. Nexo's own rule for a client member decides (admin.nexo_dataset_for_caller,
// 0058): the version is released and not withdrawn, pseudonymised (admin.dataset_privacy), its order and its client are
// not archived, and the client has Nexo on (nexo_access) with its members not preparing (members_prepare off, 0024).
// Of an order, only the version the client's portal opens: its current one (currentReleased; two can be released at
// once before the older is superseded). Every read goes page by page (readPaged), by batches of ids, so PostgREST's
// row cap never silently drops a client or a version. Study datasets (0048) are not listed here.
// datasetIds: only these versions (the Release page); none: every such version (the lab Home). Second review (ASTR3-D):
// anyPreparer lists the versions Nexo opens to the client whatever members_prepare says (whether Release may announce
// access at all).
export type LabPrepareVersion = { datasetId: string; orderCode: string; version: number; clientId: string; clientName: string; releasedAt: string | null };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BATCH = 100;
type DatasetRow = { id: string; order_id: string; client_id: string; version: number; status: string; archived_at: string | null; released_at: string | null };
type ClientRow = { id: string; name: string };
const DATASET = "id, order_id, client_id, version, status, archived_at, released_at";
const unique = (values: string[]) => [...new Set(values)];
function groupBy<T>(items: readonly T[], key: (item: T) => string): T[][] {
  const groups = new Map<string, T[]>();
  for (const item of items) groups.set(key(item), [...groups.get(key(item)) ?? [], item]);
  return [...groups.values()];
}

export async function listLabPrepares(datasetIds?: readonly string[], { anyPreparer = false }: { anyPreparer?: boolean } = {}): Promise<LabPrepareVersion[]> {
  if (getEnvironment().mock) return demoLabPrepares(datasetIds, anyPreparer);
  const asked = datasetIds && datasetIds.filter(id => UUID.test(id));
  if (asked && !asked.length) return [];
  const db = await adminDb();
  // The few filter methods used here, structurally (supabase-js's builder types are too deep to pass around).
  type Query = { eq(column: string, value: unknown): Query; is(column: string, value: null): Query; in(column: string, values: readonly string[]): Query; order(column: string): Query;
    range(from: number, to: number): PromiseLike<{ data: unknown; error: { code?: string; message: string } | null }> };
  const select = (table: string, columns: string) => db.from(table).select(columns) as unknown as Query;
  // Each batch of ids, page by page, in a stable order (the row's own key: its id, or the version it describes).
  async function readIn<T>(table: string, columns: string, column: string, values: string[], where: (query: Query) => Query = query => query): Promise<T[]> {
    const out: T[] = [];
    for (let i = 0; i < values.length; i += BATCH) {
      const batch = values.slice(i, i + BATCH);
      out.push(...await readPaged<T>(() => where(select(table, columns).in(column, batch)).order(table === "dataset_privacy" ? "dataset_id" : "id")));
    }
    return out;
  }
  const released = (query: Query) => query.eq("status", "released").is("archived_at", null);
  const waiting = (query: Query) => anyPreparer ? query.eq("nexo_access", true).is("archived_at", null) : query.eq("nexo_access", true).eq("members_prepare", false).is("archived_at", null);
  let clients: ClientRow[];
  let datasets: DatasetRow[];
  if (asked) {
    const orderIds = unique((await readIn<DatasetRow>("dataset", DATASET, "id", asked)).map(row => row.order_id));
    datasets = await readIn<DatasetRow>("dataset", DATASET, "order_id", orderIds, released);
    clients = await readIn<ClientRow>("client", "id, name", "id", unique(datasets.map(row => row.client_id)), waiting);
  } else {
    clients = await readPaged<ClientRow>(() => waiting(select("client", "id, name")).order("id"));
    datasets = await readIn<DatasetRow>("dataset", DATASET, "client_id", clients.map(row => row.id), released);
  }
  const byClient = new Map(clients.map(row => [row.id, row]));
  const current = groupBy(datasets.filter(row => byClient.has(row.client_id)), row => row.order_id)
    .map(versions => currentReleased(versions)).filter((row): row is DatasetRow => !!row && (!asked || asked.includes(row.id)));
  if (!current.length) return [];
  const [orders, privacy] = await Promise.all([
    readIn<{ id: string; code: string }>("order", "id, code", "id", unique(current.map(row => row.order_id)), query => query.is("archived_at", null)),
    readIn<{ dataset_id: string }>("dataset_privacy", "dataset_id", "dataset_id", current.map(row => row.id), query => query.eq("pseudonymised", true)),
  ]);
  const codes = new Map(orders.map(row => [row.id, row.code]));
  const pseudonymised = new Set(privacy.map(row => row.dataset_id));
  return current.filter(row => codes.has(row.order_id) && pseudonymised.has(row.id)).map(row => ({
    datasetId: row.id, orderCode: codes.get(row.order_id)!, version: row.version, clientId: row.client_id,
    clientName: byClient.get(row.client_id)!.name, releasedAt: row.released_at,
  }));
}

// The demo has no pseudonyms table: its versions are built after 0058.
async function demoLabPrepares(datasetIds: readonly string[] | undefined, anyPreparer: boolean): Promise<LabPrepareVersion[]> {
  const clients = new Map(((await readDemoClients()) ?? []).filter(client => client.nexoAccess === true && (anyPreparer || client.membersPrepare !== true) && !client.archivedAt)
    .map(client => [client.id, client]));
  const datasets = ((await readDemoState()).datasets ?? []).filter(item => clients.has(item.clientId));
  return groupBy(datasets, item => item.orderCode).map(versions => currentReleased(versions))
    .filter(item => !!item && (!datasetIds || datasetIds.includes(item.id)))
    .map(item => ({ datasetId: item!.id, orderCode: item!.orderCode, version: item!.version, clientId: item!.clientId, clientName: clients.get(item!.clientId)!.name, releasedAt: item!.releasedAt }));
}
