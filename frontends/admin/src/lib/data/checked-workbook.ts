import "server-only";
import { DataError } from "../samples";
import { createServiceClient } from "../supabase/service";

// The Admin server's record that it built a workbook with the client's pseudonyms and checked it (0058,
// admin.checked_workbook; review of 2026-12-05, finding 4). admin.build_dataset (an order dataset's three files) and
// admin.publish_study_dataset (a study version's workbook) accept only bytes recorded here for the same order or study,
// version, digest(s) and person. The record is written with the service role (supabase/service.ts), which a person's
// session cannot use: bytes uploaded by hand, which never passed the build and its check, can never be recorded.
// Called after the build and its check, once the files are uploaded and read back from their canonical paths with the
// same SHA-256 (data/release.ts verifyStored), right before the build or publish function; a failure there stops it
// before anything is recorded, and the uploads are removed again.
export type CheckedWorkbook = {
  userId: string; version: number; sha256: string;
  orderId?: string | null; analysisSha256?: string | null; companionSha256?: string | null;
  studyId?: string | null;
  // 0059 (Quick check 5): every pseudonym the workbook carries; the database refuses the record when one of the client's
  // patient codes or patient terms spells one of them at that moment (PX409, the lab's wording).
  pseudonyms: string[];
  // 0073 (review of 0072, ASTR6): an order dataset's check names the accepted results file the files were built from;
  // admin.build_dataset accepts only a check of the file it builds.
  resultFileId?: string | null;
  // 0080 (review ASTR4): an order's check lists the order's live QC exclusions written into the workbook (sample id and
  // the code of the list the client sees); admin.build_dataset compares them with the live ones under the order lock.
  qcExclusions?: { sample_id: string; reason: string }[] | null;
  // 0081 (round-2 review ASTR4): exactly the samples the order's workbook holds (sample ids); qcExclusions lists the
  // decisions written for them only. Every attestation names the QC reasons catalogue contract it was written with (1,
  // packages/admin-ingest/qc-public-reasons.v1.json); a version without it is never signed, released or shown to the client.
  qcSamples?: string[] | null;
};
export const QC_CATALOGUE_CONTRACT = 1;
export async function recordCheckedWorkbook(input: CheckedWorkbook): Promise<void> {
  const service = createServiceClient();
  if (!service) throw new DataError("The Admin server cannot record its privacy check (its service key is not configured); nothing was published.");
  const { error } = await service.rpc("record_checked_workbook", {
    p_user: input.userId, p_order_id: input.orderId ?? null, p_study_id: input.studyId ?? null, p_version: input.version,
    p_sha256: input.sha256, p_analysis_sha256: input.analysisSha256 ?? null, p_companion_sha256: input.companionSha256 ?? null,
    p_pseudonyms: input.pseudonyms, p_result_file_id: input.resultFileId ?? null, p_qc_exclusions: input.qcExclusions ?? null,
    p_qc_samples: input.qcSamples ?? null, p_qc_contract: QC_CATALOGUE_CONTRACT,
  });
  if (error?.code === "PX409") throw new DataError(`${input.studyId ? "Not published" : "Not built"}: ${error.message}`);
  if (error) throw new DataError(`The Admin server could not record its privacy check: ${error.message}. Nothing was published.`);
}
