// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildBehaviourWorkbook, type BridgeTable } from "@/lib/behaviour-dataset-build";
import { atlasGroupChanges, groupChangeNote, leftOutReason } from "@/lib/behaviour-atlas-groups";
import { readBehaviourGroups, readBehaviourPair } from "@/lib/data/atlas-behaviour";

// The reader of the behaviour bridge pair (admin-atlas-bridge.md "v1.7 behaviour" A1) on temporary SQLite files written
// from the synthetic fixture's bridge-input.json: both files opened read-only, once, and closed; what it reads builds the
// fixture's exact bytes. Synthetic data only.
const opens = vi.hoisted(() => [] as string[]);
vi.mock("node:sqlite", async importOriginal => {
  const real = await importOriginal<typeof import("node:sqlite")>();
  class CountedDatabase extends real.DatabaseSync {
    constructor(...args: ConstructorParameters<typeof real.DatabaseSync>) {
      opens.push(String(args[0]));
      super(...args);
    }
  }
  return { ...real, DatabaseSync: CountedDatabase };
});

const FIXTURE = fileURLToPath(new URL("../../../tests/fixtures/behaviour-dataset-v1/", import.meta.url));
const input = JSON.parse(readFileSync(join(FIXTURE, "bridge-input.json"), "utf8"));
let dir: string, statusPath: string, exportPath: string;

function writeFile(path: string, tables: Record<string, BridgeTable>, applicationId?: number) {
  rmSync(path, { force: true });
  const db = new DatabaseSync(path);
  if (applicationId !== undefined) db.exec(`PRAGMA application_id = ${applicationId}`);
  for (const [name, table] of Object.entries(tables)) {
    db.exec(`CREATE TABLE "${name}" (${table.columns.map(column => `"${column}"`).join(", ")}, extra_atlas_column TEXT)`);
    const insert = db.prepare(`INSERT INTO "${name}" (${table.columns.map(column => `"${column}"`).join(", ")}) VALUES (${table.columns.map(() => "?").join(", ")})`);
    db.exec("BEGIN");
    for (const row of table.rows) insert.run(...(row as (string | number | null)[]));
    db.exec("COMMIT");
  }
  db.close();
}
const statusTables = (withBehaviour = true) => {
  const rs = input.bridge.registry_status;
  return withBehaviour ? rs : { meta: rs.meta, tube_status: rs.tube_status };
};
const exportTables = () => Object.fromEntries(Object.entries(input.bridge.behaviour_export).filter(([name]) => name !== "application_id")) as Record<string, BridgeTable>;
const now = () => new Date(Date.parse(input.bridge.registry_status.meta.rows[0][1]) + 60_000);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "admin-atlas-behaviour-"));
  statusPath = join(dir, "registry_status.sqlite");
  exportPath = join(dir, "behaviour_export.sqlite");
  vi.stubEnv("ATLAS_STATUS_PATH", statusPath);
  opens.length = 0;
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true }); });

describe("readBehaviourPair", () => {
  it("reads both files read-only, once each, and what it reads builds the fixture's bytes", async () => {
    writeFile(statusPath, statusTables());
    writeFile(exportPath, exportTables(), input.bridge.behaviour_export.application_id);
    const before = [statSync(statusPath).mtimeMs, statSync(exportPath).mtimeMs];
    opens.length = 0;
    const read = readBehaviourPair();
    expect(opens).toHaveLength(2);
    expect(opens.every(uri => uri.startsWith("file:") && uri.endsWith("?mode=ro"))).toBe(true);
    expect([statSync(statusPath).mtimeMs, statSync(exportPath).mtimeMs]).toEqual(before);
    expect(read.readable).toBe(true);
    if (!read.readable) return;
    const built = await buildBehaviourWorkbook({ admin: input.admin, bridge: read.bridge, now: now() });
    expect(built.blockers).toEqual([]);
    expect(built.sha256).toBe("4b4c34dca4ba7a4f96efdb2a289ab1e15486655a6067c41e120a51ed752b41c3");
  }, 120_000);

  it("a status file without behaviour tables is readable and the build says the Atlas did not publish behaviour", async () => {
    writeFile(statusPath, statusTables(false));
    const read = readBehaviourPair();
    expect(read.readable && read.bridge.registry_status.behaviour_meta).toBeNull();
    if (!read.readable) return;
    expect((await buildBehaviourWorkbook({ admin: input.admin, bridge: read.bridge, now: now() })).blockers).toEqual(["Behaviour not published by the Atlas."]);
  });

  it("a missing or foreign export is not ready; a missing status file or path is unreadable", async () => {
    writeFile(statusPath, statusTables());
    let read = readBehaviourPair();
    expect(read.readable && read.bridge.behaviour_export).toBeNull();
    if (read.readable) expect((await buildBehaviourWorkbook({ admin: input.admin, bridge: read.bridge, now: now() })).blockers[0]).toMatch(/Behaviour export not ready/);
    writeFile(exportPath, exportTables(), 0x42415253);
    read = readBehaviourPair();
    if (read.readable) expect((await buildBehaviourWorkbook({ admin: input.admin, bridge: read.bridge, now: now() })).blockers[0]).toMatch(/check: application_id/);
    rmSync(statusPath);
    expect(readBehaviourPair()).toEqual({ readable: false });
    vi.stubEnv("ATLAS_STATUS_PATH", "");
    expect(readBehaviourPair()).toEqual({ readable: false });
  }, 120_000);
});

// Atlas R8 and R7 (behaviour-admin.md section 7): the groups the status file gives now, and the lab's notes.
describe("readBehaviourGroups and the lab notes", () => {
  const rs = input.bridge.registry_status;
  const tokenRows = () => rs.behaviour_token.rows.map((row: unknown[]) => Object.fromEntries(rs.behaviour_token.columns.map((c: string, i: number) => [c, row[i]])));

  it("opens the status file alone, read-only, and gives the group of each exported token whose issue matches", () => {
    writeFile(statusPath, statusTables());
    writeFile(exportPath, exportTables(), input.bridge.behaviour_export.application_id);
    const rows = tokenRows();
    const exported = rows.find((r: { status: string }) => r.status === "exported");
    const other = rows.find((r: { status: string }) => r.status !== "exported");
    opens.length = 0;
    const file = readBehaviourGroups([
      { token: exported.token, issue: String(exported.issue).toUpperCase() }, { token: other.token, issue: other.issue },
      { token: "T-ZZZZZ", issue: exported.issue },
    ]);
    expect(opens).toHaveLength(1);
    expect(opens[0]).toMatch(/registry_status\.sqlite\?mode=ro$/);
    expect(file).toEqual({ readable: true, writtenAt: rs.meta.rows[0][1], published: true, groups: { [exported.token]: exported.group_label, [other.token]: null } });
    // Another issuance of the tube is not read.
    const reissued = readBehaviourGroups([{ token: exported.token, issue: "0".repeat(32) }]);
    expect(reissued.readable && reissued.groups).toEqual({});
  });

  it("a status file without behaviour tables is not published; no file or no draw is unreadable", () => {
    writeFile(statusPath, statusTables(false));
    expect(readBehaviourGroups([{ token: "T-BCDF2", issue: "a".repeat(32) }])).toMatchObject({ readable: true, published: false, groups: {} });
    expect(readBehaviourGroups([])).toEqual({ readable: false });
    rmSync(statusPath);
    expect(readBehaviourGroups([{ token: "T-BCDF2", issue: "a".repeat(32) }])).toEqual({ readable: false });
  });

  it("counts the draws whose group differs now, only from a fresh, published file", () => {
    const writtenAt = "2099-03-01T12:00:00.000Z";
    const file = { readable: true as const, writtenAt, published: true, groups: { "T-AAAAA": "Septic shock", "T-BBBBB": "Diagnosis pending", "T-CCCCC": null } };
    const draws = [
      { token: "T-AAAAA", group: "Septic shock" }, { token: "T-BBBBB", group: "Severe sepsis" }, { token: "T-CCCCC", group: null },
      { token: "T-DDDDD", group: "Flu A" }, { token: null, group: null },
    ];
    const at = (minutes: number) => new Date(Date.parse(writtenAt) + minutes * 60_000);
    expect(atlasGroupChanges(draws, file, at(5))).toBe(2);
    expect(atlasGroupChanges(draws, file, at(121))).toBeNull();
    expect(atlasGroupChanges(draws, file, at(-1))).toBeNull();
    expect(atlasGroupChanges(draws, { ...file, published: false }, at(5))).toBeNull();
    expect(atlasGroupChanges(draws, { readable: false }, at(5))).toBeNull();
    expect(groupChangeNote(2)).toBe("The Atlas group changed for 2 draws since this version; build a new version to carry it.");
    expect(groupChangeNote(1)).toMatch(/for 1 draw since/);
    expect([groupChangeNote(0), groupChangeNote(null)]).toEqual([null, null]);
  });

  it("names why a visit is not in a version", () => {
    expect(leftOutReason({ name: "", state: "withdrawn", reason: "request_removed", excluded: false })).toBe("Atlas request withdrawn");
    expect(leftOutReason({ name: "", state: "withdrawn", reason: "archived", excluded: false })).toBe("patient or client archived");
    expect(leftOutReason({ name: "", state: "expected", excluded: true })).toBe("excluded from the Atlas");
    expect(leftOutReason({ name: "", state: "expected", excluded: false })).toMatch(/^eligible since this version was built/);
  });
});
