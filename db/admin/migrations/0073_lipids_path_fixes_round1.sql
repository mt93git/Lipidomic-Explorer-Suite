-- Lipids path fixes, round 1: the adversarial review of 0072 (campaign "sample sync risks", batch W4b), findings
-- ASTR1-ASTR12 (ASTR13-ASTR16 are in frontends/admin). Numbered 0073 at merge (written as 0069; lab/main holds 0066-0071 and the guardrail hook counts both);
-- 0001-0072 are never edited; every function below is recreated
-- from its latest body (named per function) with SECURITY DEFINER, a pinned search_path and its grants. Replay-safe
-- (IF NOT EXISTS, CREATE OR REPLACE, DROP ... IF EXISTS before CREATE). Every UPDATE and DELETE has a WHERE.
--
-- * ASTR1. The TXT under review keeps its bytes. record_result_review takes only an object of admin-files written by
--   its author, at a reserved path of its order that names its digest (<client>/<order>/<uuid>/<uuid>-<sha256>.txt),
--   at most 5 MB, a path no other review or results file uses. The storage cleanup policy (is_referenced_admin_file,
--   0021) now treats the object of a pending or accepted review as referenced, so the app's upload compensation cannot
--   remove the bytes of a review the database recorded (answer lost). accept_result_review checks the object, its
--   author and its size again, and refuses an open stop check without an override reason.
-- * ASTR2. result_file is closed to direct writes (INSERT and UPDATE revoked, its 0004 write policies dropped), like
--   dataset, signature and exclusion: only the accept functions write it. One live accepted file per order (unique
--   index), after historical duplicates are reconciled: the file the order's newest dataset was built from stays
--   accepted (else the latest accepted one); the others become superseded. Rows are kept, so datasets keep their files.
-- * ASTR3. Accepting locks the batch, then the order (the order mark_batch_acquired, archive_batch and requeue_injection
--   take them), and checks the batch again under both locks: an archive that won the race refuses the accept.
-- * ASTR4. A Processed order (one file accepted, before QC) takes a new review: the second TXT supersedes the first.
-- * ASTR5. The review keeps the batch and the batch version that produced the TXT (record_result_review takes
--   p_batch_id when the order is in more than one batch), or that it is a manual import (no batch). Accepting checks
--   that batch again: still live, acquired or processed, same version, still holding a sample of the order; an import
--   is refused once a batch holds the order. A batch that is not acquired takes no review.
-- * ASTR6. checked_workbook.result_file_id: the server's attestation of an order dataset names the live accepted results
--   file it was built from (record_checked_workbook, p_result_file_id); build_dataset accepts only an attestation of the
--   file it builds, under the order's lock.
-- * ASTR7. close_batch_if_done: an acquired batch moves to processed once every order with a live, not re-queued sample
--   in it has a live accepted file of it (and it has at least one); recomputed on accept, on mark_batch_acquired and on
--   requeue_injection, and once here for the batches complete before 0073. requeue_injection refuses a sample whose
--   order could not be batched again (past Acquired, archived, or of an archived client).
-- * ASTR8. guard_batch_hold (batch, batch_version, injection), for the app's roles: an archived batch, version or
--   injection is never reactivated directly; a batch is archived only through archive_batch, a version of a batch with
--   accepted results is not archived; the re-queue columns move only through requeue_injection; a live injection never
--   holds a sample another live batch holds (a direct insert or move).
-- * ASTR9. guard_order_stage also covers INSERT: the app's roles create an order at Request only.
-- * ASTR10. expire_result_reviews marks a review's bytes released only once its object is gone (or a results file
--   keeps it), so a failed removal is handed back on the next call; the Ingest results page calls it on every open.
--   A person reads only their own reviews.
-- * ASTR11. One pending review per person: record_result_review takes a per-person lock before it discards the earlier
--   review, and a partial unique index holds it. Pending reviews from before 0073 (no batch kept) are discarded.
-- * ASTR12. take_public_rate_limit does not count the email of an attempt the address limit already refused (no new
--   key), and removes up to 100 rows whose window ended on every call (refuse_delete lets only that purge through).
--
-- Session exemption, as 0072: a session with no role assumed (current_setting('role') = 'none': the migration owner,
-- maintenance and the test seeds) is not checked by guard_order_stage and guard_batch_hold.
--
-- Rollback (by hand, only before any row was written by the new functions):
--   DROP TRIGGER IF EXISTS guard_hold ON admin.batch; DROP TRIGGER IF EXISTS guard_hold ON admin.batch_version;
--   DROP TRIGGER IF EXISTS guard_hold ON admin.injection; DROP FUNCTION IF EXISTS admin.guard_batch_hold(),
--     admin.sample_hold_clash(uuid, uuid), admin.close_batch_if_done(uuid), admin.order_result_batches(uuid),
--     admin.result_order_batches(), admin.review_object_problem(text, uuid),
--     admin.accept_result_into(uuid, uuid, uuid, text, text, text, text, jsonb), admin.purge_public_rate_limits();
--   recreate guard_order_stage, requeue_injection, archive_batch, accept_result_file,
--     accept_result_review, expire_result_reviews, take_public_rate_limit from 0072; mark_batch_acquired from 0016;
--     is_referenced_admin_file from 0021; build_dataset from 0058; and the trigger guard_stage as BEFORE UPDATE OF stage;
--   DROP FUNCTION admin.record_result_review(uuid, text, text, text, text, text, jsonb, uuid) and recreate the seven-
--     argument form from 0072; DROP FUNCTION admin.record_checked_workbook(uuid, uuid, uuid, int, text, text, text,
--     text[], uuid) and recreate the eight-argument form from 0059 (grants as there);
--   DROP INDEX IF EXISTS admin.result_file_one_accepted_per_order, admin.result_review_one_pending, admin.result_review_path;
--   GRANT INSERT, UPDATE ON admin.result_file TO authenticated and recreate result_file_insert / result_file_update
--     from 0004; recreate result_review_read from 0072; the refuse_delete trigger on public_rate_limit from 0072;
--   ALTER TABLE admin.result_review DROP CONSTRAINT IF EXISTS result_review_origin, DROP CONSTRAINT IF EXISTS
--     result_review_pending_origin, DROP COLUMN IF EXISTS batch_id, DROP COLUMN IF EXISTS batch_version_id,
--     DROP COLUMN IF EXISTS imported; ALTER TABLE admin.checked_workbook DROP CONSTRAINT IF EXISTS
--     checked_workbook_result_file_order_only, DROP COLUMN IF EXISTS result_file_id.
--   The reconciled duplicates (superseded) and the batches closed here stay as they are (they were the intended state).

-- ---------------------------------------------------------------- ASTR9: an order is created at Request

-- 0072's guard_order_stage, plus INSERT.
CREATE OR REPLACE FUNCTION admin.guard_order_stage() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
BEGIN
  IF coalesce(current_setting('admin.stage_change', true), '') = 'on'
     OR coalesce(current_setting('role', true), 'none') = 'none' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' AND NEW.stage IS DISTINCT FROM 'request' THEN
    RAISE EXCEPTION 'an order is created at Request (not %); the lab''s steps move it on', NEW.stage
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.stage IS DISTINCT FROM OLD.stage THEN
    RAISE EXCEPTION 'the stage of order % moves only through the lab''s steps (receive, register, batch, results, build, release)', OLD.code
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION admin.guard_order_stage() FROM PUBLIC;
DROP TRIGGER IF EXISTS guard_stage ON admin."order";
CREATE TRIGGER guard_stage BEFORE INSERT OR UPDATE OF stage ON admin."order" FOR EACH ROW EXECUTE FUNCTION admin.guard_order_stage();

-- ---------------------------------------------------------------- ASTR2: result_file closed to direct writes

DROP POLICY IF EXISTS result_file_insert ON admin.result_file;
DROP POLICY IF EXISTS result_file_update ON admin.result_file;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON admin.result_file FROM PUBLIC, anon, authenticated, service_role;

-- Historical duplicates: per order, the live accepted file the newest dataset was built from (else the latest accepted)
-- stays accepted; any other live accepted file of the order becomes superseded (freeze_result_file allows it).
WITH ranked AS (
  SELECT f.id, row_number() OVER (PARTITION BY f.order_id
           ORDER BY (SELECT max(d.version) FROM admin.dataset d WHERE d.result_file_id = f.id) DESC NULLS LAST,
                    f.accepted_at DESC NULLS LAST, f.created_at DESC, f.id DESC) AS n
    FROM admin.result_file f
   WHERE f.status = 'accepted' AND f.archived_at IS NULL AND f.order_id IS NOT NULL)
UPDATE admin.result_file f SET status = 'superseded' FROM ranked r WHERE f.id = r.id AND r.n > 1;
CREATE UNIQUE INDEX IF NOT EXISTS result_file_one_accepted_per_order ON admin.result_file (order_id)
  WHERE status = 'accepted' AND archived_at IS NULL;

-- ---------------------------------------------------------------- ASTR8: batch holds change only through the functions

-- The live batches (other than the one of p_version) holding the sample of p_aliquot, as create_batch (0072) names them.
CREATE OR REPLACE FUNCTION admin.sample_hold_clash(p_aliquot uuid, p_version uuid) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
  SELECT string_agg(DISTINCT format('%s (%s)', b.name, replace(b.status, '_', ' ')), ', ')
    FROM admin.aliquot a0
    JOIN admin.aliquot a ON a.sample_id = a0.sample_id AND a.archived_at IS NULL
    JOIN admin.injection i ON i.aliquot_id = a.id
    JOIN admin.batch_version v ON v.id = i.batch_version_id
    JOIN admin.batch b ON b.id = v.batch_id
   WHERE a0.id = p_aliquot AND i.archived_at IS NULL AND i.requeued_at IS NULL
     AND v.archived_at IS NULL AND b.archived_at IS NULL
     AND b.id IS DISTINCT FROM (SELECT batch_id FROM admin.batch_version WHERE id = p_version) $$;
REVOKE EXECUTE ON FUNCTION admin.sample_hold_clash(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION admin.guard_batch_hold() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE clash text;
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
    IF OLD.archived_at IS NULL AND NEW.archived_at IS NOT NULL
       AND EXISTS (SELECT 1 FROM admin.result_file f WHERE f.batch_id = OLD.batch_id AND f.accepted_at IS NOT NULL) THEN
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
DROP TRIGGER IF EXISTS guard_hold ON admin.batch;
CREATE TRIGGER guard_hold BEFORE UPDATE ON admin.batch FOR EACH ROW EXECUTE FUNCTION admin.guard_batch_hold();
DROP TRIGGER IF EXISTS guard_hold ON admin.batch_version;
CREATE TRIGGER guard_hold BEFORE UPDATE ON admin.batch_version FOR EACH ROW EXECUTE FUNCTION admin.guard_batch_hold();
DROP TRIGGER IF EXISTS guard_hold ON admin.injection;
CREATE TRIGGER guard_hold BEFORE INSERT OR UPDATE ON admin.injection FOR EACH ROW EXECUTE FUNCTION admin.guard_batch_hold();

-- ---------------------------------------------------------------- ASTR7: when a batch is done

-- An acquired batch is processed once every order with a live, not re-queued sample injection in a live version of it
-- has a live accepted file of it, and it has at least one. The caller holds the batch's row lock (or is this migration).
CREATE OR REPLACE FUNCTION admin.close_batch_if_done(p_batch uuid) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
BEGIN
  UPDATE admin.batch b SET status = 'processed'
   WHERE b.id = p_batch AND b.status = 'acquired' AND b.archived_at IS NULL
     AND EXISTS (SELECT 1 FROM admin.result_file f WHERE f.batch_id = b.id AND f.status = 'accepted' AND f.archived_at IS NULL)
     AND NOT EXISTS (
       SELECT 1 FROM admin.injection i
         JOIN admin.batch_version v ON v.id = i.batch_version_id
         JOIN admin.aliquot a ON a.id = i.aliquot_id
         JOIN admin.sample s ON s.id = a.sample_id
        WHERE v.batch_id = b.id AND v.archived_at IS NULL AND i.archived_at IS NULL AND i.requeued_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM admin.result_file f
                           WHERE f.batch_id = b.id AND f.order_id = s.order_id AND f.status = 'accepted' AND f.archived_at IS NULL));
  RETURN FOUND;
END $$;
REVOKE EXECUTE ON FUNCTION admin.close_batch_if_done(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- The live batches a results file of an order can come from: a live, not re-queued sample injection of the order in a
-- live version, or the batch of its live accepted file (a re-run, an import); 0072's accept_result_file selection.
CREATE OR REPLACE FUNCTION admin.order_result_batches(p_order uuid) RETURNS uuid[]
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
  SELECT coalesce(array_agg(DISTINCT x.b ORDER BY x.b), '{}') FROM (
    SELECT v.batch_id AS b FROM admin.injection i
      JOIN admin.batch_version v ON v.id = i.batch_version_id
      JOIN admin.aliquot a ON a.id = i.aliquot_id
      JOIN admin.sample s ON s.id = a.sample_id
     WHERE s.order_id = p_order AND i.archived_at IS NULL AND i.requeued_at IS NULL AND v.archived_at IS NULL
    UNION
    SELECT f.batch_id FROM admin.result_file f
     WHERE f.order_id = p_order AND f.status = 'accepted' AND f.archived_at IS NULL) x
   WHERE x.b IN (SELECT id FROM admin.batch WHERE archived_at IS NULL) $$;
REVOKE EXECUTE ON FUNCTION admin.order_result_batches(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- 0016's mark_batch_acquired, plus: the batch closes when its orders already have their files (accepted while the
-- sequence was exported).
CREATE OR REPLACE FUNCTION admin.mark_batch_acquired(p_batch_id uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE
  b admin.batch;
  v admin.batch_version;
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
END $$;
REVOKE EXECUTE ON FUNCTION admin.mark_batch_acquired(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION admin.mark_batch_acquired(uuid) TO authenticated;

-- 0072's requeue_injection, plus: the sample's order must still be batchable (create_batch's rule), the re-queue
-- columns are written under the admin.requeue flag (guard_batch_hold), and the batch closes when that was its last
-- pending order.
CREATE OR REPLACE FUNCTION admin.requeue_injection(p_batch_id uuid, p_sample_name text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE
  b admin.batch;
  v admin.batch_version;
  inj admin.injection;
  o admin."order";
  c admin.client;
  prior text := coalesce(current_setting('admin.requeue', true), '');
BEGIN
  PERFORM admin.require_lab_writer('re-queue samples');
  b := admin.lock_batch(p_batch_id);
  IF b.status NOT IN ('sequence_exported', 'acquired') THEN
    RAISE EXCEPTION 'batch % is %; a sample is re-queued once the sequence is exported and until results are accepted', b.name, replace(b.status, '_', ' ')
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  SELECT * INTO v FROM admin.batch_version WHERE batch_id = b.id AND archived_at IS NULL ORDER BY version DESC LIMIT 1;
  SELECT * INTO inj FROM admin.injection
   WHERE batch_version_id = v.id AND archived_at IS NULL AND sample_name = btrim(coalesce(p_sample_name, '')) FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'batch % has no injection named %', b.name, p_sample_name USING ERRCODE = 'P0002';
  END IF;
  IF inj.sample_type <> 'Unknown' OR inj.status <> 'failed' THEN
    RAISE EXCEPTION 'only a failed sample injection can be re-queued (% is %)', inj.sample_name, inj.status
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF inj.requeued_at IS NOT NULL THEN
    RAISE EXCEPTION '% is already re-queued', inj.sample_name USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  -- The batch, then the order (as accepting and mark_batch_acquired lock them).
  SELECT o2.* INTO o FROM admin."order" o2
   WHERE o2.id = (SELECT s.order_id FROM admin.aliquot a JOIN admin.sample s ON s.id = a.sample_id WHERE a.id = inj.aliquot_id)
     FOR UPDATE;
  SELECT * INTO c FROM admin.client WHERE id = o.client_id;
  IF o.id IS NULL OR o.archived_at IS NOT NULL OR c.archived_at IS NOT NULL
     OR o.stage NOT IN ('registered', 'extracted', 'in_batch', 'sequence_exported', 'acquired') THEN
    RAISE EXCEPTION 'order % is at %; its sample could not be batched again, so it is not re-queued', coalesce(o.code, '?'),
      replace(coalesce(o.stage, 'unknown'), '_', ' ')
      || CASE WHEN o.archived_at IS NOT NULL THEN ' (archived)' WHEN c.archived_at IS NOT NULL THEN ' (client archived)' ELSE '' END
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  PERFORM set_config('admin.requeue', 'on', true);
  UPDATE admin.injection SET requeued_at = now(), requeued_by = auth.uid() WHERE id = inj.id;
  PERFORM set_config('admin.requeue', prior, true);
  PERFORM admin.close_batch_if_done(b.id);
END $$;

-- 0072's archive_batch, plus the admin.batch_archive flag around its UPDATE (guard_batch_hold).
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
  IF EXISTS (SELECT 1 FROM admin.result_file WHERE batch_id = b.id AND accepted_at IS NOT NULL) THEN
    RAISE EXCEPTION 'results were accepted for batch %; it cannot be archived', b.name
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  PERFORM set_config('admin.batch_archive', 'on', true);
  UPDATE admin.batch SET archived_at = now(), archived_reason = v_reason WHERE id = b.id;
  PERFORM set_config('admin.batch_archive', prior, true);
END $$;

-- ---------------------------------------------------------------- ASTR3/5: accepting under batch, then order

-- The accept itself (0072's accept_result_file body after its batch choice): the caller holds the batch's lock (when
-- there is a batch) and then the order's. No batch: a manual import, recorded as an imported batch, as before.
CREATE OR REPLACE FUNCTION admin.accept_result_into(p_order_id uuid, p_batch_id uuid, p_version_id uuid, p_storage_path text, p_sha256 text,
                                                    p_sciex_os_version text, p_processing_method text, p_summary jsonb) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE
  o admin."order";
  bid uuid := p_batch_id;
  yr text := to_char(now(), 'YYYY');
  rid uuid;
BEGIN
  SELECT * INTO o FROM admin."order" WHERE id = p_order_id;
  IF o.stage IN ('qc_checked', 'excel_built', 'released') THEN
    RAISE EXCEPTION 'order % is at %; its results file can no longer be replaced', o.code, replace(o.stage, '_', ' ')
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF bid IS NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext('admin.batch.name'));
    INSERT INTO admin.batch (name, panel_id, status, imported, notes)
    SELECT 'B' || yr || '-' || admin.pad3(coalesce(max(substr(name, 7)::bigint), 0) + 1), o.panel_id, 'processed', true,
           'imported: batch built by hand in SCIEX OS'
      FROM admin.batch WHERE name LIKE 'B' || yr || '-%'
    RETURNING id INTO bid;
  END IF;
  -- A re-run: the earlier accepted file becomes superseded (one accepted file per order: result_file_one_accepted_per_order).
  UPDATE admin.result_file SET status = 'superseded'
   WHERE order_id = o.id AND status = 'accepted' AND archived_at IS NULL;
  INSERT INTO admin.result_file (batch_id, batch_version_id, order_id, sha256, storage_path, sciex_os_version, processing_method, summary,
                                 uploaded_by, status, accepted_at, accepted_by)
  VALUES (bid, p_version_id, o.id, p_sha256, p_storage_path, p_sciex_os_version, p_processing_method, p_summary,
          auth.uid(), 'accepted', now(), auth.uid())
  RETURNING id INTO rid;
  PERFORM admin.advance_stage(o.id, 'processed');
  PERFORM admin.close_batch_if_done(bid);
  RETURN rid;
END $$;
REVOKE EXECUTE ON FUNCTION admin.accept_result_into(uuid, uuid, uuid, text, text, text, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;

-- 0072's accept_result_file, same signature and answers: the order's batch is read, locked, and read again under the
-- order's lock (PT409 when it changed meanwhile: accept again).
CREATE OR REPLACE FUNCTION admin.accept_result_file(p_order_id uuid, p_storage_path text, p_sha256 text, p_sciex_os_version text,
                                                    p_processing_method text, p_summary jsonb) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE
  o admin."order";
  seen uuid[];
  vid uuid;
BEGIN
  PERFORM admin.require_lab_writer('accept results files');
  seen := admin.order_result_batches(p_order_id);
  IF cardinality(seen) > 1 THEN
    SELECT * INTO o FROM admin."order" WHERE id = p_order_id;
    RAISE EXCEPTION 'order % is in % batches; accepting a file for it needs the batch to be chosen', coalesce(o.code, p_order_id::text), cardinality(seen)
      USING ERRCODE = 'cardinality_violation';
  END IF;
  IF cardinality(seen) = 1 THEN
    PERFORM 1 FROM admin.batch WHERE id = seen[1] FOR UPDATE;
  END IF;
  o := admin.lock_order(p_order_id);
  IF admin.order_result_batches(o.id) IS DISTINCT FROM seen THEN
    RAISE EXCEPTION 'the batches of order % changed while its file was being accepted; accept it again', o.code USING ERRCODE = 'PT409';
  END IF;
  IF cardinality(seen) = 1 THEN
    SELECT id INTO vid FROM admin.batch_version WHERE batch_id = seen[1] AND archived_at IS NULL ORDER BY version DESC LIMIT 1;
  END IF;
  RETURN admin.accept_result_into(o.id, seen[1], vid, p_storage_path, p_sha256, p_sciex_os_version, p_processing_method, p_summary);
END $$;

-- ---------------------------------------------------------------- ASTR1/5/10/11: the results file under review

ALTER TABLE admin.result_review ADD COLUMN IF NOT EXISTS batch_id uuid REFERENCES admin.batch;
ALTER TABLE admin.result_review ADD COLUMN IF NOT EXISTS batch_version_id uuid REFERENCES admin.batch_version;
ALTER TABLE admin.result_review ADD COLUMN IF NOT EXISTS imported boolean NOT NULL DEFAULT false;
-- Pending reviews from before 0073 kept no batch: discarded (the author uploads again; at most 60 minutes of work).
UPDATE admin.result_review SET status = 'discarded', decided_at = now()
 WHERE status = 'pending' AND batch_id IS NULL AND NOT imported;
ALTER TABLE admin.result_review DROP CONSTRAINT IF EXISTS result_review_origin;
ALTER TABLE admin.result_review ADD CONSTRAINT result_review_origin
  CHECK (NOT imported OR (batch_id IS NULL AND batch_version_id IS NULL));
ALTER TABLE admin.result_review DROP CONSTRAINT IF EXISTS result_review_pending_origin;
ALTER TABLE admin.result_review ADD CONSTRAINT result_review_pending_origin
  CHECK (status <> 'pending' OR imported OR (batch_id IS NOT NULL AND batch_version_id IS NOT NULL));
CREATE UNIQUE INDEX IF NOT EXISTS result_review_one_pending ON admin.result_review (created_by) WHERE status = 'pending';
CREATE UNIQUE INDEX IF NOT EXISTS result_review_path ON admin.result_review (storage_path);
DROP POLICY IF EXISTS result_review_read ON admin.result_review;
CREATE POLICY result_review_read ON admin.result_review FOR SELECT TO authenticated
  USING (admin.is_lab_staff(auth.uid()) AND created_by = auth.uid());

-- Why the object at p_path cannot be a review's bytes for p_author (null when it can): present in admin-files, written
-- by that person (Storage's owner_id, else owner), with a size of at most 5 MB in its metadata.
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
  IF size_text IS NULL OR size_text !~ '^[0-9]+$' OR size_text::numeric > 5000000 THEN
    RETURN 'the stored file must be a SCIEX OS TXT of 5 MB at most';
  END IF;
  RETURN NULL;
END $$;
REVOKE EXECUTE ON FUNCTION admin.review_object_problem(text, uuid) FROM PUBLIC, anon, authenticated, service_role;

-- 0072's record_result_review, plus p_batch_id (the batch the TXT came from, when the order is in more than one), the
-- Processed stage (a second TXT before QC), the reserved path and its object, the per-person lock, and the batch,
-- version or import kept with the review.
DROP FUNCTION IF EXISTS admin.record_result_review(uuid, text, text, text, text, text, jsonb);
CREATE OR REPLACE FUNCTION admin.record_result_review(p_order_id uuid, p_storage_path text, p_sha256 text, p_file_name text,
                                                      p_sciex_os_version text, p_processing_method text, p_summary jsonb,
                                                      p_batch_id uuid DEFAULT NULL) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE
  o admin."order";
  batches uuid[];
  bid uuid;
  b admin.batch;
  vid uuid;
  problem text;
  rid uuid;
BEGIN
  PERFORM admin.require_lab_writer('review results files');
  -- One upload per person at a time (two tabs, two orders): the earlier pending review is discarded under this lock.
  PERFORM pg_advisory_xact_lock(hashtext('admin.result_review'), hashtext(coalesce(auth.uid()::text, '')));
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
  problem := admin.review_object_problem(p_storage_path, auth.uid());
  IF problem IS NOT NULL THEN
    RAISE EXCEPTION '%', problem USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF jsonb_typeof(p_summary) IS DISTINCT FROM 'object' OR jsonb_typeof(p_summary -> 'checks') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'the summary must be a JSON object with its checks' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  batches := admin.order_result_batches(o.id);
  IF p_batch_id IS NOT NULL THEN
    IF NOT (p_batch_id = ANY (batches)) THEN
      RAISE EXCEPTION 'batch % is not a batch of order %', p_batch_id, o.code USING ERRCODE = 'invalid_parameter_value';
    END IF;
    bid := p_batch_id;
  ELSIF cardinality(batches) > 1 THEN
    RAISE EXCEPTION 'order % is in % batches (%); choose the batch this file came from', o.code, cardinality(batches),
      (SELECT string_agg(name, ', ' ORDER BY name) FROM admin.batch WHERE id = ANY (batches))
      USING ERRCODE = 'cardinality_violation';
  ELSIF cardinality(batches) = 1 THEN
    bid := batches[1];
  END IF;
  IF bid IS NOT NULL THEN
    SELECT * INTO b FROM admin.batch WHERE id = bid;
    IF b.status NOT IN ('acquired', 'processed') THEN
      RAISE EXCEPTION 'batch % is %; mark it acquired before ingesting its results', b.name, replace(b.status, '_', ' ')
        USING ERRCODE = 'object_not_in_prerequisite_state';
    END IF;
    SELECT id INTO vid FROM admin.batch_version WHERE batch_id = bid AND archived_at IS NULL ORDER BY version DESC LIMIT 1;
    IF vid IS NULL THEN -- an imported batch has no version: its file's version (none) is kept
      SELECT f.batch_version_id INTO vid FROM admin.result_file f
       WHERE f.batch_id = bid AND f.order_id = o.id AND f.status = 'accepted' AND f.archived_at IS NULL;
    END IF;
  END IF;
  UPDATE admin.result_review SET status = 'discarded', decided_at = now()
   WHERE created_by = auth.uid() AND status = 'pending';
  INSERT INTO admin.result_review (created_by, order_id, storage_path, sha256, file_name, sciex_os_version, processing_method, summary,
                                   batch_id, batch_version_id, imported)
  VALUES (auth.uid(), o.id, p_storage_path, p_sha256, nullif(btrim(p_file_name), ''), nullif(btrim(p_sciex_os_version), ''),
          nullif(btrim(p_processing_method), ''), p_summary, bid, vid, bid IS NULL)
  RETURNING id INTO rid;
  RETURN rid;
END $$;

-- 0072's accept_result_review: the batch, then the order, then the review are locked; the batch the TXT came from is
-- checked again; the object and the stop checks are checked; the file is accepted into that batch.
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
    SELECT id INTO live_version FROM admin.batch_version WHERE batch_id = b.id AND archived_at IS NULL ORDER BY version DESC LIMIT 1;
    IF live_version IS NOT NULL AND live_version IS DISTINCT FROM r.batch_version_id THEN
      RAISE EXCEPTION 'batch % has another version since this file was parsed; upload the file again', b.name
        USING ERRCODE = 'object_not_in_prerequisite_state';
    END IF;
    IF NOT (b.id = ANY (admin.order_result_batches(o.id))) THEN
      RAISE EXCEPTION 'order % no longer has a sample in batch % (re-queued); upload the file again', o.code, b.name
        USING ERRCODE = 'object_not_in_prerequisite_state';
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

-- 0072's expire_result_reviews: expired and replaced reviews hand back their paths until the object is gone; a review is
-- marked released only then (or when a results file keeps the object). At most 200 paths a call.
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
    SELECT r.storage_path FROM admin.result_review r
     WHERE r.status IN ('expired', 'discarded') AND r.bytes_released_at IS NULL
     ORDER BY r.created_at, r.id LIMIT 200;
END $$;

-- Ingest results: the batches each order a file can be reviewed for may come from (order_result_batches), for the
-- form's choice when an order is in more than one.
CREATE OR REPLACE FUNCTION admin.result_order_batches() RETURNS TABLE (order_id uuid, batch_id uuid, batch_name text, batch_status text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
BEGIN
  PERFORM admin.require_lab_writer('review results files');
  RETURN QUERY
    SELECT o.id, bt.id, bt.name, bt.status
      FROM admin."order" o
      CROSS JOIN LATERAL unnest(admin.order_result_batches(o.id)) AS x(bid)
      JOIN admin.batch bt ON bt.id = x.bid
     WHERE o.archived_at IS NULL AND o.stage IN ('registered', 'acquired', 'processed')
     ORDER BY o.id, bt.name;
END $$;

-- 0021's is_referenced_admin_file, plus: the object of a pending or accepted review is referenced (its bytes are the file
-- under review), so the upload compensation and the orphan cleanup leave it.
CREATE OR REPLACE FUNCTION admin.is_referenced_admin_file(p_name text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin
  AS $$ SELECT p_name IS NULL OR NOT admin.is_lab_writer() -- answers only lab writers; anyone else learns nothing
            OR EXISTS (SELECT 1 FROM admin.result_file f WHERE f.storage_path = p_name)
            OR EXISTS (SELECT 1 FROM admin.result_review r WHERE r.storage_path = p_name AND r.status IN ('pending', 'accepted'))
            OR EXISTS (SELECT 1 FROM admin.deliverable d WHERE d.storage_path = p_name)
            OR EXISTS (SELECT 1 FROM admin.dataset d
                        WHERE d.storage_path = p_name OR d.companion_path = p_name
                           OR (split_part(p_name, '/', 3) = 'datasets'
                               AND split_part(p_name, '/', 4) IN (d.sha256, d.analysis_sha256, d.companion_sha256))) $$;

-- ---------------------------------------------------------------- ASTR6: the attestation names its results file

ALTER TABLE admin.checked_workbook ADD COLUMN IF NOT EXISTS result_file_id uuid REFERENCES admin.result_file;
ALTER TABLE admin.checked_workbook DROP CONSTRAINT IF EXISTS checked_workbook_result_file_order_only;
ALTER TABLE admin.checked_workbook ADD CONSTRAINT checked_workbook_result_file_order_only CHECK (study_id IS NULL OR result_file_id IS NULL);

-- 0059's record_checked_workbook, plus p_result_file_id: an order's attestation names the live accepted results file the
-- workbook was built from (a study's names none).
DROP FUNCTION IF EXISTS admin.record_checked_workbook(uuid, uuid, uuid, int, text, text, text, text[]);
CREATE OR REPLACE FUNCTION admin.record_checked_workbook(p_user uuid, p_order_id uuid, p_study_id uuid, p_version int,
                                                        p_sha256 text, p_analysis_sha256 text, p_companion_sha256 text,
                                                        p_pseudonyms text[], p_result_file_id uuid DEFAULT NULL) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE v_client uuid; v_id uuid; v_hits int; v_names text; v_texts text;
BEGIN
  IF coalesce(admin.lab_role(p_user) IN ('owner', 'admin', 'operator'), false) IS NOT TRUE THEN
    RAISE EXCEPTION 'a checked workbook is recorded for a lab writer only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF num_nonnulls(p_order_id, p_study_id) <> 1 THEN
    RAISE EXCEPTION 'a checked workbook belongs to exactly one order or one study' USING ERRCODE = '22023';
  END IF;
  IF p_pseudonyms IS NULL OR array_position(p_pseudonyms, NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'the pseudonyms the workbook carries are required (an empty list when it names nobody)' USING ERRCODE = '22023';
  END IF;
  IF p_order_id IS NOT NULL THEN
    SELECT o.client_id INTO v_client FROM admin."order" o WHERE o.id = p_order_id AND o.archived_at IS NULL;
  ELSE
    SELECT s.client_id INTO v_client FROM admin.study s WHERE s.id = p_study_id AND s.archived_at IS NULL;
  END IF;
  IF v_client IS NULL THEN
    RAISE EXCEPTION 'order or study not found or archived' USING ERRCODE = 'no_data_found';
  END IF;
  IF p_order_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM admin.result_file f WHERE f.id = p_result_file_id AND f.order_id = p_order_id
                                                                            AND f.status = 'accepted' AND f.archived_at IS NULL) THEN
    RAISE EXCEPTION 'an order''s checked workbook names the live accepted results file it was built from; build it again' USING ERRCODE = '22023';
  END IF;
  IF p_study_id IS NOT NULL AND p_result_file_id IS NOT NULL THEN
    RAISE EXCEPTION 'a study''s checked workbook names no results file' USING ERRCODE = '22023';
  END IF;
  WITH used AS (
    SELECT u.p AS pseudonym, admin.pseudonym_number_in(u.p) AS n FROM (SELECT DISTINCT x AS p FROM unnest(p_pseudonyms) AS x) u
  ), spelled AS (
    SELECT admin.pseudonym_number_in(p.code) AS n, p.code AS text, 0 AS src FROM admin.patient p WHERE p.client_id = v_client
    UNION
    SELECT admin.pseudonym_number_in(sm.patient_term), sm.patient_term, 1 FROM admin.sample sm WHERE sm.client_id = v_client AND sm.patient_term IS NOT NULL
  ), hits AS (
    SELECT u.pseudonym, u.n, row_number() OVER (ORDER BY u.n, u.pseudonym) AS rank,
           ARRAY(SELECT DISTINCT sp.text FROM spelled sp WHERE sp.n = u.n ORDER BY sp.text) AS texts
      FROM used u WHERE u.n IS NOT NULL AND EXISTS (SELECT 1 FROM spelled sp WHERE sp.n = u.n)
  ), listed AS (
    SELECT h.pseudonym AS item, h.rank FROM hits h WHERE h.rank <= 5
    UNION ALL
    SELECT (count(*) - 5)::text || ' more', 6 FROM hits HAVING count(*) > 5
  )
  SELECT (SELECT count(*) FROM hits),
         (SELECT CASE WHEN count(*) <= 1 THEN string_agg(item, '')
                      ELSE array_to_string((array_agg(item ORDER BY rank))[1:count(*) - 1], ', ') || ' and ' || (array_agg(item ORDER BY rank))[count(*)] END
            FROM listed),
         (SELECT array_to_string((ARRAY(SELECT t FROM hits h, unnest(h.texts) WITH ORDINALITY AS x(t, o) WHERE h.rank <= 5 ORDER BY h.rank, x.o))[1:5], ', '))
    INTO v_hits, v_names, v_texts;
  IF v_hits > 0 THEN
    RAISE EXCEPTION '% % how this client also writes a patient code or patient term of its own (%): the client could take one person for another. Change that code or term in Admin (Patients or the order''s sample registry) and build again.',
      v_names, CASE WHEN v_hits = 1 THEN 'is' ELSE 'are' END, v_texts USING ERRCODE = 'PX409';
  END IF;
  INSERT INTO admin.checked_workbook (client_id, order_id, study_id, version, sha256, analysis_sha256, companion_sha256, checked_for, identifier_scan, result_file_id)
  VALUES (v_client, p_order_id, p_study_id, p_version, p_sha256, p_analysis_sha256, p_companion_sha256, p_user, 1, p_result_file_id)
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;
REVOKE EXECUTE ON FUNCTION admin.record_checked_workbook(uuid, uuid, uuid, int, text, text, text, text[], uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.record_checked_workbook(uuid, uuid, uuid, int, text, text, text, text[], uuid) TO service_role;

-- 0058's build_dataset, plus: the server's attestation names the results file being built (ASTR6).
CREATE OR REPLACE FUNCTION admin.build_dataset(p_order_id uuid, p_result_file_id uuid, p_expected_version int, p_storage_path text, p_sha256 text,
                                               p_analysis_sha256 text, p_analysis_size_bytes bigint,
                                               p_companion_sha256 text, p_companion_size_bytes bigint) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE
  o admin."order";
  f admin.result_file;
  prefix text;
  next_version int;
  did uuid;
BEGIN
  PERFORM admin.require_lab_writer('build datasets');
  o := admin.lock_order(p_order_id);
  SELECT * INTO f FROM admin.result_file WHERE id = p_result_file_id AND archived_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'results file % not found or archived', p_result_file_id USING ERRCODE = 'no_data_found';
  END IF;
  IF f.order_id IS DISTINCT FROM o.id THEN
    RAISE EXCEPTION 'results file % was not accepted for order %', f.id, o.code USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF f.status <> 'accepted' THEN
    RAISE EXCEPTION 'results file % is %; only an accepted file is built into a dataset', f.id, f.status
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF p_expected_version IS NULL THEN
    RAISE EXCEPTION 'the expected version (the dataset_version written into the files) is required' USING ERRCODE = 'not_null_violation';
  END IF;
  IF p_sha256 IS NULL OR p_analysis_sha256 IS NULL OR p_analysis_size_bytes IS NULL
     OR p_companion_sha256 IS NULL OR p_companion_size_bytes IS NULL THEN
    RAISE EXCEPTION 'a built dataset records the combined workbook and both files it is split into (sha256 and size)'
      USING ERRCODE = 'not_null_violation';
  END IF;
  IF p_sha256 !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'p_sha256 must be the lowercase hex SHA-256 of the combined workbook (got %)', p_sha256 USING ERRCODE = 'invalid_parameter_value';
  END IF;
  prefix := o.client_id::text || '/' || o.code || '/datasets/' || p_sha256 || '/';
  IF p_storage_path IS DISTINCT FROM prefix || 'dataset-v1.xlsx' THEN
    RAISE EXCEPTION 'p_storage_path must be %dataset-v1.xlsx, the combined workbook under its own digest (got %)', prefix, p_storage_path
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT coalesce(max(version), 0) + 1 INTO next_version FROM admin.dataset WHERE order_id = o.id;
  IF p_expected_version <> next_version THEN
    RAISE EXCEPTION 'version % is next for order %, but these files were built for version %; build them again', next_version, o.code, p_expected_version
      USING ERRCODE = 'PT409';
  END IF;
  -- 0058: only files the Admin server built with pseudonyms and checked, for this person; 0073: from this results file.
  IF NOT EXISTS (SELECT 1 FROM admin.checked_workbook w
                  WHERE w.order_id = o.id AND w.version = p_expected_version AND w.sha256 = p_sha256
                    AND w.analysis_sha256 = p_analysis_sha256 AND w.companion_sha256 = p_companion_sha256
                    AND w.checked_for = auth.uid() AND w.result_file_id = f.id) THEN
    RAISE EXCEPTION 'these files were not built and checked by the Admin server from this results file; build the dataset from Admin'
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  INSERT INTO admin.dataset (client_id, order_id, result_file_id, version, storage_path, sha256,
                             analysis_sha256, analysis_size_bytes, companion_sha256, companion_size_bytes)
  VALUES (o.client_id, o.id, f.id, next_version, p_storage_path, p_sha256,
          p_analysis_sha256, p_analysis_size_bytes, p_companion_sha256, p_companion_size_bytes)
  RETURNING id INTO did;
  INSERT INTO admin.dataset_privacy (client_id, dataset_id, pseudonymised) VALUES (o.client_id, did, true);
  PERFORM admin.advance_stage(o.id, 'excel_built');
  RETURN did;
END $$;

-- ---------------------------------------------------------------- ASTR12: public rate limits

-- refuse_delete on public_rate_limit lets only the purge below through (the counters are not records).
CREATE OR REPLACE FUNCTION admin.refuse_rate_limit_delete() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, admin AS $$
BEGIN
  IF coalesce(current_setting('admin.rate_purge', true), '') = 'on' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'hard delete is not allowed on admin.%; set archived_at and archived_reason instead', TG_TABLE_NAME
    USING ERRCODE = 'insufficient_privilege';
END $$;
REVOKE EXECUTE ON FUNCTION admin.refuse_rate_limit_delete() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS refuse_delete ON admin.public_rate_limit;
CREATE TRIGGER refuse_delete BEFORE DELETE ON admin.public_rate_limit FOR EACH ROW EXECUTE FUNCTION admin.refuse_rate_limit_delete();

-- Removes up to 100 counters whose window ended (an hour for an address, a day for an email).
CREATE OR REPLACE FUNCTION admin.purge_public_rate_limits() RETURNS int
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE n int;
BEGIN
  PERFORM set_config('admin.rate_purge', 'on', true);
  DELETE FROM admin.public_rate_limit p
   WHERE (p.scope, p.key_hash) IN (
     SELECT q.scope, q.key_hash FROM admin.public_rate_limit q
      WHERE q.window_start < clock_timestamp() - CASE WHEN q.scope LIKE '%:ip' THEN interval '1 hour' ELSE interval '24 hours' END
      ORDER BY q.window_start LIMIT 100 FOR UPDATE SKIP LOCKED);
  GET DIAGNOSTICS n = ROW_COUNT;
  PERFORM set_config('admin.rate_purge', '', true);
  RETURN n;
END $$;
REVOKE EXECUTE ON FUNCTION admin.purge_public_rate_limits() FROM PUBLIC, anon, authenticated, service_role;

-- 0072's take_public_rate_limit: ended windows purged first; the email is not counted when the address limit already
-- refused the attempt (the answer is no either way, and no key is added for it).
CREATE OR REPLACE FUNCTION admin.take_public_rate_limit(p_action text, p_ip text, p_email text) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE by_ip boolean; by_email boolean := false;
BEGIN
  IF p_action IS NULL OR p_action NOT IN ('access_request', 'password_reset') THEN
    RAISE EXCEPTION 'unknown rate limit %', p_action USING ERRCODE = 'invalid_parameter_value';
  END IF;
  PERFORM admin.purge_public_rate_limits();
  by_ip := admin.take_one_rate_limit(p_action || ':ip', p_ip, 5, interval '1 hour');
  IF by_ip THEN
    by_email := admin.take_one_rate_limit(p_action || ':email', p_email, 3, interval '24 hours');
  END IF;
  RETURN by_ip AND by_email;
END $$;

-- ---------------------------------------------------------------- ASTR7: batches complete before 0073

DO $$
DECLARE bid uuid;
BEGIN
  FOR bid IN SELECT id FROM admin.batch WHERE status = 'acquired' AND archived_at IS NULL ORDER BY id LOOP
    PERFORM admin.close_batch_if_done(bid);
  END LOOP;
END $$;

-- ---------------------------------------------------------------- grants

REVOKE EXECUTE ON FUNCTION admin.accept_result_file(uuid, text, text, text, text, jsonb), admin.archive_batch(uuid, text),
  admin.requeue_injection(uuid, text), admin.record_result_review(uuid, text, text, text, text, text, jsonb, uuid),
  admin.accept_result_review(uuid, text), admin.expire_result_reviews(), admin.result_order_batches(),
  admin.take_public_rate_limit(text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION admin.accept_result_file(uuid, text, text, text, text, jsonb), admin.archive_batch(uuid, text),
  admin.requeue_injection(uuid, text), admin.record_result_review(uuid, text, text, text, text, text, jsonb, uuid),
  admin.accept_result_review(uuid, text), admin.expire_result_reviews(), admin.result_order_batches() TO authenticated;
REVOKE EXECUTE ON FUNCTION admin.take_public_rate_limit(text, text, text) FROM authenticated;
GRANT EXECUTE ON FUNCTION admin.take_public_rate_limit(text, text, text) TO service_role;

NOTIFY pgrst, 'reload schema';
