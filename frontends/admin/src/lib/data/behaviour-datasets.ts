import "server-only";
import { atlasGroupChanges, leftOutReason } from "../behaviour-atlas-groups";
import { buildBehaviourWorkbook, conditionCodeProblems, sha256Hex, type BehaviourSnapshot } from "../behaviour-dataset-build";
import { getEnvironment } from "../environment";
import { patientTermsOf, pseudonymCollisions } from "../pseudonym";
import { defaultPolicy, isEligibleSigner, type LabRole, type ReleasePolicy } from "../release";
import { DataError } from "../samples";
import { requireWorkspace } from "../session";
import type { DemoBehaviourDataset, DemoStudyState, Study } from "../study";
import { createServiceClient } from "../supabase/service";
import { readBehaviourGroups, readBehaviourPair } from "./atlas-behaviour";
import { writeDemoStudies } from "./demo-store";
import { assignLivePseudonyms } from "./pseudonyms";
import { download, uploadThenRecord, verifyStored } from "./release";
import { adminDb, demoStudyState, readPaged, refusal } from "./study-intake";

// Behaviour datasets of a study (phase P3; docs/integration/behaviour-admin.md sections 3 to 7) for the study page's
// behaviour block. Lab staff only (the page asks for the staff workspace).
// - Build (lab writers): pseudonyms first (admin.assign_client_pseudonyms, for the included patients without one), then
//   one snapshot (admin.behaviour_build_snapshot), the bridge pair read once (data/atlas-behaviour.ts), the workbook and
//   its frozen manifest (lib/behaviour-dataset-build.ts), upload, read back with the same sha256, the service role's
//   attestation (admin.record_checked_behaviour_workbook) and admin.publish_behaviour_dataset: version N, built, which
//   lab staff may open in Nexo ("not signed") and client members may not.
// - Sign (release signers under the current release policy, Operators it lists included; the builder may sign, F11
//   default; G5.4): the stored object read back by the server and its digest compared with the
//   version's, recorded by the service role (admin.record_checked_behaviour_bytes), the condition texts and pseudonyms
//   checked again against the client's codes and terms read now, then admin.sign_behaviour_dataset, which locks what it
//   reads, re-checks the frozen manifest with the same full scan in SQL and releases the version to client members in
//   the same transaction.
// - Messages to staff are fixed texts with codes (G5.8; P3ASTRA-17): never a Storage path, a Storage or database
//   message, or a text of the Atlas.
// - Lab notes: for a released version, how many draws the Atlas now groups otherwise (Atlas R8, from the status file);
//   for lab writers, the study's visits with an Atlas tube that the latest version does not carry, with why (Atlas R7).
// Demo: STD001 shows a signed v1 and an unsigned v2 (synthetic records, no workbook); Build and Sign change only this
// browser's demo state.
const live = () => !getEnvironment().mock;
const WRITERS = ["Owner", "Admin", "Operator"];
// Demo only: the default release policy (0005: lab Owner and Admin). Live: the current admin.release_policy, as
// admin.is_release_signer reads it (lib/release.ts isEligibleSigner); the database decides again at signing time.
const SIGNERS = ["Owner", "Admin"];

export type BehaviourVersion = {
  id: string; version: number; status: "built" | "released" | "withdrawn"; builtAt: string; builtBy: string | null;
  releasedAt: string | null; releasedBy: string | null; draws: number; samples: number; sha256: string; changes: string[];
  // Released versions only: draws whose Atlas group differs now (null: not known, or not released).
  atlasGroupChanged: number | null;
};
// leftOut: lab writers only, for the latest version that is not withdrawn (null otherwise).
export type BehaviourDatasetView = {
  study: Study; versions: BehaviourVersion[]; nextVersion: number; canBuild: boolean; canSign: boolean;
  leftOut: { version: number; visits: string[] } | null;
};

async function staff() {
  const session = await requireWorkspace("staff");
  const writer = WRITERS.includes(session.role);
  if (!live()) return { session, writer, signer: SIGNERS.includes(session.role) };
  return { session, writer, signer: isEligibleSigner(await currentPolicy(), { userId: session.userId, name: session.displayName, role: session.role.toLowerCase() as LabRole }) };
}
// The current release policy (lab staff read admin.release_policy, 0005), or the default when the lab never set one.
async function currentPolicy(): Promise<ReleasePolicy> {
  const db = await adminDb();
  const { data, error } = await db.from("release_policy").select("eligible_signers, required_signatures, set_by, created_at").is("archived_at", null).maybeSingle();
  if (error) throw refusal(error);
  const row = data as { eligible_signers: string[] | null; required_signatures: number; set_by: string | null; created_at: string } | null;
  return row ? { eligibleSigners: row.eligible_signers ?? [], requiredSignatures: row.required_signatures, setBy: row.set_by, setAt: row.created_at } : defaultPolicy;
}

// ---------------------------------------------------------------- demo (synthetic)

const DEMO_SEED: DemoBehaviourDataset[] = [
  { id: "example-behaviour-std001-v1", studyCode: "STD001", version: 1, status: "released", builtAt: "2026-12-01T10:00:00-05:00", builtBy: "Demo Operator",
    releasedAt: "2026-12-01T15:00:00-05:00", releasedBy: "Demo Reviewer A", draws: 12, samples: 20, sha256: "b".repeat(64), changes: [], atlasGroupChanged: 1 },
  { id: "example-behaviour-std001-v2", studyCode: "STD001", version: 2, status: "built", builtAt: "2026-12-07T09:30:00-05:00", builtBy: "Demo Operator",
    releasedAt: null, releasedBy: null, draws: 14, samples: 24, sha256: "c".repeat(64), changes: ["DR004 group changed", "DR013 added", "DR014 added"] },
];
const demoRecords = (state: DemoStudyState) => state.behaviourDatasets ?? DEMO_SEED;
const fromDemo = (record: DemoBehaviourDataset): BehaviourVersion => ({ ...record, atlasGroupChanged: record.status === "released" ? record.atlasGroupChanged ?? null : null });
const DEMO_LEFT_OUT = ["SYN-002 D7: eligible since this version was built; it will be in the next version"];
const latestLive = <T extends { version: number; status: string }>(list: T[]) => [...list].reverse().find(item => item.status !== "withdrawn") ?? null;

// ---------------------------------------------------------------- live

type Db = Awaited<ReturnType<typeof adminDb>>;
type DbVersion = { id: string; version: number; status: BehaviourVersion["status"]; built_at: string; built_by: string | null; released_at: string | null; released_by: string | null;
  draw_count: number; sample_count: number; sha256: string; storage_path: string };
const CHANGE_WORDS: Record<string, string> = { added: "added", removed: "removed", group_changed: "group changed", values_changed: "values changed" };

async function liveStudy(db: Db, code: string): Promise<Study | null> {
  const found = await db.from("study").select("id, client_id, code, title").eq("code", code.toUpperCase()).maybeSingle();
  if (found.error) throw refusal(found.error);
  if (!found.data) return null;
  const row = found.data as { id: string; client_id: string; code: string; title: string };
  return { id: row.id, clientId: row.client_id, code: row.code, title: row.title };
}
async function liveVersions(db: Db, study: Study, notes = false): Promise<{ list: BehaviourVersion[]; rows: DbVersion[] }> {
  const rows = await readPaged<DbVersion>(() => db.from("behaviour_dataset")
    .select("id, version, status, built_at, built_by, released_at, released_by, draw_count, sample_count, sha256, storage_path").eq("study_id", study.id).order("version"));
  const ids = rows.map(row => row.id);
  const changes = ids.length ? await readPaged<{ behaviour_dataset_id: string; change: string; draw_id: string | null; previous_draw_id: string | null }>(() =>
    db.from("behaviour_change").select("behaviour_dataset_id, change, draw_id, previous_draw_id").in("behaviour_dataset_id", ids).order("id")) : [];
  const people = [...new Set(rows.flatMap(row => [row.built_by, row.released_by]).filter((id): id is string => Boolean(id)))];
  const names = people.length ? await readPaged<{ user_id: string; display_name: string | null }>(() => db.from("lab_staff").select("user_id, display_name").in("user_id", people).order("user_id")) : [];
  const name = (id: string | null) => id ? names.find(person => person.user_id === id)?.display_name?.trim() || "Lab staff" : null;
  const changed = notes ? await groupChanges(db, rows.filter(row => row.status === "released").map(row => row.id)) : new Map<string, number | null>();
  const list = rows.map(row => ({
    id: row.id, version: row.version, status: row.status, builtAt: row.built_at, builtBy: name(row.built_by), releasedAt: row.released_at, releasedBy: name(row.released_by),
    draws: row.draw_count, samples: row.sample_count, sha256: row.sha256,
    changes: changes.filter(change => change.behaviour_dataset_id === row.id)
      .map(change => `${change.draw_id ?? change.previous_draw_id} ${CHANGE_WORDS[change.change] ?? change.change}`)
      .sort((a, b) => a.localeCompare(b, "en", { numeric: true })),
    atlasGroupChanged: changed.get(row.id) ?? null,
  }));
  return { list, rows };
}
// The current token of each visit (tokens are set once, 0051), read in chunks of ids.
async function visitTokens(db: Db, ids: string[]): Promise<Map<string, string>> {
  const tokens = new Map<string, string>();
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    for (const row of await readPaged<{ id: string; tube_token: string | null }>(() => db.from("visit").select("id, tube_token").in("id", chunk).order("id"))) {
      if (row.tube_token) tokens.set(row.id, row.tube_token);
    }
  }
  return tokens;
}
// Atlas R8: per released version, its draws whose group the status file now gives otherwise (the file read once).
async function groupChanges(db: Db, released: string[]): Promise<Map<string, number | null>> {
  const result = new Map<string, number | null>();
  if (!released.length) return result;
  const draws = await readPaged<{ id: string; behaviour_dataset_id: string; visit_id: string; tube_issue: string; group: string | null }>(() =>
    db.from("behaviour_draw").select("id, behaviour_dataset_id, visit_id, tube_issue, group").in("behaviour_dataset_id", released).order("id"));
  const tokens = await visitTokens(db, [...new Set(draws.map(draw => draw.visit_id))]);
  const file = readBehaviourGroups(draws.flatMap(draw => tokens.has(draw.visit_id) ? [{ token: tokens.get(draw.visit_id)!, issue: draw.tube_issue }] : []));
  const now = new Date();
  for (const id of released) {
    result.set(id, atlasGroupChanges(draws.filter(draw => draw.behaviour_dataset_id === id).map(draw => ({ token: tokens.get(draw.visit_id) ?? null, group: draw.group })), file, now));
  }
  return result;
}
// Atlas R7: the study's visits with an Atlas tube (the build's inclusion rule, admin.behaviour_build_snapshot) that the
// version does not carry, named for the lab as the build names them, with why.
async function leftOutOf(db: Db, study: Study, version: DbVersion): Promise<string[]> {
  const admin = await snapshot(db, study.id);
  const carried = new Set((await readPaged<{ id: string; visit_id: string }>(() =>
    db.from("behaviour_draw").select("id, visit_id").eq("behaviour_dataset_id", version.id).order("id"))).map(draw => draw.visit_id));
  const patient = new Map(admin.patients.map(p => [p.patient_id, p.code ?? p.pseudonym ?? "a patient"]));
  return admin.visits.filter(v => !carried.has(v.visit_id))
    .map(v => `${patient.get(v.patient_id) ?? "a patient"} ${v.day === null ? `(undated, received ${v.received_on ?? "?"})` : `D${v.day}`}: ${leftOutReason({ name: "", state: v.state, reason: v.reason, excluded: v.excluded })}`)
    .sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
}
async function snapshot(db: Db, studyId: string): Promise<BehaviourSnapshot & { client_id: string }> {
  const { data, error } = await db.rpc("behaviour_build_snapshot", { p_study_id: studyId });
  if (error) throw refusal(error);
  if (!data) throw new DataError("The study was not found.");
  return data as BehaviourSnapshot & { client_id: string };
}
const problemText = (detail: string | null | undefined) => detail && /^(DR\d{3,}:[a-z_]+)(, DR\d{3,}:[a-z_]+)*$/.test(detail) ? ` (${detail})` : "";
// A refusal written by the build, the server's checks or the behaviour functions (fixed texts with codes).
class BuildRefusal extends DataError {}
// The pseudonyms and condition texts of a manifest against the client's codes and terms read now (G5.5): the full scan,
// fresh, right before the attestation and before a signature. Null when nothing carries a code.
function freshScanProblem(now: BehaviourSnapshot, entries: readonly { pseudonym: string; conditions: readonly string[] }[]): string | null {
  const texts = [...now.patients.map(p => p.code ?? null), ...(now.client_terms ?? [])];
  if (pseudonymCollisions(entries.map(e => e.pseudonym), texts).length) return "a pseudonym of this version is now also how this client writes a patient code or term (check: pseudonym collision)";
  if (conditionCodeProblems(entries.map((e, i) => ({ name: String(i), conditions: e.conditions })), texts).length) return "a condition of this version now carries one of the client's patient codes or terms (check: condition_text)";
  return null;
}

// ---------------------------------------------------------------- the seam

export async function getBehaviourDatasets(code: string): Promise<BehaviourDatasetView | null> {
  const { writer, signer } = await staff();
  if (!live()) {
    const state = await demoStudyState();
    const study = state.studies.find(item => item.code.toLowerCase() === code.toLowerCase());
    if (!study) return null;
    const versions = demoRecords(state).filter(item => item.studyCode === study.code).map(fromDemo);
    const latest = latestLive(versions);
    const leftOut = writer && latest && study.code === "STD001" && latest.version === 2 ? { version: 2, visits: DEMO_LEFT_OUT } : writer && latest ? { version: latest.version, visits: [] } : null;
    return { study, versions, nextVersion: Math.max(0, ...versions.map(item => item.version)) + 1, canBuild: writer, canSign: signer, leftOut };
  }
  const db = await adminDb();
  const study = await liveStudy(db, code);
  if (!study) return null;
  const { list, rows } = await liveVersions(db, study, true);
  const latest = latestLive(rows);
  const leftOut = writer && latest ? { version: latest.version, visits: await leftOutOf(db, study, latest) } : null;
  return { study, versions: list, nextVersion: Math.max(0, ...list.map(item => item.version)) + 1, canBuild: writer, canSign: signer, leftOut };
}

class StaleVersion extends Error {}

export async function buildBehaviourDataset(code: string): Promise<{ id: string; version: number }> {
  const { session, writer } = await staff();
  if (!writer) throw new DataError("Lab Operator access is required to build a behaviour dataset.");
  if (!live()) {
    const state = await demoStudyState();
    const view = await getBehaviourDatasets(code);
    if (!view) throw new DataError(`Study ${code} was not found.`);
    const previous = view.versions.at(-1);
    const record: DemoBehaviourDataset = {
      id: `example-behaviour-${view.study.code.toLowerCase()}-v${view.nextVersion}`, studyCode: view.study.code, version: view.nextVersion, status: "built",
      builtAt: new Date().toISOString(), builtBy: session.displayName, releasedAt: null, releasedBy: null,
      draws: previous?.draws ?? 12, samples: previous?.samples ?? 20, sha256: sha256Hex(`synthetic behaviour ${view.study.code} v${view.nextVersion}`), changes: [],
    };
    await writeDemoStudies({ ...state, behaviourDatasets: [...demoRecords(state), record] });
    return { id: record.id, version: record.version };
  }
  const service = createServiceClient();
  if (!service) throw new DataError("The Admin server cannot record its check (its service key is not configured); nothing was built.");
  const db = await adminDb();
  const study = await liveStudy(db, code);
  if (!study) throw new DataError(`Study ${code} was not found.`);
  for (let attempt = 1; ; attempt++) {
    // Pseudonyms first (ASTRA3-9), for the included patients that have none; then the build's one snapshot.
    // Every eligible patient goes to the allocator with its own samples' terms (0059 Review 7; G5.5), as the lipid build
    // does: one person keeps one pseudonym, a patient already numbered is checked against its terms, a conflict refuses.
    const first = await snapshot(db, study.id);
    const included = first.visits.filter(v => (v.relation === "order" || v.relation === "sample") && v.state === "expected" && !v.excluded);
    const eligible = [...new Set(included.map(v => v.patient_id))].sort();
    if (eligible.length) {
      const patientTerms = patientTermsOf((first.patient_terms ?? []).filter(([patientId]) => eligible.includes(patientId)).map(([patientId, term]) => ({ patientId, term })));
      await assignLivePseudonyms(db, study.clientId, { patientIds: eligible, termKeys: [], patientTerms }, refusal);
    }
    const admin = eligible.length ? await snapshot(db, study.id) : first;
    const now = new Date();
    const pair = readBehaviourPair({ tokens: [...new Set(admin.visits.map(v => v.tube_token))], now });
    if (!pair.readable) throw new DataError("Atlas status unavailable: the behaviour dataset cannot be built now.");
    const built = await buildBehaviourWorkbook({ admin, bridge: pair.bridge, now });
    if (built.blockers.length || !built.bytes || !built.sha256) throw new DataError(`Not built: ${built.blockers.join(" ")}`);
    const path = `${study.clientId}/${study.code}/behaviour-datasets/${built.sha256}/behaviour-dataset-v${admin.behaviour_version}.xlsx`;
    const files = [{ path, bytes: built.bytes }];
    const id = await uploadThenRecord("admin-files", files, async () => {
      await verifyStored("admin-files", files);
      // The full scan again, on the client's codes and terms read now (G5.5); the attestation repeats it in SQL.
      const problem = freshScanProblem(await snapshot(db, study.id), built.manifest);
      if (problem) throw new BuildRefusal(`Not built: ${problem}; change that code or term in Admin, or build again.`);
      const attested = await service.rpc("record_checked_behaviour_workbook", {
        p_user: session.userId, p_study_id: study.id, p_version: admin.behaviour_version, p_sha256: built.sha256, p_size_bytes: built.sizeBytes,
        p_manifest: built.manifest, p_bridge: built.bridge,
      });
      if (attested.error?.code === "BH409") throw new BuildRefusal(`Not built: the study changed while it was being built; build it again${problemText(attested.error.details)}.`);
      if (attested.error) throw new BuildRefusal("Not built: the Admin server could not record its check of the workbook; build it again (check: attestation).");
      const { data, error } = await db.rpc("publish_behaviour_dataset", { p_study_id: study.id, p_expected_version: admin.behaviour_version, p_sha256: built.sha256 });
      if (!error) return String(data);
      if (error.code === "PT409") throw new StaleVersion();
      if (error.code === "BH409") throw new BuildRefusal(`Not built: the study changed since this version was built; build it again${problemText(error.details)}.`);
      throw new BuildRefusal("Not built: the database refused to publish this version; build it again (check: publish).");
    }).catch((error: unknown) => {
      if (error instanceof StaleVersion) return null;
      if (error instanceof BuildRefusal) throw error;
      // Storage's own messages carry the object path and the backend's text: never shown (P3ASTRA-17).
      throw new BuildRefusal("Not built: the workbook could not be stored and read back; build it again (check: storage).");
    });
    if (id !== null) return { id, version: admin.behaviour_version };
    if (attempt >= 3) throw new DataError(`Other builds of ${study.code} kept taking the next behaviour version; nothing was recorded. Try again.`);
  }
}

export async function signBehaviourDataset(code: string, version: number): Promise<void> {
  const { session, signer } = await staff();
  if (!signer) throw new DataError("Only an eligible release signer under the current release policy signs a behaviour dataset.");
  if (!live()) {
    const state = await demoStudyState();
    const records = demoRecords(state);
    const record = records.find(item => item.studyCode.toLowerCase() === code.toLowerCase() && item.version === version);
    if (!record || record.status !== "built") throw new DataError("This version can no longer be signed.");
    const session = await requireWorkspace("staff");
    await writeDemoStudies({ ...state, behaviourDatasets: records.map(item => item === record ? { ...item, status: "released", releasedAt: new Date().toISOString(), releasedBy: session.displayName } : item) });
    return;
  }
  const service = createServiceClient();
  if (!service) throw new DataError("The Admin server cannot record its read-back (its service key is not configured); nothing was signed.");
  const db = await adminDb();
  const study = await liveStudy(db, code);
  if (!study) throw new DataError(`Study ${code} was not found.`);
  const { rows } = await liveVersions(db, study);
  const row = rows.find(item => item.version === version);
  if (!row || row.status !== "built") throw new DataError("This version can no longer be signed.");
  // The signer signs the bytes Storage holds: read back by the server (service role), their digest recorded for this
  // signer (G5.4); the signature function accepts only that read-back of that same object, within ten minutes.
  let stored: Buffer;
  try {
    stored = await download("admin-files", row.storage_path);
  } catch {
    throw new DataError("Not signed: the stored behaviour workbook could not be read back (check: storage).");
  }
  if (sha256Hex(stored) !== row.sha256) throw new DataError("Not signed: the stored behaviour workbook does not match the digest recorded when it was built (check: sha256).");
  const readBack = await service.rpc("record_checked_behaviour_bytes", { p_user: session.userId, p_behaviour_dataset_id: row.id, p_sha256: sha256Hex(stored) });
  if (readBack.error) throw new DataError("Not signed: the Admin server could not record its read-back of the stored workbook (check: read_back).");
  // The full scan of the pseudonyms and condition texts against the client's codes and terms as they are now (G5.5).
  const draws = await readPaged<{ id: string; pseudonym: string; conditions: string[] }>(() => db.from("behaviour_draw").select("id, pseudonym, conditions").eq("behaviour_dataset_id", row.id).order("id"));
  const problem = freshScanProblem(await snapshot(db, study.id), draws);
  if (problem) throw new DataError(`Not signed: ${problem}; build a new version.`);
  const { error } = await db.rpc("sign_behaviour_dataset", { p_behaviour_dataset_id: row.id, p_sha256: row.sha256, p_note: null });
  if (error?.code === "BH409") throw new DataError(`Not signed: the study changed since this version was built; build a new version${problemText(error.details)}.`);
  if (error) throw refusal(error);
}
