import "server-only";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

const CACHE_MS = 5 * 60 * 1000;
const cache = new Map<string, { count: number; expiresAt: number }>();
let cachedPath: string | undefined;

function readCounts(path: string, codes: string[]): Map<string, number> {
  const uri = pathToFileURL(path);
  uri.search = "mode=ro&immutable=1";
  const db = new DatabaseSync(uri.href, { readOnly: true, timeout: 100 });
  try {
    const counts = new Map(codes.map(code => [code, 0]));
    const rows = db.prepare(`
      SELECT s.sample_code, count(*) AS movies
      FROM samples s JOIN runs r ON r.sample_id = s.id
      WHERE s.sample_code IN (SELECT value FROM json_each(?))
      GROUP BY s.sample_code
    `).all(JSON.stringify(codes)) as { sample_code: string; movies: number }[];
    for (const row of rows) counts.set(row.sample_code, row.movies);
    return counts;
  } finally {
    db.close();
  }
}

export type AtlasMovieCounts = Readonly<Partial<Record<string, number>>>;

export function getAtlasMovieCounts(codes: readonly string[]): AtlasMovieCounts {
  const path = process.env.ATLAS_DB_PATH;
  if (path !== cachedPath) {
    cache.clear();
    cachedPath = path;
  }
  if (!path || !codes.length) return {};

  const now = Date.now();
  for (const [code, entry] of cache) if (entry.expiresAt <= now) cache.delete(code);
  const requested = [...new Set(codes)];
  const missing = requested.filter(code => !cache.has(code));
  if (missing.length) {
    try {
      for (const [code, count] of readCounts(path, missing)) cache.set(code, { count, expiresAt: now + CACHE_MS });
    } catch {
      // The Atlas is optional. Keep the Admin page usable if the file cannot be read.
    }
  }
  return Object.fromEntries(requested.flatMap(code => {
    const entry = cache.get(code);
    return entry ? [[code, entry.count]] : [];
  }));
}
