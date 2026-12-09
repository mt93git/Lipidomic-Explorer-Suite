// @vitest-environment node
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import JSZip from "jszip";
import { buildBehaviourWorkbook, canonicalJson, conditionCodeProblems, packageProblem, type BehaviourBridge, type BehaviourBuildInput, type BehaviourSnapshot } from "@/lib/behaviour-dataset-build";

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

// P3 fix (G5.8, G2; P3SOL-1, -2, -3, -13, -14, -15, -16, -17, -21, P3ASTRA-10, -11, -12, -17): integrity blockers on a broken
// copy of the fixture, each refused before anything is stored, with a fixed code and no Atlas text.
describe("the P3 fix blockers (G5.8)", () => {
  const blockersOf = async (mutate: (f: Fixture) => void) => {
    const f = fresh();
    mutate(f);
    const built = await buildBehaviourWorkbook(input(f));
    for (const message of built.blockers) for (const condition of CONDITION_TEXTS) expect(message).not.toContain(condition);
    expect(built.bytes).toBeNull();
    return built.blockers.join(" | ");
  };
  const t = (f: Fixture) => f.bridge.registry_status;
  const exportedToken = (f: Fixture, minRows = 1) => {
    const tb = t(f).tube_behaviour!;
    const counts = new Map<string, number>();
    for (const r of tb.rows) counts.set(String(r[col(tb, "token")]), (counts.get(String(r[col(tb, "token")])) ?? 0) + 1);
    return [...counts].find(([, n]) => n >= minRows)![0];
  };

  it("G2: min_cells 1 to 10,000 is accepted, 0 and 10,001 are refused", async () => {
    for (const value of [1, 1000, 1001, 10000]) {
      const f = fresh();
      const m = t(f).behaviour_meta!;
      m.rows[0][col(m, "min_cells")] = value;
      const built = await buildBehaviourWorkbook(input(f));
      expect(built.blockers, String(value)).toEqual([]);
      if (value === 10000) {
        // check.mjs (the workbook contract's checker) accepts the same range.
        const dir = mkdtempSync(join(tmpdir(), "behaviour-g2-"));
        try {
          writeFileSync(join(dir, "g2.xlsx"), built.bytes!);
          expect(execFileSync(process.execPath, [join(FIXTURE, "check.mjs"), join(dir, "g2.xlsx")], { encoding: "utf8" })).toMatch(/^ok [0-9a-f]{64}/m);
        } finally { rmSync(dir, { recursive: true, force: true }); }
      }
    }
    for (const value of [0, 10001]) expect(await blockersOf(f => { const m = t(f).behaviour_meta!; m.rows[0][col(m, "min_cells")] = value; })).toMatch(/min_cells is outside/);
  }, 120_000);

  it("a condition listed twice for one draw is refused (draw records, draw_condition_duplicate)", async () => {
    expect(await blockersOf(f => { const tb = t(f).tube_behaviour!; tb.rows.push([...tb.rows[0]]); })).toMatch(/check: draw records/);
  });

  it("cells that disagree with the Behaviours counts are refused (cells_behaviour)", async () => {
    expect(await blockersOf(f => {
      const tb = t(f).tube_behaviour!, cells = f.bridge.behaviour_export.cells;
      // An uncapped sample with at least one B1 and one B2 cell: one B1 cell relabelled B2.
      const row = tb.rows.find(r => Number(r[col(tb, "cells")]) <= 400 && Number(r[col(tb, "b1")]) > 0)!;
      const own = cells.rows.filter(c => c[col(cells, "token")] === row[col(tb, "token")] && c[col(cells, "condition")] === row[col(tb, "condition")]);
      own.find(c => c[col(cells, "behaviour")] === "B1")![col(cells, "behaviour")] = "B2";
    })).toMatch(/check: cells_behaviour/);
  });

  it("missing or duplicate draw records are refused: no tube_status, two behaviour_token rows, an orphan cell, a NULL or numeric condition", async () => {
    expect(await blockersOf(f => { const ts = t(f).tube_status; const token = exportedToken(f); ts.rows = ts.rows.filter(r => r[col(ts, "token")] !== token); })).toMatch(/check: draw records/);
    expect(await blockersOf(f => { const bt = t(f).behaviour_token!; bt.rows.push([...bt.rows[0]]); })).toMatch(/check: draw records/);
    expect(await blockersOf(f => { const c = f.bridge.behaviour_export.cells; c.rows[0][col(c, "condition")] = "Other"; })).toMatch(/check: draw records/);
    expect(await blockersOf(f => { const tb = t(f).tube_behaviour!; tb.rows[0][col(tb, "condition")] = null; })).toMatch(/check: draw records/);
    expect(await blockersOf(f => { const tb = t(f).tube_behaviour!; tb.rows[0][col(tb, "condition")] = 7 as never; })).toMatch(/check: draw records/);
  });

  it("a token-wide window-settings loss with an accepted matrix is refused (window_settings)", async () => {
    expect(await blockersOf(f => {
      const tb = t(f).tube_behaviour!, tr = f.bridge.behaviour_export.transitions, loss = t(f).behaviour_loss!;
      const token = exportedToken(f, 2);
      const mine = tb.rows.filter(r => r[col(tb, "token")] === token && r[col(tb, "transitions_status")] === "ok");
      const [first] = mine;
      first[col(tb, "transitions_status")] = "missing";
      tr.rows = tr.rows.filter(r => !(r[col(tr, "token")] === token && r[col(tr, "condition")] === first[col(tb, "condition")]));
      const issue = first[col(tb, "issue")];
      const existing = loss.rows.find(r => r[col(loss, "token")] === token && String(r[col(loss, "reason")]).startsWith("window_settings"));
      if (existing) existing[col(loss, "n")] = Number(existing[col(loss, "n")]) + 1;
      else loss.rows.push([token, issue, "window_settings_unknown", 1]);
    })).toMatch(/check: window_settings/);
  });

  it("malformed revisions, singleton ids and tokens are refused", async () => {
    const setBoth = (f: Fixture, value: unknown) => { const m = t(f).meta, e = f.bridge.behaviour_export.meta; m.rows[0][col(m, "registry_revision")] = value as never; e.rows[0][col(e, "registry_revision")] = value as never; };
    expect(await blockersOf(f => setBoth(f, 1.5))).toMatch(/check: registry_revision/);
    expect(await blockersOf(f => setBoth(f, -1))).toMatch(/check: registry_revision/);
    expect(await blockersOf(f => { const m = t(f).behaviour_meta!; m.rows[0][col(m, "id")] = 2; })).toMatch(/check: meta/);
    expect(await blockersOf(f => { const e = f.bridge.behaviour_export.meta; e.rows[0][col(e, "id")] = 2; })).toMatch(/check: export meta/);
    expect(await blockersOf(f => {
      const token = exportedToken(f);
      for (const table of [t(f).tube_status, t(f).behaviour_token!, t(f).tube_behaviour!, t(f).behaviour_loss!, f.bridge.behaviour_export.transitions, f.bridge.behaviour_export.cells]) {
        for (const r of table.rows) if (r[col(table, "token")] === token) r[col(table, "token")] = "T-AAAAA";
      }
    })).toMatch(/check: token and issue/);
  });

  it("an Atlas failure outside the six codes is shown as unknown, never echoed (P3ASTRA-17)", async () => {
    const message = await blockersOf(f => { const m = t(f).behaviour_meta!; m.rows[0][col(m, "failure")] = "synthetic_status"; });
    expect(message).toMatch(/\(unknown\)/);
    expect(message).not.toContain("synthetic_status");
  });

  it("the package check: the fixture passes; an extra part, other metadata or a moved date fail (P3SOL-17)", async () => {
    const bytes = readFileSync(join(FIXTURE, "behaviour-dataset-v1.xlsx"));
    expect(await packageProblem(bytes)).toBeNull();
    // The fixture's entries in their order, one of them changed (or one more at the end).
    const date = new Date(Date.UTC(1980, 0, 1));
    const rezip = async (name: string, change: (text: string) => string, entryDate = date) => {
      const zip = await JSZip.loadAsync(bytes), out = new JSZip();
      for (const entry of Object.values(zip.files)) {
        const content = await entry.async("string");
        out.file(entry.name, entry.name === name ? change(content) : content, { date: entry.name === name ? entryDate : date, createFolders: false });
      }
      if (!zip.file(name)) out.file(name, change(""), { date, createFolders: false });
      return packageProblem(await out.generateAsync({ type: "uint8array" }));
    };
    expect(await rezip("docProps/custom.xml", () => "<x/>")).toBe("package_part");
    expect(await rezip("docProps/core.xml", text => text.replace("<dc:title></dc:title>", "<dc:title>P-31</dc:title>"))).toBe("metadata");
    expect(await rezip("docProps/app.xml", text => text, new Date(Date.UTC(2026, 0, 1)))).toBe("zip_date");
  });
});

// The full identifier scan of a condition unit, pinned on both sides (G5.5): the same cases as db/admin/test/
// behaviour_dataset.test.js UNIT_SCAN_CASES against admin.behaviour_unit_keys. [unit, the client's code or term, carries]
const UNIT_SCAN_CASES: [string, string, boolean][] = [
  ["P31D7", "P-31", true], ["P31D7", "P-3", false], ["P031", "Patient-31", true], ["P31T2", "P-31", true], ["D31D2", "Donor-31", true],
  ["TL0259", "TL-0259", true], ["SerumP01", "P-1", false], ["P31X", "P-31", false], ["fMLP", "fmlp", true], ["LTB4", "Patient-4", false],
];
describe("the full identifier scan of the conditions (G5.5)", () => {
  it.each(UNIT_SCAN_CASES)("%s against %s carries it: %s", (unit, code, carries) => {
    expect(conditionCodeProblems([{ name: "SYN-001 D0", conditions: [unit] }], [code]).length).toBe(carries ? 1 : 0);
  });
});
