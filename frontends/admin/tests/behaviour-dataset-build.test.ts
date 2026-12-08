// @vitest-environment node
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildBehaviourWorkbook, canonicalJson, type BehaviourBridge, type BehaviourBuildInput, type BehaviourSnapshot } from "@/lib/behaviour-dataset-build";

// The behaviour workbook build (docs/integration/behaviour-dataset.md sections 3-8; behaviour-admin.md section 9) on the
// synthetic fixture tests/fixtures/behaviour-dataset-v1: the same bytes as the fixture (same sha256), accepted by its
// check.mjs, and each bridge rule of admin-atlas-bridge.md A2-A10 on a broken copy of the input. The fixture has no
// clock: the test supplies "now" for the freshness rule.
const FIXTURE = fileURLToPath(new URL("../../../tests/fixtures/behaviour-dataset-v1/", import.meta.url));
const FIXTURE_SHA = "4b4c34dca4ba7a4f96efdb2a289ab1e15486655a6067c41e120a51ed752b41c3";
type Fixture = { admin: BehaviourSnapshot; bridge: { registry_status: BehaviourBridge["registry_status"]; behaviour_export: NonNullable<BehaviourBridge["behaviour_export"]> } };
const raw = readFileSync(join(FIXTURE, "bridge-input.json"), "utf8");
const fresh = (): Fixture => JSON.parse(raw);
const writtenAt = () => { const f = fresh(); return f.bridge.registry_status.meta.rows[0][f.bridge.registry_status.meta.columns.indexOf("written_at")] as string; };
const NOW = new Date(Date.parse(writtenAt()) + 5 * 60_000);
const input = (f: Fixture = fresh(), now = NOW): BehaviourBuildInput => ({ admin: f.admin, bridge: f.bridge, now });
const col = (t: { columns: string[] }, name: string) => t.columns.indexOf(name);
const CONDITION_TEXTS = ["TL0259", "LTB4+fMLP", "Vehicle"];

describe("the build on the fixture", () => {
  it("writes the fixture's bytes (same sha256), which check.mjs accepts", async () => {
    const built = await buildBehaviourWorkbook(input());
    expect(built.blockers).toEqual([]);
    expect(built.sha256).toBe(FIXTURE_SHA);
    expect(built.bytes!.equals(readFileSync(join(FIXTURE, "behaviour-dataset-v1.xlsx")))).toBe(true);
    expect([built.draws, built.samples, built.cells]).toEqual([46, 84, 5856]);
    const dir = mkdtempSync(join(tmpdir(), "behaviour-build-"));
    try {
      const file = join(dir, "built.xlsx");
      writeFileSync(file, built.bytes!);
      const out = execFileSync(process.execPath, [join(FIXTURE, "check.mjs"), file], { encoding: "utf8" });
      expect(out).toMatch(new RegExp(`^ok ${FIXTURE_SHA}`, "m"));
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 120_000);

  it("never reads the clock: two builds give the same bytes; the manifest binds every draw to its visit", async () => {
    const [a, b] = [await buildBehaviourWorkbook(input()), await buildBehaviourWorkbook(input())];
    expect(a.sha256).toBe(b.sha256);
    expect(a.manifestSha256).toBe(b.manifestSha256);
    const f = fresh();
    expect(a.manifest).toHaveLength(46);
    expect(a.manifest.map(m => m.draw_id)).toEqual(Array.from({ length: 46 }, (_, i) => `DR${String(i + 1).padStart(3, "0")}`));
    // Inclusion: the unsplit tube, the other study's visit, the visit reached only through an archived order, the
    // withdrawn and the excluded visit are left out; every draw is a visit of the study.
    const kept = new Set(a.manifest.map(m => m.visit_id));
    for (const v of f.admin.visits) {
      const eligible = (v.relation === "order" || v.relation === "sample") && v.state === "expected" && !v.excluded;
      expect(kept.has(v.visit_id), `${v.relation} ${v.state} ${v.excluded}`).toBe(eligible);
    }
    // The older issuance is a draw with nothing exported; the unknown token is counted for the lab.
    expect(a.notes.some(note => /another issuance/.test(note))).toBe(true);
    expect(a.notes.some(note => /1 Atlas token unknown to the Admin ignored/.test(note))).toBe(true);
    expect(a.manifest.filter(m => m.status === "exported").every(m => m.group && m.conditions.length >= 1)).toBe(true);
    expect(a.manifest.filter(m => m.status !== "exported").every(m => m.group === null && m.conditions.length === 0)).toBe(true);
    expect(a.bridge).toEqual({ publication_id: expect.stringMatching(/^[0-9a-f]{32}$/), written_at: writtenAt(), atlas_version: expect.any(Number),
      bridge_registry_revision: expect.any(Number), admin_registry_revision: f.admin.registry_revision });
  }, 120_000);

  it("values_sha256 ignores the numbering: the same draw keeps its digest when another draw is left out", async () => {
    const all = await buildBehaviourWorkbook(input());
    const f = fresh();
    const first = all.manifest[0];
    f.admin.visits = f.admin.visits.filter(v => v.visit_id !== first.visit_id);
    const fewer = await buildBehaviourWorkbook(input(f));
    const again = (visit: string, list: typeof all.manifest) => list.find(m => m.visit_id === visit)!;
    const second = all.manifest[1];
    expect(again(second.visit_id, fewer.manifest).draw_id).not.toBe(second.draw_id);
    if (again(second.visit_id, fewer.manifest).draw_order === second.draw_order) expect(again(second.visit_id, fewer.manifest).values_sha256).toBe(second.values_sha256);
    expect(again(all.manifest[45].visit_id, fewer.manifest).values_sha256).toBe(all.manifest[45].values_sha256);
  }, 120_000);

  it("canonical JSON is jsonb's text form: keys by length then code unit, ', ' and ': '", () => {
    expect(canonicalJson({ status: "x", day: null, group: "A", conditions: ["Control"], draw_id: "DR001" }))
      .toBe('{"day": null, "group": "A", "status": "x", "draw_id": "DR001", "conditions": ["Control"]}');
  });
});

describe("the bridge rules on a broken copy (admin-atlas-bridge.md A2-A10)", () => {
  const blockersOf = async (mutate: (f: Fixture) => void, now = NOW) => {
    const f = fresh();
    mutate(f);
    const built = await buildBehaviourWorkbook(input(f, now));
    for (const message of built.blockers) for (const condition of CONDITION_TEXTS) expect(message).not.toContain(condition);
    expect(built.bytes).toBeNull();
    return built.blockers.join(" | ");
  };
  const setMeta = (f: Fixture, table: "meta" | "behaviour_meta", key: string, value: unknown) => { const t = f.bridge.registry_status[table]!; t.rows[0][col(t, key)] = value as never; };
  const setExport = (f: Fixture, key: string, value: unknown) => { const t = f.bridge.behaviour_export.meta; t.rows[0][col(t, key)] = value as never; };

  it("A2: no behaviour tables or a failure code blocks", async () => {
    expect(await blockersOf(f => { f.bridge.registry_status.behaviour_meta = null; })).toMatch(/not published by the Atlas/);
    expect(await blockersOf(f => setMeta(f, "behaviour_meta", "failure", "behaviour_failed"))).toMatch(/unavailable in the Atlas \(behaviour_failed\)/);
  });

  it("A3: freshness with an explicit now, the pair, application id, publication id, atlas version, written_at", async () => {
    expect(await blockersOf(() => undefined, new Date(Date.parse(writtenAt()) + 3 * 3600_000))).toMatch(/not fresh/);
    expect(await blockersOf(() => undefined, new Date(Date.parse(writtenAt()) - 60_000))).toMatch(/not fresh/);
    expect(await blockersOf(f => setMeta(f, "meta", "written_at", "2099-01-01T00:00:00Z"))).toMatch(/not fresh/);
    expect(await blockersOf(f => { f.bridge.behaviour_export.application_id = 1; })).toMatch(/check: application_id/);
    expect(await blockersOf(f => setExport(f, "publication_id", "0".repeat(32)))).toMatch(/check: publication_id/);
    expect(await blockersOf(f => setExport(f, "atlas_version", 99))).toMatch(/check: atlas_version/);
    expect(await blockersOf(f => setExport(f, "written_at", "2099-01-01T00:00:00.000Z"))).toMatch(/check: written_at/);
    expect(await blockersOf(f => setExport(f, "background_status", "none"))).toMatch(/background_status and the background rows/);
  });

  it("A4: the registry comparison at equal, older and newer revisions, a NULL revision and two files that differ", async () => {
    const f = fresh();
    const rev = f.bridge.registry_status.meta.rows[0][col(f.bridge.registry_status.meta, "registry_revision")] as number;
    expect((await buildBehaviourWorkbook(input({ ...f, admin: { ...f.admin, registry_revision: rev } }))).blockers).toEqual([]);
    expect((await buildBehaviourWorkbook(input({ ...f, admin: { ...f.admin, registry_revision: rev - 1 } }))).blockers).toEqual([]);
    expect(await blockersOf(g => { g.admin.registry_revision = rev + 1; })).toMatch(/has not read the latest registry/);
    expect(await blockersOf(g => { setMeta(g, "meta", "registry_revision", null); setExport(g, "registry_revision", null); })).toMatch(/check: registry_revision/);
    expect(await blockersOf(g => setExport(g, "registry_revision", rev + 5))).toMatch(/check: registry_revision/);
  });

  it("A5: a token whose rows carry two issues is a corrupt pair", async () => {
    expect(await blockersOf(f => { const t = f.bridge.behaviour_export.cells; t.rows[0][col(t, "issue")] = "00000000-0000-4000-8000-000000000000"; })).toMatch(/one issue per token/);
  });

  it("A7-A10: a group outside the seven, a broken identity, an unregistered condition, a value not rounded, a format", async () => {
    const exported = (f: Fixture) => f.bridge.registry_status.behaviour_token!.rows.find(r => r[col(f.bridge.registry_status.behaviour_token!, "status")] === "exported")!;
    expect(await blockersOf(f => { exported(f)[col(f.bridge.registry_status.behaviour_token!, "group_label")] = "Sepsis"; })).toMatch(/check: group/);
    expect(await blockersOf(f => { const r = exported(f); r[col(f.bridge.registry_status.behaviour_token!, "conditions_filmed")] = Number(r[col(f.bridge.registry_status.behaviour_token!, "conditions_filmed")]) + 1; })).toMatch(/losses_identity/);
    expect(await blockersOf(f => { for (const v of f.admin.visits) v.conditions = []; })).toMatch(/is not registered for the visit/);
    expect(await blockersOf(f => { const t = f.bridge.behaviour_export.cells; const i = t.rows.findIndex(r => typeof r[col(t, "umap_x")] === "number"); t.rows[i][col(t, "umap_x")] = 1.23456; })).toMatch(/check: rounding/);
    expect(await blockersOf(f => setExport(f, "smoothing", 2))).toMatch(/smoothing is outside/);
    expect(await blockersOf(f => setExport(f, "missing_measures", '["StdMinAxis","MeanAR3"]'))).toMatch(/missing_measures is outside/);
  });

  it("the client's codes: a pseudonym spelled by a code, a condition carrying a code, a visit without a pseudonym", async () => {
    expect(await blockersOf(f => { f.admin.patients[0] = { ...f.admin.patients[0], code: "PX-02" }; })).toMatch(/PX-02 is also how this client writes/);
    expect(await blockersOf(f => { f.admin.client_terms = ["TL-0259"]; })).toMatch(/carries one of the client's patient codes or terms/);
    expect(await blockersOf(f => { f.admin.patients[0] = { ...f.admin.patients[0], pseudonym: null }; })).toMatch(/has no client pseudonym yet/);
  });

  it("one draw per patient and numbered day", async () => {
    expect(await blockersOf(f => {
      const dated = f.admin.visits.filter(v => v.day !== null && v.relation === "order" && v.state === "expected" && !v.excluded);
      const [a, b] = dated.filter(v => v.patient_id === dated[0].patient_id);
      b.day = a.day;
    })).toMatch(/two draws on one numbered day/);
  });
});
