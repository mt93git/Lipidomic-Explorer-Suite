import "server-only";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import type { AtlasStatusFile, TubeStatusRow } from "../atlas-status";

// The Behaviour Atlas's status file (point 5 of docs/integration/admin-atlas-bridge.md): a small SQLite file the Atlas
// replaces atomically, at the path in ATLAS_STATUS_PATH (server-only). It is the only thing of the Atlas the Admin reads.
// Opened read-only for each call and closed before returning: no handle is kept and nothing is cached, so the next call
// reads the next file. mode=ro, never immutable=1: an immutable open would ignore a journal or a WAL the writer left
// beside the file; read-only, SQLite honours them (or refuses, and the page says "Atlas status unavailable"). The writer
// uses journal_mode DELETE and an atomic rename, so a read-only open makes no file beside it.
// A row is used only when both its token and its issue equal the visit's tube_token and tube_issue. The texts the
// pages show come from lib/atlas-status.ts.
export type AtlasDraw = { token: string; issue: string };

type Row = { token: unknown; issue: unknown; movies: unknown; positions: unknown; ready: unknown; pending: unknown; excluded: unknown; sent_back: unknown; to_review: unknown };
type Meta = { written_at: unknown; registry_read_at: unknown };

const count = (value: unknown): number | null => {
  const n = typeof value === "bigint" ? Number(value) : value;
  return typeof n === "number" && Number.isInteger(n) && n >= 0 ? n : null;
};
const text = (value: unknown) => typeof value === "string" && value ? value : null;
const revision = (value: unknown): number | null => {
  const n = typeof value === "bigint" ? Number(value) : value;
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : null;
};

// v1.8: the registry revision the Atlas last applied, read on its own so that a file without that column is still read
// as before (the revision is then unknown).
function readRegistryRevision(db: DatabaseSync): number | null {
  try {
    return revision((db.prepare("SELECT registry_revision FROM meta LIMIT 1").get() as { registry_revision?: unknown } | undefined)?.registry_revision);
  } catch {
    return null;
  }
}

function toStatus(row: Row): TubeStatusRow | "invalid" {
  const values = [row.movies, row.positions, row.ready, row.pending, row.excluded, row.sent_back, row.to_review].map(count);
  if (values.some(value => value === null)) return "invalid";
  const [movies, positions, ready, pending, excluded, sentBack, toReview] = values as number[];
  return { movies, positions, ready, pending, excluded, sentBack, toReview };
}

export function readAtlasStatus(draws: readonly AtlasDraw[]): AtlasStatusFile {
  const path = process.env.ATLAS_STATUS_PATH;
  if (!path || !draws.length) return { readable: false };
  const issues = new Map(draws.map(draw => [draw.token, draw.issue.toLowerCase()]));
  let db: DatabaseSync | undefined;
  try {
    const uri = pathToFileURL(path);
    uri.search = "mode=ro";
    db = new DatabaseSync(uri.href, { readOnly: true, timeout: 100 });
    const meta = db.prepare("SELECT written_at, registry_read_at FROM meta LIMIT 1").get() as Meta | undefined;
    if (!meta) return { readable: false };
    const rows = db.prepare(`
      SELECT token, issue, movies, positions, ready, pending, excluded, sent_back, to_review
      FROM tube_status WHERE token IN (SELECT value FROM json_each(?))
    `).all(JSON.stringify([...issues.keys()])) as Row[];
    const found: Record<string, TubeStatusRow | "invalid"> = {};
    for (const row of rows) {
      if (typeof row.token === "string" && typeof row.issue === "string" && issues.get(row.token) === row.issue.toLowerCase()) found[row.token] = toStatus(row);
    }
    return { readable: true, writtenAt: text(meta.written_at), registryReadAt: text(meta.registry_read_at), registryRevision: readRegistryRevision(db), rows: found };
  } catch {
    // Missing, unreadable or not the expected tables: the pages say "Atlas status unavailable".
    return { readable: false };
  } finally {
    db?.close();
  }
}
