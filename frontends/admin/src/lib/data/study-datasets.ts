import "server-only";
import { demoOrders } from "../demo";
import { getEnvironment } from "../environment";
import { matchSamples, type RegistryEntry } from "../release";
import { buildDatasetFiles, digest } from "../release-build";
import { demoSourceText } from "../release-demo";
import { DataError } from "../samples";
import { requireWorkspace } from "../session";
import { demoStudySamples, type DemoStudyDataset, type DemoStudyState, type Study } from "../study";
import { buildStudyWorkbook, type StudySource, type StudySourceSample } from "../study-dataset-build";
import { planNextVersion, studyDatasetPath, type NextVersionPlan, type OrderDatasetRef, type StudyDatasetVersion } from "../study-dataset";
import { readDemoWorkbook, storeDemoWorkbook, writeDemoStudies } from "./demo-store";
import { download, uploadThenRecord } from "./release";
import { adminDb, demoStudyState, refusal } from "./study-intake";

// Study datasets (0048) for the study page's panel. Live: reads admin.study, admin."order", admin.dataset and
// admin.study_dataset through the signed-in user's client (RLS: lab staff), downloads the sources' workbooks from
// admin-files (checked against their recorded sha256), builds the version (lib/study-dataset-build.ts), uploads it with
// the same token and records it only through admin.publish_study_dataset. Demo: STD001 has v1 (ORD044's dataset) and
// may publish v2 (adds ORD057's), built from the same synthetic exports the demo release builds.
const live = () => !getEnvironment().mock;
const WRITERS = ["Owner", "Admin", "Operator"];

export type StudyDatasetView = {
  study: Study; versions: StudyDatasetVersion[]; current: OrderDatasetRef[]; plan: NextVersionPlan; canPublish: boolean;
};

async function staff() {
  const session = await requireWorkspace("staff");
  return { session, writer: WRITERS.includes(session.role) };
}
function requireWriter(writer: boolean) {
  if (!writer) throw new DataError("Lab Operator access is required to publish a study dataset.");
}

// ---------------------------------------------------------------- demo (synthetic)

// The demo's released order datasets of STD001 (the panel's only sources): ORD044 v1, then ORD057 v1.
const DEMO_SOURCES: Record<string, OrderDatasetRef[]> = {
  STD001: [
    { id: "example-dataset-ord044-v1", orderCode: "ORD044", version: 1, releasedAt: "2026-11-20T15:00:00-05:00" },
    { id: "example-dataset-ord057-v1", orderCode: "ORD057", version: 1, releasedAt: "2026-11-27T11:30:00-05:00" },
  ],
};
const DEMO_V1: DemoStudyDataset = {
  id: "example-study-dataset-std001-v1", studyCode: "STD001", version: 1, status: "released", releasedAt: "2026-11-21T10:00:00-05:00",
  releasedBy: "Demo Reviewer A", sha256: "", sourceIds: ["example-dataset-ord044-v1"], samples: demoStudySamples.ORD044.length, lipids: null,
};
const demoRecords = (state: DemoStudyState) => state.studyDatasets ?? [DEMO_V1];
const demoRef = (id: string) => Object.values(DEMO_SOURCES).flat().find(item => item.id === id);
const fromDemo = (record: DemoStudyDataset): StudyDatasetVersion => ({
  id: record.id, version: record.version, status: record.status, releasedAt: record.releasedAt, releasedBy: record.releasedBy, sha256: record.sha256,
  sources: record.sourceIds.map(id => demoRef(id) ?? { id, orderCode: "?", version: 0, releasedAt: null }), samples: record.samples, lipids: record.lipids,
});

// An order's released demo workbook: its STD001 samples (each draw with a day; ORD057's Crisis draw was not in it),
// injected as <batch>_<n>_<code> like the demo release builds them.
async function demoSourceWorkbook(ref: OrderDatasetRef, state: DemoStudyState): Promise<StudySource> {
  const samples = demoStudySamples[ref.orderCode] ?? [];
  const batch = demoOrders.find(order => order.code === ref.orderCode)?.batch ?? null;
  const names = samples.map((sample, i) => `${batch ?? `B2026-0${ref.orderCode.slice(-2)}`}_${String(i + 1).padStart(3, "0")}_${sample.code}`);
  const registry: RegistryEntry[] = samples.map(sample => ({
    code: sample.code, full_name: `${sample.patient_term}_${sample.time_point_term}_${sample.matrix}`, group1_term: sample.matrix, group2_term: null,
    replicate_term: null, patient_term: sample.patient_term, time_point_term: sample.time_point_term,
  }));
  const match = matchSamples(names, registry);
  const built = await buildDatasetFiles({ sourceText: demoSourceText(ref.orderCode, names), metadata: match.metadata, headerMode: match.headerMode, datasetVersion: String(ref.version) });
  const links: StudySourceSample[] = registry.map(entry => {
    const visit = state.visits.find(item => item.id === state.sampleVisit[entry.code]);
    const patient = visit ? state.patients.find(item => item.id === visit.patientId) : undefined;
    return { code: entry.code, fullName: entry.full_name, patient: patient?.code ?? null, day: visit?.day ?? null, batch };
  });
  return { datasetId: ref.id, orderCode: ref.orderCode, version: ref.version, sha256: built.full.sha256, bytes: built.full.bytes, samples: links };
}

// ---------------------------------------------------------------- live

type DbStudy = { id: string; client_id: string; code: string; title: string };
type DbDataset = { id: string; order_id: string; version: number; status: string; archived_at: string | null; released_at: string | null; storage_path: string; sha256: string };
type DbStudyDataset = { id: string; version: number; status: "released" | "withdrawn"; released_at: string; released_by: string | null; sha256: string; storage_path: string; source_dataset_ids: string[]; sample_count: number | null; lipid_count: number | null };
type Db = Awaited<ReturnType<typeof adminDb>>;
const DATASET_COLUMNS = "id, order_id, version, status, archived_at, released_at, storage_path, sha256";

// PostgREST takes the ids in the URL: ask in slices.
async function rowsIn<T>(ids: string[], read: (slice: string[]) => PromiseLike<{ data: unknown; error: { code?: string; message: string } | null }>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += 150) {
    const { data, error } = await read(ids.slice(i, i + 150));
    if (error) throw refusal(error);
    out.push(...((data ?? []) as T[]));
  }
  return out;
}

async function liveView(db: Db, code: string) {
  const found = await db.from("study").select("id, client_id, code, title").eq("code", code.toUpperCase()).maybeSingle();
  if (found.error) throw refusal(found.error);
  if (!found.data) return null;
  const row = found.data as DbStudy;
  const study: Study = { id: row.id, clientId: row.client_id, code: row.code, title: row.title };
  const [orders, published] = await Promise.all([
    db.from("order").select("id, code, archived_at").eq("study_id", study.id),
    db.from("study_dataset").select("id, version, status, released_at, released_by, sha256, storage_path, source_dataset_ids, sample_count, lipid_count").eq("study_id", study.id).order("version"),
  ]);
  if (orders.error) throw refusal(orders.error);
  if (published.error) throw refusal(published.error);
  const orderRows = (orders.data ?? []) as { id: string; code: string; archived_at: string | null }[];
  const versions = (published.data ?? []) as DbStudyDataset[];
  const datasets = await rowsIn<DbDataset>(orderRows.map(item => item.id), slice => db.from("dataset").select(DATASET_COLUMNS).in("order_id", slice));
  // Sources of earlier versions whose order left the study since.
  const known = new Set(datasets.map(item => item.id));
  const missing = [...new Set(versions.flatMap(item => item.source_dataset_ids))].filter(id => !known.has(id));
  datasets.push(...await rowsIn<DbDataset>(missing, slice => db.from("dataset").select(DATASET_COLUMNS).in("id", slice)));
  const codes = new Map(orderRows.map(item => [item.id, item.code]));
  const unknownOrders = [...new Set(datasets.map(item => item.order_id))].filter(id => !codes.has(id));
  for (const item of await rowsIn<{ id: string; code: string }>(unknownOrders, slice => db.from("order").select("id, code").in("id", slice))) codes.set(item.id, item.code);
  const ref = (item: DbDataset): OrderDatasetRef => ({ id: item.id, orderCode: codes.get(item.order_id) ?? "?", version: item.version, releasedAt: item.released_at });
  const liveOrders = new Set(orderRows.filter(item => !item.archived_at).map(item => item.id));
  const current = datasets.filter(item => liveOrders.has(item.order_id) && item.status === "released" && !item.archived_at).map(ref);
  const people = await rowsIn<{ user_id: string; display_name: string | null }>([...new Set(versions.flatMap(item => item.released_by ? [item.released_by] : []))],
    slice => db.from("lab_staff").select("user_id, display_name").in("user_id", slice));
  const byId = new Map(datasets.map(item => [item.id, item]));
  const list: StudyDatasetVersion[] = versions.map(item => ({
    id: item.id, version: item.version, status: item.status, releasedAt: item.released_at, sha256: item.sha256,
    releasedBy: item.released_by ? people.find(person => person.user_id === item.released_by)?.display_name?.trim() || "Lab staff" : null,
    sources: item.source_dataset_ids.map(id => byId.get(id) ? ref(byId.get(id)!) : { id, orderCode: "?", version: 0, releasedAt: null }),
    samples: item.sample_count, lipids: item.lipid_count,
  }));
  return { study, versions: list, current, datasets: byId, rows: versions };
}

// The order's samples with their visit's patient and day, and Admin's batch code (the batches its aliquots were injected in).
async function liveSamples(db: Db, orderIds: string[]): Promise<Map<string, StudySourceSample[]>> {
  type SampleRow = { id: string; order_id: string; sample_code: string; full_name: string; visit_id: string | null };
  const samples = await rowsIn<SampleRow>(orderIds, slice => db.from("sample").select("id, order_id, sample_code, full_name, visit_id").in("order_id", slice));
  const visits = await rowsIn<{ id: string; patient_id: string; day: number | null }>([...new Set(samples.flatMap(item => item.visit_id ? [item.visit_id] : []))],
    slice => db.from("visit").select("id, patient_id, day").in("id", slice));
  const patients = await rowsIn<{ id: string; code: string }>([...new Set(visits.map(item => item.patient_id))], slice => db.from("patient").select("id, code").in("id", slice));
  const aliquots = await rowsIn<{ id: string; sample_id: string }>(samples.map(item => item.id), slice => db.from("aliquot").select("id, sample_id").in("sample_id", slice));
  const injections = await rowsIn<{ aliquot_id: string; batch_version_id: string }>(aliquots.map(item => item.id), slice => db.from("injection").select("aliquot_id, batch_version_id").in("aliquot_id", slice));
  const versions = await rowsIn<{ id: string; batch_id: string }>([...new Set(injections.map(item => item.batch_version_id))], slice => db.from("batch_version").select("id, batch_id").in("id", slice));
  const batches = await rowsIn<{ id: string; name: string }>([...new Set(versions.map(item => item.batch_id))], slice => db.from("batch").select("id, name").in("id", slice));
  const batchOf = (sampleId: string) => {
    const names = aliquots.filter(item => item.sample_id === sampleId)
      .flatMap(aliquot => injections.filter(item => item.aliquot_id === aliquot.id))
      .map(injection => batches.find(batch => batch.id === versions.find(version => version.id === injection.batch_version_id)?.batch_id)?.name)
      .filter((name): name is string => Boolean(name));
    return [...new Set(names)].sort().join(", ") || null;
  };
  const out = new Map<string, StudySourceSample[]>();
  for (const sample of samples) {
    const visit = visits.find(item => item.id === sample.visit_id);
    const patient = visit ? patients.find(item => item.id === visit.patient_id) : undefined;
    const list = out.get(sample.order_id) ?? [];
    list.push({ code: sample.sample_code, fullName: sample.full_name, patient: patient?.code ?? null, day: visit?.day ?? null, batch: batchOf(sample.id) });
    out.set(sample.order_id, list);
  }
  return out;
}

// ---------------------------------------------------------------- the seam

export async function getStudyDatasets(code: string): Promise<StudyDatasetView | null> {
  const { writer } = await staff();
  if (!live()) {
    const state = await demoStudyState();
    const study = state.studies.find(item => item.code.toLowerCase() === code.toLowerCase());
    if (!study) return null;
    const versions = demoRecords(state).filter(item => item.studyCode === study.code).map(fromDemo);
    const current = DEMO_SOURCES[study.code] ?? [];
    return { study, versions, current, plan: planNextVersion(current, versions), canPublish: writer };
  }
  const view = await liveView(await adminDb(), code);
  if (!view) return null;
  return { study: view.study, versions: view.versions, current: view.current, plan: planNextVersion(view.current, view.versions), canPublish: writer };
}

class StaleVersion extends Error {}

// Publish version N+1: every released, current order dataset of the study again (so it keeps every sample of vN and
// adds the new ones). Refused, with the reason, when nothing is new or Nexo could not open the result.
export async function publishStudyDataset(code: string): Promise<{ id: string; version: number }> {
  const { session, writer } = await staff();
  requireWriter(writer);
  if (!live()) {
    const state = await demoStudyState();
    const view = await getStudyDatasets(code);
    if (!view) throw new DataError(`Study ${code} was not found.`);
    if (!view.plan.enabled) throw new DataError(view.plan.reason);
    const sources = await Promise.all(view.plan.sources.map(ref => demoSourceWorkbook(ref, state)));
    for (const update of view.plan.updates) {
      const source = sources.find(item => item.datasetId === update.to.id);
      if (source) source.replaces = { datasetId: update.from.id, version: update.from.version };
    }
    const built = await buildStudyWorkbook({ studyCode: view.study.code, version: view.plan.version, sources });
    if (built.blockers.length) throw new DataError(`Not published: ${built.blockers.join(" ")}`);
    storeDemoWorkbook(built.sha256, built.bytes);
    const record: DemoStudyDataset = {
      id: `example-study-dataset-${view.study.code.toLowerCase()}-v${view.plan.version}`, studyCode: view.study.code, version: view.plan.version, status: "released",
      releasedAt: new Date().toISOString(), releasedBy: session.displayName, sha256: built.sha256, sourceIds: view.plan.sources.map(item => item.id),
      samples: built.samples, lipids: built.lipids,
    };
    await writeDemoStudies({ ...state, studyDatasets: [...demoRecords(state), record] });
    return { id: record.id, version: record.version };
  }
  const db = await adminDb();
  for (let attempt = 1; ; attempt++) {
    const view = await liveView(db, code);
    if (!view) throw new DataError(`Study ${code} was not found.`);
    const plan = planNextVersion(view.current, view.versions);
    if (!plan.enabled) throw new DataError(plan.reason);
    const rows = plan.sources.map(ref => view.datasets.get(ref.id)!);
    const samples = await liveSamples(db, [...new Set(rows.map(row => row.order_id))]);
    const sources: StudySource[] = await Promise.all(plan.sources.map(async (ref, i) => {
      const update = plan.updates.find(item => item.to.id === ref.id);
      return {
        datasetId: ref.id, orderCode: ref.orderCode, version: ref.version, sha256: rows[i].sha256, bytes: await download("admin-files", rows[i].storage_path),
        samples: samples.get(rows[i].order_id) ?? [], replaces: update ? { datasetId: update.from.id, version: update.from.version } : null,
      };
    }));
    let built;
    try {
      built = await buildStudyWorkbook({ studyCode: view.study.code, version: plan.version, sources });
    } catch (error) {
      throw new DataError(error instanceof Error ? error.message : "The study dataset could not be built.");
    }
    if (built.blockers.length) throw new DataError(`Not published: ${built.blockers.join(" ")}`);
    const path = studyDatasetPath(view.study.clientId, view.study.code, built.sha256, plan.version);
    const id = await uploadThenRecord("admin-files", [{ path, bytes: built.bytes }], async () => {
      const { data, error } = await db.rpc("publish_study_dataset", {
        p_study_id: view.study.id, p_expected_version: plan.version, p_storage_path: path, p_sha256: built.sha256,
        p_source_dataset_ids: plan.sources.map(item => item.id), p_sample_count: built.samples, p_lipid_count: built.lipids,
      });
      if (!error) return String(data);
      throw error.code === "PT409" ? new StaleVersion() : refusal(error);
    }).catch((error: unknown) => {
      if (error instanceof StaleVersion) return null;
      throw error;
    });
    if (id !== null) return { id, version: plan.version };
    if (attempt >= 3) throw new DataError(`Other publishes of ${view.study.code} kept taking the next version; nothing was recorded. Try again.`);
  }
}

// The stored workbook of one version, exactly its bytes (checked against the recorded sha256), for Download.
export async function readStudyDatasetWorkbook(code: string, version: number): Promise<{ bytes: Buffer; fileName: string } | null> {
  await staff();
  const fileName = `${code.toUpperCase()}_study_dataset_v${version}.xlsx`;
  if (!live()) {
    const state = await demoStudyState();
    const record = demoRecords(state).find(item => item.studyCode.toLowerCase() === code.toLowerCase() && item.version === version);
    if (!record) return null;
    const stored = record.sha256 ? readDemoWorkbook(record.sha256) : undefined;
    if (stored) return { bytes: Buffer.from(stored), fileName };
    // The synthetic v1, or a version whose bytes the demo server no longer holds: built again from the same sources.
    const sources = await Promise.all(record.sourceIds.map(id => demoRef(id)).filter((ref): ref is OrderDatasetRef => Boolean(ref)).map(ref => demoSourceWorkbook(ref, state)));
    return { bytes: (await buildStudyWorkbook({ studyCode: record.studyCode, version: record.version, sources })).bytes, fileName };
  }
  const db = await adminDb();
  const view = await liveView(db, code);
  const row = view?.rows.find(item => item.version === version);
  if (!view || !row) return null;
  const bytes = await download("admin-files", row.storage_path);
  if (digest(bytes) !== row.sha256) throw new DataError("The stored study dataset does not match the digest recorded when it was published; it is not shown.");
  return { bytes, fileName };
}
