import { describe, expect, it } from "vitest";
import { atlasRegistryNotice, atlasTubeStatus, STATUS_UNAVAILABLE, type AtlasStatusFile, type TubeStatusRow } from "@/lib/atlas-status";

// Point 5 of the Admin and Behaviour Atlas bridge: what the Admin shows from the Atlas's status file. Synthetic tokens.
const now = new Date("2099-03-01T12:00:00Z");
const minutesAgo = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString();
const TWO_HOURS = 120;
const row = (counts: Partial<TubeStatusRow> = {}): TubeStatusRow =>
  ({ movies: 0, positions: 0, ready: 0, pending: 0, excluded: 0, sentBack: 0, toReview: 0, ...counts });
const file = (rows: Record<string, TubeStatusRow | "invalid">, ages: { written?: number | null; read?: number | null } = {}): Extract<AtlasStatusFile, { readable: true }> => ({
  readable: true,
  writtenAt: ages.written === null ? null : minutesAgo(ages.written ?? 5),
  registryReadAt: ages.read === null ? null : minutesAgo(ages.read ?? 5),
  rows,
});
const status = (counts: Partial<TubeStatusRow>, ages?: { written?: number | null; read?: number | null }) =>
  atlasTubeStatus(file({ "T-7K3QF": row(counts) }, ages), "T-7K3QF", now);

describe("the status of one token", () => {
  it("is unavailable when the file is missing or unreadable, its time is missing or unreadable, or it is older than 2 hours", () => {
    expect(STATUS_UNAVAILABLE).toBe("Atlas status unavailable");
    expect(atlasTubeStatus({ readable: false }, "T-7K3QF", now)).toBe(STATUS_UNAVAILABLE);
    expect(status({ movies: 3, ready: 3 }, { written: TWO_HOURS + 1 })).toBe(STATUS_UNAVAILABLE);
    expect(status({ movies: 3, ready: 3 }, { written: null })).toBe(STATUS_UNAVAILABLE);
    expect(atlasTubeStatus({ ...file({ "T-7K3QF": row() }), writtenAt: "yesterday" }, "T-7K3QF", now)).toBe(STATUS_UNAVAILABLE);
    expect(atlasTubeStatus(file({ "T-7K3QF": "invalid" }), "T-7K3QF", now)).toBe(STATUS_UNAVAILABLE);
  });

  it("a file exactly 2 hours old is still fresh", () => {
    expect(status({ movies: 1, ready: 1, positions: 4 }, { written: TWO_HOURS })).toBe("1 movie · 4 positions");
  });

  // Review A5 and S1: only ISO 8601 with a zone is a time (a time without a zone depends on the server's zone), and a
  // time in the future is unreadable (a file dated 2099 must not stay visible for ever).
  it("accepts written_at only as ISO 8601 with a zone, and treats a time in the future as unreadable", () => {
    const at = (writtenAt: string) => atlasTubeStatus({ ...file({ "T-7K3QF": row({ movies: 1, ready: 1, positions: 4 }) }), writtenAt }, "T-7K3QF", now);
    for (const fresh of ["2099-03-01T11:00:00Z", "2099-03-01T11:00:00.123Z", "2099-03-01T06:00:00-05:00", "2099-03-01T12:00:00+0100", "2099-03-01T11:00Z", "2099-03-01T12:00:00Z"]) {
      expect(at(fresh)).toBe("1 movie · 4 positions");
    }
    for (const unreadable of ["2099-03-01T11:00:00", "2099-03-01 11:00:00", "2099-03-01", "Mar 1 2099 11:00 UTC", "2099-02-30T11:00:00Z", "2099-03-01T25:00:00Z",
      "2099-03-01T12:00:01Z", "2099-03-01T12:01:00Z", "2099-03-01T08:00:00-05:00", "2199-03-01T11:00:00Z"]) {
      expect(at(unreadable)).toBe(STATUS_UNAVAILABLE);
    }
  });

  it("says Not seen by the Atlas yet for a token absent from a fresh file", () => {
    expect(atlasTubeStatus(file({}), "T-7K3QF", now)).toBe("Not seen by the Atlas yet");
    expect(atlasTubeStatus(file({ "T-BBBBB": row({ movies: 1, ready: 1 }) }), "T-7K3QF", now)).toBe("Not seen by the Atlas yet");
  });

  // Review A6: the number of movies is the column movies, never ready + pending.
  it("counts the movies of the column movies, never ready + pending", () => {
    expect(status({ movies: 2, ready: 1, excluded: 1 })).toBe("2 movies · 0 positions");
    expect(status({ movies: 0, ready: 1, positions: 2 })).toBe("0 movies · 2 positions");
    expect(status({ movies: 5, ready: 1, pending: 1, positions: 3 })).toBe("5 movies (1 pending) · 3 positions");
  });

  it("counts the movies with their positions; zeros say 0 movies", () => {
    expect(status({})).toBe("0 movies · 0 positions");
    expect(status({ movies: 2, ready: 2, positions: 8 })).toBe("2 movies · 8 positions");
    expect(status({ movies: 3, ready: 1, pending: 2, positions: 1 })).toBe("3 movies (2 pending) · 1 position");
    expect(status({ movies: 1, pending: 1 })).toBe("1 movie (1 pending) · 0 positions");
  });

  it("says No movie yet in the atlas when every movie was excluded, sent back or is to review", () => {
    expect(status({ movies: 2, excluded: 1, sentBack: 1 })).toBe("No movie yet in the atlas");
    expect(status({ movies: 1, excluded: 1, positions: 3 })).toBe("No movie yet in the atlas");
  });

  it("never shows a file to review as a movie", () => {
    expect(status({ movies: 1, toReview: 1 })).toBe("1 file to review in the Atlas · No movie yet in the atlas");
    expect(status({ movies: 0, toReview: 2 })).toBe("2 files to review in the Atlas");
    expect(status({ movies: 3, ready: 2, toReview: 1, positions: 6 })).toBe("1 file to review in the Atlas · 3 movies · 6 positions");
    expect(status({ movies: 4, ready: 1, pending: 1, excluded: 1, toReview: 1, positions: 2 })).toBe("1 file to review in the Atlas · 4 movies (1 pending) · 2 positions");
  });

  it("does not depend on how recently the Atlas read the registry", () => {
    expect(status({ movies: 2, ready: 2, positions: 8 }, { read: TWO_HOURS + 60 })).toBe("2 movies · 8 positions");
    expect(status({ movies: 2, ready: 2, positions: 8 }, { read: null })).toBe("2 movies · 8 positions");
  });
});

describe("the registry notice", () => {
  it("says nothing when the file is unavailable (each token says so) or the registry was read in the last 2 hours", () => {
    expect(atlasRegistryNotice({ readable: false }, now)).toBeNull();
    expect(atlasRegistryNotice(file({}, { written: TWO_HOURS + 1, read: 300 }), now)).toBeNull();
    expect(atlasRegistryNotice(file({}, { read: 5 }), now)).toBeNull();
    expect(atlasRegistryNotice(file({}, { read: TWO_HOURS }), now)).toBeNull();
  });

  it("says since when the Atlas has not read the registry, when that is more than 2 hours ago or unknown", () => {
    expect(atlasRegistryNotice(file({}, { read: TWO_HOURS + 1 }), now)).toBe("The Atlas has not read the registry since Mar 1, 2099, 04:59 EST");
    expect(atlasRegistryNotice(file({}, { read: null }), now)).toBe("The Atlas has not read the registry since an unknown time");
    expect(atlasRegistryNotice({ ...file({}), registryReadAt: "not a time" }, now)).toBe("The Atlas has not read the registry since an unknown time");
  });

  // Review A5 and S1: a registry_read_at without a zone, or in the future, never silences the notice.
  it("treats a registry time without a zone, or in the future, as unknown", () => {
    for (const registryReadAt of ["2099-03-01T11:30:00", "2099-03-01T12:00:01Z", "2199-01-01T00:00:00Z"]) {
      expect(atlasRegistryNotice({ ...file({}), registryReadAt }, now)).toBe("The Atlas has not read the registry since an unknown time");
    }
  });
});
