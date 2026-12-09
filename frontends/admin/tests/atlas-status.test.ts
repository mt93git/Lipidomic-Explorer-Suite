import { describe, expect, it } from "vitest";
import { atlasRegistryNotice, atlasRevisionNotice, atlasStatuses, atlasTubeStatus, REVISION_UNKNOWN, STATUS_UNAVAILABLE, type AtlasStatusFile, type TubeStatusRow } from "@/lib/atlas-status";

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
    expect(status({ movies: 2, ready: 1, excluded: 1 })).toBe("2 movies · 0 positions · 1 excluded in the Atlas");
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
    expect(status({ movies: 2, excluded: 1, sentBack: 1 })).toBe("No movie yet in the atlas · 1 excluded in the Atlas · 1 sent back by the Atlas");
    expect(status({ movies: 1, excluded: 1, positions: 3 })).toBe("No movie yet in the atlas · 1 excluded in the Atlas");
  });

  // v1.8 (0075): the Atlas's own counts of excluded and sent-back movies, shown only when above 0, never subtracted.
  it("shows the Atlas's excluded and sent-back counts when above 0", () => {
    expect(status({ movies: 3, ready: 2, excluded: 1, positions: 5 })).toBe("3 movies · 5 positions · 1 excluded in the Atlas");
    expect(status({ movies: 3, ready: 1, sentBack: 2, positions: 5 })).toBe("3 movies · 5 positions · 2 sent back by the Atlas");
    expect(status({ movies: 5, ready: 2, pending: 1, excluded: 2, sentBack: 1, positions: 7 }))
      .toBe("5 movies (1 pending) · 7 positions · 2 excluded in the Atlas · 1 sent back by the Atlas");
    expect(status({ movies: 2, ready: 2, positions: 4 })).toBe("2 movies · 4 positions");
    // Never on a stale or unreadable file.
    expect(status({ movies: 2, excluded: 2 }, { written: TWO_HOURS + 1 })).toBe(STATUS_UNAVAILABLE);
  });

  it("never shows a file to review as a movie", () => {
    expect(status({ movies: 1, toReview: 1 })).toBe("1 file to review in the Atlas · No movie yet in the atlas");
    expect(status({ movies: 0, toReview: 2 })).toBe("2 files to review in the Atlas");
    expect(status({ movies: 3, ready: 2, toReview: 1, positions: 6 })).toBe("1 file to review in the Atlas · 3 movies · 6 positions");
    expect(status({ movies: 4, ready: 1, pending: 1, excluded: 1, toReview: 1, positions: 2 })).toBe("1 file to review in the Atlas · 4 movies (1 pending) · 2 positions · 1 excluded in the Atlas");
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

// v1.8 (0075): the revision the Atlas last applied (meta.registry_revision) against the Admin's current one. A revision is
// at least the Unix time in milliseconds of its change, so the current revision tells since when the Atlas is behind.
describe("the registry revision notice", () => {
  const at = (minutes: number) => now.getTime() - minutes * 60_000;
  const withRevision = (registryRevision: number | null | undefined, ages?: { written?: number | null; read?: number | null }) => ({ ...file({}, ages), registryRevision });

  it("warns when the Atlas's revision is older than the current one and that one is more than 2 hours old", () => {
    expect(atlasRevisionNotice(withRevision(at(300)), at(TWO_HOURS + 1), now)).toBe("The Atlas has not read the latest registry since Mar 1, 2099, 04:59 EST");
  });

  // ASTR7 (0076): a file that does not say which revision the Atlas read is not a delay; it says the revision is unknown,
  // and only when a delay could be told (the latest change is more than 2 hours old).
  it("says the revision the Atlas read is unknown when the file does not say it, never that it is behind", () => {
    for (const read of [null, undefined]) {
      expect(atlasRevisionNotice(withRevision(read), at(180), now)).toBe(REVISION_UNKNOWN);
      expect(atlasRevisionNotice(withRevision(read), { revision: at(180), firstPending: null }, now)).toBe(REVISION_UNKNOWN);
      // Round 2 (ASTR7): at once, even when the latest change is recent (an hourly reception may never prove a delay).
      expect(atlasRevisionNotice(withRevision(read), at(TWO_HOURS), now)).toBe(REVISION_UNKNOWN);
      expect(atlasRevisionNotice(withRevision(read), { revision: at(1), firstPending: at(1) }, now)).toBe(REVISION_UNKNOWN);
    }
  });

  // ASTR7 (0076): the delay runs from the first change the Atlas has not read (admin.atlas_registry_lag), so a newer
  // change never restarts it while the Atlas stays behind.
  it("measures a delay from the first change the Atlas has not read, whatever came after it", () => {
    expect(atlasRevisionNotice(withRevision(at(400)), { revision: at(5), firstPending: at(300) }, now)).toBe("The Atlas has not read the latest registry since Mar 1, 2099, 02:00 EST");
    expect(atlasRevisionNotice(withRevision(at(400)), { revision: at(1), firstPending: at(TWO_HOURS + 1) }, now)).toBe("The Atlas has not read the latest registry since Mar 1, 2099, 04:59 EST");
    expect(atlasRevisionNotice(withRevision(at(400)), { revision: at(5), firstPending: at(30) }, now)).toBeNull();
    // Up to date: no first pending change, and none is announced.
    expect(atlasRevisionNotice(withRevision(at(5)), { revision: at(5), firstPending: null }, now)).toBeNull();
    // No first pending change known (an Atlas behind the log's start): from the current revision, as before.
    expect(atlasRevisionNotice(withRevision(at(400)), { revision: at(300), firstPending: null }, now)).toBe("The Atlas has not read the latest registry since Mar 1, 2099, 02:00 EST");
    // A first pending change after the current revision, or not a whole number, is not trusted: the current revision decides.
    expect(atlasRevisionNotice(withRevision(at(400)), { revision: at(5), firstPending: at(4) }, now)).toBeNull();
    expect(atlasRevisionNotice(withRevision(at(400)), { revision: at(5), firstPending: 1.5 }, now)).toBeNull();
    expect(atlasStatuses([{ key: "v1", token: "T-7K3QF" }], withRevision(at(400)), now, { revision: at(5), firstPending: at(300) }).notice)
      .toBe("The Atlas has not read the latest registry since Mar 1, 2099, 02:00 EST");
  });

  it("says nothing when the Atlas is up to date, the change is 2 hours old or less, or the current revision is unknown", () => {
    expect(atlasRevisionNotice(withRevision(at(300)), at(300), now)).toBeNull();
    expect(atlasRevisionNotice(withRevision(at(100)), at(300), now)).toBeNull(); // read a later one (another environment's clock)
    expect(atlasRevisionNotice(withRevision(at(300)), at(TWO_HOURS), now)).toBeNull();
    expect(atlasRevisionNotice(withRevision(at(300)), at(5), now)).toBeNull();
    expect(atlasRevisionNotice(withRevision(at(300)), now.getTime() + 60_000, now)).toBeNull(); // a revision ahead of the clock
    for (const current of [null, undefined, -1, 1.5, Number.NaN]) expect(atlasRevisionNotice(withRevision(at(300)), current, now)).toBeNull();
  });

  it("leaves the file's own rules first: nothing on an unavailable file, and the registry-read notice when that applies", () => {
    expect(atlasRevisionNotice({ readable: false }, at(300), now)).toBeNull();
    expect(atlasRevisionNotice(withRevision(at(400), { written: TWO_HOURS + 1 }), at(300), now)).toBeNull();
    expect(atlasRevisionNotice(withRevision(at(400), { read: TWO_HOURS + 1 }), at(300), now)).toBeNull();
    const draws = [{ key: "v1", token: "T-7K3QF" }];
    expect(atlasStatuses(draws, withRevision(at(400), { read: TWO_HOURS + 1 }), now, at(300)).notice).toBe("The Atlas has not read the registry since Mar 1, 2099, 04:59 EST");
    expect(atlasStatuses(draws, withRevision(at(400)), now, at(300)).notice).toBe("The Atlas has not read the latest registry since Mar 1, 2099, 02:00 EST");
    // Without the current revision (the study page) or without a draw: as before.
    expect(atlasStatuses(draws, withRevision(at(400)), now).notice).toBeNull();
    expect(atlasStatuses([], withRevision(at(400)), now, at(300)).notice).toBeNull();
  });
});
