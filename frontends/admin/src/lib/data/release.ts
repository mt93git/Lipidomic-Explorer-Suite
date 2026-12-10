import "server-only";
import { uploadThenRecord as recordUploads } from "./upload-then-record";
import { randomUUID } from "node:crypto";
import { cache } from "react";
import { demoClients, demoOrders } from "../demo";
import { getEnvironment } from "../environment";
import { stages } from "../models";
import {
  clientNexoLink, datasetPaths, defaultPolicy, describeHeaders, isLabStaff, matchSamples, ownSamplesProblem, pinnedPairs,
  type DatasetStatus, type LabPerson, type LabRole, type ReleasePolicy, type RegistryEntry, type SampleMatch, type SignerRole,
} from "../release";
import { ANALYSIS_SHEETS, COMPANION_SHEETS, DATASET_SHEETS, buildDatasetFiles, digest, sourceTextOf, unknownSampleNames, type BuiltFile } from "../release-build";
import {
  demoLabStaff, demoPolicy, demoSourceText, demoWorkbookShareRefused, recordBuild, recordRelease, recordSignature, recordSupersede, recordWithdrawal, setDemoPolicy, type DemoDataset,
} from "../release-demo";
import { checkUpload, clientMaySee, type Deliverable } from "../deliverables";
import { clientNexoAccess } from "./clients";
import { addDeliverable, listOrderDeliverables, retireDeliverable } from "./deliverables";
import { exclusionsAt, type Exclusion, type RecordedExclusion } from "../qc-review";
import { DataError, stageFromDb } from "../samples";
import { applyDemoState, demoOrderSamples, type DemoState } from "../samples-demo";
import { requireWorkspace } from "../session";
import { createAdminClient } from "../supabase/server";
import { collisionProblem, orderPseudonymRequest, pseudonymCollisions, pseudonymNumberIn, withPseudonyms, type OrderRegistryEntry, type PseudonymRequest } from "../pseudonym";
import { readDemoDeliverables, readDemoState, readDemoWorkbook, storeDemoWorkbook, writeDemoDeliverables, writeDemoState, writeDemoStudies } from "./demo-store";
import { notify, requesterOf, sendQueued } from "./notifications";
import { assignLivePseudonyms, demoClientPseudonyms, visitPatients } from "./pseudonyms";
import { recordCheckedWorkbook } from "./checked-workbook";
import { identifierHits, identifierProblem } from "../identifier-check";
import { storedWorkbookQcProblem } from "../qc-exclusion-reason";
import { isQcPublicReason, publicReasonOf } from "../qc-public-reason";
import type { QcExclusion } from "@lipidomic/admin-ingest";
import { demoStudyState, readPaged } from "./study-intake";
import { waitingForSignature, type SignatureWaiting } from "../staff-home";

export { DataError };

// The release side of the data seam: build a dataset version, sign it, release it into Team's library, withdraw
// or supersede it, and the release policy. Live mode calls the admin functions through the signed-in user's
// Supabase client (RLS and the functions' own checks apply) and moves files with that same token; demo mode
// works on the browser's demo records. A plain `if (live)` each, like data/samples.ts.
const live = () => !getEnvironment().mock;
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const PROCESSED = 7;

// ---------------------------------------------------------------- what the screens read

export type VersionSummary = { id: string; version: number; status: DatasetStatus; signatures: number; releasedAt: string | null; projectId: string | null };
// releasedAt: when the order was released (a demo order may be released without a recorded version; live orders
// through their latest released version), so the list can tell a released order from a build candidate.
export type ReleaseOrder = { id: string; code: string; clientId: string; clientName: string; title: string; stage: number; resultFileId: string | null; acceptedAt: string | null; acceptedFiles?: number; releasedAt: string | null; versions: VersionSummary[] };
export type DatasetFile = { label: string; sheets: string[]; sha256: string; sizeBytes: number; path: string | null };
export type SignatureRecord = { id: string; userId: string; name: string; role: SignerRole; note: string | null; signedAt: string };
export type DatasetRecord = {
  id: string; orderId: string; orderCode: string; orderTitle: string; clientId: string; clientName: string;
  version: number; status: DatasetStatus; builtAt: string; builtBy: string | null; releasedAt: string | null;
  projectId: string | null; projectName: string | null;
  full: DatasetFile; analysis: DatasetFile; companion: DatasetFile;
  provenance: { sourceSha256: string | null; sciexOsVersion: string | null; processingMethod: string | null; acceptedAt: string | null; headers: string | null };
  signatures: SignatureRecord[];
  // The QC review's exclusions in force when this version was built: recorded decisions, not removed from the data.
  exclusions: RecordedExclusion[];
  archivedAt: string | null; archivedReason: string | null;
  // How many samples and lipids the version holds (0037), recorded at build; null for a version built before that.
  samples?: number | null; lipids?: number | null;
};
// demoActors: the demo lab people a form may act as (null in live mode, where the signed-in user acts).
export type ReleaseView = { dataset: DatasetRecord; policy: ReleasePolicy; people: LabPerson[]; me: LabPerson | null; versions: VersionSummary[]; demoActors: LabPerson[] | null };
export type PolicyView = { policy: ReleasePolicy; staff: LabPerson[]; me: LabPerson | null; canEdit: boolean; demoActors: LabPerson[] | null };

const labels = { full: "Dataset v1 workbook", analysis: "Analysis file", companion: "Companion file" };
const projectName = (code: string, title: string | null) => `${code}${title?.trim() ? ` ${title.trim()}` : ""}`;

async function staffSession() {
  const session = await requireWorkspace("staff");
  return session;
}
function requireBuilder(role: string) {
  if (!["Owner", "Admin", "Operator"].includes(role)) throw new DataError("Lab Operator access is required to build a dataset.");
}

// ---------------------------------------------------------------- demo

const clientName = (id: string) => demoClients.find(client => client.id === id)?.name ?? "Client";
const pad3 = (n: number) => String(n).padStart(3, "0");

function demoActor(session: { userId: string; displayName: string }, actorId?: string): LabPerson {
  if (actorId) {
    const person = demoLabStaff.find(item => item.userId === actorId);
    if (!person) throw new DataError("Choose one of the demo lab people.");
    return person;
  }
  return demoLabStaff.find(item => item.userId === session.userId) ?? { userId: session.userId, name: session.displayName, role: "operator" };
}
const demoVersion = (dataset: DemoDataset): VersionSummary => ({ id: dataset.id, version: dataset.version, status: dataset.status, signatures: dataset.signatures.length, releasedAt: dataset.releasedAt, projectId: dataset.projectId });
function fromDemo(dataset: DemoDataset, state: DemoState): DatasetRecord {
  const order = applyDemoState(demoOrders, state).find(item => item.code === dataset.orderCode);
  const file = (key: "full" | "analysis" | "companion", path: string): DatasetFile => ({ label: labels[key], sheets: dataset[key].sheets, sha256: dataset[key].sha256, sizeBytes: dataset[key].sizeBytes, path });
  const paths = datasetPaths(dataset.clientId, dataset.orderCode, { full: dataset.full.sha256, analysis: dataset.analysis.sha256, companion: dataset.companion.sha256 });
  return {
    id: dataset.id, orderId: dataset.orderCode, orderCode: dataset.orderCode, orderTitle: order?.description ?? "", clientId: dataset.clientId, clientName: clientName(dataset.clientId),
    version: dataset.version, status: dataset.status, builtAt: dataset.builtAt, builtBy: dataset.builtBy, releasedAt: dataset.releasedAt, projectId: dataset.projectId, projectName: dataset.projectName,
    full: file("full", dataset.storagePath), analysis: file("analysis", paths.analysis), companion: file("companion", paths.companion),
    provenance: {
      sourceSha256: dataset.sourceSha256, sciexOsVersion: dataset.sciexOsVersion, processingMethod: dataset.processingMethod,
      acceptedAt: (state.results ?? []).filter(result => result.orderCode === dataset.orderCode).at(-1)?.acceptedAt ?? null,
      headers: describeHeaders(dataset.headerMode, dataset.matched, dataset.samples),
    },
    signatures: dataset.signatures.map(signature => ({ ...signature })),
    exclusions: exclusionsAt((state.exclusions ?? []).filter(item => item.orderCode === dataset.orderCode), dataset.builtAt),
    archivedAt: dataset.archivedAt, archivedReason: dataset.archivedReason,
    samples: dataset.samples ?? null, lipids: dataset.lipids ?? null,
  };
}
const byOrderAndVersion = (a: { orderCode: string; version: number }, b: { orderCode: string; version: number }) => a.orderCode.localeCompare(b.orderCode) || a.version - b.version;

async function demoDatasets() {
  const state = await readDemoState();
  return { state, datasets: [...(state.datasets ?? [])].sort(byOrderAndVersion) };
}
async function demoWrite<T>(action: (state: DemoState, actor: LabPerson) => { state: DemoState; result: T }, actorId: string | undefined): Promise<T> {
  const session = await staffSession();
  const state = await readDemoState();
  const { state: next, result } = action(state, demoActor(session, actorId));
  await writeDemoState(next);
  return result;
}

// ---------------------------------------------------------------- live

type DbError = { code?: string; message: string };
type OrderRow = { id: string; code: string; title: string | null; stage: string; client_id: string };
type ClientRow = { id: string; name: string };
type ResultFileRow = { id: string; order_id: string; status: string; sha256: string; storage_path: string; sciex_os_version: string | null; processing_method: string | null; accepted_at: string | null; archived_at?: string | null; summary?: unknown };
type SampleRow = { id?: string; sample_code: string; full_name: string; group1_term: string | null; group2_term: string | null; replicate_term: string | null; patient_term: string | null; time_point_term: string | null; visit_id?: string | null };
type DatasetRow = {
  id: string; order_id: string; client_id: string; result_file_id: string | null; version: number; status: DatasetStatus; storage_path: string; sha256: string;
  analysis_sha256: string | null; analysis_size_bytes: number | string | null; companion_sha256: string | null; companion_size_bytes: number | string | null;
  project_id: string | null; companion_path: string | null; released_at: string | null; archived_at: string | null; archived_reason: string | null; created_at: string;
  sample_count?: number | null; lipid_count?: number | null;
};
type SignatureRow = { id: string; dataset_id: string; user_id: string; role: SignerRole; signed_at: string };
type ExclusionRow = { id: string; sample_id: string; reason: string; public_reason?: string | null; decided_by: string | null; created_at: string; archived_at: string | null; archived_reason: string | null;
  sample: { order_id: string; sample_code: string } | { order_id: string; sample_code: string }[] | null };
type StaffRow = { user_id: string; display_name: string | null; role: LabRole };
type PolicyRow = { eligible_signers: string[] | null; required_signatures: number; set_by: string | null; created_at: string };
const orderSelect = "id, code, title, stage, client_id";
const datasetSelect = "id, order_id, client_id, result_file_id, version, status, storage_path, sha256, analysis_sha256, analysis_size_bytes, companion_sha256, companion_size_bytes, project_id, companion_path, released_at, archived_at, archived_reason, created_at, sample_count, lipid_count";
const BUILD_STAGES = ["processed", "qc_checked", "excel_built", "released"];
const BUILD_ATTEMPTS = 3;
class StaleVersion extends Error {} // build_dataset's PT409: another build took the version, or (0080) the QC exclusions changed; build again

async function client() {
  const supabase = await createAdminClient();
  if (!supabase) throw new DataError("Your session is not available. Sign in again.");
  return supabase;
}
// Postgres speaks in constraints; the functions' own refusals are already written for the operator.
function refusal(error: DbError): DataError {
  if (/permission denied|row-level security/i.test(error.message)) return new DataError("You do not have permission to do this.");
  return new DataError(error.message);
}
async function rpc(name: string, args: Record<string, unknown>): Promise<unknown> {
  const { data, error } = await (await client()).schema("admin").rpc(name, args);
  if (error) throw refusal(error);
  return data;
}
const shortId = (id: string) => `${id.slice(0, 8)}…`;
const person = (row: StaffRow): LabPerson => ({ userId: row.user_id, name: row.display_name?.trim() || shortId(row.user_id), role: row.role });
const num = (value: number | string | null | undefined) => value === null || value === undefined ? 0 : Number(value);

async function liveStaff(db: ReturnType<Awaited<ReturnType<typeof client>>["schema"]>): Promise<LabPerson[]> {
  const { data, error } = await db.from("lab_staff").select("user_id, display_name, role").is("archived_at", null);
  if (error) throw refusal(error);
  return ((data ?? []) as unknown as StaffRow[]).map(person);
}
async function livePolicy(db: ReturnType<Awaited<ReturnType<typeof client>>["schema"]>): Promise<ReleasePolicy> {
  const { data, error } = await db.from("release_policy").select("eligible_signers, required_signatures, set_by, created_at").is("archived_at", null).maybeSingle();
  if (error) throw refusal(error);
  const row = data as unknown as PolicyRow | null;
  return row ? { eligibleSigners: row.eligible_signers ?? [], requiredSignatures: row.required_signatures, setBy: row.set_by, setAt: row.created_at } : defaultPolicy;
}
const liveMe = (session: { userId: string }, people: LabPerson[]) => people.find(item => item.userId === session.userId) ?? null;

// Dataset rows with what the screens show around them: order, client, results file, signatures, who built them.
// Round 2 of the review of 0072 (0074, ASTR14): a read over many ids goes 100 ids at a time (a long in() list fails as
// a URL) and page by page in a stable order (PostgREST's max-rows), so no order, version or signature is cut.
const IN_CHUNK = 100;
async function pagedIn<T>(ids: string[], query: (chunk: string[]) => Parameters<typeof readPaged>[0] extends () => infer R ? R : never): Promise<T[]> {
  const out: T[] = [];
  for (let start = 0; start < ids.length; start += IN_CHUNK) out.push(...await readPaged<T>(() => query(ids.slice(start, start + IN_CHUNK))));
  return out;
}
async function liveRecords(db: ReturnType<Awaited<ReturnType<typeof client>>["schema"]>, rows: DatasetRow[], people: LabPerson[]): Promise<DatasetRecord[]> {
  if (!rows.length) return [];
  const ids = rows.map(row => row.id);
  const unique = (values: (string | null)[]) => Array.from(new Set(values.filter((value): value is string => !!value)));
  const [orderRows, clientRows, fileRows, signed, exclusionRows] = await Promise.all([
    pagedIn<OrderRow>(unique(rows.map(row => row.order_id)), chunk => db.from("order").select(orderSelect).in("id", chunk).order("id")),
    pagedIn<ClientRow>(unique(rows.map(row => row.client_id)), chunk => db.from("client").select("id, name").in("id", chunk).order("id")),
    pagedIn<ResultFileRow>(unique(rows.map(row => row.result_file_id)), chunk => db.from("result_file").select("id, order_id, status, sha256, storage_path, sciex_os_version, processing_method, accepted_at").in("id", chunk).order("id")),
    // 0059 (Review 9): the note column is not readable with the API role; lab staff read notes below.
    pagedIn<SignatureRow>(ids, chunk => db.from("signature").select("id, dataset_id, user_id, role, signed_at").in("dataset_id", chunk).is("archived_at", null).order("signed_at").order("id")),
    // The QC review's decisions on these clients' samples (withdrawn ones too: what was in force at each build counts).
    pagedIn<ExclusionRow>(unique(rows.map(row => row.client_id)), chunk => db.from("exclusion").select("id, sample_id, reason, public_reason, decided_by, created_at, archived_at, archived_reason, sample:sample(order_id, sample_code)").in("client_id", chunk).order("id")),
  ]);
  const builders = new Map<string, string>();
  try {
    const audit = await db.from("audit_event").select("entity_id, actor").eq("entity", "dataset").eq("action", "INSERT").in("entity_id", ids);
    for (const event of (audit.data ?? []) as unknown as { entity_id: string; actor: string | null }[]) {
      const actor = event.actor ? people.find(item => item.userId === event.actor) : null;
      if (actor) builders.set(event.entity_id, actor.name);
    }
  } catch { /* the audit log is staff-only; a missing name is not a failure */ }
  const orderById = new Map(orderRows.map(row => [row.id, row]));
  const clientById = new Map(clientRows.map(row => [row.id, row]));
  const fileById = new Map(fileRows.map(row => [row.id, row]));
  signed.sort((a, b) => String(a.signed_at).localeCompare(String(b.signed_at)));
  const notes = await signatureNotes(db, ids);
  const decisions = exclusionRows.flatMap(item => {
    const sample = Array.isArray(item.sample) ? item.sample[0] : item.sample;
    if (!sample) return [];
    const decided: Exclusion & { orderId: string } = {
      id: item.id, orderId: sample.order_id, sampleId: item.sample_id, sampleCode: sample.sample_code, reason: item.reason, publicReason: isQcPublicReason(item.public_reason) ? item.public_reason : null, decidedAt: item.created_at,
      decidedBy: item.decided_by ? people.find(person => person.userId === item.decided_by)?.name ?? shortId(item.decided_by) : null,
      withdrawnAt: item.archived_at, withdrawnReason: item.archived_reason,
    };
    return [decided];
  });
  return rows.map(row => {
    const order = orderById.get(row.order_id);
    const file = row.result_file_id ? fileById.get(row.result_file_id) : undefined;
    const fileOf = (key: "full" | "analysis" | "companion", sha256: string | null, size: number | string | null, path: string | null, sheets: readonly string[]): DatasetFile =>
      ({ label: labels[key], sheets: [...sheets], sha256: sha256 ?? "", sizeBytes: num(size), path });
    const paths = order ? filePaths(row, order.code) : null;
    return {
      id: row.id, orderId: row.order_id, orderCode: order?.code ?? shortId(row.order_id), orderTitle: order?.title ?? "", clientId: row.client_id, clientName: clientById.get(row.client_id)?.name ?? "Client",
      version: row.version, status: row.status, builtAt: row.created_at, builtBy: builders.get(row.id) ?? null, releasedAt: row.released_at, projectId: row.project_id,
      projectName: row.project_id && order ? projectName(order.code, order.title) : null,
      full: fileOf("full", row.sha256, null, row.storage_path, DATASET_SHEETS),
      analysis: fileOf("analysis", row.analysis_sha256, row.analysis_size_bytes, paths?.analysis ?? null, ANALYSIS_SHEETS),
      companion: fileOf("companion", row.companion_sha256, row.companion_size_bytes, row.companion_path ?? paths?.companion ?? null, COMPANION_SHEETS),
      provenance: { sourceSha256: file?.sha256 ?? null, sciexOsVersion: file?.sciex_os_version ?? null, processingMethod: file?.processing_method ?? null, acceptedAt: file?.accepted_at ?? null, headers: null },
      signatures: signed.filter(signature => signature.dataset_id === row.id).map(signature => ({
        id: signature.id, userId: signature.user_id, name: people.find(item => item.userId === signature.user_id)?.name ?? shortId(signature.user_id), role: signature.role, note: notes.get(signature.id) ?? null, signedAt: signature.signed_at,
      })),
      exclusions: exclusionsAt(decisions.filter(item => item.orderId === row.order_id), row.created_at),
      archivedAt: row.archived_at, archivedReason: row.archived_reason,
      samples: row.sample_count ?? null, lipids: row.lipid_count ?? null,
    };
  });
}
// The notes of these versions' signatures (admin.signature_notes, lab staff only; 0059: it also returns retraction
// reasons, which the API role no longer reads from admin.signature; the page lists live signatures only), in slices of
// 100 ids.
async function signatureNotes(db: ReturnType<Awaited<ReturnType<typeof client>>["schema"]>, ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await db.rpc("signature_notes", { p_dataset_ids: ids.slice(i, i + 100) });
    if (error) throw refusal(error);
    for (const row of (data ?? []) as { id: string; note: string | null; archived_reason?: string | null }[]) if (row.note !== null) out.set(row.id, row.note);
  }
  return out;
}
const liveVersion = (record: DatasetRecord): VersionSummary => ({ id: record.id, version: record.version, status: record.status, signatures: record.signatures.length, releasedAt: record.releasedAt, projectId: record.projectId });

// Where build_dataset's three files of a dataset row live (each under its own recorded digest).
const filePaths = (row: Pick<DatasetRow, "client_id" | "sha256" | "analysis_sha256" | "companion_sha256">, orderCode: string) =>
  datasetPaths(row.client_id, orderCode, { full: row.sha256, analysis: row.analysis_sha256 ?? "", companion: row.companion_sha256 ?? "" });

export async function download(bucket: string, path: string): Promise<Buffer> {
  const { data, error } = await (await client()).storage.from(bucket).download(path);
  if (error || !data) throw new DataError(`${path} could not be read from ${bucket}: ${error?.message ?? "no content"}.`);
  return Buffer.from(await data.arrayBuffer());
}
// Objects are never overwritten (upsert false; neither bucket has an UPDATE policy). When the path is taken, the
// existing object is read back and accepted only if it holds exactly these bytes (sha256 and size); anything
// else, an unreadable object included, fails closed. A digest in the path is a name, not proof of content.
// Returns true when this call wrote the object, false when an identical one was already there.
async function upload(bucket: string, path: string, bytes: Buffer): Promise<boolean> {
  const { error } = await (await client()).storage.from(bucket).upload(path, bytes, { contentType: XLSX, upsert: false });
  if (!error) return true;
  if (!/already exists|duplicate/i.test(error.message)) throw new DataError(`${bucket} refused ${path}: ${error.message}`);
  let existing: Buffer;
  try {
    existing = await download(bucket, path);
  } catch {
    throw new DataError(`${bucket} already holds ${path}, and it could not be read back to compare; nothing was recorded.`);
  }
  if (existing.byteLength !== bytes.byteLength || digest(existing) !== digest(bytes)) {
    throw new DataError(`${bucket} already holds ${path} with other bytes (sha256 ${digest(existing).slice(0, 12)}…, ${existing.byteLength} bytes); nothing was recorded.`);
  }
  return false;
}
// Uploads the files, then calls the function that records them. If an upload or the call fails, the objects this
// call wrote (not ones that were already there) are removed with the same token, best effort, and the original
// error is thrown. 0012 lets that token remove only what no admin row records (admin-files) or a still pending
// analysis file (case-files), so a call that did commit despite the error keeps its files.
export async function uploadThenRecord<T>(bucket: string, files: { path: string; bytes: Buffer }[], record: () => Promise<T>): Promise<T> {
  return recordUploads(files, file => upload(bucket, file.path, file.bytes), paths => removeQuietly(bucket, paths), record);
}
// 0058 (second review of 2026-12-05, finding 6): what the server attests is what Storage holds. Each file is read back
// from its canonical path right before the check is recorded and the build or publish function is called; bytes other
// than the ones built (same SHA-256 and size) stop it there, before anything is recorded. SQL cannot read Storage's
// bytes, so this is the check; admin.record_checked_workbook is the service role's only, called after it.
export async function verifyStored(bucket: string, files: { path: string; bytes: Buffer }[]): Promise<void> {
  for (const file of files) {
    const stored = await download(bucket, file.path);
    if (stored.byteLength !== file.bytes.byteLength || digest(stored) !== digest(file.bytes)) {
      const name = file.path.split("/").at(-1);
      throw new DataError(`The stored ${name} does not hold the bytes the server built (sha256 ${digest(stored).slice(0, 12)}…); nothing was recorded.`);
    }
  }
}
async function removeQuietly(bucket: string, paths: string[]): Promise<void> {
  if (!paths.length) return;
  let problem: string;
  try {
    const { data, error } = await (await client()).storage.from(bucket).remove(paths);
    if (!error && (data?.length ?? 0) === paths.length) return;
    problem = error ? "storage refused" : `${data?.length ?? 0} removed`;
  } catch {
    problem = "request failed";
  }
  // Counts only: the paths name clients and orders, and the server log is not the place for them.
  console.warn(`release: could not remove ${paths.length} uploaded objects from ${bucket} after a failed call (${problem})`);
}

// ---------------------------------------------------------------- the seam

// Orders with an accepted results file (Processed or later, released ones too, for a new version), each with its versions.
export async function listReleaseOrders(): Promise<ReleaseOrder[]> {
  await staffSession();
  if (!live()) {
    const { state, datasets } = await demoDatasets();
    return applyDemoState(demoOrders, state).filter(order => order.stage >= PROCESSED).map(order => ({
      id: order.code, code: order.code, clientId: order.clientId, clientName: clientName(order.clientId), title: order.description, stage: order.stage,
      resultFileId: order.code, acceptedAt: (state.results ?? []).filter(result => result.orderCode === order.code).at(-1)?.acceptedAt ?? null,
      acceptedFiles: (state.results ?? []).filter(result => result.orderCode === order.code).length,
      releasedAt: order.releasedAt ?? null,
      versions: datasets.filter(dataset => dataset.orderCode === order.code).map(demoVersion),
    }));
  }
  const db = (await client()).schema("admin");
  // Every order and version, page by page (0074, ASTR14): the 1,001st order or a long version history is not cut.
  const rows = await readPaged<OrderRow>(() => db.from("order").select(orderSelect).in("stage", BUILD_STAGES).is("archived_at", null).order("order_number").order("id"));
  if (!rows.length) return [];
  const ids = rows.map(row => row.id);
  const [clients, fileRows, datasets, people] = await Promise.all([
    pagedIn<ClientRow>(Array.from(new Set(rows.map(row => row.client_id))), chunk => db.from("client").select("id, name").in("id", chunk).order("id")),
    // Accepted and superseded (0072): the live accepted one is used; the count tells a re-run. Page by page in a stable
    // order (review of 0072, ASTR14): many re-runs of one order must not push another order's file past max-rows.
    pagedIn<ResultFileRow>(ids, chunk => db.from("result_file").select("id, order_id, status, sha256, storage_path, sciex_os_version, processing_method, accepted_at, archived_at")
      .in("order_id", chunk).in("status", ["accepted", "superseded"]).order("order_id").order("accepted_at", { ascending: false }).order("id")),
    pagedIn<DatasetRow>(ids, chunk => db.from("dataset").select(datasetSelect).in("order_id", chunk).order("order_id").order("version").order("id")),
    liveStaff(db),
  ]);
  const records = await liveRecords(db, datasets, people);
  const clientById = new Map(clients.map(row => [row.id, row.name]));
  return rows.map(row => {
    const file = fileRows.find(item => item.order_id === row.id && item.status === "accepted" && !item.archived_at) ?? null;
    return {
      id: row.id, code: row.code, clientId: row.client_id, clientName: clientById.get(row.client_id) ?? "Client", title: row.title ?? "", stage: stageFromDb(row.stage),
      resultFileId: file?.id ?? null, acceptedAt: file?.accepted_at ?? null, acceptedFiles: fileRows.filter(item => item.order_id === row.id).length,
      releasedAt: records.filter(record => record.orderId === row.id && record.status === "released").at(-1)?.releasedAt ?? null,
      versions: records.filter(record => record.orderId === row.id).map(liveVersion),
    };
  }).filter(order => order.resultFileId || order.versions.length);
}

// The registry with each held sample's PatientTerm replaced by its person's client pseudonym (lib/pseudonym.ts): asks
// assign for the people of the samples the export holds. A refusal of ours is the build's refusal.
async function pseudonymised(names: string[], people: OrderRegistryEntry[], assign: (request: PseudonymRequest) => Map<string, string> | Promise<Map<string, string>>, pinned?: ReadonlyMap<string, string> | null): Promise<RegistryEntry[]> {
  const ours = (error: unknown) => error instanceof DataError ? error : new DataError(error instanceof Error ? error.message : "The pseudonyms could not be given; nothing was built.");
  let request: PseudonymRequest;
  try { request = orderPseudonymRequest(names, people, pinned); } catch (error) { throw ours(error); }
  const pseudonyms = await assign(request);
  try { return withPseudonyms(names, people, pseudonyms, pinned); } catch (error) { throw ours(error); }
}

// The pre-attestation check of the pseudonyms a build writes (third review of 2026-12-05, finding 6): none may be
// spelled by one of the client's patient codes or patient terms (intake accepts any; the allocator skipped those it
// knew). Throws the lab's wording; nothing is built, uploaded or recorded.
function refuseCollisions(match: SampleMatch, codesAndTerms: (string | null | undefined)[]) {
  const problem = collisionProblem(pseudonymCollisions(match.metadata.flatMap(item => item.PatientTerm ? [String(item.PatientTerm)] : []), codesAndTerms));
  if (problem) throw new DataError(`Not built: ${problem}`);
}
// The pseudonyms the build writes (PatientTerm; an empty or NA term stays as registered): what admin.record_checked_workbook
// rechecks (0059, Quick check 5).
const pseudonymsOf = (match: SampleMatch) => [...new Set(match.metadata.flatMap(item => item.PatientTerm && pseudonymNumberIn(String(item.PatientTerm)) !== null ? [String(item.PatientTerm)] : []))];
// The shared identifier check of the built workbook (0059, Review 1; lib/identifier-check.ts): no client-readable cell may
// carry one of the client's patient codes or patient terms (the FullName goes as registered, as agreed). Throws the
// lab's wording; nothing is uploaded or recorded.
async function refuseIdentifiers(bytes: Buffer, orderCode: string, codesAndTerms: (string | null | undefined)[]) {
  const problem = identifierProblem(await identifierHits(bytes, { texts: codesAndTerms, orderCodes: [orderCode] }), "An order dataset",
    "change it where it comes from (the order's sample registry or the results file) and build again.");
  if (problem) throw new DataError(`Not built: ${problem}`);
}
// W4c (risk 25): the lab's QC exclusions in force for the version being built (live ones; an order's exclusions are
// closed once it is built, 0027), by the injection name of their sample in this export: what Metadata qc_excluded /
// qc_exclusion_reason carry. An excluded sample the export does not hold has no row to mark. Recorded decisions only:
// no sample's data is dropped or altered. 0080 (ASTR1): the reason written is the label of the list (qc-public-reason.ts),
// never the lab's note; an exclusion without a code of the list publishes "Other".
type LiveQc = { sampleCode: string; publicReason: string | null | undefined };
// Round 2 (ASTR1): the writer takes the catalogue code and writes its label; it refuses anything else.
function qcExclusionsOf(match: SampleMatch, exclusions: LiveQc[]): QcExclusion[] {
  const byCode = new Map(exclusions.map(item => [item.sampleCode, publicReasonOf(item.publicReason)]));
  return match.sampleCodes.filter(item => byCode.has(item.sampleCode)).map(item => ({ sampleName: item.sampleName, reason: byCode.get(item.sampleCode)! }));
}
// The built workbook checked like a stored one before anything is uploaded (only labels of the list, TRUE/FALSE).
async function refuseBuiltQc(bytes: Buffer) {
  const problem = await storedWorkbookQcProblem(bytes);
  if (problem) throw new DataError(`Not built: ${problem}`);
}
// The same check at sign time on the stored workbook itself (live: its bytes must match the digest recorded at the build).
// 0080 (ASTR13): a missing workbook, or one without its Metadata sheet, is not a version from before W4c: it is refused.
async function refuseStoredQc(version: number, bytes: Buffer | Uint8Array | null | undefined) {
  const problem = await storedWorkbookQcProblem(bytes);
  if (problem) throw new DataError(`Dataset v${version} cannot be signed: ${problem} Build a new version, then sign that one.`);
}
// The demo client's patient codes and its orders' patient terms (what the demo build checks against).
async function demoCodesAndTerms(state: DemoState, clientId: string) {
  const studies = await demoStudyState();
  const clientOrders = applyDemoState(demoOrders, state).filter(item => item.clientId === clientId);
  return [...studies.patients.filter(patient => patient.clientId === clientId).map(patient => patient.code),
    ...clientOrders.flatMap(item => demoOrderSamples(item, state).map(sample => sample.patient_term))];
}

// Every patient code and sample patient term of the client (lab staff read both), page by page.
async function liveCodesAndTerms(db: Parameters<typeof visitPatients>[0], clientId: string) {
  const codes = await readPaged<{ id: string; code: string }>(() => db.from("patient").select("id, code").eq("client_id", clientId).order("id"));
  const terms = await readPaged<{ id: string; patient_term: string | null }>(() => db.from("sample").select("id, patient_term").eq("client_id", clientId).order("id"));
  return [...codes.map(row => row.code), ...terms.map(row => row.patient_term)];
}

// build_dataset: the server builds the dataset v1 workbook from the accepted TXT, splits it, stores each of the
// three files in admin-files under <client_id>/<order_code>/datasets/<its sha256>/ and records the manifest.
// Only this order's registered samples may be in the TXT; the version in the files is the one the database records.
// PatientTerm carries each person's client pseudonym (PX-01 ...; 0058), never the term the client wrote; FullName (the
// client's own sample name), TimePointTerm and the other columns go as registered.
export async function buildDataset(input: { orderId: string; actorId?: string }): Promise<{ datasetId: string; version: number }> {
  const session = await staffSession();
  requireBuilder(session.role);
  if (!live()) {
    const state = await readDemoState();
    const order = applyDemoState(demoOrders, state).find(item => item.code === input.orderId);
    if (!order) throw new DataError(`Order ${input.orderId} was not found.`);
    if (order.stage < PROCESSED) throw new DataError(`${order.code} is ${stages[order.stage]}; accept its results file before building a dataset.`);
    // An example order nobody registered in this browser stands for its example registry (Sample_001, ...).
    const registry: RegistryEntry[] = demoOrderSamples(order, state);
    const batch = order.batch ?? `B2026-0${order.code.slice(-2)}`;
    const names = registry.map((sample, i) => `${batch}_${pad3(i + 1)}_${sample.code}`);
    const sourceText = demoSourceText(order.code, names);
    const foreign = ownSamplesProblem(order.code, matchSamples(names, registry));
    if (foreign) throw new DataError(foreign);
    // 0058: PatientTerm is each person's client pseudonym (a sample with a visit: its patient; else the client's term).
    const studies = await demoStudyState();
    const visitPatient = (code: string) => studies.visits.find(visit => visit.id === studies.sampleVisit[code])?.patientId ?? null;
    const people: OrderRegistryEntry[] = registry.map(entry => ({ ...entry, patient_id: visitPatient(entry.code) }));
    const pseudonyms = demoClientPseudonyms(studies, order.clientId);
    const match = matchSamples(names, await pseudonymised(names, people, pseudonyms.assign));
    const codesAndTerms = await demoCodesAndTerms(state, order.clientId);
    refuseCollisions(match, codesAndTerms);
    const qcExclusions = qcExclusionsOf(match, (state.exclusions ?? []).filter(item => item.orderCode === order.code && !item.withdrawnAt));
    const version = (state.datasets ?? []).filter(dataset => dataset.orderCode === order.code).reduce((max, dataset) => Math.max(max, dataset.version), 0) + 1;
    const sciexOsVersion = "3.4.5 (example)";
    const processingMethod = "Example processing method";
    const built = await buildDatasetFiles({ sourceText, metadata: match.metadata, headerMode: match.headerMode, datasetVersion: String(version), sciexOsVersion, processingMethod, sampleCodes: match.sampleCodes, qcExclusions });
    await refuseBuiltQc(built.full.bytes);
    await refuseIdentifiers(built.full.bytes, order.code, codesAndTerms);
    const strip = (file: BuiltFile) => ({ sha256: file.sha256, sizeBytes: file.sizeBytes, sheets: file.sheets });
    const result = recordBuild(state, {
      order, actor: demoActor(session, input.actorId), now: new Date(), id: randomUUID(),
      files: { full: strip(built.full), analysis: strip(built.analysis), companion: strip(built.companion) },
      sourceSha256: (state.results ?? []).filter(item => item.orderCode === order.code).at(-1)?.sha256 ?? digest(Buffer.from(sourceText, "utf8")),
      headerMode: match.headerMode, matched: match.matched, samples: built.counts.samples, lipids: built.counts.lipids, sciexOsVersion, processingMethod,
    });
    storeDemoWorkbook(built.full.sha256, built.full.bytes);
    // A3-17, revisión u21: también el archivo de análisis, el que se deja en Files for the client si el cliente no abre Nexo.
    storeDemoWorkbook(built.analysis.sha256, built.analysis.bytes);
    await writeDemoState(result.state);
    if (pseudonyms.changed()) await writeDemoStudies(pseudonyms.save(studies));
    return { datasetId: result.dataset.id, version: result.dataset.version };
  }
  const db = (await client()).schema("admin");
  const order = await db.from("order").select(orderSelect).eq("id", input.orderId).is("archived_at", null).maybeSingle();
  if (order.error) throw refusal(order.error);
  const row = order.data as unknown as OrderRow | null;
  if (!row) throw new DataError("That order was not found.");
  const file = await db.from("result_file").select("id, order_id, status, sha256, storage_path, sciex_os_version, processing_method, accepted_at, summary")
    .eq("order_id", row.id).eq("status", "accepted").is("archived_at", null).order("accepted_at", { ascending: false }).order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (file.error) throw refusal(file.error);
  const accepted = file.data as unknown as ResultFileRow | null;
  if (!accepted) throw new DataError(`${row.code} has no accepted results file yet. Accept one in Ingest results first.`);
  // Page by page by a stable key (sample_number, then id): an order may hold more samples than PostgREST's max-rows.
  const sampleRows = await readPaged<SampleRow>(() => db.from("sample").select("id, sample_code, full_name, group1_term, group2_term, replicate_term, patient_term, time_point_term, visit_id")
    .eq("order_id", row.id).is("archived_at", null).order("sample_number").order("id"));
  const bytes = await download("admin-files", accepted.storage_path);
  if (digest(bytes) !== accepted.sha256) throw new DataError("The stored results file does not match the digest recorded when it was accepted; nothing was built.");
  const sourceText = sourceTextOf(bytes);
  const registry: RegistryEntry[] = sampleRows.map(sample => ({ code: sample.sample_code, full_name: sample.full_name, group1_term: sample.group1_term, group2_term: sample.group2_term, replicate_term: sample.replicate_term, patient_term: sample.patient_term, time_point_term: sample.time_point_term }));
  const names = unknownSampleNames(sourceText);
  // W4c review ASTR5: the pairs fixed when this file was reviewed. Round 2: a file accepted before they were kept is not
  // paired by today's FullNames (which may have been swapped since): it is reviewed and accepted again first.
  const pinned = pinnedPairs(accepted.summary);
  if (!pinned) throw new DataError(`${row.code}'s accepted results file was accepted before each injection was paired with its sample at review, so it cannot be built: a FullName may have changed since. Upload and accept the results file again in Ingest results, then build.`);
  const foreign = ownSamplesProblem(row.code, matchSamples(names, registry, pinned));
  if (foreign) throw new DataError(foreign);
  // 0058: PatientTerm is each person's client pseudonym: a sample with a visit names its patient (admin.visit, lab staff),
  // one without names the client's own term. Given (or read back) by admin.assign_client_pseudonyms before the build.
  const patientOf = await visitPatients(db, sampleRows.flatMap(sample => sample.visit_id ? [sample.visit_id] : []));
  const people: OrderRegistryEntry[] = registry.map((entry, i) => ({ ...entry, patient_id: patientOf.get(sampleRows[i].visit_id ?? "") ?? null }));
  const named = await pseudonymised(names, people, request => assignLivePseudonyms(db, row.client_id, request, refusal), pinned);
  const match = matchSamples(names, named, pinned);
  // W4c: the order's live exclusions (the client's live ones, page by page, kept for this order's live samples). 0080
  // (ASTR4): read again on every attempt, and listed in the server's attestation (sample id and code of the list), which
  // build_dataset compares with the live ones under the order lock (PT409: built again with them read again).
  // Round 2 (ASTR4): the attestation is exactly what the workbook carries: the samples it holds (qc_samples) and the
  // exclusions written for them (an exclusion of a sample the TXT does not hold has no row and is not attested), and
  // build_dataset compares it under the lock with the live exclusions of those same samples.
  const idOfCode = new Map(sampleRows.map(sample => [sample.sample_code, sample.id]));
  const workbookSamples = match.sampleCodes.map(item => idOfCode.get(item.sampleCode)!).sort();
  const orderSamples = new Map(sampleRows.map(sample => [sample.id, sample.sample_code]));
  const readQc = async () => {
    const rows = await readPaged<{ id: string; sample_id: string; public_reason: string | null }>(() => db.from("exclusion").select("id, sample_id, public_reason")
      .eq("client_id", row.client_id).is("archived_at", null).order("id"));
    const mine = rows.filter(item => orderSamples.has(item.sample_id));
    const workbook = qcExclusionsOf(match, mine.map(item => ({ sampleCode: orderSamples.get(item.sample_id)!, publicReason: item.public_reason })));
    const codeOfName = new Map(match.sampleCodes.map(item => [item.sampleName, item.sampleCode]));
    return {
      workbook,
      attested: workbook.map(item => ({ sample_id: idOfCode.get(codeOfName.get(item.sampleName)!)!, reason: item.reason })).sort((a, b) => a.sample_id.localeCompare(b.sample_id)),
    };
  };

  // The version is written into the files, so it is fixed before they are built: build_dataset refuses the files
  // under the order lock (PT409) when another build took that version meanwhile, and they are built again.
  for (let attempt = 1; ; attempt++) {
    const latest = await db.from("dataset").select("version").eq("order_id", row.id).order("version", { ascending: false }).limit(1).maybeSingle();
    if (latest.error) throw refusal(latest.error);
    const version = num((latest.data as unknown as { version: number } | null)?.version) + 1;
    const qc = await readQc();
    const built = await buildDatasetFiles({
      sourceText, sourceSha256: accepted.sha256, metadata: match.metadata, headerMode: match.headerMode, datasetVersion: String(version),
      sciexOsVersion: accepted.sciex_os_version, processingMethod: accepted.processing_method, sampleCodes: match.sampleCodes, qcExclusions: qc.workbook,
    });
    await refuseBuiltQc(built.full.bytes);
    // 0059 (Quick check 5, Review 1): the client's codes and terms read again on every attempt (intake never waits for a
    // build), then the pseudonyms and every client-readable cell checked against them, before anything is uploaded.
    const codesAndTerms = await liveCodesAndTerms(db, row.client_id);
    refuseCollisions(match, codesAndTerms);
    await refuseIdentifiers(built.full.bytes, row.code, codesAndTerms);
    const paths = datasetPaths(row.client_id, row.code, { full: built.full.sha256, analysis: built.analysis.sha256, companion: built.companion.sha256 });
    const files = [{ path: paths.full, bytes: built.full.bytes }, { path: paths.analysis, bytes: built.analysis.bytes }, { path: paths.companion, bytes: built.companion.bytes }];
    // If anything below fails (a stale version included), this attempt's own uploads are removed again (0012).
    const datasetId = await uploadThenRecord("admin-files", files, async () => {
      // 0058: the server's record of the three files it built with pseudonyms, once Storage holds exactly them at their
      // canonical paths; build_dataset refuses any others.
      await verifyStored("admin-files", files);
      await recordCheckedWorkbook({ userId: session.userId, orderId: row.id, version, sha256: built.full.sha256, analysisSha256: built.analysis.sha256, companionSha256: built.companion.sha256, pseudonyms: pseudonymsOf(match), resultFileId: accepted.id, qcExclusions: qc.attested, qcSamples: workbookSamples });
      // Round 2 (ASTR17): the attestation now protects these digests from another attempt's clean-up (0081
      // is_referenced_admin_file); read them back once more, so a file removed just before that is noticed here.
      await verifyStored("admin-files", files);
      const { data, error } = await db.rpc("build_dataset", {
        p_order_id: row.id, p_result_file_id: accepted.id, p_expected_version: version, p_storage_path: paths.full, p_sha256: built.full.sha256,
        p_analysis_sha256: built.analysis.sha256, p_analysis_size_bytes: built.analysis.sizeBytes,
        p_companion_sha256: built.companion.sha256, p_companion_size_bytes: built.companion.sizeBytes,
      });
      if (!error) return String(data);
      throw error.code === "PT409" ? new StaleVersion() : refusal(error);
    }).catch((error: unknown) => {
      if (error instanceof StaleVersion) return null;
      throw error;
    });
    if (datasetId !== null) {
      // 0037: how many samples and lipids this version holds, for the Datasets list. The build stands if this fails.
      try { await db.rpc("record_dataset_counts", { p_dataset_id: datasetId, p_samples: built.counts.samples, p_lipids: built.counts.lipids }); } catch { /* the list shows a dash */ }
      return { datasetId, version };
    }
    if (attempt >= BUILD_ATTEMPTS) throw new DataError(`Other builds of ${row.code} kept taking the next version, or its QC exclusions kept changing; nothing was recorded. Try again.`);
  }
}

export async function getDataset(id: string): Promise<ReleaseView | null> {
  const session = await staffSession();
  if (!live()) {
    const { state, datasets } = await demoDatasets();
    const dataset = datasets.find(item => item.id === id);
    if (!dataset) return null;
    return {
      dataset: fromDemo(dataset, state), policy: demoPolicy(state), people: demoLabStaff, me: demoActor(session),
      versions: datasets.filter(item => item.orderCode === dataset.orderCode).map(demoVersion), demoActors: demoLabStaff,
    };
  }
  const db = (await client()).schema("admin");
  const row = await db.from("dataset").select(datasetSelect).eq("id", id).maybeSingle();
  if (row.error) throw refusal(row.error);
  if (!row.data) return null;
  const dataset = row.data as unknown as DatasetRow;
  const [people, policy, siblings] = await Promise.all([liveStaff(db), livePolicy(db), db.from("dataset").select(datasetSelect).eq("order_id", dataset.order_id).order("version")]);
  if (siblings.error) throw refusal(siblings.error);
  const records = await liveRecords(db, (siblings.data ?? []) as unknown as DatasetRow[], people);
  const record = records.find(item => item.id === id) ?? (await liveRecords(db, [dataset], people))[0];
  return { dataset: record, policy, people, me: liveMe(session, people), versions: records.map(liveVersion), demoActors: null };
}

// The stored dataset workbook of a version, exactly its bytes, for the release page's preview and Download Excel.
// Read only, and only when the bytes still match the SHA-256 recorded at the build; anything else fails closed.
export async function readDatasetWorkbook(dataset: Pick<DatasetRecord, "orderCode" | "version" | "full">): Promise<{ bytes: Buffer; fileName: string }> {
  await staffSession();
  const fileName = `${dataset.orderCode}_dataset_v${dataset.version}.xlsx`;
  if (!live()) {
    const bytes = readDemoWorkbook(dataset.full.sha256);
    if (!bytes) throw new DataError("The example workbook of this version is not available any more (the demo server restarted). Build a new version to preview it.");
    return { bytes: Buffer.from(bytes), fileName };
  }
  if (!dataset.full.path) throw new DataError("This version has no stored workbook on record.");
  const bytes = await download("admin-files", dataset.full.path);
  if (digest(bytes) !== dataset.full.sha256) throw new DataError("The stored workbook does not match the digest recorded when this version was built; it is not shown.");
  return { bytes, fileName };
}

// A3-17, revisión u21 (hallazgo 2): el archivo de análisis guardado de una versión (Abundance + Metadata, lo que abre Nexo),
// exactamente sus bytes y solo si coinciden con el SHA-256 y el tamaño registrados al construirla; si no, falla cerrado.
// Nunca el libro completo del lab (Internal_Standards, QC_Injections y Provenance se quedan en Admin).
export async function readAnalysisWorkbook(dataset: Pick<DatasetRecord, "orderCode" | "version" | "analysis">): Promise<{ bytes: Buffer; fileName: string }> {
  await staffSession();
  const fileName = `${dataset.orderCode}_analysis_v${dataset.version}.xlsx`;
  const { sha256, sizeBytes, path } = dataset.analysis;
  let bytes: Buffer | undefined;
  if (!live()) bytes = readDemoWorkbook(sha256);
  else if (path) bytes = await download("admin-files", path);
  if (!bytes) throw new DataError("The analysis file of this version is not available.");
  if (!sha256 || digest(bytes) !== sha256 || bytes.byteLength !== sizeBytes) throw new DataError("The stored analysis file does not match the digest recorded when this version was built.");
  return { bytes: Buffer.from(bytes), fileName };
}

// Every dataset version the signed-in person may see, by order and version.
export async function listDatasets(): Promise<DatasetRecord[]> {
  await staffSession();
  if (!live()) {
    const { state, datasets } = await demoDatasets();
    return datasets.map(dataset => fromDemo(dataset, state));
  }
  const db = (await client()).schema("admin");
  // Versions of archived orders stay out of the list, like the orders themselves (an inner embed filters the rows).
  const [rows, people] = await Promise.all([db.from("dataset").select(`${datasetSelect}, order!inner(archived_at)`).is("order.archived_at", null)
    .order("created_at", { ascending: false }), liveStaff(db)]);
  if (rows.error) throw refusal(rows.error);
  return (await liveRecords(db, (rows.data ?? []) as unknown as DatasetRow[], people)).sort(byOrderAndVersion);
}

// 0059 (Review 5): a version built before client pseudonyms (0058; admin.dataset_privacy false or no row) is never
// signed or released; nor (Review 1 follow-up) a version whose files the Admin server attested before the current
// identifier check (admin.checked_workbook.identifier_scan null: recorded before 0059's scan of every client-readable
// cell). The database refuses both too (admin.sign_dataset / release_dataset). Checked here first, so the lab reads what
// to do and nothing is called or announced.
async function refuseUnpseudonymised(db: ReturnType<Awaited<ReturnType<typeof client>>["schema"]>, datasetId: string): Promise<void> {
  const [found, privacy] = await Promise.all([
    db.from("dataset").select("id, version, order_id, sha256").eq("id", datasetId).maybeSingle(),
    db.from("dataset_privacy").select("dataset_id, pseudonymised").eq("dataset_id", datasetId).maybeSingle(),
  ]);
  if (found.error) throw refusal(found.error);
  if (privacy.error) throw refusal(privacy.error);
  const dataset = found.data as unknown as { version: number; order_id: string; sha256: string } | null;
  if (!dataset) return;
  if ((privacy.data as unknown as { pseudonymised: boolean } | null)?.pseudonymised !== true) {
    throw new DataError(`Dataset v${dataset.version} was built before client pseudonyms: its workbook carries patient terms and the client would see nothing. Build a new version first (Build dataset), then sign and release that one.`);
  }
  const checked = await db.from("checked_workbook").select("id").eq("order_id", dataset.order_id).eq("version", dataset.version).eq("sha256", dataset.sha256)
    .not("identifier_scan", "is", null).limit(1);
  if (checked.error) throw refusal(checked.error);
  if (!(checked.data ?? []).length) {
    throw new DataError(`Dataset v${dataset.version} was checked before the current identifier check (every client-readable cell for the client's patient codes and patient terms). Build a new version first (Build dataset), then sign and release that one.`);
  }
}

// admin.sign_dataset(p_dataset_id, p_role, p_note) returns uuid
export async function signDataset(input: { datasetId: string; role: SignerRole; note: string | null; actorId?: string }): Promise<void> {
  const note = input.note?.trim() || null;
  if (!live()) {
    const state = await readDemoState();
    const dataset = (state.datasets ?? []).find(item => item.id === input.datasetId);
    // The demo keeps workbooks in this server's memory only: one gone with a restart cannot be checked, so it is not signed
    // (0080, ASTR13: a missing workbook is not a version from before W4c).
    if (dataset) await refuseStoredQc(dataset.version, readDemoWorkbook(dataset.full.sha256));
    return demoWrite((state, actor) => ({ state: recordSignature(state, { datasetId: input.datasetId, actor, role: input.role, note, now: new Date(), id: randomUUID() }), result: undefined }), input.actorId);
  }
  await staffSession();
  const db = (await client()).schema("admin");
  await refuseUnpseudonymised(db, input.datasetId);
  // W4c: the QC decisions of the stored workbook, checked again before the signature (the database checks the attested
  // codes, 0080; it cannot read the workbook). ASTR13: a version without its stored workbook is not signed.
  const found = await db.from("dataset").select("id, version, client_id, storage_path, sha256").eq("id", input.datasetId).maybeSingle();
  if (found.error) throw refusal(found.error);
  const stored = found.data as unknown as { version: number; client_id: string; storage_path: string | null; sha256: string } | null;
  if (stored) {
    if (!stored.storage_path) throw new DataError(`Dataset v${stored.version} cannot be signed: it has no stored workbook on record. Build a new version, then sign that one.`);
    const bytes = await download("admin-files", stored.storage_path);
    if (digest(bytes) !== stored.sha256) throw new DataError(`Dataset v${stored.version} cannot be signed: its stored workbook does not match the digest recorded when it was built.`);
    await refuseStoredQc(stored.version, bytes);
  }
  await rpc("sign_dataset", { p_dataset_id: input.datasetId, p_role: input.role, p_note: note });
}
// admin.release_dataset(p_dataset_id, p_companion_path) (0030): the signed version becomes released. Nexo opens
// it from Admin's own record and admin-files; Team is retired, so nothing is copied anywhere.
export async function releaseDataset(input: { datasetId: string; actorId?: string }): Promise<void> {
  if (!live()) {
    const dataset = await demoWrite((state, actor) => ({
      state: recordRelease(state, { datasetId: input.datasetId, actor, now: new Date() }),
      result: (state.datasets ?? []).find(item => item.id === input.datasetId),
    }), input.actorId);
    if (dataset) {
      const { id, orderCode, version, clientId } = dataset;
      await notify({ kind: "dataset_released", datasetId: id, orderId: orderCode, code: orderCode, version, clientId, clientName: demoClients.find(client => client.id === clientId)?.name ?? "your client", requestedBy: await requesterOf(orderCode, "code") });
    }
    return;
  }
  await staffSession();
  const db = (await client()).schema("admin");
  const row = await db.from("dataset").select(datasetSelect).eq("id", input.datasetId).maybeSingle();
  if (row.error) throw refusal(row.error);
  const dataset = row.data as unknown as DatasetRow | null;
  if (!dataset) throw new DataError("That dataset was not found.");
  if (dataset.status !== "built") throw new DataError(`Dataset v${dataset.version} is already ${dataset.status}.`);
  await refuseUnpseudonymised(db, dataset.id);
  const order = await db.from("order").select(orderSelect).eq("id", dataset.order_id).maybeSingle();
  if (order.error) throw refusal(order.error);
  const code = (order.data as unknown as OrderRow | null)?.code;
  if (!code) throw new DataError("The order of this dataset was not found.");
  // 0086 (ASTR1): the release and its email (the Notifications matrix's row, 0036: lab Operators, the client's admins
  // and the requester) are written in one transaction; it is sent after the response, else by the outbox timer.
  sendQueued(await rpc("release_dataset_notify", { p_dataset_id: dataset.id, p_companion_path: filePaths(dataset, code).companion }));
}

// ---------------------------------------------------------------- A3-17: el libro de análisis en Files for the client

// A3-17 (auditoría 2026-12-04, revisión u21): si el cliente no puede abrir Nexo (la regla del portal del cliente,
// clientNexoLink: la URL de Nexo, la puerta del entorno para clientes y el interruptor del lab para ese cliente), publicar
// una versión añade su archivo de análisis guardado (readAnalysisWorkbook) como archivo de esa versión exacta en el pedido:
// oculto y sin confirmar, con la fila, el almacenamiento y las reglas de addDeliverable. Alguien del lab lo confirma y lo
// muestra con los controles de 0059. Nunca lanza: la publicación queda hecha pase lo que pase aquí, y la página de la
// versión lee lo que de verdad hay en Files.
export async function clientOpensNexo(dataset: Pick<DatasetRecord, "id" | "clientId">): Promise<boolean> {
  return clientNexoLink(dataset.id, await clientNexoAccess(dataset.clientId)) !== null;
}
const workbookTitle = (version: number) => `Analysis workbook, dataset v${version}`;
// El libro de análisis de una versión en Files: vivo, de esa versión y con el digest de su archivo de análisis. Un archivo
// del pedido con los mismos bytes no lo es.
const isVersionWorkbook = (item: Deliverable, version: number, analysisSha256: string) =>
  !item.retiredAt && item.datasetVersion === version && item.sha256 === analysisSha256;

// Las versiones del pedido de una versión, con el digest de su archivo de análisis.
type OrderVersion = { id: string; version: number; status: DatasetStatus; archivedAt: string | null; orderCode: string; analysisSha256: string };
async function orderVersions(datasetId: string): Promise<OrderVersion[]> {
  if (!live()) {
    const datasets = (await readDemoState()).datasets ?? [];
    const self = datasets.find(item => item.id === datasetId);
    return datasets.filter(item => self && item.orderCode === self.orderCode).map(item => ({
      id: item.id, version: item.version, status: item.status, archivedAt: item.archivedAt, orderCode: item.orderCode, analysisSha256: item.analysis.sha256 }));
  }
  const db = (await client()).schema("admin");
  const self = await db.from("dataset").select("id, order_id").eq("id", datasetId).maybeSingle();
  if (self.error) throw refusal(self.error);
  const orderId = (self.data as { order_id: string } | null)?.order_id;
  if (!orderId) return [];
  const rows = await db.from("dataset").select("id, version, status, archived_at, analysis_sha256, order:order(code)").eq("order_id", orderId);
  if (rows.error) throw refusal(rows.error);
  type Row = { id: string; version: number; status: DatasetStatus; archived_at: string | null; analysis_sha256: string | null; order: { code: string } | { code: string }[] | null };
  return ((rows.data ?? []) as unknown as Row[]).map(row => {
    const order = Array.isArray(row.order) ? row.order[0] : row.order;
    return { id: row.id, version: row.version, status: row.status, archivedAt: row.archived_at, orderCode: order?.code ?? "", analysisSha256: row.analysis_sha256 ?? "" };
  });
}

// Revisión u21 (hallazgo 3): el libro de análisis de una versión retirada, sustituida o que ya no es la vigente deja de verse
// y de descargarse: se retira (retire_deliverable, con su motivo; el lab conserva la fila y el archivo). Solo ese libro;
// ningún otro archivo cambia. Nunca lanza: si no se puede (por ejemplo, quien firma no es Operator, Admin ni Owner), la
// página de la versión lo dice leyendo Files.
async function retireWorkbooks(versions: OrderVersion[], reason: (version: OrderVersion) => string): Promise<void> {
  if (!versions.length) return;
  try {
    const { items } = await listOrderDeliverables(versions[0].orderCode);
    for (const version of versions) {
      for (const item of items.filter(file => isVersionWorkbook(file, version.version, version.analysisSha256))) await retireDeliverable(item.id, reason(version));
    }
  } catch {
    // Solo la cuenta: el mensaje puede nombrar la carpeta del cliente.
    console.warn("release: an analysis workbook of a pulled version was not retired");
  }
}
async function retirePulledWorkbook(datasetId: string, reason: (version: OrderVersion) => string): Promise<void> {
  const versions = await orderVersions(datasetId).catch(() => []);
  await retireWorkbooks(versions.filter(item => item.id === datasetId), reason);
}

export async function shareReleasedWorkbook(datasetId: string): Promise<"nexo" | "added" | "failed"> {
  try {
    const view = await getDataset(datasetId);
    const dataset = view?.dataset;
    if (!dataset || dataset.status !== "released" || dataset.archivedAt) return "failed";
    // Publicar una versión nueva deja de ofrecer el libro de las anteriores aún publicadas.
    const older = (await orderVersions(dataset.id)).filter(item => item.status === "released" && !item.archivedAt && item.version < dataset.version);
    await retireWorkbooks(older, item => `Dataset v${item.version} was replaced by v${dataset.version}.`);
    if (await clientOpensNexo(dataset)) return "nexo";
    if (!live() && demoWorkbookShareRefused.has(dataset.orderCode)) return "failed";
    const { bytes, fileName } = await readAnalysisWorkbook(dataset);
    const upload = checkUpload({ title: workbookTitle(dataset.version), kind: "table", fileName, bytes: new Uint8Array(bytes), visible: false, attach: "dataset", datasetId: dataset.id, checked: false });
    if (!upload.ok) return "failed";
    const result = await addDeliverable(dataset.orderCode, upload.value, { ownVersion: true });
    if (result === "added") return "added";
    // "duplicate": ya está solo si la fila es de esta versión (una segunda vuelta o un alta a mano del mismo archivo); un
    // archivo del pedido con los mismos bytes no cuenta.
    if (result !== "duplicate") return "failed";
    const { items } = await listOrderDeliverables(dataset.orderCode);
    return items.some(item => isVersionWorkbook(item, dataset.version, dataset.analysis.sha256)) ? "added" : "failed";
  } catch {
    // Solo la cuenta: el mensaje puede nombrar la carpeta del cliente.
    console.warn("release: the analysis workbook was not added to the order's files");
    return "failed";
  }
}

// Revisión u21 (hallazgo 6): la respuesta de Release espera la copia como mucho WORKBOOK_SHARE_WAIT_MS; después sigue sin
// esperarla ("late") y la página cuenta lo que haya en Files (si aún no está: que no se pudo añadir, con el enlace para
// añadirlo a mano).
export const WORKBOOK_SHARE_WAIT_MS = 10_000;
export async function shareReleasedWorkbookWithin(datasetId: string, ms = WORKBOOK_SHARE_WAIT_MS): Promise<"nexo" | "added" | "failed" | "late"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">(resolve => { timer = setTimeout(() => resolve("late"), ms); });
  try {
    return await Promise.race([shareReleasedWorkbook(datasetId), late]);
  } finally {
    clearTimeout(timer);
  }
}

// Lo que la página de una versión dice de su libro de análisis, leído de Files. Versión publicada vigente cuyo cliente no
// abre Nexo: "waiting" (está y el cliente aún no lo ve), "shown" (el cliente lo ve), "missing" (no está), "unknown" (Files
// no se pudo leer). Versión retirada, sustituida o que ya no es la vigente: "kept" si su libro sigue vivo en Files (no se
// pudo retirar), si no null. null también cuando el cliente abre la versión en Nexo.
export type WorkbookShare = "waiting" | "shown" | "missing" | "unknown" | "kept";
export function workbookShare(items: Deliverable[] | null, version: number, analysisSha256: string): WorkbookShare {
  if (!items) return "unknown";
  const file = items.find(item => isVersionWorkbook(item, version, analysisSha256));
  if (!file) return "missing";
  return clientMaySee(file) ? "shown" : "waiting";
}
export async function releasedWorkbookShare(dataset: Pick<DatasetRecord, "orderCode" | "status" | "archivedAt" | "version" | "analysis">, current: boolean, opensNexo: boolean): Promise<WorkbookShare | null> {
  if (dataset.status === "built") return null;
  const items = await listOrderDeliverables(dataset.orderCode).then(files => files.items, error => { if (error instanceof DataError) return null; throw error; });
  if (dataset.status !== "released" || dataset.archivedAt || !current) {
    return items?.some(item => isVersionWorkbook(item, dataset.version, dataset.analysis.sha256)) ? "kept" : null;
  }
  if (opensNexo) return null;
  return workbookShare(items, dataset.version, dataset.analysis.sha256);
}

// admin.withdraw_dataset(p_dataset_id, p_reason, p_hide_order_files) (0085, risk 24): the database queues the
// "dataset_withdrawn" email with the reason in the same transaction (the requester, the client's admins and members as
// for a release, under the matrix), and on request hides the order's own files (those not joined to a version); this
// process sends the email after the response, else the server's outbox timer does.
export async function withdrawDataset(input: { datasetId: string; reason: string; hideOrderFiles?: boolean; actorId?: string }): Promise<void> {
  const hideOrderFiles = input.hideOrderFiles === true;
  if (!live()) {
    const dataset = await demoWrite((state, actor) => ({
      state: recordWithdrawal(state, { datasetId: input.datasetId, actor, reason: input.reason, now: new Date() }),
      result: (state.datasets ?? []).find(item => item.id === input.datasetId),
    }), input.actorId);
    if (dataset) await demoWithdrawn(dataset, input.reason.trim(), hideOrderFiles);
  } else {
    await staffSession();
    const queued = await rpc("withdraw_dataset", { p_dataset_id: input.datasetId, p_reason: input.reason.trim(), p_hide_order_files: hideOrderFiles });
    sendQueued(queued);
  }
  // Revisión u21 (hallazgo 3): su libro de análisis en Files deja de verse y descargarse.
  await retirePulledWorkbook(input.datasetId, version => `Dataset v${version.version} was withdrawn.`);
}

// The demo: the order's own visible files hidden on request, and the email logged as the demo logs every email.
async function demoWithdrawn(dataset: { id: string; orderCode: string; version: number; clientId: string }, reason: string, hideOrderFiles: boolean): Promise<void> {
  let hidden = 0;
  if (hideOrderFiles) {
    const stored = (await readDemoDeliverables()) ?? [];
    const next = stored.map(item => item.orderCode === dataset.orderCode && item.datasetVersion === null && !item.retiredAt && item.visibleToClient
      ? (hidden++, { ...item, visibleToClient: false }) : item);
    if (hidden) await writeDemoDeliverables(next);
  }
  await notify({
    kind: "dataset_withdrawn", datasetId: dataset.id, orderId: dataset.orderCode, code: dataset.orderCode, version: dataset.version, clientId: dataset.clientId,
    clientName: demoClients.find(client => client.id === dataset.clientId)?.name ?? "your client", requestedBy: await requesterOf(dataset.orderCode, "code"),
    reason, filesHidden: hidden > 0,
  });
}

// admin.supersede_dataset(p_dataset_id, p_new_dataset_id)
export async function supersedeDataset(input: { datasetId: string; newDatasetId: string; actorId?: string }): Promise<void> {
  if (!live()) await demoWrite((state, actor) => ({ state: recordSupersede(state, { datasetId: input.datasetId, newDatasetId: input.newDatasetId, actor, now: new Date() }), result: undefined }), input.actorId);
  else {
    await staffSession();
    await rpc("supersede_dataset", { p_dataset_id: input.datasetId, p_new_dataset_id: input.newDatasetId });
  }
  // Revisión u21 (hallazgo 3): su libro de análisis en Files deja de verse y descargarse.
  const versions = await orderVersions(input.datasetId).catch(() => []);
  const newer = versions.find(item => item.id === input.newDatasetId)?.version;
  await retireWorkbooks(versions.filter(item => item.id === input.datasetId), version => `Dataset v${version.version} was superseded${newer ? ` by v${newer}` : ""}.`);
}

// A3-14 (auditoría del 2026-12-04): las versiones que esperan la firma de quien entra, para la cuenta junto a Release en
// el menú y la portada. Solo lee: versiones construidas y vigentes de pedidos no archivados, sus firmas vivas, el personal
// y la política, con la misma regla que la página de la versión (versionTurn, por waitingForSignature) y, en el demo, las
// mismas personas de ejemplo. La más antigua primero.
// Revisión u20: una sola lectura por petición (cache de React: el layout y la portada la comparten), las versiones página
// a página y sus firmas en tandas de 100 ids, también página a página: el tope de filas no esconde ninguna y ninguna URL
// lleva todos los ids.
type WaitingRow = { id: string; version: number; status: DatasetStatus; archived_at: string | null; order: { code: string } | { code: string }[] | null; client: { name: string } | { name: string }[] | null };
const SIGNATURE_BATCH = 100;
export const listSignaturesWaiting = cache(async (): Promise<SignatureWaiting[]> => {
  const session = await staffSession();
  if (!live()) {
    const { state, datasets } = await demoDatasets();
    const oldest = [...datasets].sort((a, b) => a.builtAt.localeCompare(b.builtAt));
    return waitingForSignature(oldest, demoPolicy(state), demoLabStaff, demoActor(session), demoLabStaff)
      .map(dataset => ({ id: dataset.id, orderCode: dataset.orderCode, version: dataset.version, clientName: clientName(dataset.clientId) }));
  }
  const db = (await client()).schema("admin");
  const [built, people, policy] = await Promise.all([
    readPaged<WaitingRow>(() => db.from("dataset").select("id, version, status, archived_at, order!inner(code, archived_at), client(name)")
      .eq("status", "built").is("archived_at", null).is("order.archived_at", null).order("created_at").order("id")),
    liveStaff(db), livePolicy(db),
  ]);
  const me = liveMe(session, people);
  if (!built.length || !me) return [];
  const signatures: { id: string; dataset_id: string; user_id: string }[] = [];
  for (let i = 0; i < built.length; i += SIGNATURE_BATCH) {
    const ids = built.slice(i, i + SIGNATURE_BATCH).map(row => row.id);
    signatures.push(...await readPaged<{ id: string; dataset_id: string; user_id: string }>(() =>
      db.from("signature").select("id, dataset_id, user_id").in("dataset_id", ids).is("archived_at", null).order("id")));
  }
  const first = <T>(value: T | T[] | null) => (Array.isArray(value) ? value[0] : value) ?? null;
  return waitingForSignature(built.map(row => ({ ...row, archivedAt: row.archived_at, signatures: signatures.filter(item => item.dataset_id === row.id).map(item => ({ userId: item.user_id })) })), policy, people, me)
    .map(row => ({ id: row.id, orderCode: first(row.order)?.code ?? shortId(row.id), version: row.version, clientName: first(row.client)?.name ?? "Client" }));
});

export async function getReleasePolicy(): Promise<PolicyView> {
  const session = await staffSession();
  if (!live()) {
    const state = await readDemoState();
    return { policy: demoPolicy(state), staff: demoLabStaff.filter(isLabStaff), me: demoActor(session), canEdit: true, demoActors: demoLabStaff };
  }
  const db = (await client()).schema("admin");
  const [people, policy] = await Promise.all([liveStaff(db), livePolicy(db)]);
  const me = liveMe(session, people);
  return { policy, staff: people.filter(isLabStaff), me, canEdit: me?.role === "owner", demoActors: null };
}

// admin.set_release_policy(p_eligible_signers, p_required_signatures)
export async function setReleasePolicy(input: { eligibleSigners: string[]; requiredSignatures: number; actorId?: string }): Promise<void> {
  if (!live()) return demoWrite((state, actor) => ({ state: setDemoPolicy(state, { eligibleSigners: input.eligibleSigners, requiredSignatures: input.requiredSignatures, actor, now: new Date() }), result: undefined }), input.actorId);
  await staffSession();
  await rpc("set_release_policy", { p_eligible_signers: input.eligibleSigners, p_required_signatures: input.requiredSignatures });
}
