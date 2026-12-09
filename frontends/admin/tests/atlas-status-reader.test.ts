// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { atlasRegistryNotice, atlasTubeStatus } from "@/lib/atlas-status";
import { readAtlasStatus } from "@/lib/data/atlas-status";

// Every open of an SQLite file in this file, by path (review round 2, A18: the reader's opens are seen, not inferred).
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

// The reader of the Atlas's status file (point 5 of docs/integration/admin-atlas-bridge.md) on a temporary SQLite
// file: opened read-only per call from ATLAS_STATUS_PATH, rows used only when both the token and the issue match.
// Synthetic tokens and issues only.
const ISSUE_A = "00000000-0000-4000-8000-0000000000a1";
const ISSUE_B = "00000000-0000-4000-8000-0000000000b2";
const now = new Date("2099-03-01T12:00:00Z");
const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString();
let dir: string;
let path: string;

function writeStatus(meta: { written: string | null; read: string | null }, rows: [string, string, number, number, number, number, number, number, number][]) {
  rmSync(path, { force: true });
  const db = new DatabaseSync(path);
  db.exec(`CREATE TABLE tube_status (token TEXT PRIMARY KEY, issue TEXT, movies INTEGER, positions INTEGER, ready INTEGER,
             pending INTEGER, excluded INTEGER, sent_back INTEGER, to_review INTEGER);
           CREATE TABLE meta (status_seq INTEGER, written_at TEXT, registry_read_at TEXT, registry_revision INTEGER);`);
  db.prepare("INSERT INTO meta VALUES (7, ?, ?, 1234)").run(meta.written, meta.read);
  const insert = db.prepare("INSERT INTO tube_status VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
  for (const values of rows) insert.run(...values);
  db.close();
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "admin-atlas-status-"));
  path = join(dir, "synthetic status #1.sqlite");
  vi.stubEnv("ATLAS_STATUS_PATH", path);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const draws = [{ token: "T-7K3QF", issue: ISSUE_A }, { token: "T-BBBBB", issue: ISSUE_A }, { token: "T-CCCCC", issue: ISSUE_A }];

describe("Atlas status reader", () => {
  it("reads only the asked tokens whose issue matches, and leaves the file as it was", () => {
    writeStatus({ written: ago(5), read: ago(10) }, [
      ["T-7K3QF", ISSUE_A, 3, 9, 2, 1, 0, 0, 0],
      ["T-BBBBB", ISSUE_B, 4, 4, 4, 0, 0, 0, 0], // reissued elsewhere: another issue
      ["T-DDDDD", ISSUE_A, 1, 1, 1, 0, 0, 0, 0], // not asked
    ]);
    const before = readFileSync(path);
    const status = readAtlasStatus(draws);
    expect(status).toEqual({
      readable: true, writtenAt: ago(5), registryReadAt: ago(10), registryRevision: 1234,
      rows: { "T-7K3QF": { movies: 3, positions: 9, ready: 2, pending: 1, excluded: 0, sentBack: 0, toReview: 0 } },
    });
    expect(readFileSync(path)).toEqual(before);
    expect(atlasTubeStatus(status, "T-7K3QF", now)).toBe("3 movies (1 pending) · 9 positions");
    expect(atlasTubeStatus(status, "T-BBBBB", now)).toBe("Not seen by the Atlas yet");
    expect(atlasTubeStatus(status, "T-CCCCC", now)).toBe("Not seen by the Atlas yet");
    expect(atlasRegistryNotice(status, now)).toBeNull();
  });

  it("reads a row of zeros as 0 movies, and every file replacement on the next call (no cache)", () => {
    writeStatus({ written: ago(5), read: ago(5) }, [["T-7K3QF", ISSUE_A, 0, 0, 0, 0, 0, 0, 0]]);
    expect(atlasTubeStatus(readAtlasStatus(draws), "T-7K3QF", now)).toBe("0 movies · 0 positions");
    writeStatus({ written: ago(1), read: ago(1) }, [["T-7K3QF", ISSUE_A, 1, 2, 0, 0, 0, 0, 1]]);
    expect(atlasTubeStatus(readAtlasStatus(draws), "T-7K3QF", now)).toBe("1 file to review in the Atlas · No movie yet in the atlas");
  });

  it("a stale file is unavailable; a stale registry read gives the page notice", () => {
    writeStatus({ written: ago(121), read: ago(121) }, [["T-7K3QF", ISSUE_A, 1, 1, 1, 0, 0, 0, 0]]);
    expect(atlasTubeStatus(readAtlasStatus(draws), "T-7K3QF", now)).toBe("Atlas status unavailable");
    writeStatus({ written: ago(5), read: ago(180) }, [["T-7K3QF", ISSUE_A, 1, 1, 1, 0, 0, 0, 0]]);
    const status = readAtlasStatus(draws);
    expect(atlasRegistryNotice(status, now)).toBe("The Atlas has not read the registry since Mar 1, 2099, 04:00 EST");
    expect(atlasTubeStatus(status, "T-7K3QF", now)).toBe("1 movie · 1 position");
    writeStatus({ written: ago(5), read: null }, []);
    expect(atlasRegistryNotice(readAtlasStatus(draws), now)).toBe("The Atlas has not read the registry since an unknown time");
  });

  // v1.8 (0075): the revision the Atlas last applied, read apart: a file without that column, or with a value that is not
  // a whole number, is still read, with the revision unknown.
  it("reads the registry revision the Atlas last applied, and still reads a file without it", () => {
    writeStatus({ written: ago(5), read: ago(5) }, [["T-7K3QF", ISSUE_A, 2, 2, 1, 0, 1, 0, 0]]);
    expect(readAtlasStatus(draws)).toMatchObject({ readable: true, registryRevision: 1234 });
    expect(atlasTubeStatus(readAtlasStatus(draws), "T-7K3QF", now)).toBe("2 movies · 2 positions · 1 excluded in the Atlas");
    for (const [schema, value] of [["registry_revision INTEGER", "NULL"], ["registry_revision TEXT", "'soon'"], ["registry_revision REAL", "1.5"], ["other INTEGER", "1"]]) {
      rmSync(path, { force: true });
      const db = new DatabaseSync(path);
      db.exec(`CREATE TABLE tube_status (token TEXT PRIMARY KEY, issue TEXT, movies INTEGER, positions INTEGER, ready INTEGER,
                 pending INTEGER, excluded INTEGER, sent_back INTEGER, to_review INTEGER);
               CREATE TABLE meta (status_seq INTEGER, written_at TEXT, registry_read_at TEXT, ${schema});`);
      db.prepare(`INSERT INTO meta VALUES (7, ?, ?, ${value})`).run(ago(5), ago(5));
      db.prepare("INSERT INTO tube_status VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run("T-7K3QF", ISSUE_A, 1, 1, 1, 0, 0, 0, 0);
      db.close();
      expect(readAtlasStatus(draws), schema).toMatchObject({ readable: true, registryRevision: null });
      expect(atlasTubeStatus(readAtlasStatus(draws), "T-7K3QF", now), schema).toBe("1 movie · 1 position");
    }
  });

  it("is unavailable when the path is unset, the file is missing, not SQLite, or has no meta row", () => {
    vi.stubEnv("ATLAS_STATUS_PATH", undefined);
    expect(readAtlasStatus(draws)).toEqual({ readable: false });
    vi.stubEnv("ATLAS_STATUS_PATH", "");
    expect(readAtlasStatus(draws)).toEqual({ readable: false });
    vi.stubEnv("ATLAS_STATUS_PATH", path);
    expect(readAtlasStatus(draws)).toEqual({ readable: false });
    expect(() => readFileSync(path)).toThrow(/ENOENT/); // reading never creates the file
    writeFileSync(path, "synthetic invalid database");
    expect(readAtlasStatus(draws)).toEqual({ readable: false });
    rmSync(path);
    const db = new DatabaseSync(path);
    db.exec("CREATE TABLE tube_status (token TEXT PRIMARY KEY, issue TEXT); CREATE TABLE meta (status_seq INTEGER, written_at TEXT, registry_read_at TEXT, registry_revision INTEGER);");
    db.close();
    expect(readAtlasStatus(draws)).toEqual({ readable: false });
    expect(atlasTubeStatus(readAtlasStatus(draws), "T-7K3QF", now)).toBe("Atlas status unavailable");
  });

  it("marks a row whose counts are not whole numbers of zero or more as unavailable", () => {
    writeStatus({ written: ago(5), read: ago(5) }, [["T-7K3QF", ISSUE_A, -1, 0, 0, 0, 0, 0, 0], ["T-BBBBB", ISSUE_A, 1.5, 0, 1, 0, 0, 0, 0]]);
    const status = readAtlasStatus(draws);
    expect(atlasTubeStatus(status, "T-7K3QF", now)).toBe("Atlas status unavailable");
    expect(atlasTubeStatus(status, "T-BBBBB", now)).toBe("Atlas status unavailable");
  });

  // Review A18: on a missing path, opening and failing would give the same answer; on a valid fresh file, any open
  // would answer readable: true. Only a reader that never opens the file answers readable: false here.
  it("does not open the file when no visit has a token (the page then shows no status and no notice)", () => {
    writeStatus({ written: ago(5), read: ago(5) }, [["T-7K3QF", ISSUE_A, 1, 1, 1, 0, 0, 0, 0]]);
    expect(readAtlasStatus(draws)).toMatchObject({ readable: true });
    expect(readAtlasStatus([])).toEqual({ readable: false });
  });

  // Review round 2, A18: the test fails if the reader opens the file at all, whatever it answers afterwards.
  it("never opens the file when no visit has a token: no open is seen", () => {
    writeStatus({ written: ago(5), read: ago(5) }, [["T-7K3QF", ISSUE_A, 1, 1, 1, 0, 0, 0, 0]]);
    opens.length = 0;
    expect(readAtlasStatus(draws)).toMatchObject({ readable: true });
    expect(opens).toHaveLength(1); // the counter sees the reader's opens
    opens.length = 0;
    expect(readAtlasStatus([])).toEqual({ readable: false });
    expect(opens).toEqual([]);
  });

  // Review S7: the file is opened so that SQLite reads whatever the writer left beside it. An immutable open ignores a
  // journal or a WAL and reads only the main file; here everything the writer committed is still in its WAL.
  it("never ignores what the writer left beside the file (a WAL not yet checkpointed)", () => {
    const writer = new DatabaseSync(path);
    try {
      writer.exec("PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0;");
      writer.exec(`CREATE TABLE tube_status (token TEXT PRIMARY KEY, issue TEXT, movies INTEGER, positions INTEGER, ready INTEGER,
                     pending INTEGER, excluded INTEGER, sent_back INTEGER, to_review INTEGER);
                   CREATE TABLE meta (status_seq INTEGER, written_at TEXT, registry_read_at TEXT, registry_revision INTEGER);`);
      writer.prepare("INSERT INTO meta VALUES (8, ?, ?, 1235)").run(ago(5), ago(5));
      writer.prepare("INSERT INTO tube_status VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run("T-7K3QF", ISSUE_A, 2, 4, 2, 0, 0, 0, 0);
      expect(atlasTubeStatus(readAtlasStatus(draws), "T-7K3QF", now)).toBe("2 movies · 4 positions");
    } finally {
      writer.close();
    }
  });
});
