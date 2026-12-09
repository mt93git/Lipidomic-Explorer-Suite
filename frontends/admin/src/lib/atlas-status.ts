// What the Admin shows from the Behaviour Atlas's status file (point 5 of docs/integration/admin-atlas-bridge.md).
// Pure functions over what data/atlas-status.ts read: the rows of the visits' tokens whose issue matched, and the
// file's meta times (ISO 8601 with a zone; anything else, or a time in the future, is unreadable). The movies shown are
// the column movies; a file to review is never shown as a movie. Since contract v1.8 (0075) the Atlas's own counts of
// excluded and sent-back movies are shown too, and the page warns when the Atlas has not read the latest registry
// revision for more than 2 hours.
import { formatLabInstant } from "./lab-time";
import { plural } from "./samples";

export const ATLAS_STATUS_MAX_AGE_MS = 2 * 60 * 60 * 1000;
export const STATUS_UNAVAILABLE = "Atlas status unavailable";

export type TubeStatusRow = { movies: number; positions: number; ready: number; pending: number; excluded: number; sentBack: number; toReview: number };
// rows: by token, only those whose issue matched the visit's; "invalid": a row whose counts could not be read.
// registryRevision: the revision of admin.atlas_expectations() the Atlas last applied (meta.registry_revision; null when
// missing or not a whole number; absent from a file read before 0075).
export type AtlasStatusFile =
  | { readable: false }
  | { readable: true; writtenAt: string | null; registryReadAt: string | null; registryRevision?: number | null; rows: Readonly<Record<string, TubeStatusRow | "invalid">> };

// An instant in ISO 8601 with its zone ("2099-03-01T12:00:00Z", "2099-03-01T07:00:00.5-05:00"), as milliseconds; null
// for anything else: a time without a zone would be read in the server's zone, and a date that is not on the calendar
// (30 February, hour 25) is not a time.
const ISO_INSTANT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-](\d{2}):?(\d{2}))$/;
// (BigInt calls, not literals: the build targets below ES2020.)
const NS_PER_MS = BigInt(1_000_000), ZERO = BigInt(0);
// The instant in nanoseconds since 1970, at the full precision written (review round 2, A5: a mark 900 µs ahead of a
// clock on .000 is in the future, never the same millisecond).
function zonedInstantNs(text: string | null | undefined): bigint | null {
  const match = ISO_INSTANT.exec(text ?? "");
  if (!match) return null;
  const [year, month, day, hour, minute, second = 0] = match.slice(1, 7).map(value => Number(value ?? 0));
  const offsetHours = Number(match[9] ?? 0), offsetMinutes = Number(match[10] ?? 0);
  if (month < 1 || month > 12 || day < 1 || hour > 23 || minute > 59 || second > 59 || offsetHours > 23 || offsetMinutes > 59) return null;
  const local = new Date(Date.UTC(2000, month - 1, day, hour, minute, second));
  local.setUTCFullYear(year);
  if (local.getUTCMonth() !== month - 1 || local.getUTCDate() !== day) return null;
  const fraction = BigInt((match[7] ?? "").padEnd(9, "0"));
  const sign = match[8] === "Z" ? ZERO : match[8].startsWith("-") ? BigInt(-1) : BigInt(1);
  return (BigInt(local.getTime()) - sign * BigInt((offsetHours * 60 + offsetMinutes) * 60_000)) * NS_PER_MS + fraction;
}
export function parseZonedInstant(text: string | null | undefined): number | null {
  const ns = zonedInstantNs(text);
  return ns === null ? null : Number(ns / NS_PER_MS) - (ns < ZERO && ns % NS_PER_MS !== ZERO ? 1 : 0);
}

// Older than 2 hours, missing, not an ISO 8601 time with a zone, or in the future (unreadable: a file dated ahead of
// the clock would otherwise stay fresh for ever). Compared at full precision.
const MAX_AGE_NS = BigInt(ATLAS_STATUS_MAX_AGE_MS) * NS_PER_MS;
function stale(iso: string | null, now: Date): boolean {
  const time = zonedInstantNs(iso);
  const clock = BigInt(now.getTime()) * NS_PER_MS;
  return time === null || time > clock || clock - time > MAX_AGE_NS;
}
const fresh = (file: AtlasStatusFile, now: Date): file is Extract<AtlasStatusFile, { readable: true }> => file.readable && !stale(file.writtenAt, now);

// The status of one visit's token.
export function atlasTubeStatus(file: AtlasStatusFile, token: string, now: Date): string {
  if (!fresh(file, now)) return STATUS_UNAVAILABLE;
  const row = Object.hasOwn(file.rows, token) ? file.rows[token] : undefined;
  if (row === undefined) return "Not seen by the Atlas yet";
  if (row === "invalid") return STATUS_UNAVAILABLE;
  // Point 5: the number of movies is the column movies; "No movie yet in the atlas" only when movies is above 0 and
  // ready + pending is 0. A file to review is its own line, never counted as a movie here.
  const parts: string[] = [];
  if (row.toReview > 0) parts.push(`${plural(row.toReview, "file")} to review in the Atlas`);
  if (row.movies > 0 && row.ready + row.pending === 0) parts.push("No movie yet in the atlas");
  else if (row.movies > 0 || row.toReview === 0) {
    parts.push(`${plural(row.movies, "movie")}${row.pending > 0 ? ` (${row.pending} pending)` : ""}`, plural(row.positions, "position"));
  }
  // v1.8: what the Atlas itself left out or sent back, as it counts them (never subtracted from the movies above).
  if (row.excluded > 0) parts.push(`${row.excluded} excluded in the Atlas`);
  if (row.sentBack > 0) parts.push(`${row.sentBack} sent back by the Atlas`);
  return parts.join(" · ");
}

// The page's notice when the Atlas has not read the registry in the last 2 hours (null otherwise, and when the file
// itself is unavailable: each token says so).
export function atlasRegistryNotice(file: AtlasStatusFile, now: Date): string | null {
  if (!fresh(file, now) || !stale(file.registryReadAt, now)) return null;
  const read = zonedInstantNs(file.registryReadAt);
  const since = read !== null && read <= BigInt(now.getTime()) * NS_PER_MS ? formatLabInstant(new Date(parseZonedInstant(file.registryReadAt)!).toISOString()) : null;
  return `The Atlas has not read the registry since ${since || "an unknown time"}`;
}

// v1.8: the page's notice when the revision the Atlas last applied (the file's registry_revision) is older than the
// Admin's current one and the first change the Atlas has not read is more than 2 hours old. A revision is at least the
// Unix time in milliseconds of the change that made it (0051, 0052). registry: admin.atlas_registry_lag (0076, review
// ASTR7): the current revision and the first revision after the one the Atlas read, so the delay runs from the first
// change it missed and a newer change never restarts it; a bare number is the current revision alone (the delay then
// runs from it). When the file does not say which revision the Atlas read, the notice says that (REVISION_UNKNOWN) at
// once, never that it is behind (round 2, ASTR7: a fresh file without it may never prove a delay). Null when the
// file is unavailable (each token says so), when the Atlas has not read the registry lately (atlasRegistryNotice says
// that), when the current revision is unknown, or when the Atlas is up to date.
export type AtlasRegistryLag = { revision: number; firstPending: number | null };
export const REVISION_UNKNOWN = "The Atlas did not say which registry revision it read, so whether it has the latest changes is unknown";
const isRevision = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
export function atlasRevisionNotice(file: AtlasStatusFile, registry: AtlasRegistryLag | number | null | undefined, now: Date): string | null {
  if (!fresh(file, now) || atlasRegistryNotice(file, now) !== null) return null;
  const lag = typeof registry === "number" ? { revision: registry, firstPending: null } : registry;
  if (!lag || !isRevision(lag.revision)) return null;
  const read = file.registryRevision;
  // Round 2 (ASTR7): unknown as soon as the file does not say which revision it read; the 2 hours are for a proven delay.
  if (!isRevision(read)) return REVISION_UNKNOWN;
  if (read >= lag.revision) return null;
  const since = isRevision(lag.firstPending) && lag.firstPending > read && lag.firstPending <= lag.revision ? lag.firstPending : lag.revision;
  if (now.getTime() - since <= ATLAS_STATUS_MAX_AGE_MS) return null;
  return `The Atlas has not read the latest registry since ${formatLabInstant(new Date(since).toISOString())}`;
}

// The statuses of several draws by their key (a visit id, an Atlas code), and the page's notice. currentRevision: the
// Admin's registry revision and first pending change, when the page read them (the patient page); without it only the
// registry-read notice.
export function atlasStatuses(draws: readonly { key: string; token: string }[], file: AtlasStatusFile, now: Date, currentRevision?: AtlasRegistryLag | number | null): { statuses: Record<string, string>; notice: string | null } {
  return {
    statuses: Object.fromEntries(draws.map(draw => [draw.key, atlasTubeStatus(file, draw.token, now)])),
    notice: draws.length ? atlasRegistryNotice(file, now) ?? atlasRevisionNotice(file, currentRevision, now) : null,
  };
}
