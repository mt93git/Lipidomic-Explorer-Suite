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
import { assignLivePseudonyms, demoClientPseudonyms } from "./pseudonyms";
import { recordCheckedWorkbook } from "./checked-workbook";
import { download, uploadThenRecord, verifyStored } from "./release";
import { adminDb, demoStudyState, readPaged, refusal } from "./study-intake";

// Study datasets (0048) for the study page's panel. Live: reads admin.study, admin."order", admin.dataset and
// admin.study_dataset through the signed-in user's client (RLS: lab staff), downloads the sources' workbooks from
// admin-files (checked against their recorded sha256), builds the version (lib/study-dataset-build.ts), uploads it with
// the same token and records it only through admin.publish_study_dataset. Each patient is named by its client pseudonym,
// the one every published workbook of the client uses (admin.assign_client_pseudonyms, 0058), and the client's patient
// codes are what the build checks never appear.
// Demo: STD001 has v1 (ORD044's dataset) and may publish v2 (adds ORD057's), built from the same synthetic exports the
// demo release builds.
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

// An order's released demo workbook (built as today, with its QC columns): its STD001 samples (each draw with a day; ORD057's Crisis draw was not in it),
// injected as <batch>_<n>_<code> like the demo release builds them, registered with a FullName that names no patient
// (<sample code>_<matrix>) and the patient code as PatientTerm, as a lab types it.
async function demoSourceWorkbook(ref: OrderDatasetRef, state: DemoStudyState): Promise<StudySource> {
  const samples = demoStudySamples[ref.orderCode] ?? [];
  const batch = demoOrders.find(order => order.code === ref.orderCode)?.batch ?? null;
  const names = samples.map((sample, i) => `${batch ?? `B2026-0${ref.orderCode.slice(-2)}`}_${String(i + 1).padStart(3, "0")}_${sample.code}`);
  const registry: RegistryEntry[] = samples.map(sample => ({
    code: sample.code, full_name: `${sample.code}_${sample.matrix}`, group1_term: sample.matrix, group2_term: null,
    replicate_term: null, patient_term: sample.patient_term, time_point_term: sample.time_point_term,
  }));
  const match = matchSamples(names, registry);
  const built = await buildDatasetFiles({ sourceText: demoSourceText(ref.orderCode, names), metadata: match.metadata, headerMode: match.headerMode, datasetVersion: String(ref.version), sampleCodes: match.sampleCodes,
    // W4c round 2: an order version built today carries the lab's QC decisions (the demo's released examples exclude none).
    qcExclusions: [] });
  const links: StudySourceSample[] = registry.map(entry => {
    const visit = state.visits.find(item => item.id === state.sampleVisit[entry.code]);
    return { code: entry.code, fullName: entry.full_name, patientId: visit?.patientId ?? null, day: visit?.day ?? null, batch };
  });
  return { datasetId: ref.id, orderCode: ref.orderCode, version: ref.version, sha256: built.full.sha256, bytes: built.full.bytes, samples: links };
}

// The demo's admin.assign_client_pseudonyms for the study's client (data/pseudonyms.ts), asked for patients only.
function demoPseudonyms(state: DemoStudyState, clientId: string) {
  const store = demoClientPseudonyms(state, clientId);
  return { ...store, assign: async (ids: string[], patientTerms: [string, string][] = []) => patientPseudonyms(ids, store.assign({ patientIds: ids, termKeys: [], patientTerms })) };
}
const patientPseudonyms = (ids: string[], named: Map<string, string>) => new Map(ids.flatMap(id => named.has(`patient:${id}`) ? [[id, named.get(`patient:${id}`)!] as const] : []));
const demoCodes = (state: DemoStudyState, clientId: string) => state.patients.filter(item => item.clientId === clientId).map(item => item.code);
// The client's own patient terms in the demo: those of the study samples it registered (demoStudySamples).
const demoTerms = () => Object.values(demoStudySamples).flat().map(sample => sample.patient_term);

// ---------------------------------------------------------------- live

type DbStudy = { id: string; client_id: string; code: string; title: string };
type DbDataset = { id: string; order_id: string; version: number; status: string; archived_at: string | null; released_at: string | null; storage_path: string; sha256: string };
type DbStudyDataset = { id: string; version: number; status: "released" | "withdrawn"; released_at: string; released_by: string | null; sha256: string; storage_path: string; source_dataset_ids: string[]; sample_count: number | null; lipid_count: number | null };
type Db = Awaited<ReturnType<typeof adminDb>>;
const DATASET_COLUMNS = "id, order_id, version, status, archived_at, released_at, storage_path, sha256";

// PostgREST takes the ids in the URL: ask in slices; each slice page by page in the stable order the caller gives
// (PostgREST's max-rows cuts any longer answer; review of 2026-12-05, finding 5).
async function rowsIn<T>(ids: string[], read: (slice: string[]) => Parameters<typeof readPaged>[0] extends () => infer Q ? Q : never): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += 150) {
    const slice = ids.slice(i, i + 150);
    out.push(...await readPaged<T>(() => read(slice)));
  }
  return out;
}

async function liveView(db: Db, code: string) {
  const found = await db.from("study").select("id, client_id, code, title").eq("code", code.toUpperCase()).maybeSingle();
  if (found.error) throw refusal(found.error);
  if (!found.data) return null;
  const row = found.data as DbStudy;
  const study: Study = { id: row.id, clientId: row.client_id, code: row.code, title: row.title };
  const [orderRows, versions] = await Promise.all([
    readPaged<{ id: string; code: string; archived_at: string | null }>(() => db.from("order").select("id, code, archived_at").eq("study_id", study.id).order("id")),
    readPaged<DbStudyDataset>(() => db.from("study_dataset").select("id, version, status, released_at, released_by, sha256, storage_path, source_dataset_ids, sample_count, lipid_count").eq("study_id", study.id).order("version")),
  ]);
  const datasets = await rowsIn<DbDataset>(orderRows.map(item => item.id), slice => db.from("dataset").select(DATASET_COLUMNS).in("order_id", slice).order("id"));
  // 0058: which versions were built with pseudonyms (lab-only marker); a version without one was not.
  const pseudonymised = new Set((await rowsIn<{ study_dataset_id: string; pseudonymised: boolean }>(versions.map(item => item.id),
    slice => db.from("dataset_privacy").select("study_dataset_id, pseudonymised").in("study_dataset_id", slice).order("id"))).filter(row => row.pseudonymised).map(row => row.study_dataset_id));
  // Sources of earlier versions whose order left the study since.
  const known = new Set(datasets.map(item => item.id));
  const missing = [...new Set(versions.flatMap(item => item.source_dataset_ids))].filter(id => !known.has(id));
  datasets.push(...await rowsIn<DbDataset>(missing, slice => db.from("dataset").select(DATASET_COLUMNS).in("id", slice).order("id")));
  const codes = new Map(orderRows.map(item => [item.id, item.code]));
  const unknownOrders = [...new Set(datasets.map(item => item.order_id))].filter(id => !codes.has(id));
  for (const item of await rowsIn<{ id: string; code: string }>(unknownOrders, slice => db.from("order").select("id, code").in("id", slice).order("id"))) codes.set(item.id, item.code);
  const ref = (item: DbDataset): OrderDatasetRef => ({ id: item.id, orderCode: codes.get(item.order_id) ?? "?", version: item.version, releasedAt: item.released_at });
  const liveOrders = new Set(orderRows.filter(item => !item.archived_at).map(item => item.id));
  const current = datasets.filter(item => liveOrders.has(item.order_id) && item.status === "released" && !item.archived_at).map(ref);
  const people = await rowsIn<{ user_id: string; display_name: string | null }>([...new Set(versions.flatMap(item => item.released_by ? [item.released_by] : []))],
    slice => db.from("lab_staff").select("user_id, display_name").in("user_id", slice).order("user_id"));
  const byId = new Map(datasets.map(item => [item.id, item]));
  const list: StudyDatasetVersion[] = versions.map(item => ({
    id: item.id, version: item.version, status: item.status, releasedAt: item.released_at, sha256: item.sha256,
    releasedBy: item.released_by ? people.find(person => person.user_id === item.released_by)?.display_name?.trim() || "Lab staff" : null,
    sources: item.source_dataset_ids.map(id => byId.get(id) ? ref(byId.get(id)!) : { id, orderCode: "?", version: 0, releasedAt: null }),
    samples: item.sample_count, lipids: item.lipid_count, pseudonymised: pseudonymised.has(item.id),
  }));
  return { study, versions: list, current, datasets: byId, rows: versions };
}

// The order's samples with their visit's patient (its id) and day, and Admin's batch code (the batches its aliquots were injected in).
async function liveSamples(db: Db, orderIds: string[]): Promise<Map<string, StudySourceSample[]>> {
  type SampleRow = { id: string; order_id: string; sample_code: string; full_name: string; visit_id: string | null; patient_term?: string | null };
  // Every read page by page by id (a study may hold more samples than PostgREST's max-rows).
  const samples = await rowsIn<SampleRow>(orderIds, slice => db.from("sample").select("id, order_id, sample_code, full_name, visit_id, patient_term").in("order_id", slice).order("id"));
  const visits = await rowsIn<{ id: string; patient_id: string; day: number | null }>([...new Set(samples.flatMap(item => item.visit_id ? [item.visit_id] : []))],
    slice => db.from("visit").select("id, patient_id, day").in("id", slice).order("id"));
  const aliquots = await rowsIn<{ id: string; sample_id: string }>(samples.map(item => item.id), slice => db.from("aliquot").select("id, sample_id").in("sample_id", slice).order("id"));
  const injections = await rowsIn<{ aliquot_id: string; batch_version_id: string }>(aliquots.map(item => item.id), slice => db.from("injection").select("aliquot_id, batch_version_id").in("aliquot_id", slice).order("id"));
  const versions = await rowsIn<{ id: string; batch_id: string }>([...new Set(injections.map(item => item.batch_version_id))], slice => db.from("batch_version").select("id, batch_id").in("id", slice).order("id"));
  const batches = await rowsIn<{ id: string; name: string }>([...new Set(versions.map(item => item.batch_id))], slice => db.from("batch").select("id, name").in("id", slice).order("id"));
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
    const list = out.get(sample.order_id) ?? [];
    list.push({ code: sample.sample_code, fullName: sample.full_name, patientId: visit?.patient_id ?? null, day: visit?.day ?? null, batch: batchOf(sample.id), patientTerm: sample.patient_term ?? null });
    out.set(sample.order_id, list);
  }
  return out;
}

// Every patient code of the client (archived ones too): what the build checks no cell of the workbook carries. Lab
// staff read admin.patient (0056); page by page.
const liveCodes = async (db: Db, clientId: string) =>
  (await readPaged<{ id: string; code: string }>(() => db.from("patient").select("id, code").eq("client_id", clientId).order("id"))).map(row => row.code);
// Every patient term of the client's samples (archived ones too): what no pseudonym of the workbook may spell (0058).
const liveTerms = async (db: Db, clientId: string) =>
  (await readPaged<{ id: string; patient_term: string | null }>(() => db.from("sample").select("id, patient_term").eq("client_id", clientId).order("id"))).map(row => row.patient_term);
// The client pseudonyms of these patients, given now to those without one (admin.assign_client_pseudonyms, 0058).
// 0059 (Review 7): with each linked sample's own patient term, so one person keeps one pseudonym.
const livePseudonyms = (db: Db, clientId: string) => async (ids: string[], patientTerms: [string, string][]) =>
  patientPseudonyms(ids, await assignLivePseudonyms(db, clientId, { patientIds: ids, termKeys: [], patientTerms }, refusal));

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
    const pseudonyms = demoPseudonyms(state, view.study.clientId);
    const built = await buildStudyWorkbook({ studyCode: view.study.code, version: view.plan.version, sources, patientCodes: demoCodes(state, view.study.clientId), clientTerms: demoTerms(), pseudonyms: pseudonyms.assign });
    if (built.blockers.length) {
      if (pseudonyms.changed()) await writeDemoStudies(pseudonyms.save(state));
      throw new DataError(`Not published: ${built.blockers.join(" ")}`);
    }
    storeDemoWorkbook(built.sha256, built.bytes);
    const record: DemoStudyDataset = {
      id: `example-study-dataset-${view.study.code.toLowerCase()}-v${view.plan.version}`, studyCode: view.study.code, version: view.plan.version, status: "released",
      releasedAt: new Date().toISOString(), releasedBy: session.displayName, sha256: built.sha256, sourceIds: view.plan.sources.map(item => item.id),
      samples: built.samples, lipids: built.lipids,
    };
    await writeDemoStudies(pseudonyms.save({ ...state, studyDatasets: [...demoRecords(state), record] }));
    return { id: record.id, version: record.version };
  }
  const db = await adminDb();
  for (let attempt = 1; ; attempt++) {
    const view = await liveView(db, code);
    if (!view) throw new DataError(`Study ${code} was not found.`);
    const plan = planNextVersion(view.current, view.versions);
    if (!plan.enabled) throw new DataError(plan.reason);
    const rows = plan.sources.map(ref => view.datasets.get(ref.id)!);
    const [samples, patientCodes, clientTerms] = await Promise.all([liveSamples(db, [...new Set(rows.map(row => row.order_id))]), liveCodes(db, view.study.clientId), liveTerms(db, view.study.clientId)]);
    const sources: StudySource[] = await Promise.all(plan.sources.map(async (ref, i) => {
      const update = plan.updates.find(item => item.to.id === ref.id);
      return {
        datasetId: ref.id, orderCode: ref.orderCode, version: ref.version, sha256: rows[i].sha256, bytes: await download("admin-files", rows[i].storage_path),
        samples: samples.get(rows[i].order_id) ?? [], replaces: update ? { datasetId: update.from.id, version: update.from.version } : null,
      };
    }));
    let built;
    try {
      built = await buildStudyWorkbook({ studyCode: view.study.code, version: plan.version, sources, patientCodes, clientTerms, pseudonyms: livePseudonyms(db, view.study.clientId) });
    } catch (error) {
      if (error instanceof DataError) throw error;
      throw new DataError(error instanceof Error ? error.message : "The study dataset could not be built.");
    }
    if (built.blockers.length) throw new DataError(`Not published: ${built.blockers.join(" ")}`);
    const path = studyDatasetPath(view.study.clientId, view.study.code, built.sha256, plan.version);
    const files = [{ path, bytes: built.bytes }];
    const id = await uploadThenRecord("admin-files", files, async () => {
      // 0058: the server's record of the workbook it built with pseudonyms and checked, once Storage holds exactly it at
      // its canonical path (read back); publish_study_dataset refuses any other.
      await verifyStored("admin-files", files);
      // 0059 (Quick check 5): with the pseudonyms it carries; the database rechecks them against the client's codes and
      // terms as they are now (each attempt reads codes and terms again, above).
      await recordCheckedWorkbook({ userId: session.userId, studyId: view.study.id, version: plan.version, sha256: built.sha256, pseudonyms: [...new Set(built.rows.flatMap(row => row.PatientNumber ? [row.PatientNumber] : []))] });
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
    // The synthetic v1, or a version whose bytes the demo server no longer holds: built again from the same sources,
    // with the client's pseudonyms (saved when this gives the first ones, so a later version keeps them).
    const sources = await Promise.all(record.sourceIds.map(id => demoRef(id)).filter((ref): ref is OrderDatasetRef => Boolean(ref)).map(ref => demoSourceWorkbook(ref, state)));
    const study = state.studies.find(item => item.code === record.studyCode);
    const pseudonyms = demoPseudonyms(state, study?.clientId ?? "");
    const built = await buildStudyWorkbook({ studyCode: record.studyCode, version: record.version, sources, patientCodes: study ? demoCodes(state, study.clientId) : [], pseudonyms: pseudonyms.assign });
    if (pseudonyms.changed()) await writeDemoStudies(pseudonyms.save(state));
    return { bytes: built.bytes, fileName };
  }
  const db = await adminDb();
  const view = await liveView(db, code);
  const row = view?.rows.find(item => item.version === version);
  if (!view || !row) return null;
  const bytes = await download("admin-files", row.storage_path);
  if (digest(bytes) !== row.sha256) throw new DataError("The stored study dataset does not match the digest recorded when it was published; it is not shown.");
  return { bytes, fileName };
}
