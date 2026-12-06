// A checkpoint whose source the sidecar knows (Review 2 of docs/admin/nexo-client-enable-checklist.md: a board from a
// checkpoint of unknown source is lab staff's only). Writes a collab database file holding a dataset project of
// `dataset` in `workspace` and the Collab version row that saved `checkpoint` from it, as the sidecar would have left
// them, and answers its path for start({ dbPath }). Synthetic ids only.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../src/db.mjs';

export function knownAncestry(t, { workspace, dataset, checkpoint }) {
  const dir = mkdtempSync(join(tmpdir(), 'nexo-collab-ancestry-')), dbPath = join(dir, 'collab.db');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { db } = openDatabase(dbPath);
  db.prepare("INSERT INTO projects (id, workspace, origin_kind, origin_id, created_by) VALUES ('ancestor', ?, 'dataset', ?, 'staff-id')").run(workspace, dataset);
  db.prepare("INSERT INTO versions (id, project, kind, name, checkpoint_id, actor) VALUES ('v-ancestor', 'ancestor', 'named', 'Synthetic', ?, 'staff-id')").run(checkpoint);
  db.close();
  return dbPath;
}
