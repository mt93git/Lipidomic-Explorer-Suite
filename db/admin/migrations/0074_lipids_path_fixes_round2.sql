-- Lipids path fixes, round 2: the second adversarial review of 0072 + 0073 (campaign "sample sync risks", batch W4b),
-- findings ASTR1, 3-5, 7, 8, 10, 12, 15-18, 20 (ASTR13, 14, 19 and 21 are in frontends/admin and the tests). 0001-0073
-- are never edited; every function below is recreated from its latest body (named per function) with SECURITY
-- DEFINER, a pinned search_path and its grants. Replay-safe (IF NOT EXISTS, CREATE OR REPLACE, DROP ... IF EXISTS
-- before CREATE). Every UPDATE has a WHERE; nothing is deleted.
--
-- * ASTR1. Every accept goes through the checked path. The six-argument admin.accept_result_file (no object, no stop
--   check, any stage) is dropped; demo-seed and staging.integration review and accept instead. A review is recorded
--   only by the Admin server (service role, record_result_review(p_user, ...)), which computed the SHA-256 and the
--   checks from the bytes it stored: a person's session can no longer declare its own checks. The object must be at
--   least one byte (and at most 5 MB).
-- * ASTR3. record_result_review locks the batch the TXT came from, then the order (as accepting does), and reads the
--   order's batches again under both locks.
-- * ASTR4. A review of a second TXT of a manual import keeps the imported batch (it has no version):
--   result_review_pending_origin asks for a batch, and the function asks for a version only of a planned batch.
-- * ASTR5. The batch the TXT came from is always sent (p_batch_id; null only for a manual import, refused once a batch
--   holds the order). The version kept is the batch's latest live one, and the order must have a live, not re-queued
--   injection in it (checked again when accepting), so a TXT is never attributed to a version without the order.
-- * ASTR7. close_batch_if_done counts, per order, a file accepted for that batch even if a repeat in another batch has
--   superseded it since: the first batch still closes.
-- * ASTR8. guard_batch_hold takes a per-sample lock before it looks for another batch holding the sample, so two
--   sessions reserving one sample in two batches queue, and the second sees the first.
-- * ASTR10. expire_result_reviews hands back the paths least recently handed back first (result_review.handed_at), so
--   objects that cannot be removed never block the others; a lab writer may remove the object of an expired or
--   discarded review that nothing else references, whatever its order (archived too); reviews whose bytes 0072 marked
--   released while the object is still there are handed back again.
-- * ASTR12. take_one_rate_limit retries when a concurrent purge removed the counter between its insert and its lock.
-- * ASTR15. admin.acquire_batch (mark_batch_acquired's body; the app calls it) returns the codes of the orders it moved
--   (those it notifies), from its transaction.
-- * ASTR16. A batch has results when a file of it was ever accepted: accepted_at set, or status accepted or superseded
--   (historical rows lack accepted_at). archive_batch and guard_batch_hold use admin.batch_has_results.
-- * ASTR17. 0073 kept per order the file of its newest dataset, withdrawn or archived ones included. Orders whose live
--   accepted file is not their latest accepted one (only that reconciliation leaves this) are reconciled again: the
--   file of the newest live dataset (built or released, not archived) stays accepted, else the latest accepted file.
-- * ASTR18. No change here: admin.result_review was created by this branch's 0072, which no deployed database has
--   (written as 0066 and renumbered at merge), and 0072, 0073 and this file ship together; see the round-2 report.
-- * ASTR20. Signing and releasing an order dataset need the server's attestation of the same results file the
--   dataset was built from (checked_workbook.result_file_id = dataset.result_file_id). A built version attested before
--   0073 (no file named) must be built again.
--
-- Session exemption, as 0072 and 0073: a session with no role assumed (the migration owner, maintenance, test seeds)
-- is not checked by guard_batch_hold.
--
-- Rollback (by hand, only before any row was written by the new functions):
--   DROP POLICY IF EXISTS admin_files_stale_review_delete ON storage.objects;
--   DROP FUNCTION IF EXISTS admin.is_stale_review_object(text), admin.batch_has_results(uuid),
--     admin.order_in_version(uuid, uuid), admin.record_result_review(uuid, uuid, uuid, text, text, text, text, text, jsonb);
--   recreate record_result_review(uuid, text, text, text, text, text, jsonb, uuid), accept_result_file, accept_result_review,
--     expire_result_reviews, close_batch_if_done, guard_batch_hold, archive_batch and take_public_rate_limit from 0073
--     (grants as there); mark_batch_acquired from 0073, then DROP FUNCTION admin.acquire_batch(uuid); take_one_rate_limit
--     from 0072; refuse_unpseudonymised from 0059;
--   ALTER TABLE admin.result_review DROP CONSTRAINT result_review_pending_origin and recreate it from 0073 (after
--     discarding pending reviews of imported batches); DROP COLUMN IF EXISTS handed_at.
--   The files reconciled again (ASTR17) and the batches closed here stay as they are.

-- ---------------------------------------------------------------- helpers

-- ASTR16: whether a results file of the batch was ever accepted (historical rows may lack accepted_at).
CREATE OR REPLACE FUNCTION admin.batch_has_results(p_batch uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
  SELECT EXISTS (SELECT 1 FROM admin.result_file f
                  WHERE f.batch_id = p_batch AND (f.accepted_at IS NOT NULL OR f.status IN ('accepted', 'superseded'))) $$;
REVOKE EXECUTE ON FUNCTION admin.batch_has_results(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- ASTR5: whether the order has a live, not re-queued injection in that batch version.
CREATE OR REPLACE FUNCTION admin.order_in_version(p_order uuid, p_version uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
  SELECT EXISTS (SELECT 1 FROM admin.injection i
                   JOIN admin.batch_version v ON v.id = i.batch_version_id
                   JOIN admin.aliquot a ON a.id = i.aliquot_id
                   JOIN admin.sample s ON s.id = a.sample_id
                  WHERE i.batch_version_id = p_version AND s.order_id = p_order AND v.archived_at IS NULL
                    AND i.archived_at IS NULL AND i.requeued_at IS NULL) $$;
REVOKE EXECUTE ON FUNCTION admin.order_in_version(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------- ASTR17: 0073's reconciliation, again

-- Under the accept functions the live accepted file of an order is always its latest accepted one. Where it is not,
-- 0073 chose it by a dataset that may be withdrawn or archived: those orders are reconciled with live datasets only.
-- freeze_result_file lets a file only become superseded, so it is set aside for these two statements.
DROP TABLE IF EXISTS pg_temp.astr17_choice;
CREATE TEMP TABLE astr17_choice AS
WITH files AS (
  SELECT f.id, f.order_id, f.status, coalesce(f.accepted_at, f.created_at) AS at, f.created_at
    FROM admin.result_file f
   WHERE f.order_id IS NOT NULL AND f.archived_at IS NULL AND f.status IN ('accepted', 'superseded')
), odd AS (
  SELECT DISTINCT a.order_id FROM files a
   WHERE a.status = 'accepted'
     AND EXISTS (SELECT 1 FROM files s WHERE s.order_id = a.order_id AND s.status = 'superseded'
                    AND (s.at, s.created_at, s.id) > (a.at, a.created_at, a.id))
), ranked AS (
  SELECT f.id, f.status, row_number() OVER (PARTITION BY f.order_id
           ORDER BY (SELECT max(d.version) FROM admin.dataset d
                      WHERE d.result_file_id = f.id AND d.archived_at IS NULL AND d.status IN ('built', 'released')) DESC NULLS LAST,
                    f.at DESC, f.created_at DESC, f.id DESC) AS n
    FROM files f WHERE f.order_id IN (SELECT order_id FROM odd)
)
SELECT id, status, n FROM ranked;
ALTER TABLE admin.result_file DISABLE TRIGGER freeze_row;
UPDATE admin.result_file f SET status = 'superseded' FROM astr17_choice c WHERE f.id = c.id AND c.n > 1 AND c.status = 'accepted';
UPDATE admin.result_file f SET status = 'accepted' FROM astr17_choice c WHERE f.id = c.id AND c.n = 1 AND c.status = 'superseded';
ALTER TABLE admin.result_file ENABLE TRIGGER freeze_row;
DROP TABLE IF EXISTS pg_temp.astr17_choice;

-- ---------------------------------------------------------------- ASTR1: one checked path for every accept

DROP FUNCTION IF EXISTS admin.accept_result_file(uuid, text, text, text, text, jsonb);

-- 0073's review_object_problem, plus: at least one byte.
CREATE OR REPLACE FUNCTION admin.review_object_problem(p_path text, p_author uuid) RETURNS text
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE obj jsonb; size_text text;
BEGIN
  SELECT to_jsonb(o) INTO obj FROM storage.objects o WHERE o.bucket_id = 'admin-files' AND o.name = p_path;
  IF obj IS NULL THEN
    RETURN format('no stored file at %s; upload the file again', p_path);
  END IF;
  IF coalesce(nullif(obj ->> 'owner_id', ''), obj ->> 'owner') IS DISTINCT FROM p_author::text THEN
    RETURN 'the stored file was uploaded by someone else; upload it again yourself';
  END IF;
  size_text := obj -> 'metadata' ->> 'size';
  IF size_text IS NULL OR size_text !~ '^[0-9]+$' OR size_text::numeric < 1 OR size_text::numeric > 5000000 THEN
    RETURN 'the stored file must be a nonempty SCIEX OS TXT of 5 MB at most';
  END IF;
  RETURN NULL;
END $$;
REVOKE EXECUTE ON FUNCTION admin.review_object_problem(text, uuid) FROM PUBLIC, anon, authenticated, service_role;

-- ASTR4: a review of an imported batch (no version) keeps that batch.
ALTER TABLE admin.result_review DROP CONSTRAINT IF EXISTS result_review_pending_origin;
ALTER TABLE admin.result_review ADD CONSTRAINT result_review_pending_origin
  CHECK (status <> 'pending' OR imported OR batch_id IS NOT NULL);
-- ASTR10: when the review's path was last handed back for removal.
ALTER TABLE admin.result_review ADD COLUMN IF NOT EXISTS handed_at timestamptz;

-- 0073's record_result_review, now the Admin server's (service role): p_user is the signed-in lab writer, whose upload
-- is at p_storage_path; p_sha256 and p_summary are what the server computed from those bytes. p_batch_id: the batch
-- the person chose (always sent when the order has one; null only for a manual import). Locks: the person, the batch,
-- the order (ASTR3); the order's batches are read under them.
DROP FUNCTION IF EXISTS admin.record_result_review(uuid, text, text, text, text, text, jsonb, uuid);
CREATE OR REPLACE FUNCTION admin.record_result_review(p_user uuid, p_order_id uuid, p_batch_id uuid, p_storage_path text, p_sha256 text,
                                                      p_file_name text, p_sciex_os_version text, p_processing_method text,
                                                      p_summary jsonb) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE
  o admin."order";
  batches uuid[];
  b admin.batch;
  vid uuid;
  problem text;
  rid uuid;
BEGIN
  IF p_user IS NULL OR coalesce(admin.lab_role(p_user) IN ('owner', 'admin', 'operator'), false) IS NOT TRUE THEN
    RAISE EXCEPTION 'only lab staff (owner, admin, operator) may review results files' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- One upload per person at a time (two tabs, two orders): the earlier pending review is discarded under this lock.
  PERFORM pg_advisory_xact_lock(hashtext('admin.result_review'), hashtext(p_user::text));
  IF p_batch_id IS NOT NULL THEN
    SELECT * INTO b FROM admin.batch WHERE id = p_batch_id FOR UPDATE;
    IF NOT FOUND OR b.archived_at IS NOT NULL THEN
      RAISE EXCEPTION 'batch % was not found or is archived; choose the batch this file came from again', p_batch_id
        USING ERRCODE = 'object_not_in_prerequisite_state';
    END IF;
  END IF;
  o := admin.lock_order(p_order_id);
  IF o.stage NOT IN ('registered', 'acquired', 'processed') THEN
    RAISE EXCEPTION 'order % is at %; choose a registered, acquired or processed order', o.code, replace(o.stage, '_', ' ')
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF p_sha256 IS NULL OR p_sha256 !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'the digest must be the lowercase hex SHA-256 of the file' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_storage_path IS NULL
     OR p_storage_path !~ ('^' || o.client_id::text || '/' || o.code || '/[0-9a-f-]{36}/[0-9a-f-]{36}-' || p_sha256 || '\.txt$') THEN
    RAISE EXCEPTION 'the file must be stored under its order at a reserved path (%/%/<id>/<id>-<sha256>.txt)', o.client_id, o.code
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF EXISTS (SELECT 1 FROM admin.result_review WHERE storage_path = p_storage_path)
     OR EXISTS (SELECT 1 FROM admin.result_file WHERE storage_path = p_storage_path) THEN
    RAISE EXCEPTION 'the path % is already used; upload the file again', p_storage_path USING ERRCODE = 'unique_violation';
  END IF;
  problem := admin.review_object_problem(p_storage_path, p_user);
  IF problem IS NOT NULL THEN
    RAISE EXCEPTION '%', problem USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF jsonb_typeof(p_summary) IS DISTINCT FROM 'object' OR jsonb_typeof(p_summary -> 'checks') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'the summary must be a JSON object with its checks' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  batches := admin.order_result_batches(o.id);
  IF p_batch_id IS NULL THEN
    IF cardinality(batches) > 0 THEN
      RAISE EXCEPTION 'order % is in batch %; choose the batch this file came from', o.code,
        (SELECT string_agg(name, ', ' ORDER BY name) FROM admin.batch WHERE id = ANY (batches))
        USING ERRCODE = 'cardinality_violation';
    END IF;
  ELSE
    IF NOT (p_batch_id = ANY (batches)) THEN
      RAISE EXCEPTION 'order % is not in batch % any more; choose the batch this file came from again', o.code, b.name
        USING ERRCODE = 'object_not_in_prerequisite_state';
    END IF;
    IF b.status NOT IN ('acquired', 'processed') THEN
      RAISE EXCEPTION 'batch % is %; mark it acquired before ingesting its results', b.name, replace(b.status, '_', ' ')
        USING ERRCODE = 'object_not_in_prerequisite_state';
    END IF;
    IF NOT b.imported THEN
      SELECT id INTO vid FROM admin.batch_version WHERE batch_id = b.id AND archived_at IS NULL ORDER BY version DESC LIMIT 1;
      IF vid IS NULL OR NOT admin.order_in_version(o.id, vid) THEN
        RAISE EXCEPTION 'order % has no sample in the latest version of batch %; choose the batch this file came from', o.code, b.name
          USING ERRCODE = 'object_not_in_prerequisite_state';
      END IF;
    END IF;
  END IF;
  UPDATE admin.result_review SET status = 'discarded', decided_at = now()
   WHERE created_by = p_user AND status = 'pending';
  INSERT INTO admin.result_review (created_by, order_id, storage_path, sha256, file_name, sciex_os_version, processing_method, summary,
                                   batch_id, batch_version_id, imported)
  VALUES (p_user, o.id, p_storage_path, p_sha256, nullif(btrim(p_file_name), ''), nullif(btrim(p_sciex_os_version), ''),
          nullif(btrim(p_processing_method), ''), p_summary, p_batch_id, vid, p_batch_id IS NULL)
  RETURNING id INTO rid;
  RETURN rid;
END $$;
REVOKE EXECUTE ON FUNCTION admin.record_result_review(uuid, uuid, uuid, text, text, text, text, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.record_result_review(uuid, uuid, uuid, text, text, text, text, text, jsonb) TO service_role;

-- 0073's accept_result_review, plus: a planned batch's version must still hold a live sample of the order (ASTR5); an
-- imported batch must still be the order's.
CREATE OR REPLACE FUNCTION admin.accept_result_review(p_review_id uuid, p_override_reason text) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE
  r admin.result_review;
  b admin.batch;
  o admin."order";
  live_version uuid;
  problem text;
  v_reason text := nullif(btrim(coalesce(p_override_reason, '')), '');
  rid uuid;
BEGIN
  PERFORM admin.require_lab_writer('accept results files');
  SELECT * INTO r FROM admin.result_review WHERE id = p_review_id AND created_by = auth.uid();
  IF NOT FOUND THEN
    RAISE EXCEPTION 'upload the file again; this review expired or was replaced' USING ERRCODE = 'PT410';
  END IF;
  IF r.batch_id IS NOT NULL THEN
    SELECT * INTO b FROM admin.batch WHERE id = r.batch_id FOR UPDATE;
  END IF;
  o := admin.lock_order(r.order_id);
  SELECT * INTO r FROM admin.result_review WHERE id = p_review_id FOR UPDATE;
  IF r.status <> 'pending' OR r.created_at <= now() - interval '60 minutes' OR (r.batch_id IS NULL AND NOT r.imported) THEN
    RAISE EXCEPTION 'upload the file again; this review expired or was replaced' USING ERRCODE = 'PT410';
  END IF;
  IF r.batch_id IS NOT NULL THEN
    IF b.archived_at IS NOT NULL THEN
      RAISE EXCEPTION 'batch % was archived after this file was parsed; upload the file again for the batch that produced it', b.name
        USING ERRCODE = 'object_not_in_prerequisite_state';
    END IF;
    IF b.status NOT IN ('acquired', 'processed') THEN
      RAISE EXCEPTION 'batch % is %; mark it acquired before ingesting its results', b.name, replace(b.status, '_', ' ')
        USING ERRCODE = 'object_not_in_prerequisite_state';
    END IF;
    IF b.imported THEN
      IF NOT (b.id = ANY (admin.order_result_batches(o.id))) THEN
        RAISE EXCEPTION 'order % is no longer in batch %; upload the file again', o.code, b.name
          USING ERRCODE = 'object_not_in_prerequisite_state';
      END IF;
    ELSE
      SELECT id INTO live_version FROM admin.batch_version WHERE batch_id = b.id AND archived_at IS NULL ORDER BY version DESC LIMIT 1;
      IF live_version IS DISTINCT FROM r.batch_version_id THEN
        RAISE EXCEPTION 'batch % has another version since this file was parsed; upload the file again', b.name
          USING ERRCODE = 'object_not_in_prerequisite_state';
      END IF;
      IF NOT admin.order_in_version(o.id, live_version) THEN
        RAISE EXCEPTION 'order % no longer has a sample in batch % (re-queued); upload the file again', o.code, b.name
          USING ERRCODE = 'object_not_in_prerequisite_state';
      END IF;
    END IF;
  ELSIF cardinality(admin.order_result_batches(o.id)) > 0 THEN
    RAISE EXCEPTION 'a batch now holds order %; upload the file again for that batch', o.code
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  problem := admin.review_object_problem(r.storage_path, r.created_by);
  IF problem IS NOT NULL THEN
    RAISE EXCEPTION '%', problem USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF v_reason IS NULL AND jsonb_typeof(r.summary -> 'checks') = 'array'
     AND EXISTS (SELECT 1 FROM jsonb_array_elements(r.summary -> 'checks') c WHERE c ->> 'status' = 'stop') THEN
    RAISE EXCEPTION 'a stop check is open; give the override reason to accept this file anyway' USING ERRCODE = 'check_violation';
  END IF;
  rid := admin.accept_result_into(o.id, r.batch_id, r.batch_version_id, r.storage_path, r.sha256, r.sciex_os_version,
                                  r.processing_method, r.summary || jsonb_build_object('overrideReason', v_reason));
  UPDATE admin.result_review SET status = 'accepted', decided_at = now(), result_file_id = rid WHERE id = r.id;
  RETURN rid;
END $$;

-- ---------------------------------------------------------------- ASTR7: a batch closes on the files accepted for it

-- 0073's close_batch_if_done: a file accepted for this batch counts for its order even once a repeat in another batch
-- superseded it.
CREATE OR REPLACE FUNCTION admin.close_batch_if_done(p_batch uuid) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
BEGIN
  UPDATE admin.batch b SET status = 'processed'
   WHERE b.id = p_batch AND b.status = 'acquired' AND b.archived_at IS NULL
     AND EXISTS (SELECT 1 FROM admin.result_file f
                  WHERE f.batch_id = b.id AND f.order_id IS NOT NULL AND f.status IN ('accepted', 'superseded') AND f.archived_at IS NULL)
     AND NOT EXISTS (
       SELECT 1 FROM admin.injection i
         JOIN admin.batch_version v ON v.id = i.batch_version_id
         JOIN admin.aliquot a ON a.id = i.aliquot_id
         JOIN admin.sample s ON s.id = a.sample_id
        WHERE v.batch_id = b.id AND v.archived_at IS NULL AND i.archived_at IS NULL AND i.requeued_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM admin.result_file f
                           WHERE f.batch_id = b.id AND f.order_id = s.order_id AND f.status IN ('accepted', 'superseded')
                             AND f.archived_at IS NULL));
  RETURN FOUND;
END $$;
REVOKE EXECUTE ON FUNCTION admin.close_batch_if_done(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------- ASTR8/16: batch holds

-- 0073's guard_batch_hold, plus: a per-sample lock before the clash check (ASTR8), and batch_has_results (ASTR16).
CREATE OR REPLACE FUNCTION admin.guard_batch_hold() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE clash text; smp uuid;
BEGIN
  IF coalesce(current_setting('role', true), 'none') = 'none' THEN
    RETURN NEW;
  END IF;
  IF TG_TABLE_NAME = 'batch' THEN
    IF OLD.archived_at IS NOT NULL AND NEW.archived_at IS NULL THEN
      RAISE EXCEPTION 'batch % was archived and is not reactivated; build a new batch', OLD.name
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF (NEW.archived_at IS DISTINCT FROM OLD.archived_at OR NEW.archived_reason IS DISTINCT FROM OLD.archived_reason)
       AND coalesce(current_setting('admin.batch_archive', true), '') <> 'on' THEN
      RAISE EXCEPTION 'a batch is archived through Archive batch (admin.archive_batch), with its reason'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  ELSIF TG_TABLE_NAME = 'batch_version' THEN
    IF OLD.archived_at IS NOT NULL AND NEW.archived_at IS NULL THEN
      RAISE EXCEPTION 'version % of the batch was archived and is not reactivated; build a new batch', OLD.version
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF OLD.archived_at IS NULL AND NEW.archived_at IS NOT NULL AND admin.batch_has_results(OLD.batch_id) THEN
      RAISE EXCEPTION 'results were accepted for this batch; its version cannot be archived'
        USING ERRCODE = 'object_not_in_prerequisite_state';
    END IF;
  ELSE -- injection
    IF (CASE WHEN TG_OP = 'INSERT' THEN NEW.requeued_at IS NOT NULL OR NEW.requeued_by IS NOT NULL
             ELSE NEW.requeued_at IS DISTINCT FROM OLD.requeued_at OR NEW.requeued_by IS DISTINCT FROM OLD.requeued_by END)
       AND coalesce(current_setting('admin.requeue', true), '') <> 'on' THEN
      RAISE EXCEPTION 'a sample is re-queued through Re-queue sample (admin.requeue_injection)'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF TG_OP = 'UPDATE' AND OLD.archived_at IS NOT NULL AND NEW.archived_at IS NULL THEN
      RAISE EXCEPTION 'injection % was archived and is not reactivated', OLD.sample_name USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.aliquot_id IS NOT NULL AND NEW.archived_at IS NULL AND NEW.requeued_at IS NULL
       AND (TG_OP = 'INSERT' OR NEW.aliquot_id IS DISTINCT FROM OLD.aliquot_id OR NEW.batch_version_id IS DISTINCT FROM OLD.batch_version_id)
       AND EXISTS (SELECT 1 FROM admin.batch_version v JOIN admin.batch b ON b.id = v.batch_id
                    WHERE v.id = NEW.batch_version_id AND v.archived_at IS NULL AND b.archived_at IS NULL) THEN
      -- One reservation of a sample at a time: a second session waits here until the first commits, then sees it.
      SELECT sample_id INTO smp FROM admin.aliquot WHERE id = NEW.aliquot_id;
      PERFORM pg_advisory_xact_lock(hashtext('admin.sample_hold'), hashtext(coalesce(smp, NEW.aliquot_id)::text));
      clash := admin.sample_hold_clash(NEW.aliquot_id, NEW.batch_version_id);
      IF clash IS NOT NULL THEN
        RAISE EXCEPTION 'the sample of injection % is already in batch %; archive that batch or re-queue a failed injection first', NEW.sample_name, clash
          USING ERRCODE = 'object_not_in_prerequisite_state';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION admin.guard_batch_hold() FROM PUBLIC, anon, authenticated, service_role;

-- 0073's archive_batch, with batch_has_results (ASTR16).
CREATE OR REPLACE FUNCTION admin.archive_batch(p_batch_id uuid, p_reason text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE
  b admin.batch;
  v_reason text := nullif(btrim(p_reason), '');
  prior text := coalesce(current_setting('admin.batch_archive', true), '');
BEGIN
  PERFORM admin.require_lab_writer('archive batches');
  IF v_reason IS NULL THEN
    RAISE EXCEPTION 'archiving a batch needs a reason' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  b := admin.lock_batch(p_batch_id);
  IF admin.batch_has_results(b.id) THEN
    RAISE EXCEPTION 'results were accepted for batch %; it cannot be archived', b.name
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  PERFORM set_config('admin.batch_archive', 'on', true);
  UPDATE admin.batch SET archived_at = now(), archived_reason = v_reason WHERE id = b.id;
  PERFORM set_config('admin.batch_archive', prior, true);
END $$;

-- ---------------------------------------------------------------- ASTR15: who mark_batch_acquired moved

-- 0073's mark_batch_acquired as admin.acquire_batch, returning the codes of the live orders with a live, not
-- re-queued injection in the acquired version (the orders it moved on, whose clients are told), read in its own
-- transaction. mark_batch_acquired keeps its signature (void) and calls it, so 0073 stays replayable.
CREATE OR REPLACE FUNCTION admin.acquire_batch(p_batch_id uuid) RETURNS text[]
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE
  b admin.batch;
  v admin.batch_version;
  codes text[];
BEGIN
  PERFORM admin.require_lab_writer('mark a batch acquired');
  b := admin.lock_batch(p_batch_id);
  IF b.status = 'planned' THEN
    RAISE EXCEPTION 'batch % is planned; export its sequence first', b.name USING ERRCODE = 'object_not_in_prerequisite_state';
  ELSIF b.status <> 'sequence_exported' THEN
    RAISE EXCEPTION 'batch % is already %; only an exported sequence can be marked acquired', b.name, b.status
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  SELECT * INTO v FROM admin.batch_version WHERE batch_id = b.id AND archived_at IS NULL ORDER BY version DESC LIMIT 1;
  IF v.exported_at IS NULL THEN
    RAISE EXCEPTION 'the latest version of batch % was not exported; export its sequence first', b.name
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  UPDATE admin.injection SET status = 'acquired' WHERE batch_version_id = v.id AND archived_at IS NULL AND status = 'planned';
  UPDATE admin.batch SET status = 'acquired' WHERE id = b.id;
  PERFORM admin.advance_batch_orders(v.id, 'acquired');
  PERFORM admin.close_batch_if_done(b.id);
  SELECT coalesce(array_agg(DISTINCT o.code ORDER BY o.code), '{}') INTO codes
    FROM admin.injection i
    JOIN admin.aliquot a ON a.id = i.aliquot_id
    JOIN admin.sample s ON s.id = a.sample_id
    JOIN admin."order" o ON o.id = s.order_id
   WHERE i.batch_version_id = v.id AND i.archived_at IS NULL AND i.requeued_at IS NULL AND o.archived_at IS NULL;
  RETURN codes;
END $$;
REVOKE EXECUTE ON FUNCTION admin.acquire_batch(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION admin.acquire_batch(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION admin.mark_batch_acquired(p_batch_id uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
BEGIN
  PERFORM admin.acquire_batch(p_batch_id);
END $$;
REVOKE EXECUTE ON FUNCTION admin.mark_batch_acquired(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION admin.mark_batch_acquired(uuid) TO authenticated;

-- ---------------------------------------------------------------- ASTR10: the cleanup of reviews' bytes

-- Whether p_name is the object of an expired or discarded review that no results file, pending or accepted review
-- uses: a lab writer may remove it, whatever its order (an archived order's paths are otherwise closed, 0006/0012).
CREATE OR REPLACE FUNCTION admin.is_stale_review_object(p_name text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin
  AS $$ SELECT p_name IS NOT NULL AND admin.is_lab_writer()
            AND EXISTS (SELECT 1 FROM admin.result_review r WHERE r.storage_path = p_name AND r.status IN ('expired', 'discarded'))
            AND NOT EXISTS (SELECT 1 FROM admin.result_review r WHERE r.storage_path = p_name AND r.status IN ('pending', 'accepted'))
            AND NOT EXISTS (SELECT 1 FROM admin.result_file f WHERE f.storage_path = p_name) $$;
REVOKE EXECUTE ON FUNCTION admin.is_stale_review_object(text) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION admin.is_stale_review_object(text) TO authenticated; -- evaluated inside the policy below
DROP POLICY IF EXISTS admin_files_stale_review_delete ON storage.objects;
CREATE POLICY admin_files_stale_review_delete ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'admin-files' AND admin.is_stale_review_object(name));

-- 0072 marked a review's bytes released before their removal was known to succeed: hand those back again.
UPDATE admin.result_review r SET bytes_released_at = NULL
 WHERE r.status IN ('expired', 'discarded') AND r.bytes_released_at IS NOT NULL
   AND EXISTS (SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'admin-files' AND o.name = r.storage_path)
   AND NOT EXISTS (SELECT 1 FROM admin.result_file f WHERE f.storage_path = r.storage_path);

-- 0073's expire_result_reviews: the 200 paths handed back are the ones least recently handed back (never first), so
-- objects whose removal keeps failing do not hide the others.
CREATE OR REPLACE FUNCTION admin.expire_result_reviews() RETURNS SETOF text
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
BEGIN
  PERFORM admin.require_lab_writer('review results files');
  UPDATE admin.result_review SET status = 'expired', decided_at = now()
   WHERE status = 'pending' AND created_at <= now() - interval '60 minutes';
  UPDATE admin.result_review r SET bytes_released_at = now()
   WHERE r.status IN ('expired', 'discarded') AND r.bytes_released_at IS NULL
     AND (NOT EXISTS (SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'admin-files' AND o.name = r.storage_path)
          OR EXISTS (SELECT 1 FROM admin.result_file f WHERE f.storage_path = r.storage_path));
  RETURN QUERY
    WITH picked AS (
      SELECT r.id FROM admin.result_review r
       WHERE r.status IN ('expired', 'discarded') AND r.bytes_released_at IS NULL
       ORDER BY r.handed_at NULLS FIRST, r.created_at, r.id LIMIT 200
         FOR UPDATE SKIP LOCKED)
    UPDATE admin.result_review r SET handed_at = clock_timestamp() FROM picked WHERE r.id = picked.id
    RETURNING r.storage_path;
END $$;

-- ---------------------------------------------------------------- ASTR12: a counter purged meanwhile

-- 0072's take_one_rate_limit: when the counter disappears between the insert that found it and its row lock (a
-- concurrent purge), the attempt starts again and is counted.
CREATE OR REPLACE FUNCTION admin.take_one_rate_limit(p_scope text, p_key text, p_max int, p_window interval) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE
  h text := encode(sha256(convert_to(lower(btrim(coalesce(p_key, ''))), 'UTF8')), 'hex');
  r admin.public_rate_limit;
BEGIN
  FOR attempt IN 1..5 LOOP
    INSERT INTO admin.public_rate_limit (scope, key_hash, window_start, hits) VALUES (p_scope, h, clock_timestamp(), 1)
    ON CONFLICT (scope, key_hash) DO NOTHING;
    IF FOUND THEN RETURN true; END IF;
    SELECT * INTO r FROM admin.public_rate_limit WHERE scope = p_scope AND key_hash = h FOR UPDATE;
    IF FOUND THEN
      IF clock_timestamp() - r.window_start >= p_window THEN
        UPDATE admin.public_rate_limit SET window_start = clock_timestamp(), hits = 1 WHERE scope = p_scope AND key_hash = h;
        RETURN true;
      END IF;
      IF r.hits >= p_max THEN RETURN false; END IF;
      UPDATE admin.public_rate_limit SET hits = hits + 1 WHERE scope = p_scope AND key_hash = h;
      RETURN true;
    END IF;
  END LOOP;
  RAISE EXCEPTION 'the rate limit for % could not be counted; try again', p_scope USING ERRCODE = 'serialization_failure';
END $$;
REVOKE EXECUTE ON FUNCTION admin.take_one_rate_limit(text, text, int, interval) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------- ASTR20: the attestation of the dataset's own file

-- 0059's refuse_unpseudonymised, plus: the attestation names the results file the dataset was built from.
CREATE OR REPLACE FUNCTION admin.refuse_unpseudonymised(d admin.dataset) RETURNS void
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
BEGIN
  IF NOT admin.is_pseudonymised_version(d.id) THEN
    RAISE EXCEPTION 'dataset v% was built before client pseudonyms: its workbook carries patient terms and the client would see nothing. Build a new version first (Release: build dataset), then sign and release that one', d.version
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM admin.checked_workbook w
                  WHERE w.order_id = d.order_id AND w.version = d.version AND w.sha256 = d.sha256 AND w.identifier_scan IS NOT NULL) THEN
    RAISE EXCEPTION 'dataset v% was checked before the current identifier check (every client-readable cell for the client''s patient codes and patient terms). Build a new version first (Release: build dataset), then sign and release that one', d.version
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF d.result_file_id IS NULL OR NOT EXISTS (
       SELECT 1 FROM admin.checked_workbook w
        WHERE w.order_id = d.order_id AND w.version = d.version AND w.sha256 = d.sha256 AND w.identifier_scan IS NOT NULL
          AND w.result_file_id = d.result_file_id) THEN
    RAISE EXCEPTION 'dataset v% was not checked by the Admin server as built from its own results file. Build a new version first (Release: build dataset), then sign and release that one', d.version
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
END $$;
REVOKE EXECUTE ON FUNCTION admin.refuse_unpseudonymised(admin.dataset) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------- ASTR7: batches complete under the new rule

DO $$
DECLARE bid uuid;
BEGIN
  FOR bid IN SELECT id FROM admin.batch WHERE status = 'acquired' AND archived_at IS NULL ORDER BY id LOOP
    PERFORM admin.close_batch_if_done(bid);
  END LOOP;
END $$;

-- ---------------------------------------------------------------- grants

REVOKE EXECUTE ON FUNCTION admin.archive_batch(uuid, text), admin.accept_result_review(uuid, text), admin.expire_result_reviews()
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION admin.archive_batch(uuid, text), admin.accept_result_review(uuid, text), admin.expire_result_reviews()
  TO authenticated;

NOTIFY pgrst, 'reload schema';
