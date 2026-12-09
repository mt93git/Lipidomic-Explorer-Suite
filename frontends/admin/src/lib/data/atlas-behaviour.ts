import "server-only";
import { existsSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { ATLAS_STATUS_MAX_AGE_MS, parseZonedInstant } from "../atlas-status";
import type { BehaviourGroupsFile } from "../behaviour-atlas-groups";
import { BACKGROUND_CAP, CELLS_CAP, EXPORT_APPLICATION_ID, MEASURES, type BehaviourBridge, type BridgeTable, type BridgeValue } from "../behaviour-dataset-build";

// The behaviour bridge pair (admin-atlas-bridge.md "v1.7 behaviour", A1; Atlas contract 1.7 sections 2 and 3): the status
// file at ATLAS_STATUS_PATH (its v1.5 tables and the four behaviour tables) and behaviour_export.sqlite beside it. Next
// to the status reader (data/atlas-status.ts, unchanged) and with its rules: each file opened read-only (mode=ro, never
// immutable=1) for one build and closed before returning; no handle kept, nothing cached, neither file ever written,
// the Atlas database never opened. Only the contract's columns are selected, by name, so an extra column is ignored and
// a missing one makes the file unreadable. Freshness and every format check are the build's (behaviour-dataset-build.ts),
// with the status reader's rule (lib/atlas-status.ts).
// Memory (G5.9; P3ASTRA-13, P3ASTRA-16): nothing large is read before it is known to be needed. The export is the same
// file as the status file only when both name one file (device and inode, not the path's spelling: a link or another
// spelling is the same file); its application_id is read before any table, and a foreign file is not read further; a
// status file that is not fresh (given "now") or a pair whose publication ids differ leaves the export's large tables
// unread; the cells and transitions are read for the study's tokens only; every table is read with a row bound, and a
// table over it is reported (truncated), never read whole.
export const EXPORT_FILE = "behaviour_export.sqlite";
const STATUS_ROWS = 500_000; // per status-file table (one row per token, or per token and condition or reason)
const LIMITS = { meta: 2, transitions: 1000 * 25, cells: 1000 * CELLS_CAP, atlas_background: BACKGROUND_CAP } as const;

const STATUS_COLUMNS = {
  meta: ["status_seq", "written_at", "registry_read_at", "registry_revision"],
  tube_status: ["token", "issue", "movies", "positions", "ready", "pending", "excluded", "sent_back", "to_review"],
  behaviour_meta: ["id", "publication_id", "atlas_version", "min_cells", "failure"],
  behaviour_token: ["token", "issue", "status", "group_label", "conditions_filmed", "conditions_exported"],
  tube_behaviour: ["token", "issue", "condition", "b1", "b2", "b3", "b4", "b5", "cells", "movies", "positions", "minutes_since_first", "transitions_status"],
  behaviour_loss: ["token", "issue", "reason", "n"],
} as const;
const EXPORT_COLUMNS = {
  meta: ["id", "publication_id", "written_at", "atlas_version", "registry_revision", "cells_cap", "background_cap", "background_status",
    "window_frames", "smoothing", "measure_units", "missing_measures"],
  transitions: ["token", "issue", "condition", "from_behaviour", "to_behaviour", "count"],
  cells: ["token", "issue", "condition", "seq", "behaviour", "umap_x", "umap_y", ...MEASURES],
  atlas_background: ["seq", "behaviour", "umap_x", "umap_y"],
} as const;

export type BehaviourPairRead = { readable: false } | { readable: true; bridge: BehaviourBridge };
// What one build reads: the study's tokens (cells and transitions of those only) and "now" (a status file that is not
// fresh leaves the export unread). Without them everything within the row bounds is read (the reader tests).
export type BehaviourPairScope = { tokens?: readonly string[]; now?: Date };

class Oversized extends Error {}
function openReadOnly(path: string): DatabaseSync {
  const uri = pathToFileURL(path);
  uri.search = "mode=ro";
  return new DatabaseSync(uri.href, { readOnly: true, timeout: 100 });
}
const hasTable = (db: DatabaseSync, name: string) => Boolean(db.prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
// At most `limit` rows (Oversized beyond), as arrays in the contract's column order; tokens: only rows of those tokens.
function readTable(db: DatabaseSync, name: string, columns: readonly string[], limit: number, tokens?: readonly string[]): BridgeTable {
  const list = columns.map(column => `"${column}"`).join(", ");
  const where = tokens ? " WHERE token IN (SELECT value FROM json_each(?))" : "";
  const statement = db.prepare(`SELECT ${list} FROM "${name}"${where} ORDER BY rowid LIMIT ${limit + 1}`);
  statement.setReturnArrays(true);
  const rows: BridgeValue[][] = [];
  for (const row of (tokens ? statement.iterate(JSON.stringify(tokens)) : statement.iterate()) as Iterable<BridgeValue[]>) {
    if (rows.length === limit) throw new Oversized();
    rows.push(row.map(value => value ?? null));
  }
  return { columns: [...columns], rows };
}
const optional = (db: DatabaseSync, name: keyof typeof STATUS_COLUMNS) => hasTable(db, name) ? readTable(db, name, STATUS_COLUMNS[name], STATUS_ROWS) : null;
const emptyTable = (columns: readonly string[]): BridgeTable => ({ columns: [...columns], rows: [] });
const sameFile = (a: string, b: string) => {
  try { const [x, y] = [statSync(a, { bigint: true }), statSync(b, { bigint: true })]; return x.dev === y.dev && x.ino === y.ino; } catch { return false; }
};

// The export, or null when it is missing, unreadable or not the expected tables (the build then says "Behaviour export
// not ready"). Its application_id is returned as read, and nothing else is read from a foreign file; the build checks it.
// An export whose meta does not pair with the status file's publication id gives its meta only (the build blocks on it).
function readExport(path: string, scope: BehaviourPairScope, publicationId: BridgeValue): NonNullable<BehaviourBridge["behaviour_export"]> | null {
  if (!existsSync(path)) return null;
  let db: DatabaseSync | undefined;
  try {
    db = openReadOnly(path);
    const id = db.prepare("PRAGMA application_id").get() as { application_id?: unknown } | undefined;
    const applicationId = Number(id?.application_id ?? 0);
    const none = { meta: emptyTable(EXPORT_COLUMNS.meta), transitions: emptyTable(EXPORT_COLUMNS.transitions), cells: emptyTable(EXPORT_COLUMNS.cells),
      atlas_background: emptyTable(EXPORT_COLUMNS.atlas_background) };
    if (applicationId !== EXPORT_APPLICATION_ID) return { application_id: applicationId, ...none };
    const meta = readTable(db, "meta", EXPORT_COLUMNS.meta, LIMITS.meta);
    const paired = meta.rows.length === 1 && publicationId !== null && meta.rows[0][EXPORT_COLUMNS.meta.indexOf("publication_id")] === publicationId;
    if (!paired) return { application_id: applicationId, ...none, meta };
    try {
      return {
        application_id: applicationId, meta,
        transitions: readTable(db, "transitions", EXPORT_COLUMNS.transitions, LIMITS.transitions, scope.tokens),
        cells: readTable(db, "cells", EXPORT_COLUMNS.cells, LIMITS.cells, scope.tokens),
        atlas_background: readTable(db, "atlas_background", EXPORT_COLUMNS.atlas_background, LIMITS.atlas_background),
      };
    } catch (error) {
      if (error instanceof Oversized) return { application_id: applicationId, ...none, meta, truncated: true };
      throw error;
    }
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

// Read the pair once, for one build. Not readable: no ATLAS_STATUS_PATH, a missing or unreadable status file, a status
// file without its v1.5 tables, or a status table over its row bound. A status file without the behaviour tables is
// readable, with them null (the build says "Behaviour not published by the Atlas").
export function readBehaviourPair(scope: BehaviourPairScope = {}): BehaviourPairRead {
  const path = process.env.ATLAS_STATUS_PATH;
  if (!path) return { readable: false };
  let db: DatabaseSync | undefined;
  let status: BehaviourBridge["registry_status"];
  try {
    db = openReadOnly(path);
    status = {
      meta: readTable(db, "meta", STATUS_COLUMNS.meta, 2),
      tube_status: readTable(db, "tube_status", STATUS_COLUMNS.tube_status, STATUS_ROWS),
      behaviour_meta: optional(db, "behaviour_meta"),
      behaviour_token: optional(db, "behaviour_token"),
      tube_behaviour: optional(db, "tube_behaviour"),
      behaviour_loss: optional(db, "behaviour_loss"),
    };
  } catch {
    return { readable: false };
  } finally {
    db?.close();
  }
  // Fresh by the status reader's rule, or the export is not opened (the build says the status file is not fresh).
  if (scope.now) {
    const writtenAt = status.meta.rows.length === 1 ? status.meta.rows[0][STATUS_COLUMNS.meta.indexOf("written_at")] : null; // 2 rows: the build blocks
    const written = typeof writtenAt === "string" ? parseZonedInstant(writtenAt) : null;
    if (written === null || written > scope.now.getTime() || scope.now.getTime() - written > ATLAS_STATUS_MAX_AGE_MS) return { readable: true, bridge: { registry_status: status, behaviour_export: null } };
  }
  // Distinct targets (Atlas 4.3): an export that is the status file itself (one device and inode) is not read.
  const exportPath = join(dirname(path), EXPORT_FILE);
  const publicationId = status.behaviour_meta?.rows.length === 1 ? status.behaviour_meta.rows[0][STATUS_COLUMNS.behaviour_meta.indexOf("publication_id")] : null;
  const behaviourExport = exportPath === path || sameFile(path, exportPath) ? null : readExport(exportPath, scope, publicationId);
  return { readable: true, bridge: { registry_status: status, behaviour_export: behaviourExport } };
}

// The groups the status file gives now to the given tokens (behaviour_token, rows whose issue matches, ignoring case), for
// the study page's "the Atlas group changed" note (behaviour-atlas-groups.ts, Atlas R8). Same rules as above: opened
// read-only for this request, closed before returning, only the contract's columns selected; the export is not opened.
// published false: the status file has no behaviour tables.
export function readBehaviourGroups(draws: readonly { token: string; issue: string }[]): BehaviourGroupsFile {
  const path = process.env.ATLAS_STATUS_PATH;
  if (!path || !draws.length) return { readable: false };
  const issues = new Map(draws.map(draw => [draw.token, draw.issue.toLowerCase()]));
  let db: DatabaseSync | undefined;
  try {
    db = openReadOnly(path);
    const meta = db.prepare("SELECT written_at FROM meta LIMIT 1").get() as { written_at?: unknown } | undefined;
    if (!meta) return { readable: false };
    const writtenAt = typeof meta.written_at === "string" && meta.written_at ? meta.written_at : null;
    if (!hasTable(db, "behaviour_token")) return { readable: true, writtenAt, published: false, groups: {} };
    const rows = db.prepare(`SELECT token, issue, status, group_label FROM behaviour_token WHERE token IN (SELECT value FROM json_each(?))`)
      .all(JSON.stringify([...issues.keys()])) as { token: unknown; issue: unknown; status: unknown; group_label: unknown }[];
    const groups: Record<string, string | null> = {};
    for (const row of rows) {
      if (typeof row.token !== "string" || typeof row.issue !== "string" || issues.get(row.token) !== row.issue.toLowerCase()) continue;
      groups[row.token] = row.status === "exported" && typeof row.group_label === "string" ? row.group_label : null;
    }
    return { readable: true, writtenAt, published: true, groups };
  } catch {
    return { readable: false };
  } finally {
    db?.close();
  }
}
