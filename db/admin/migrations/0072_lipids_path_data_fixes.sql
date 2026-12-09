-- Lipids path data fixes (campaign "sample sync risks", batch W4b: risks 18, 19, 27, 28, 33 and the batch stage).
-- 0001-0065 are never edited; every function below is recreated from its latest body (named per function) with the
-- same signature, SECURITY DEFINER, pinned search_path and grants. Replay-safe (IF NOT EXISTS, CREATE OR REPLACE,
-- DROP ... IF EXISTS before CREATE).
--
-- * Risk 28. Lab writers keep a direct UPDATE on admin."order" (0018), so the stage could move (backwards too)
--   outside advance_stage. Trigger guard_stage refuses a stage change unless the transaction-local flag
--   admin.stage_change is 'on'. Only admin.advance_stage sets it, around its own UPDATE, and every function that moves
--   a stage goes through advance_stage (receive_shipment, register_samples, create_batch, advance_batch_orders,
--   accept_result_file, build_dataset, release_dataset, ...; grep "stage =" finds no other writer). A session with no
--   role assumed (current_setting('role') = 'none': the migration owner, maintenance and the test seeds) is not
--   checked; the app's roles (authenticated, service_role, anon) always are. Archiving does not touch the stage.
-- * Risk 27. accept_result_file (0005) did not look at the stage and left the earlier accepted file accepted; the
--   only barrier was in the app, before the upload. Under the order's lock it now refuses an order from QC
--   checked on (its file was reviewed; the stage never moves back), and moves every earlier accepted file of the order to superseded in the same
--   transaction (superseding, not refusing: a lab re-run is legitimate, and build_dataset already refuses a superseded
--   file). Two simultaneous accepts end with one accepted file and one superseded.
-- * Batch stage. When the accepted file's batch is Acquired and every order of the batch (a live, not re-queued
--   injection of a live version) has a live accepted file of that batch, the batch moves to processed in the same
--   transaction, under the batch's row lock (two accepts for two orders of one batch see each other).
--   record_injection_status (0031) already stops at processed ("until results are accepted").
-- * Risk 19. admin.archive_batch(p_batch_id, p_reason): lab writers, reason required, audited (zz_audit on batch),
--   refused once a results file was accepted for the batch; archiving releases its samples (0039's hold rule).
--   admin.requeue_injection(p_batch_id, p_sample_name): a Failed Unknown injection gets requeued_at/requeued_by and
--   stops holding its sample (create_batch, advance_batch_orders, accept_result_file and the batch-processed check
--   ignore it); it stays Failed in the exported sequence (freeze_injection lets only status and the re-queue columns
--   move, and a re-queued injection never changes again).
-- * Risk 18. admin.result_review: the TXT under review (bytes in bucket admin-files at a path of its order, its
--   parsed summary here), lab staff read, written only by record_result_review / accept_result_review /
--   expire_result_reviews. A review lives until accepted, replaced by its author's next upload (discarded) or
--   60 minutes old (expired: the cleanup rule; expire_result_reviews returns the paths whose bytes the app removes).
-- * Risk 33. admin.public_rate_limit + admin.take_public_rate_limit(p_action, p_ip, p_email): the Request access
--   and Forgot password limits (5 an hour per IP, 3 a day per email, as frontends/admin access-requests.ts and
--   password-reset.ts had in memory), counted and recorded in one statement per key under the row's lock, keyed by
--   the SHA-256 of the IP or email (neither is stored). service_role only.
--
-- Rollback (by hand, only before any row was written by the new functions):
--   DROP TRIGGER IF EXISTS guard_stage ON admin."order"; DROP FUNCTION IF EXISTS admin.guard_order_stage();
--   advance_stage, freeze_injection, create_batch, advance_batch_orders, accept_result_file: recreate from 0005,
--     0016, 0039, 0016 and 0005 respectively;
--   DROP FUNCTION IF EXISTS admin.archive_batch(uuid, text), admin.requeue_injection(uuid, text),
--     admin.record_result_review(uuid, text, text, text, text, text, jsonb), admin.accept_result_review(uuid, text),
--     admin.expire_result_reviews(), admin.take_public_rate_limit(text, text, text), admin.take_one_rate_limit(text, text, int, interval);
--   ALTER TABLE admin.injection DROP CONSTRAINT IF EXISTS injection_requeue_failed_only,
--     DROP COLUMN IF EXISTS requeued_at, DROP COLUMN IF EXISTS requeued_by;
--   tables admin.result_review and admin.public_rate_limit: leave them (no hard delete), or drop after a backup.

-- ---------------------------------------------------------------- risk 28: the stage moves only through advance_stage

-- 0005's advance_stage (LANGUAGE sql), now plpgsql to raise the flag around its UPDATE and restore it after.
CREATE OR REPLACE FUNCTION admin.advance_stage(p_order uuid, target text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE prior text := coalesce(current_setting('admin.stage_change', true), '');
BEGIN
  PERFORM set_config('admin.stage_change', 'on', true);
  WITH s(list) AS (SELECT ARRAY['request', 'received', 'registered', 'extracted', 'in_batch', 'sequence_exported',
                                'acquired', 'processed', 'qc_checked', 'excel_built', 'released'])
  UPDATE admin."order" o SET stage = target FROM s
   WHERE o.id = p_order AND array_position(s.list, o.stage) < array_position(s.list, target);
  PERFORM set_config('admin.stage_change', prior, true);
END $$;
REVOKE EXECUTE ON FUNCTION admin.advance_stage(uuid, text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION admin.guard_order_stage() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
BEGIN
  IF NEW.stage IS DISTINCT FROM OLD.stage
     AND coalesce(current_setting('admin.stage_change', true), '') <> 'on'
     AND coalesce(current_setting('role', true), 'none') <> 'none' THEN
    RAISE EXCEPTION 'the stage of order % moves only through the lab''s steps (receive, register, batch, results, build, release)', OLD.code
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION admin.guard_order_stage() FROM PUBLIC;
DROP TRIGGER IF EXISTS guard_stage ON admin."order";
CREATE TRIGGER guard_stage BEFORE UPDATE OF stage ON admin."order" FOR EACH ROW EXECUTE FUNCTION admin.guard_order_stage();

-- ---------------------------------------------------------------- risk 19: re-queue a failed injection

ALTER TABLE admin.injection ADD COLUMN IF NOT EXISTS requeued_at timestamptz;
ALTER TABLE admin.injection ADD COLUMN IF NOT EXISTS requeued_by uuid REFERENCES auth.users;
ALTER TABLE admin.injection DROP CONSTRAINT IF EXISTS injection_requeue_failed_only;
ALTER TABLE admin.injection ADD CONSTRAINT injection_requeue_failed_only
  CHECK (requeued_at IS NULL OR (status = 'failed' AND sample_type = 'Unknown'));

-- 0016's freeze_injection: an exported version's injection may also take the re-queue columns; a re-queued one is final.
CREATE OR REPLACE FUNCTION admin.freeze_injection() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.requeued_at IS NOT NULL
     AND NOT admin.only_changed(to_jsonb(OLD), to_jsonb(NEW), ARRAY['archived_at', 'archived_reason']) THEN
    RAISE EXCEPTION 'injection % was re-queued and is final', OLD.id USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF TG_OP = 'UPDATE'
     AND EXISTS (SELECT 1 FROM admin.batch_version WHERE id = OLD.batch_version_id AND exported_at IS NOT NULL)
     AND NOT admin.only_changed(to_jsonb(OLD), to_jsonb(NEW), ARRAY['status', 'requeued_at', 'requeued_by']) THEN
    RAISE EXCEPTION 'injection % belongs to an exported batch_version and is frozen', OLD.id
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF (TG_OP = 'INSERT' OR NEW.batch_version_id IS DISTINCT FROM OLD.batch_version_id)
     AND EXISTS (SELECT 1 FROM admin.batch_version WHERE id = NEW.batch_version_id AND exported_at IS NOT NULL) THEN
    RAISE EXCEPTION 'batch_version % is exported and frozen; create a new version', NEW.batch_version_id
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  RETURN NEW;
END $$;

-- 0016's advance_batch_orders: a re-queued injection no longer ties its order to this batch.
CREATE OR REPLACE FUNCTION admin.advance_batch_orders(p_version uuid, target text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE ord_id uuid;
BEGIN
  FOR ord_id IN
    SELECT DISTINCT s.order_id
      FROM admin.injection i
      JOIN admin.aliquot a ON a.id = i.aliquot_id
      JOIN admin.sample s ON s.id = a.sample_id
     WHERE i.batch_version_id = p_version AND i.archived_at IS NULL AND i.requeued_at IS NULL
     ORDER BY s.order_id
  LOOP
    PERFORM admin.advance_stage(ord_id, target);
  END LOOP;
END $$;
REVOKE EXECUTE ON FUNCTION admin.advance_batch_orders(uuid, text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION admin.requeue_injection(p_batch_id uuid, p_sample_name text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE
  b admin.batch;
  v admin.batch_version;
  inj admin.injection;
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
  UPDATE admin.injection SET requeued_at = now(), requeued_by = auth.uid() WHERE id = inj.id;
END $$;

-- ---------------------------------------------------------------- risk 19: archive a batch

CREATE OR REPLACE FUNCTION admin.archive_batch(p_batch_id uuid, p_reason text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE
  b admin.batch;
  v_reason text := nullif(btrim(p_reason), '');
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
  UPDATE admin.batch SET archived_at = now(), archived_reason = v_reason WHERE id = b.id;
END $$;

-- 0039's create_batch: a re-queued injection no longer holds its sample; everything else unchanged.
CREATE OR REPLACE FUNCTION admin.create_batch(p_name text, p_panel_id uuid, p_rules jsonb, p_injections jsonb) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE
  pn admin.panel;
  v_name text := nullif(btrim(p_name), '');
  e jsonb;
  pos int;
  sid uuid;
  smp admin.sample;
  ali uuid;
  bid uuid;
  vid uuid;
  clash text;
  order_ids uuid[];
  ord_id uuid;
  o admin."order";
  c admin.client;
BEGIN
  PERFORM admin.require_lab_writer('build batches');
  IF p_panel_id IS NULL THEN
    RAISE EXCEPTION 'a panel is required to build a batch' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT * INTO pn FROM admin.panel WHERE id = p_panel_id FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'panel % not found', p_panel_id USING ERRCODE = 'no_data_found';
  END IF;
  IF pn.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'panel % is archived; choose an active panel', pn.name USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF jsonb_typeof(p_rules) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'rules must be a JSON object' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF jsonb_typeof(p_injections) IS DISTINCT FROM 'array' OR jsonb_array_length(p_injections) = 0 THEN
    RAISE EXCEPTION 'p_injections must be a non-empty JSON array' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  FOR e, pos IN SELECT x, t.n::int FROM jsonb_array_elements(p_injections) WITH ORDINALITY AS t(x, n) ORDER BY t.n LOOP
    IF jsonb_typeof(e) IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'injection % must be a JSON object', pos USING ERRCODE = 'invalid_parameter_value';
    END IF;
    IF (e ->> 'seq') IS DISTINCT FROM pos::text THEN
      RAISE EXCEPTION 'the injection sequence must run 1..n in order (injection % has seq %)', pos, coalesce(e ->> 'seq', 'null')
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
    IF (e ->> 'sample_type') IS NULL OR (e ->> 'sample_type') NOT IN ('Unknown', 'Blank', 'Quality Control') THEN
      RAISE EXCEPTION 'injection % has an invalid sample_type (Unknown, Blank or Quality Control)', pos USING ERRCODE = 'check_violation';
    END IF;
    IF coalesce(btrim(e ->> 'sample_name'), '') = '' THEN
      RAISE EXCEPTION 'injection % needs a sample_name', pos USING ERRCODE = 'not_null_violation';
    END IF;
    IF e ->> 'sample_type' = 'Unknown' AND (e ->> 'sample_id') IS NULL THEN
      RAISE EXCEPTION 'injection % is an Unknown injection and needs a sample_id', pos USING ERRCODE = 'not_null_violation';
    END IF;
    IF e ->> 'sample_type' <> 'Unknown' AND (e ->> 'sample_id') IS NOT NULL THEN
      RAISE EXCEPTION 'injection % is a control injection and takes no sample_id', pos USING ERRCODE = 'check_violation';
    END IF;
  END LOOP;

  SELECT string_agg(nm, ', ' ORDER BY nm) INTO clash
    FROM (SELECT x ->> 'sample_name' AS nm FROM jsonb_array_elements(p_injections) x GROUP BY 1 HAVING count(*) > 1) d;
  IF clash IS NOT NULL THEN
    RAISE EXCEPTION 'sample_name appears more than once in the batch: %', clash USING ERRCODE = 'unique_violation';
  END IF;
  SELECT string_agg(sid_text, ', ' ORDER BY sid_text) INTO clash
    FROM (SELECT x ->> 'sample_id' AS sid_text FROM jsonb_array_elements(p_injections) x
           WHERE x ->> 'sample_id' IS NOT NULL GROUP BY 1 HAVING count(*) > 1) d;
  IF clash IS NOT NULL THEN
    RAISE EXCEPTION 'sample appears more than once in the batch: %', clash USING ERRCODE = 'unique_violation';
  END IF;

  SELECT array_agg(DISTINCT s.order_id ORDER BY s.order_id) INTO order_ids
    FROM admin.sample s
   WHERE s.id IN (SELECT (x ->> 'sample_id')::uuid FROM jsonb_array_elements(p_injections) x WHERE x ->> 'sample_id' IS NOT NULL)
     AND s.archived_at IS NULL;
  FOREACH ord_id IN ARRAY coalesce(order_ids, '{}') LOOP
    SELECT * INTO o FROM admin."order" WHERE id = ord_id FOR UPDATE;
    IF o.archived_at IS NOT NULL THEN
      RAISE EXCEPTION 'order % is archived', o.code USING ERRCODE = 'object_not_in_prerequisite_state';
    END IF;
    SELECT * INTO c FROM admin.client WHERE id = o.client_id FOR SHARE;
    IF c.archived_at IS NOT NULL THEN
      RAISE EXCEPTION 'client % is archived; its samples cannot be batched', c.name USING ERRCODE = 'object_not_in_prerequisite_state';
    END IF;
    IF o.stage NOT IN ('registered', 'extracted', 'in_batch', 'sequence_exported', 'acquired') THEN
      RAISE EXCEPTION 'order % is at %; samples can be batched from Registered to Acquired', o.code, o.stage
        USING ERRCODE = 'object_not_in_prerequisite_state';
    END IF;
  END LOOP;

  PERFORM pg_advisory_xact_lock(hashtext('admin.batch.name'));
  IF v_name IS NOT NULL THEN
    IF v_name !~ '^B[0-9]{4}-[0-9]{3,}$' THEN
      RAISE EXCEPTION 'batch name must look like B2026-031 (B, four-digit year, dash, at least three digits)' USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM admin.batch WHERE name = v_name) THEN
      RAISE EXCEPTION 'batch name % is already used', v_name USING ERRCODE = 'unique_violation';
    END IF;
  ELSE
    SELECT 'B' || to_char(now(), 'YYYY') || '-' || admin.pad3(coalesce(max(substr(name, 7)::bigint), 0) + 1) INTO v_name
      FROM admin.batch WHERE name LIKE 'B' || to_char(now(), 'YYYY') || '-%';
  END IF;

  INSERT INTO admin.batch (name, instrument_id, panel_id, status) VALUES (v_name, pn.instrument_id, pn.id, 'planned')
  RETURNING id INTO bid;
  INSERT INTO admin.batch_version (batch_id, version, rules) VALUES (bid, 1, p_rules) RETURNING id INTO vid;

  FOR e IN SELECT x FROM jsonb_array_elements(p_injections) WITH ORDINALITY AS t(x, n) ORDER BY t.n LOOP
    ali := NULL;
    smp := NULL;
    IF e ->> 'sample_type' = 'Unknown' THEN
      sid := (e ->> 'sample_id')::uuid;
      SELECT * INTO smp FROM admin.sample WHERE id = sid AND archived_at IS NULL;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'sample % not found or archived', sid USING ERRCODE = 'no_data_found';
      END IF;
      IF e ->> 'sample_name' IS DISTINCT FROM smp.sample_code THEN
        RAISE EXCEPTION 'injection % must be named by its sample code %', e ->> 'seq', smp.sample_code USING ERRCODE = 'check_violation';
      END IF;
      SELECT string_agg(DISTINCT format('%s (%s)', b.name, replace(b.status, '_', ' ')), ', ') INTO clash
        FROM admin.injection i
        JOIN admin.aliquot a ON a.id = i.aliquot_id
        JOIN admin.batch_version v ON v.id = i.batch_version_id
        JOIN admin.batch b ON b.id = v.batch_id
       WHERE a.sample_id = smp.id AND a.archived_at IS NULL AND i.archived_at IS NULL AND i.requeued_at IS NULL
         AND v.archived_at IS NULL AND b.archived_at IS NULL AND b.id <> bid;
      IF clash IS NOT NULL THEN
        RAISE EXCEPTION 'sample % is already in batch %; archive that batch or re-queue a failed injection to batch the sample again', smp.full_name, clash
          USING ERRCODE = 'object_not_in_prerequisite_state';
      END IF;
      SELECT a.id INTO ali FROM admin.aliquot a WHERE a.sample_id = smp.id AND a.archived_at IS NULL ORDER BY a.created_at, a.id LIMIT 1;
      IF ali IS NULL THEN
        INSERT INTO admin.aliquot (client_id, sample_id, volume_ul, extracted_at, extracted_by)
        VALUES (smp.client_id, smp.id, NULL, now(), auth.uid()) RETURNING id INTO ali;
      END IF;
    END IF;
    INSERT INTO admin.injection (batch_version_id, seq, sample_type, sample_name, client_id, aliquot_id, plate, vial)
    VALUES (vid, (e ->> 'seq')::int, e ->> 'sample_type', e ->> 'sample_name', smp.client_id, ali,
            nullif(btrim(e ->> 'plate'), ''), nullif(btrim(e ->> 'vial'), ''));
  END LOOP;

  FOREACH ord_id IN ARRAY coalesce(order_ids, '{}') LOOP
    PERFORM admin.advance_stage(ord_id, 'in_batch');
  END LOOP;
  RETURN bid;
END $$;

-- ---------------------------------------------------------------- risk 27 + batch stage: accept_result_file

-- 0005's accept_result_file, plus: the stage check, superseding the earlier accepted file, re-queued injections left
-- out, and the batch moved to processed once every one of its orders has an accepted file of it.
CREATE OR REPLACE FUNCTION admin.accept_result_file(p_order_id uuid, p_storage_path text, p_sha256 text, p_sciex_os_version text,
                                                    p_processing_method text, p_summary jsonb) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE
  o admin."order";
  batches uuid[];
  bid uuid;
  b admin.batch;
  yr text := to_char(now(), 'YYYY');
  rid uuid;
BEGIN
  PERFORM admin.require_lab_writer('accept results files');
  o := admin.lock_order(p_order_id);
  IF o.stage IN ('qc_checked', 'excel_built', 'released') THEN
    RAISE EXCEPTION 'order % is at %; its results file can no longer be replaced', o.code, replace(o.stage, '_', ' ')
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;

  SELECT array_agg(DISTINCT x.b) INTO batches FROM (
    SELECT v.batch_id AS b FROM admin.injection i
      JOIN admin.batch_version v ON v.id = i.batch_version_id
      JOIN admin.aliquot a ON a.id = i.aliquot_id
      JOIN admin.sample s ON s.id = a.sample_id
     WHERE s.order_id = o.id AND i.archived_at IS NULL AND i.requeued_at IS NULL AND v.archived_at IS NULL
    UNION
    SELECT f.batch_id FROM admin.result_file f
     WHERE f.order_id = o.id AND f.status = 'accepted' AND f.archived_at IS NULL) x
   WHERE x.b IN (SELECT id FROM admin.batch WHERE archived_at IS NULL);

  IF cardinality(batches) > 1 THEN
    RAISE EXCEPTION 'order % is in % batches; accepting a file for it needs the batch to be chosen', o.code, cardinality(batches)
      USING ERRCODE = 'cardinality_violation';
  ELSIF cardinality(batches) = 1 THEN
    bid := batches[1];
  ELSE
    PERFORM pg_advisory_xact_lock(hashtext('admin.batch.name'));
    INSERT INTO admin.batch (name, panel_id, status, imported, notes)
    SELECT 'B' || yr || '-' || admin.pad3(coalesce(max(substr(name, 7)::bigint), 0) + 1), o.panel_id, 'processed', true,
           'imported: batch built by hand in SCIEX OS'
      FROM admin.batch WHERE name LIKE 'B' || yr || '-%'
    RETURNING id INTO bid;
  END IF;

  -- A re-run: the earlier accepted file (under the same order lock, so two accepts queue here) becomes superseded.
  UPDATE admin.result_file SET status = 'superseded'
   WHERE order_id = o.id AND status = 'accepted' AND archived_at IS NULL;

  INSERT INTO admin.result_file (batch_id, order_id, sha256, storage_path, sciex_os_version, processing_method, summary,
                                 uploaded_by, status, accepted_at, accepted_by)
  VALUES (bid, o.id, p_sha256, p_storage_path, p_sciex_os_version, p_processing_method, p_summary,
          auth.uid(), 'accepted', now(), auth.uid())
  RETURNING id INTO rid;
  PERFORM admin.advance_stage(o.id, 'processed');

  -- The batch: processed once every order with a live injection in it has a live accepted file of it. Its row is
  -- locked only once it is Acquired: mark_batch_exported / mark_batch_acquired lock the batch and then its orders, so
  -- locking a batch they can still change, while holding this order, could deadlock.
  SELECT * INTO b FROM admin.batch WHERE id = bid AND archived_at IS NULL;
  IF b.status = 'acquired' THEN
    SELECT * INTO b FROM admin.batch WHERE id = bid AND archived_at IS NULL FOR UPDATE;
  END IF;
  IF b.status = 'acquired' AND NOT EXISTS (
       SELECT 1 FROM admin.injection i
         JOIN admin.batch_version v ON v.id = i.batch_version_id
         JOIN admin.aliquot a ON a.id = i.aliquot_id
         JOIN admin.sample s ON s.id = a.sample_id
        WHERE v.batch_id = bid AND v.archived_at IS NULL AND i.archived_at IS NULL AND i.requeued_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM admin.result_file f
                           WHERE f.batch_id = bid AND f.order_id = s.order_id AND f.status = 'accepted' AND f.archived_at IS NULL)) THEN
    UPDATE admin.batch SET status = 'processed' WHERE id = bid;
  END IF;
  RETURN rid;
END $$;

-- ---------------------------------------------------------------- risk 18: the results file under review

CREATE TABLE IF NOT EXISTS admin.result_review (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at        timestamptz NOT NULL DEFAULT now(),
  created_by        uuid NOT NULL REFERENCES auth.users,
  order_id          uuid NOT NULL REFERENCES admin."order",
  storage_path      text NOT NULL,
  sha256            text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  file_name         text,
  sciex_os_version  text,
  processing_method text,
  summary           jsonb NOT NULL,
  status            text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'discarded', 'expired')),
  decided_at        timestamptz,
  result_file_id    uuid REFERENCES admin.result_file,
  bytes_released_at timestamptz,
  CHECK ((status = 'pending') = (decided_at IS NULL)),
  CHECK ((status = 'accepted') = (result_file_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS result_review_pending ON admin.result_review (created_by, created_at) WHERE status = 'pending';
ALTER TABLE admin.result_review ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON admin.result_review FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON admin.result_review TO authenticated;
DROP POLICY IF EXISTS result_review_read ON admin.result_review;
CREATE POLICY result_review_read ON admin.result_review FOR SELECT TO authenticated USING (admin.is_lab_staff(auth.uid()));
DROP TRIGGER IF EXISTS refuse_delete ON admin.result_review;
CREATE TRIGGER refuse_delete BEFORE DELETE ON admin.result_review FOR EACH ROW EXECUTE FUNCTION admin.refuse_delete();
DROP TRIGGER IF EXISTS refuse_truncate ON admin.result_review;
CREATE TRIGGER refuse_truncate BEFORE TRUNCATE ON admin.result_review FOR EACH STATEMENT EXECUTE FUNCTION admin.refuse_delete();

-- Stores a parsed file (its bytes are already at p_storage_path, a path of the order) as the caller's review; the
-- caller's earlier pending reviews are discarded (one review per person, as the app's form has).
CREATE OR REPLACE FUNCTION admin.record_result_review(p_order_id uuid, p_storage_path text, p_sha256 text, p_file_name text,
                                                      p_sciex_os_version text, p_processing_method text, p_summary jsonb) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE
  o admin."order";
  rid uuid;
BEGIN
  PERFORM admin.require_lab_writer('review results files');
  o := admin.lock_order(p_order_id);
  IF o.stage NOT IN ('registered', 'acquired') THEN
    RAISE EXCEPTION 'order % is at %; choose an acquired or registered order', o.code, replace(o.stage, '_', ' ')
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF p_storage_path IS NULL OR position(o.client_id::text || '/' || o.code || '/' IN p_storage_path) <> 1 OR p_storage_path LIKE '%..%' THEN
    RAISE EXCEPTION 'the file must be stored under its order (%/%/)', o.client_id, o.code USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF jsonb_typeof(p_summary) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'the summary must be a JSON object' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  UPDATE admin.result_review SET status = 'discarded', decided_at = now()
   WHERE created_by = auth.uid() AND status = 'pending';
  INSERT INTO admin.result_review (created_by, order_id, storage_path, sha256, file_name, sciex_os_version, processing_method, summary)
  VALUES (auth.uid(), o.id, p_storage_path, p_sha256, nullif(btrim(p_file_name), ''), nullif(btrim(p_sciex_os_version), ''),
          nullif(btrim(p_processing_method), ''), p_summary)
  RETURNING id INTO rid;
  RETURN rid;
END $$;

-- Accepts the caller's pending review (60 minutes at most) through accept_result_file, with the override reason.
CREATE OR REPLACE FUNCTION admin.accept_result_review(p_review_id uuid, p_override_reason text) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE
  r admin.result_review;
  rid uuid;
BEGIN
  PERFORM admin.require_lab_writer('accept results files');
  SELECT * INTO r FROM admin.result_review WHERE id = p_review_id AND created_by = auth.uid();
  IF FOUND THEN
    PERFORM admin.lock_order(r.order_id); -- the order first, as record_result_review and accept_result_file take it
    SELECT * INTO r FROM admin.result_review WHERE id = p_review_id FOR UPDATE;
  END IF;
  IF NOT FOUND OR r.status <> 'pending' OR r.created_at <= now() - interval '60 minutes' THEN
    RAISE EXCEPTION 'upload the file again; this review expired or was replaced' USING ERRCODE = 'PT410';
  END IF;
  rid := admin.accept_result_file(r.order_id, r.storage_path, r.sha256, r.sciex_os_version, r.processing_method,
                                  r.summary || jsonb_build_object('overrideReason', nullif(btrim(coalesce(p_override_reason, '')), '')));
  UPDATE admin.result_review SET status = 'accepted', decided_at = now(), result_file_id = rid WHERE id = r.id;
  RETURN rid;
END $$;

-- The cleanup rule: pending reviews older than 60 minutes expire. Returns the storage paths of expired and discarded
-- reviews whose bytes were not released yet (the app removes them; 0012's orphan policy allows it, as no results
-- file records them) and marks them released.
CREATE OR REPLACE FUNCTION admin.expire_result_reviews() RETURNS SETOF text
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
BEGIN
  PERFORM admin.require_lab_writer('review results files');
  UPDATE admin.result_review SET status = 'expired', decided_at = now()
   WHERE status = 'pending' AND created_at <= now() - interval '60 minutes';
  RETURN QUERY
    UPDATE admin.result_review SET bytes_released_at = now()
     WHERE status IN ('expired', 'discarded') AND bytes_released_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM admin.result_file f WHERE f.storage_path = result_review.storage_path)
    RETURNING storage_path;
END $$;

-- ---------------------------------------------------------------- risk 33: public rate limits in the database

CREATE TABLE IF NOT EXISTS admin.public_rate_limit (
  scope        text NOT NULL,
  key_hash     text NOT NULL CHECK (key_hash ~ '^[0-9a-f]{64}$'),
  window_start timestamptz NOT NULL,
  hits         int NOT NULL CHECK (hits > 0),
  PRIMARY KEY (scope, key_hash)
);
ALTER TABLE admin.public_rate_limit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON admin.public_rate_limit FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS refuse_delete ON admin.public_rate_limit;
CREATE TRIGGER refuse_delete BEFORE DELETE ON admin.public_rate_limit FOR EACH ROW EXECUTE FUNCTION admin.refuse_delete();
DROP TRIGGER IF EXISTS refuse_truncate ON admin.public_rate_limit;
CREATE TRIGGER refuse_truncate BEFORE TRUNCATE ON admin.public_rate_limit FOR EACH STATEMENT EXECUTE FUNCTION admin.refuse_delete();

-- One fixed window per key (the app's createRateLimiter): a new window starts once the last one is p_window old; an
-- attempt counts only when allowed. The row lock makes count-and-record one step.
CREATE OR REPLACE FUNCTION admin.take_one_rate_limit(p_scope text, p_key text, p_max int, p_window interval) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE
  h text := encode(sha256(convert_to(lower(btrim(coalesce(p_key, ''))), 'UTF8')), 'hex');
  r admin.public_rate_limit;
BEGIN
  INSERT INTO admin.public_rate_limit (scope, key_hash, window_start, hits) VALUES (p_scope, h, clock_timestamp(), 1)
  ON CONFLICT (scope, key_hash) DO NOTHING;
  IF FOUND THEN RETURN true; END IF;
  SELECT * INTO r FROM admin.public_rate_limit WHERE scope = p_scope AND key_hash = h FOR UPDATE;
  IF clock_timestamp() - r.window_start >= p_window THEN
    UPDATE admin.public_rate_limit SET window_start = clock_timestamp(), hits = 1 WHERE scope = p_scope AND key_hash = h;
    RETURN true;
  END IF;
  IF r.hits >= p_max THEN RETURN false; END IF;
  UPDATE admin.public_rate_limit SET hits = hits + 1 WHERE scope = p_scope AND key_hash = h;
  RETURN true;
END $$;
REVOKE EXECUTE ON FUNCTION admin.take_one_rate_limit(text, text, int, interval) FROM PUBLIC, anon, authenticated, service_role;

-- p_action: 'access_request' (Request access) or 'password_reset' (Forgot password). Both keys are always taken, as
-- the app did, so the answer never depends on which one ran out first.
CREATE OR REPLACE FUNCTION admin.take_public_rate_limit(p_action text, p_ip text, p_email text) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE by_ip boolean; by_email boolean;
BEGIN
  IF p_action IS NULL OR p_action NOT IN ('access_request', 'password_reset') THEN
    RAISE EXCEPTION 'unknown rate limit %', p_action USING ERRCODE = 'invalid_parameter_value';
  END IF;
  by_ip := admin.take_one_rate_limit(p_action || ':ip', p_ip, 5, interval '1 hour');
  by_email := admin.take_one_rate_limit(p_action || ':email', p_email, 3, interval '24 hours');
  RETURN by_ip AND by_email;
END $$;

-- ---------------------------------------------------------------- grants

REVOKE EXECUTE ON FUNCTION admin.create_batch(text, uuid, jsonb, jsonb), admin.accept_result_file(uuid, text, text, text, text, jsonb),
  admin.archive_batch(uuid, text), admin.requeue_injection(uuid, text),
  admin.record_result_review(uuid, text, text, text, text, text, jsonb), admin.accept_result_review(uuid, text),
  admin.expire_result_reviews(), admin.take_public_rate_limit(text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION admin.create_batch(text, uuid, jsonb, jsonb), admin.accept_result_file(uuid, text, text, text, text, jsonb),
  admin.archive_batch(uuid, text), admin.requeue_injection(uuid, text),
  admin.record_result_review(uuid, text, text, text, text, text, jsonb), admin.accept_result_review(uuid, text),
  admin.expire_result_reviews() TO authenticated;
REVOKE EXECUTE ON FUNCTION admin.take_public_rate_limit(text, text, text) FROM authenticated;
GRANT EXECUTE ON FUNCTION admin.take_public_rate_limit(text, text, text) TO service_role;

NOTIFY pgrst, 'reload schema';
