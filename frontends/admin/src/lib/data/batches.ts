import "server-only";
import { createHash } from "node:crypto";
import { toBenchSheetCsv, toSequenceCsv } from "../batch";
import type { SaveInjection, StoredRules, BuilderSample, HeldSample } from "../batch-builder";
import { demoBuilderList, recordAcquired, recordArchived, recordBatch, recordExported, recordInjectionStatus, recordRequeued, toBatchDetail } from "../batch-demo";
import { acquiredOrderCodes, batchFileNames, type BatchDetail, type BatchFile, type BatchInjection, type BatchStatus, type BatchSummary } from "../batch-run";
import { demoClients, demoOrders, demoSession } from "../demo";
import { getEnvironment } from "../environment";
import { DataError } from "../samples";
import { applyDemoState } from "../samples-demo";
import { seedDemoStudies } from "../study";
import { createAdminClient } from "../supabase/server";
import { readDemoState, readDemoStudies, writeDemoState } from "./demo-store";
import { notifyBatch, sendQueued } from "./notifications";
import { listClients, listPanels } from "./orders";
import { readPaged } from "./study-intake";

export { DataError };

// Batches: the registered samples a batch may take, the planned batches and their sequence files. Live mode reads
// admin.batch with its version and injections through the signed-in user's own client (RLS: lab staff see every
// batch) and writes only through admin.create_batch / mark_batch_exported / mark_batch_acquired (0016_batches.sql).
// Demo mode keeps this browser's batches in the demo store and lays them over the example orders.
const live = () => !getEnvironment().mock;

type One<T> = T | T[] | null;
const one = <T,>(value: One<T>): T | null => (Array.isArray(value) ? value[0] ?? null : value);

async function admin() {
  const client = await createAdminClient();
  if (!client) throw new DataError("Your session is not available. Sign in again.");
  return client.schema("admin");
}
function readFailure(what: string, error: { message: string }): Error {
  return new Error(`${what} could not be read: ${error.message}`);
}
// The database's refusal as a sentence ("sample X is already in a planned batch (B2026-001)" → "Sample X … ).").
function refusal(error: { message: string }): DataError {
  const text = error.message.trim();
  return new DataError(`${text.charAt(0).toUpperCase()}${text.slice(1)}${/[.!?]$/.test(text) ? "" : "."}`);
}

// ---------------------------------------------------------------- reads

// Orders whose samples may be batched: Registered up to Acquired (the same range create_batch accepts). Not capped at
// In batch: exporting a batch moves its whole order to Sequence exported (advance_batch_orders), so the order's samples
// not in that batch, or released by archiving it, must still be offered. Samples already held are hidden below.
const BATCHABLE = ["registered", "extracted", "in_batch", "sequence_exported", "acquired"];
type SampleRow = {
  id: string; sample_code: string; full_name: string; client_id: string;
  ord: One<{ code: string; stage: string; archived_at: string | null }>; aliquot: { id: string; archived_at: string | null }[] | null;
};
type PlannedRow = { id: string; aliquot_id: string; batch_version: One<{ archived_at: string | null; batch: One<{ name?: string; status: string; archived_at: string | null }> }> };

// Registered samples that can go into a batch: not archived, order batchable, and not already in a live batch of any
// status (planned, sequence exported, acquired, ...). A batch is cancelled by archiving it or its version (there is no
// cancelled status), so only an injection of a live version of a live batch holds its sample. Samples and injections
// are read page by page in a stable order (ASTR6, 2026-12-08): past PostgREST's 1000-row cap, old samples must not hide
// newer free ones, and a cut injection read must not offer a sample that is in a batch. Saving uses this list; the
// Atlas marks play no part in a save.
export async function listBuilderSamples(): Promise<BuilderSample[]> {
  return (await builderList()).samples;
}
// Free samples, and (risk 19) the samples of batchable orders a live batch holds, with that batch's name.
async function builderList(db?: Admin): Promise<{ samples: BuilderSample[]; held: HeldSample[] }> {
  if (!live()) {
    const state = await readDemoState();
    return demoBuilderList(state, applyDemoState(demoOrders, state), demoClients);
  }
  return liveBuilderSamples(db ?? await admin());
}

// The builder page's list: the same samples, each flagged when it is marked for the Behaviour Atlas
// (admin.sample_destination with unmarked_at NULL, 0044). Destinations are not exclusive, so the builder only warns next
// to it (risk 30, 2026-12-08); it never hides or refuses the sample. The marks are read only for these samples. A
// failed marks read leaves atlasChecked false: the page says the marks could not be checked and the builder and its
// save still work (ASTR7).
export type BuilderChoices = { samples: BuilderSample[]; held: HeldSample[]; atlasChecked: boolean };
export async function listBuilderChoices(): Promise<BuilderChoices> {
  if (!live()) {
    // The demo's marks are by sample code (the demo studies' atlas list).
    const { samples, held } = await builderList();
    return withAtlasMarks(samples, held, async () => new Set(((await readDemoStudies()) ?? seedDemoStudies()).atlas ?? []), item => item.code);
  }
  const db = await admin();
  const { samples, held } = await builderList(db);
  return withAtlasMarks(samples, held, () => atlasMarked(db, samples.map(item => item.id)), item => item.id);
}
async function withAtlasMarks(samples: BuilderSample[], held: HeldSample[], read: () => Promise<Set<string>>, key: (item: BuilderSample) => string): Promise<BuilderChoices> {
  try {
    const marked = await read();
    return { samples: samples.map(item => marked.has(key(item)) ? { ...item, atlas: true } : item), held, atlasChecked: true };
  } catch (error) {
    console.error(`[batch-builder] Atlas marks: not read (${error instanceof Error ? error.message : error})`);
    return { samples, held, atlasChecked: false };
  }
}

type Admin = Awaited<ReturnType<typeof admin>>;
// Ids per in() filter, so the request line stays short.
const ID_CHUNK = 150;

async function liveBuilderSamples(db: Admin): Promise<{ samples: BuilderSample[]; held: HeldSample[] }> {
  const [samples, planned, clients] = await Promise.all([
    readPaged<SampleRow>(() => db.from("sample").select("id, sample_code, full_name, client_id, ord:order(code, stage, archived_at), aliquot(id, archived_at)")
      .is("archived_at", null).order("sample_code").order("id")),
    // A re-queued injection (0072) holds nothing.
    readPaged<PlannedRow>(() => db.from("injection").select("id, aliquot_id, batch_version(archived_at, batch(name, status, archived_at))")
      .is("archived_at", null).is("requeued_at", null).not("aliquot_id", "is", null).order("id")),
    listClients(),
  ]);
  // aliquot id -> the live batch holding it
  const busy = new Map(planned.flatMap(row => {
    const version = one(row.batch_version);
    const batch = version && one(version.batch);
    return version && !version.archived_at && batch && !batch.archived_at ? [[row.aliquot_id, batch.name ?? "a batch"] as const] : [];
  }));
  const names = new Map(clients.map(client => [client.id, client.name]));
  const free: BuilderSample[] = [], held: HeldSample[] = [];
  for (const row of samples) {
    const order = one(row.ord);
    if (!order || order.archived_at || !BATCHABLE.includes(order.stage)) continue;
    const sample = { id: row.id, code: row.sample_code, fullName: row.full_name, orderCode: order.code, clientId: row.client_id, clientName: names.get(row.client_id) ?? "Client" };
    const by = (row.aliquot ?? []).filter(aliquot => !aliquot.archived_at).map(aliquot => busy.get(aliquot.id)).find(Boolean);
    if (by) held.push({ ...sample, heldBy: by }); else free.push(sample);
  }
  return { samples: free, held };
}

// The live Behaviour Atlas marks of these samples, page by page.
async function atlasMarked(db: Admin, sampleIds: readonly string[]): Promise<Set<string>> {
  const chunks = Array.from({ length: Math.ceil(sampleIds.length / ID_CHUNK) }, (_, i) => sampleIds.slice(i * ID_CHUNK, (i + 1) * ID_CHUNK));
  const pages = await Promise.all(chunks.map(ids => readPaged<{ id: string; sample_id: string }>(() => db.from("sample_destination").select("id, sample_id")
    .in("sample_id", ids).eq("destination", "behaviour_atlas").is("unmarked_at", null).order("id"))));
  return new Set(pages.flat().map(row => row.sample_id));
}

type InjectionRow = {
  seq: number; sample_type: BatchInjection["sample_type"]; sample_name: string; client_id: string | null; aliquot_id: string | null;
  plate: string | null; vial: string | null; status: string; archived_at: string | null; requeued_at?: string | null; client: One<{ name: string }>;
  aliquot: One<{ sample: One<{ sample_code: string; full_name: string; ord: One<{ code: string }> }> }>;
};
type VersionRow = {
  id: string; version: number; archived_at: string | null; exported_at: string | null; exported_by: string | null;
  sequence_sha256: string | null; rules: unknown; injection: InjectionRow[] | null;
};
type BatchRow = { id: string; name: string; status: BatchStatus; created_at: string; panel: One<{ name: string }>; batch_version: VersionRow[] | null };

const detailSelect = [
  "id, name, status, created_at", "panel:panel(name)",
  "batch_version(id, version, archived_at, exported_at, exported_by, sequence_sha256, rules",
  "injection(seq, sample_type, sample_name, client_id, aliquot_id, plate, vial, status, archived_at, requeued_at, client:client(name), aliquot:aliquot(sample:sample(sample_code, full_name, ord:order(code)))))",
].join(", "); // the commas matter: supabase-js strips whitespace from select

function toDetail(row: BatchRow, exportedBy: string | null): BatchDetail | null {
  const version = [...(row.batch_version ?? [])].filter(item => !item.archived_at).sort((a, b) => b.version - a.version)[0];
  if (!version) return null;
  const injections: BatchInjection[] = (version.injection ?? []).filter(item => !item.archived_at).sort((a, b) => a.seq - b.seq).map(item => {
    const sample = one(one(item.aliquot)?.sample ?? null);
    return {
      seq: item.seq, sample_type: item.sample_type, sample_name: item.sample_name, FullName: sample?.full_name.trim() ?? null, client_id: item.client_id, aliquot_id: item.aliquot_id,
      plate: item.plate ?? "", vial: item.vial ?? "", sampleCode: sample?.sample_code ?? null, orderCode: one(sample?.ord ?? null)?.code ?? null, status: item.status, clientName: one(item.client)?.name ?? null,
      ...(item.requeued_at ? { requeued: true } : {}),
    };
  });
  return {
    id: row.id, name: row.name, status: row.status, panel: one(row.panel)?.name ?? "No panel", version: version.version, createdAt: row.created_at,
    exportedAt: version.exported_at, exportedBy, sequenceSha256: version.sequence_sha256, rules: version.rules, injections,
    orderCodes: [...new Set(injections.flatMap(item => item.orderCode ? [item.orderCode] : []))].sort(),
  };
}

// One batch with its current version and injections, or null when it does not exist or RLS hides it.
export async function getBatch(name: string): Promise<BatchDetail | null> {
  if (!live()) {
    const state = await readDemoState();
    const batch = (state.batches ?? []).find(item => item.name === name && !item.archivedAt);
    return batch ? toBatchDetail(batch, state) : null;
  }
  const db = await admin();
  const found = await db.from("batch").select(detailSelect).eq("name", name).is("archived_at", null).maybeSingle();
  if (found.error) throw readFailure("The batch", found.error);
  if (!found.data) return null;
  const row = found.data as unknown as BatchRow;
  const exporter = [...(row.batch_version ?? [])].filter(item => !item.archived_at).sort((a, b) => b.version - a.version)[0]?.exported_by;
  let exportedBy: string | null = null;
  if (exporter) {
    const person = await db.from("lab_staff").select("display_name").eq("user_id", exporter).maybeSingle();
    exportedBy = (person.data as { display_name: string | null } | null)?.display_name ?? "Lab staff";
  }
  const detail = toDetail(row, exportedBy);
  if (!detail) return null;
  // Review of 0072, ASTR16: whether a results file was accepted for the batch (archive_batch then refuses). As
  // admin.batch_has_results (0074): accepted_at set, or accepted or superseded (historical rows lack accepted_at).
  const accepted = await db.from("result_file").select("id").eq("batch_id", row.id)
    .or("accepted_at.not.is.null,status.eq.accepted,status.eq.superseded").limit(1);
  if (accepted.error) throw readFailure("The batch's results files", accepted.error);
  return { ...detail, acceptedResults: (accepted.data ?? []).length > 0 };
}

// Every batch the lab planned in Admin, newest first (batches imported with a results file have no sequence here).
export async function listBatches(): Promise<BatchSummary[]> {
  if (!live()) {
    return [...((await readDemoState()).batches ?? [])].filter(batch => !batch.archivedAt).reverse()
      .map(batch => ({ name: batch.name, status: batch.status, panel: batch.panel, createdAt: batch.createdAt, injectionCount: batch.injections.length }));
  }
  const { data, error } = await (await admin()).from("batch")
    .select("name, status, created_at, panel:panel(name), batch_version(version, archived_at, injection(count))")
    .eq("imported", false).is("archived_at", null).order("created_at", { ascending: false });
  if (error) throw readFailure("Batches", error);
  type Row = { name: string; status: BatchStatus; created_at: string; panel: One<{ name: string }>; batch_version: { version: number; archived_at: string | null; injection: { count: number }[] | null }[] | null };
  return ((data ?? []) as unknown as Row[]).map(row => {
    const version = [...(row.batch_version ?? [])].filter(item => !item.archived_at).sort((a, b) => b.version - a.version)[0];
    return { name: row.name, status: row.status, panel: one(row.panel)?.name ?? "No panel", createdAt: row.created_at, injectionCount: version?.injection?.[0]?.count ?? 0 };
  });
}

// ---------------------------------------------------------------- the files

// The CSV the lab downloads; the hash of the sequence file is what Mark exported records.
export function batchFileText(batch: BatchDetail, file: BatchFile): string {
  return file === "sequence" ? toSequenceCsv(batch.injections) : toBenchSheetCsv(batch.injections);
}
export const sha256Hex = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

export async function batchFile(name: string, file: BatchFile): Promise<{ filename: string; text: string } | null> {
  const batch = await getBatch(name);
  return batch ? { filename: batchFileNames[file](batch.name), text: batchFileText(batch, file) } : null;
}

// ---------------------------------------------------------------- writes

// admin.create_batch(p_name, p_panel_id, p_rules, p_injections) returns uuid; the name (B2026-033) is numbered by the
// database (p_name null) and read back.
export async function createBatch(input: { panelId: string; injections: SaveInjection[]; rules: StoredRules }): Promise<{ id: string; name: string }> {
  if (!live()) {
    const state = await readDemoState();
    const panel = (await listPanels()).find(item => item.id === input.panelId);
    if (!panel) throw new DataError("That panel was not found or is archived.");
    const { state: next, batch } = recordBatch(state, {
      panel: panel.name, injections: input.injections, rules: input.rules, orders: applyDemoState(demoOrders, state),
      actor: demoSession.displayName, now: new Date(), id: crypto.randomUUID(),
    });
    await writeDemoState(next);
    return { id: batch.id, name: batch.name };
  }
  const db = await admin();
  const { data, error } = await db.rpc("create_batch", { p_name: null, p_panel_id: input.panelId, p_rules: input.rules, p_injections: input.injections });
  if (error) throw refusal(error);
  const id = String(data);
  const created = await db.from("batch").select("name").eq("id", id).maybeSingle();
  if (created.error || !created.data) throw new DataError("The batch was saved, but its name could not be read. Find it under Batch run.");
  return { id, name: (created.data as { name: string }).name };
}

// admin.mark_batch_exported(p_batch_id, p_sequence_sha256, p_injections): the hash is computed here from the saved
// injections, the same bytes the download serves, so the recorded SHA-256 is the one of the file the lab took to the
// instrument. The rows hashed (the sequence file's columns) go along: the database locks the version and refuses (PT409)
// if its injections are not those any more, so a concurrent edit is never frozen under this hash.
export async function markBatchExported(name: string): Promise<void> {
  const batch = await getBatch(name);
  if (!batch) throw new DataError(`Batch ${name} was not found.`);
  const sha = sha256Hex(batchFileText(batch, "sequence"));
  if (!live()) {
    await writeDemoState(recordExported(await readDemoState(), name, sha, demoSession.displayName, new Date()));
    return;
  }
  const p_injections = batch.injections.map(({ seq, sample_type, sample_name, client_id, aliquot_id, plate, vial }) => ({ seq, sample_type, sample_name, client_id, aliquot_id, plate, vial }));
  const { error } = await (await admin()).rpc("mark_batch_exported", { p_batch_id: batch.id, p_sequence_sha256: sha, p_injections });
  if (error) throw refusal(error);
}

// admin.acquire_batch(p_batch_id) → the codes of the orders it moved (0074)
export async function markBatchAcquired(name: string): Promise<void> {
  const batch = await getBatch(name);
  if (!batch) throw new DataError(`Batch ${name} was not found.`);
  if (live()) {
    // 0087 (ASTR1): the acquisition and its emails in one transaction (admin.acquire_batch_notify): the lab once and
    // each order with a live, not re-queued injection once (0074, ASTR15), by reference; sent after the response, else
    // by the outbox timer.
    const { data, error } = await (await admin()).rpc("acquire_batch_notify", { p_batch_id: batch.id });
    if (error) throw refusal(error);
    sendQueued((data as { outbox?: unknown } | null)?.outbox);
    return;
  }
  await writeDemoState(recordAcquired(await readDemoState(), name, new Date()));
  // Who is told is the Notifications matrix's row (0036): the lab once, each order's client for its own order; an order
  // whose samples were all re-queued is not told its samples were acquired (review of 0072, ASTR15).
  await notifyBatch("batch_acquired", name, acquiredOrderCodes(batch));
}


// admin.record_injection_status(p_batch_id, p_rows) (0031): the run monitor's statuses, matched by injection name.
// Returns how many injections changed.
export async function recordInjectionStatuses(name: string, rows: { sample_name: string; status: string }[]): Promise<number> {
  const batch = await getBatch(name);
  if (!batch) throw new DataError(`Batch ${name} was not found.`);
  let changed: number;
  let exporter: string | null = null;
  if (!live()) {
    const result = recordInjectionStatus(await readDemoState(), name, rows);
    await writeDemoState(result.state);
    changed = result.changed;
    exporter = demoSession.userId;
  } else {
    const db = await admin();
    const { data, error } = await db.rpc("record_injection_status", { p_batch_id: batch.id, p_rows: rows });
    if (error) throw refusal(error);
    changed = Number(data ?? 0);
    const version = await db.from("batch_version").select("exported_by").eq("batch_id", batch.id).is("archived_at", null).order("version", { ascending: false }).limit(1).maybeSingle();
    exporter = (version.data as { exported_by: string | null } | null)?.exported_by ?? null;
  }
  // Injections recorded Failed turn the run's gate red (0036 "Gate failed"); the owner of the step is who exported
  // the sequence and ran the batch. Only injections that were not Failed before this call count, so pasting the same
  // status export again (with another row changed) does not announce an old failure twice.
  const wasFailed = new Set(batch.injections.filter(item => item.status.trim().toLowerCase() === "failed").map(item => item.sample_name));
  const failed = new Set(rows.filter(row => row.status.trim().toLowerCase() === "failed").map(row => row.sample_name.trim()).filter(name => !wasFailed.has(name)));
  if (changed > 0 && failed.size) {
    const orders = new Set<string>();
    for (const item of batch.injections) if (failed.has(item.sample_name) && item.orderCode) orders.add(item.orderCode);
    const count = (n: number) => `${n} ${n === 1 ? "injection" : "injections"} recorded Failed`;
    // Lab-only (0040): the lab reads the batch's total.
    await notifyBatch("gate_failed", name, [...orders].sort(), { gate: count(failed.size), stepOwner: exporter });
  }
  return changed;
}

// admin.archive_batch(p_batch_id, p_reason) (0072, risk 19): a reason is required; refused once results were accepted
// for the batch. Archiving frees its samples for a new batch; the orders keep their stage (it never moves back).
export async function archiveBatch(name: string, reason: string): Promise<void> {
  const why = reason.trim();
  if (!why) throw new DataError("Give a reason to archive the batch.");
  if (why.length > 500) throw new DataError("Keep the reason within 500 characters.");
  const batch = await getBatch(name);
  if (!batch) throw new DataError(`Batch ${name} was not found.`);
  if (!live()) {
    await writeDemoState(recordArchived(await readDemoState(), name, why, new Date()));
    return;
  }
  const { error } = await (await admin()).rpc("archive_batch", { p_batch_id: batch.id, p_reason: why });
  if (error) throw refusal(error);
}

// admin.requeue_injection(p_batch_id, p_sample_name) (0072, risk 19): a failed sample injection stops holding its
// sample, which the batch builder offers again. The injection stays failed in this batch's sequence.
export async function requeueInjection(name: string, sampleName: string): Promise<void> {
  const batch = await getBatch(name);
  if (!batch) throw new DataError(`Batch ${name} was not found.`);
  if (!live()) {
    await writeDemoState(recordRequeued(await readDemoState(), name, sampleName));
    return;
  }
  const { error } = await (await admin()).rpc("requeue_injection", { p_batch_id: batch.id, p_sample_name: sampleName });
  if (error) throw refusal(error);
}
