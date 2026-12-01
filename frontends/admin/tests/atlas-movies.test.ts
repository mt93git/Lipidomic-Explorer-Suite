// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getAtlasMovieCounts } from "@/lib/data/atlas-movies";

let dir: string;
let path: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "admin-atlas-"));
  path = join(dir, "synthetic atlas #1.sqlite");
  const fixture = new DatabaseSync(path);
  fixture.exec(`
    CREATE TABLE samples (id INTEGER PRIMARY KEY, sample_code TEXT NOT NULL UNIQUE);
    CREATE TABLE runs (id INTEGER PRIMARY KEY, sample_id INTEGER REFERENCES samples(id));
    INSERT INTO samples VALUES (1, 'SYN-003-D5'), (2, 'SYN-002-D7'), (3, 'SYN-004-D5');
    INSERT INTO runs VALUES (1, 1), (2, 1), (3, 3), (4, NULL);
  `);
  fixture.close();
  vi.stubEnv("ATLAS_DB_PATH", path);
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

describe("Atlas movie counts", () => {
  it("counts only requested codes and returns zero for a code without movies", () => {
    const contents = readFileSync(path);
    expect(getAtlasMovieCounts(["SYN-003-D5", "SYN-002-D7", "SYN-001-D0", "SYN-003-D5"])).toEqual({
      "SYN-003-D5": 2, "SYN-002-D7": 0, "SYN-001-D0": 0,
    });
    expect(readFileSync(path)).toEqual(contents);
  });

  it("reuses cached counts by code for five minutes", () => {
    const time = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    expect(getAtlasMovieCounts(["SYN-003-D5"])).toEqual({ "SYN-003-D5": 2 });
    const fixture = new DatabaseSync(path);
    fixture.exec("INSERT INTO runs VALUES (5, 1), (6, 2)");
    fixture.close();
    time.mockReturnValue(1_299_999);
    expect(getAtlasMovieCounts(["SYN-002-D7", "SYN-003-D5"])).toEqual({ "SYN-003-D5": 2, "SYN-002-D7": 1 });
    time.mockReturnValue(1_300_000);
    expect(getAtlasMovieCounts(["SYN-003-D5"])).toEqual({ "SYN-003-D5": 3 });
  });

  it("omits counts when the path is unset, missing or invalid", () => {
    vi.stubEnv("ATLAS_DB_PATH", undefined);
    expect(getAtlasMovieCounts(["SYN-003-D5"])).toEqual({});
    const missing = join(dir, "missing.sqlite");
    vi.stubEnv("ATLAS_DB_PATH", missing);
    expect(getAtlasMovieCounts(["SYN-003-D5"])).toEqual({});
    expect(() => readFileSync(missing)).toThrow(/ENOENT/);
    writeFileSync(missing, "synthetic invalid database");
    expect(getAtlasMovieCounts(["SYN-003-D5"])).toEqual({});
  });
});
