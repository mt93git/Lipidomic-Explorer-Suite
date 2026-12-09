import "server-only";
import { uploadThenRecord } from "./upload-then-record";
import { createHash, randomUUID } from "node:crypto";
import { cookies } from "next/headers";
import { requireWorkspace } from "@/lib/session";
import { getEnvironment } from "@/lib/environment";
import { createAdminClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { demoOrders, demoSession } from "@/lib/demo";
import { appCookieScope } from "@/lib/auth-cookies";
import { summarizeResults, canAcceptResults, unmappedAnalytes, type NameEntry, type ResultsSummary } from "@/lib/results";
import { proposeCleanName } from "@lipidomic/admin-ingest";
import { parseNameList, resultChoice, resultCounts, type ResultCounts } from "@/lib/ingest-review";
import { applyDemoState, recordResultFile } from "@/lib/samples-demo";
import { readDemoState, writeDemoState } from "./demo-store";
import { samplePairsOf } from "@/lib/release";
import { unknownSampleNames } from "@/lib/release-build";
import { readPaged } from "./study-intake";

// The order choice of the form (lib/ingest-review.ts, a module client components may import: this one reaches the
// service-role client).
import type { ResultOrder } from "@/lib/ingest-review";
export type { ResultOrder };
// Registered (a manual import), Acquired, and Processed: a second TXT before QC supersedes the first (0073, ASTR4).
const RESULT_STAGES = ["registered", "acquired", "processed"];
const DEMO_RESULT_STAGES: Record<number, string> = { 2: "registered", 6: "acquired", 7: "processed" };
export const RESULT_ORDER_GONE = "Choose a registered, acquired or processed order.";
type Review = { id: string; order: ResultOrder; bytes: Uint8Array; sha256: string; summary: ResultsSummary; sciexOsVersion: string; processingMethod: string; accepted?: boolean; accepting?: boolean; resultId?: string };
// Demo only, per browser and user: the dictionary and the file under review. Order progress is not kept here: in
// demo mode it lives in the shared demo store (receive, registry, pipeline and results read the same record). Live
// mode keeps the file under review in the database (risk 18, 0072): its bytes in admin-files at a path of its order,
// its summary in admin.result_review, so a server restart does not lose it; 60 minutes is the cleanup rule.
type State = { userId: string; entries: NameEntry[]; review?: Review; touched: number };
const globalState = globalThis as typeof globalThis & { adminResults?: Map<string, State> };
const states = globalState.adminResults ??= new Map<string, State>();
export const REVIEW_GONE = "Upload the file again; this review expired or was replaced.";
const REVIEW_MINUTES = 60;
async function context(write = false) {
  const session = await requireWorkspace("staff");
  if (!["Owner", "Admin", "Operator"].includes(session.role)) throw new Error("Lab Operator access is required.");
  if (!getEnvironment().mock) return { userId: session.userId, entries: [], touched: Date.now() } as State;
  const store = await cookies();
  let key = store.get("le-admin-results")?.value;
  if (!key && write) {
    key = randomUUID();
    store.set("le-admin-results", key, appCookieScope);
  }
  for (const [id, value] of states) if (Date.now() - value.touched > REVIEW_MINUTES * 60 * 1000) states.delete(id);
  let state = key ? states.get(key) : undefined;
  if (!state || state.userId !== session.userId) {
    state = { userId: session.userId, entries: [], touched: Date.now() };
    if (key) states.set(key, state);
  }
  state.touched = Date.now();
  return state;
}

// ---------------------------------------------------------------- live review rows (admin.result_review, 0072)

type ReviewRow = {
  id: string; created_at: string; created_by: string; order_id: string; storage_path: string; sha256: string; summary: ResultsSummary; file_name?: string | null;
  status: "pending" | "accepted" | "discarded" | "expired"; result_file_id: string | null;
  ord: { id: string; code: string; client_id: string; stage: string } | { id: string; code: string; client_id: string; stage: string }[] | null;
};
type LiveReview = { id: string; order: ResultOrder; summary: ResultsSummary; sha256: string; status: ReviewRow["status"]; resultId: string | null; fileName: string | null };
const reviewSelect = "id, created_at, created_by, order_id, storage_path, sha256, file_name, summary, status, result_file_id, ord:order(id, code, client_id, stage)";
const fresh = (row: ReviewRow, now = Date.now()) => now - Date.parse(row.created_at) < REVIEW_MINUTES * 60 * 1000;
function toLiveReview(row: ReviewRow): LiveReview {
  const order = Array.isArray(row.ord) ? row.ord[0] : row.ord;
  return { id: row.id, order: order ?? { id: row.order_id, code: "", client_id: "", stage: "" }, summary: row.summary, sha256: row.sha256, status: row.status, resultId: row.result_file_id, fileName: row.file_name ?? null };
}
// This person's review by id (pending or accepted, at most 60 minutes old), or the latest one when no id is given.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
async function liveReview(userId: string, reviewId?: string, statuses: ReviewRow["status"][] = ["pending", "accepted"]): Promise<LiveReview | null> {
  if (reviewId !== undefined && !UUID.test(reviewId)) return null;
  const client = (await createAdminClient())!;
  let query = client.schema("admin").from("result_review").select(reviewSelect).eq("created_by", userId).in("status", statuses);
  if (reviewId) query = query.eq("id", reviewId);
  const { data, error } = await query.order("created_at", { ascending: false }).limit(1);
  if (error) throw new Error(error.message);
  const row = (data as unknown as ReviewRow[] | null)?.[0];
  return row && fresh(row) ? toLiveReview(row) : null;
}
// The cleanup rule: expired and replaced reviews hand back their stored bytes, which are removed here. Since 0073 the
// database marks a review's bytes released only once its object is gone, so a failed removal is handed back on the next
// call (ASTR10); it never fails the caller. Called whenever the Ingest results page opens or a file is parsed.
async function releaseStaleReviews() {
  try {
    const client = (await createAdminClient())!;
    const { data, error } = await client.schema("admin").rpc("expire_result_reviews");
    if (error) throw new Error(error.message);
    const paths = ((data ?? []) as unknown[]).map(String).filter(Boolean);
    if (paths.length) {
      const removed = await client.storage.from("admin-files").remove(paths);
      if (removed?.error) throw new Error(removed.error.message);
    }
  } catch (error) {
    console.warn(`[results] old reviews: not cleaned up (${error instanceof Error ? error.message : error})`);
  }
}
type OrderBatchRow = { order_id: string; batch_id: string; batch_name: string; batch_status: string };
export async function listResultOrders(): Promise<ResultOrder[]> {
  await context();
  if (getEnvironment().mock) return applyDemoState(demoOrders, await readDemoState())
    .filter(order => !order.released && DEMO_RESULT_STAGES[order.stage])
    .map(order => ({ id: order.code, value: order.code, code: order.code, client_id: order.clientId, stage: DEMO_RESULT_STAGES[order.stage], ...(order.batch ? { batchName: order.batch } : {}) }));
  await releaseStaleReviews();
  const client = (await createAdminClient())!;
  const [orders, batches] = await Promise.all([
    client.schema("admin").from("order").select("id, code, client_id, stage").in("stage", RESULT_STAGES).is("archived_at", null),
    client.schema("admin").rpc("result_order_batches"),
  ]);
  if (orders.error) throw new Error(orders.error.message);
  if (batches.error) throw new Error(batches.error.message);
  const byOrder = new Map<string, OrderBatchRow[]>();
  for (const row of (Array.isArray(batches.data) ? batches.data : []) as OrderBatchRow[]) byOrder.set(row.order_id, [...(byOrder.get(row.order_id) ?? []), row]);
  return ((orders.data ?? []) as ResultOrder[]).flatMap(order => {
    const mine = byOrder.get(order.id) ?? [];
    // 0074 (ASTR5): the batch shown is always the one sent, even when it is the order's only batch, so a batch that
    // changes between the page and the upload cannot take the TXT; the database refuses an order in a batch sent alone.
    if (mine.length) return mine.map(batch => ({ ...order, value: `${order.id}:${batch.batch_id}`, batchId: batch.batch_id, batchName: batch.batch_name }));
    return [{ ...order, value: order.id }];
  });
}
export async function parseResultFile(form: FormData) {
  const state = await context(true);
  const order = (await listResultOrders()).find(item => resultChoice(item) === form.get("orderId"));
  if (!order) throw new Error(RESULT_ORDER_GONE);
  const file = form.get("file");
  if (!(file instanceof File) || !file.name.toLowerCase().endsWith(".txt") || !file.size || file.size > 5_000_000) throw new Error("Choose a nonempty SCIEX OS TXT up to 5 MB.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const summary = summarizeResults(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const sciexOsVersion = String(form.get("sciexOsVersion") ?? "").trim(), processingMethod = String(form.get("processingMethod") ?? "").trim();
  // 0074 (ASTR1): only this server records a review (service role), with the digest and checks it computed above from
  // the bytes it stores; the person's session cannot declare its own checks.
  const service = getEnvironment().mock ? null : createServiceClient();
  if (!getEnvironment().mock && !service) throw new Error("The results review needs this server's service key; ask the maintainer.");
  let id: string;
  if (getEnvironment().mock) {
    state.review = { id: randomUUID(), order, bytes, sha256, summary, sciexOsVersion, processingMethod };
    id = state.review.id;
  } else {
    // The bytes go to storage first, under the order (the same object is the accepted file later); the review row
    // records them. If the row is refused, the upload is removed.
    const client = (await createAdminClient())!;
    // W4c review ASTR5: each Unknown injection's sample, paired now (a FullName included) and kept with the review and
    // the accepted file (summary samplePairs): a build pairs exactly so, whatever FullName the client gives a sample later.
    const registry = await readPaged<{ sample_code: string; full_name: string }>(() => client.schema("admin").from("sample").select("sample_code, full_name")
      .eq("order_id", order.id).is("archived_at", null).order("sample_number").order("id"));
    const samplePairs = samplePairsOf(unknownSampleNames(new TextDecoder("utf-8").decode(bytes)),
      registry.map(row => ({ code: row.sample_code, full_name: row.full_name, group1_term: null, group2_term: null, replicate_term: null, patient_term: null, time_point_term: null })));
    const storage = client.storage.from("admin-files");
    const path = `${order.client_id}/${order.code}/${randomUUID()}/${randomUUID()}-${sha256}.txt`;
    id = String(await uploadThenRecord([{ path, bytes }], async item => {
      const { error } = await storage.upload(item.path, item.bytes, { contentType: "text/plain", upsert: false });
      if (error) throw new Error(error.message);
      return true;
    }, paths => storage.remove(paths), async () => {
      const { data, error } = await service!.rpc("record_result_review", {
        p_user: state.userId, p_order_id: order.id, p_storage_path: path, p_sha256: sha256, p_file_name: file.name.slice(0, 255),
        p_sciex_os_version: sciexOsVersion, p_processing_method: processingMethod, p_summary: { ...summary, samplePairs },
        // 0074 (ASTR5): the batch the TXT came from, whenever the order is in one; null only for a manual import.
        p_batch_id: order.batchId ?? null,
      });
      if (error) throw new Error(error.message);
      return data;
    }));
  }
  const { entries } = await dictionaryEntries(state);
  const toMap = unmappedAnalytes(reviewNames(summary), entries).length;
  return { id, summary, toMap, orderCode: order.code, fileName: file.name };
}
// The person's file under review that is still open (pending, at most 60 minutes old), so the page shows it again after
// a reload instead of losing it (0073, ASTR11). Demo: this browser's, until accepted.
export type OpenReview = { id: string; summary: ResultsSummary; toMap: number; orderCode: string; fileName?: string };
export async function currentResultReview(): Promise<OpenReview | null> {
  const state = await context();
  let open: { id: string; summary: ResultsSummary; orderCode: string; fileName?: string } | null = null;
  if (getEnvironment().mock) {
    const review = state.review;
    if (review && !review.accepted) open = { id: review.id, summary: review.summary, orderCode: review.order.code };
  } else {
    const review = await liveReview(state.userId, undefined, ["pending"]);
    if (review) open = { id: review.id, summary: review.summary, orderCode: review.order.code, ...(review.fileName ? { fileName: review.fileName } : {}) };
  }
  if (!open) return null;
  const { entries } = await dictionaryEntries(state);
  return { ...open, toMap: unmappedAnalytes(reviewNames(open.summary), entries).length };
}
// Every row name of the file that should reach Nexo under a clean name: lipids, then internal standards.
export function reviewNames(summary: Pick<ResultsSummary, "analytes"> & { internalStandardNames?: string[] }) {
  return [...summary.analytes, ...(summary.internalStandardNames ?? [])];
}
// Counts of the file under review and of the last file accepted for the same order (null when there is none).
export async function compareWithPreviousFile(reviewId: string): Promise<{ current: ResultCounts; previous: { acceptedAt: string; counts: ResultCounts } | null; orderCode: string }> {
  const state = await context();
  if (getEnvironment().mock) {
    const review = state.review;
    if (!review || review.id !== reviewId) throw new Error(REVIEW_GONE);
    const current = resultCounts(review.summary);
    const last = (await readDemoState()).results.filter(item => item.orderCode === review.order.code && item.id !== review.id && item.counts).at(-1);
    return { current, orderCode: review.order.code, previous: last?.counts ? { acceptedAt: last.acceptedAt, counts: last.counts } : null };
  }
  const review = await liveReview(state.userId, reviewId);
  if (!review) throw new Error(REVIEW_GONE);
  const current = resultCounts(review.summary);
  const client = (await createAdminClient())!;
  // Once this file is accepted it is the latest row for the order: leave it out, as the demo branch does.
  let query = client.schema("admin").from("result_file").select("summary, accepted_at")
    .eq("order_id", review.order.id).in("status", ["accepted", "superseded"]).is("archived_at", null);
  if (review.resultId) query = query.neq("id", review.resultId);
  const { data, error } = await query.order("accepted_at", { ascending: false }).limit(1);
  if (error) throw new Error(error.message);
  const row = data?.[0] as { summary: Partial<ResultsSummary> | null; accepted_at: string } | undefined;
  return { current, orderCode: review.order.code, previous: row?.summary ? { acceptedAt: row.accepted_at, counts: resultCounts(row.summary) } : null };
}
export async function acceptResultFile(reviewId: string, reason: string) {
  const state = await context();
  if (reason.length > 2000) throw new Error("Keep the override reason within 2000 characters.");
  if (!getEnvironment().mock) {
    const review = await liveReview(state.userId, reviewId);
    if (!review) throw new Error(REVIEW_GONE);
    if (review.status === "accepted") throw new Error("This file is already accepted.");
    if (!canAcceptResults(review.summary.checks, reason)) throw new Error("A reason is required to override stop checks.");
    // admin.accept_result_review locks the order and the review: a second click or tab waits, then is refused.
    const client = (await createAdminClient())!;
    const { data, error } = await client.schema("admin").rpc("accept_result_review", { p_review_id: review.id, p_override_reason: reason.trim() });
    if (error) {
      if ((await liveReview(state.userId, reviewId))?.status === "accepted") throw new Error("This file is already accepted.");
      throw new Error(/expired or was replaced/i.test(error.message) ? REVIEW_GONE : error.message);
    }
    return { id: String(data), code: review.order.code, stage: "Processed" };
  }
  const review = state.review;
  if (!review || review.id !== reviewId) throw new Error(REVIEW_GONE);
  if (review.accepted) throw new Error("This file is already accepted.");
  if (review.accepting) throw new Error("Acceptance is already in progress.");
  if (!canAcceptResults(review.summary.checks, reason)) throw new Error("A reason is required to override stop checks.");
  review.accepting = true;
  try {
    if (!(await listResultOrders()).some(order => order.id === review.order.id)) throw new Error("The order is no longer registered, acquired or processed.");
    const demo = await readDemoState();
    const order = applyDemoState(demoOrders, demo).find(item => item.code === review.order.code);
    if (!order) throw new Error("The order is no longer registered, acquired or processed.");
    await writeDemoState(recordResultFile(demo, { order, id: review.id, sha256: review.sha256, actor: demoSession.displayName, now: new Date(), counts: resultCounts(review.summary) }));
    review.accepted = true;
    review.resultId = review.id;
    return { id: review.id, code: review.order.code, stage: "Processed" };
  } finally { review.accepting = false; }
}
async function dictionaryEntries(state: State): Promise<{ entries: NameEntry[] }> {
  if (getEnvironment().mock) return { entries: state.entries };
  const client = (await createAdminClient())!;
  const { data, error } = await client.schema("admin").from("name_map").select("id, export_name, clean_name, rule").is("archived_at", null).is("client_id", null).order("export_name");
  if (error) throw new Error(error.message);
  return { entries: (data ?? []) as NameEntry[] };
}
// The names of this person's file under review (demo: this browser's; live: the latest review row of the last hour).
async function reviewSummary(state: State): Promise<ResultsSummary | null> {
  if (getEnvironment().mock) return state.review?.summary ?? null;
  return (await liveReview(state.userId))?.summary ?? null;
}
export async function getNameDictionary() {
  const state = await context();
  const { entries } = await dictionaryEntries(state);
  const summary = await reviewSummary(state);
  return { entries, analytes: summary ? reviewNames(summary) : [] };
}
// Approve rule-based proposals. The server recomputes each proposal from the export name: only names a rule settles
// are written (with their rule); names that need a chemist, names not in the last file and names already in the
// dictionary are skipped. Returns how many were added.
export async function approveNameProposals(exportNames: string[]) {
  const state = await context(true);
  const session = await requireWorkspace("staff");
  const summary = await reviewSummary(state);
  const inFile = new Set(summary ? reviewNames(summary) : []);
  const { entries } = await dictionaryEntries(state);
  const known = new Set(entries.map(entry => entry.export_name));
  const rows = [...new Set(exportNames)].filter(name => inFile.has(name) && !known.has(name)).map(proposeCleanName)
    .filter(proposal => !proposal.needsChemist)
    .map(proposal => ({ export_name: proposal.exportName, clean_name: proposal.proposed, rule: proposal.rules.join(" · ") }));
  if (!rows.length) return { added: 0 };
  if (getEnvironment().mock) {
    state.entries.push(...rows.map(row => ({ id: randomUUID(), ...row })));
    return { added: rows.length };
  }
  const client = (await createAdminClient())!;
  const { error } = await client.schema("admin").from("name_map").insert(rows.map(row => ({ ...row, approved_by: session.userId })));
  if (error?.code === "23505") throw new Error("Some of these names were added meanwhile. Reload the page and approve again.");
  if (error) throw new Error(error.message);
  return { added: rows.length };
}
// Import list: a CSV of export name → clean name. New names are added (rule "imported"); names already in the
// dictionary are left as they are and reported.
export async function importNameList(form: FormData) {
  const state = await context(true);
  const session = await requireWorkspace("staff");
  const file = form.get("file");
  if (!(file instanceof File) || !file.size || file.size > 2_000_000) throw new Error("Choose a nonempty CSV up to 2 MB.");
  const { rows, errors } = parseNameList(new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer()));
  if (!rows.length) throw new Error(errors[0] ?? "The list has no rows.");
  const { entries } = await dictionaryEntries(state);
  const known = new Set(entries.map(entry => entry.export_name));
  const fresh = rows.filter(row => !known.has(row.export_name)).map(row => ({ ...row, rule: "imported" }));
  if (getEnvironment().mock) state.entries.push(...fresh.map(row => ({ id: randomUUID(), ...row })));
  else if (fresh.length) {
    const client = (await createAdminClient())!;
    const { error } = await client.schema("admin").from("name_map").insert(fresh.map(row => ({ ...row, approved_by: session.userId })));
    if (error?.code === "23505") throw new Error("Some of these names were added meanwhile. Import the list again.");
    if (error) throw new Error(error.message);
  }
  return { added: fresh.length, existing: rows.length - fresh.length, skipped: errors };
}
export async function saveNameEntry(form: FormData) {
  const state = await context(true);
  const export_name = String(form.get("export_name") ?? "");
  const clean_name = String(form.get("clean_name") ?? "").trim();
  const id = String(form.get("id") ?? "");
  if (!export_name.trim() || !clean_name || export_name.length > 500 || clean_name.length > 500) throw new Error("Both names are required (up to 500 characters).");
  // One live lab-wide entry per export name (admin.name_map_lab_wide_export_name): adding a name that is already
  // there, or renaming an entry onto another one, is refused in both modes; the existing entry is edited instead.
  const duplicate = `${export_name} is already in the dictionary. Edit its entry instead of adding it again.`;
  if (getEnvironment().mock) {
    if (state.entries.some(entry => entry.export_name === export_name && entry.id !== id)) throw new Error(duplicate);
    const existing = id ? state.entries.find(entry => entry.id === id) : undefined;
    if (existing) Object.assign(existing, { export_name, clean_name });
    else state.entries.push({ id: randomUUID(), export_name, clean_name });
    return;
  }
  const client = (await createAdminClient())!;
  const table = client.schema("admin").from("name_map");
  const { error } = id ? await table.update({ export_name, clean_name }).eq("id", id).is("client_id", null).is("archived_at", null) : await table.insert({ export_name, clean_name });
  if (error?.code === "23505") throw new Error(duplicate);
  if (error) throw new Error(error.message);
}
