// The batches a test run (pilot, journey) or the demo reset planned, archived the way the app does it (round 2 of the
// review of 0072, 0074 ASTR19): one admin.archive_batch call per batch, all or nothing, with its reason. The database
// refuses a direct PATCH of a batch, and archive_batch refuses a batch a results file was accepted for: such a batch
// (accepted_at set, or accepted or superseded, as admin.batch_has_results) is kept as it is, with its versions.
// read(path) GETs a PostgREST path; archive(batchId) calls admin.archive_batch. Returns the ids archived and kept.
export const BATCH_RESULTS_FILTER = "or=(accepted_at.not.is.null,status.in.(accepted,superseded))";
export async function archiveRunBatches(batchIds, read, archive) {
  if (!batchIds.length) return { archived: [], kept: [] };
  const rows = await read(`result_file?select=batch_id&batch_id=in.(${batchIds.join(",")})&${BATCH_RESULTS_FILTER}`);
  const kept = new Set((Array.isArray(rows) ? rows : []).map(row => row.batch_id));
  const archived = [];
  for (const id of batchIds) {
    if (kept.has(id)) continue;
    await archive(id);
    archived.push(id);
  }
  return { archived, kept: batchIds.filter(id => kept.has(id)) };
}
