-- Client pseudonyms (2026-12-05, project owner's decisions "Seudónimo y día" for study workbooks and "Sí, también
-- pedidos" for order datasets; after the independent review of the same day): no patient code or patient term reaches
-- a client through a published dataset. Each person carries one pseudonym per CLIENT, the same in every published
-- workbook of that client (order datasets, 0007; study workbooks, 0048), so the client still combines its datasets by
-- person: PX-01, PX-02 ... PX-99, then PX-100. The day / time point stays as it is. 0001-0057 are never edited; functions they
-- created are replaced here (CREATE OR REPLACE, same signatures and grants). Replay-safe: applied twice it changes
-- nothing and loses no assignment (IF NOT EXISTS, CREATE OR REPLACE, DROP POLICY IF EXISTS, ON CONFLICT / NOT EXISTS).
--
-- 1. admin.client_pseudonym: one row per person of a client, lab-only, never deleted. A person is keyed by patient_id
--    (the lab's admin.patient, for a sample with a visit), by term_key (the person key of the client's own patient term,
--    normalised by the app as it compares people: frontends/admin/src/lib/sample-label.ts personKey, "P-31", "p31",
--    "P-031" → "patient:31"; trimmed, non-empty, ≤ 200 characters), or by both: one person, one pseudonym (second review
--    of 2026-12-05, finding 5). A patient's row carries its code's person key, so a term naming that person later gets
--    the same pseudonym; a term's row takes the patient when the lab registers that person later. The only change a row
--    ever takes is that link: its missing patient_id or term_key filled in once (admin.guard_client_pseudonym); its
--    number never changes. number and pseudonym ('PX-' + number, two digits at least) are unique per client; so are
--    patient_id and term_key. Read by lab staff only (admin.is_lab_staff, as visit_comment 0054); the app role holds
--    SELECT only. Audited.
-- 2. admin.assign_client_pseudonyms(client, patient ids, their person keys, term keys) → ONE jsonb value
--    {"patient:<id>": "PX-01", "term:<key>": "PX-02"} (a set of rows would be cut at PostgREST's max-rows): lab writers,
--    SECURITY DEFINER, locks the client row. A patient keeps its pseudonym, or takes the one of a term with its key (the
--    link), else gets a new one; a term keeps its own or its patient's. New people get the client's highest number + 1
--    (patients in registration order, then terms in the order given), skipping a number whose pseudonym one of the
--    client's patient codes or patient terms already spells ("PX-01", "px1", "PX 001"). Intake is never refused because
--    of a pseudonym (third review of 2026-12-05, finding 6): receiving a tube, registering shipment samples and the
--    clinical sync write any code or term they accept today, one spelling a pseudonym included (no trigger on
--    admin.patient or admin.sample). A code or term recorded LATER that spells a pseudonym the client already has is
--    caught by the server's check before each build is attested (frontends/admin src/lib/pseudonym.ts
--    pseudonymCollisions): that workbook is not published until the lab resolves it. PX is a namespace no intake code
--    uses (patient codes P-n / Donor-n, sample codes <order>-S<nnn>).
-- 3. admin.checked_workbook: the Admin server's statement that the bytes with this digest were built by it, with
--    pseudonyms, and passed its patient-code check (lab-only, insert-only). Written only by
--    admin.record_checked_workbook, executable by service_role only (the server's key; a person's token cannot), for the
--    lab writer who builds. The server records it only after it uploaded the files and read them back from their
--    canonical paths with the same SHA-256 (frontends/admin src/lib/data/release.ts verifyStored; SQL cannot read
--    Storage's bytes). admin.build_dataset (0008) and admin.publish_study_dataset (0048) now refuse a workbook without
--    such a row for the same order or study, version, digest(s) and person: bytes uploaded by hand, which never passed
--    the check, cannot be recorded, so they are never released or opened. build_dataset also takes the combined workbook
--    only at its exact name, <client>/<order>/datasets/<sha256>/dataset-v1.xlsx (the app's datasetPaths), not any
--    <name>.xlsx under the digest folder.
-- 4. admin.dataset_privacy: per stored order dataset version and study version, whether it was built with pseudonyms
--    (lab-only, insert-only). Rows that exist when 0058 is applied: false. build_dataset and publish_study_dataset write
--    true. A client reads nothing of a version without pseudonyms on any path (second review, finding 2): the client
--    branch of dataset_read (the row and its manifest), admin.client_sees_deliverable (the deliverable row, its Storage
--    object, so the deliverable download route, which reads both with the user's token), and admin.nexo_dataset_for_caller
--    / admin.nexo_datasets_for_caller (the not-found answer). The order dataset files have no client Storage policy (lab
--    staff and nexo_reader only). Lab staff keep every version. A deliverable linked to no version is left as the lab
--    shared it. A study version may
--    be published again from the same sources when the latest one has no pseudonyms (the "nothing new" refusal is for
--    pseudonymised versions only); an order dataset is built again as a new version, as before.

-- ---------------------------------------------------------------- shared guards

-- A row that never changes (its trigger names the table).
CREATE OR REPLACE FUNCTION admin.refuse_row_change() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, admin AS $$
BEGIN
  RAISE EXCEPTION 'a % row never changes', TG_TABLE_NAME USING ERRCODE = 'object_not_in_prerequisite_state';
END $$;
REVOKE EXECUTE ON FUNCTION admin.refuse_row_change() FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------- 1. client_pseudonym

CREATE TABLE IF NOT EXISTS admin.client_pseudonym (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES auth.users,
  client_id  uuid NOT NULL REFERENCES admin.client,
  patient_id uuid,
  term_key   text CHECK (term_key = btrim(term_key) AND term_key <> '' AND length(term_key) <= 200),
  number     int NOT NULL CHECK (number BETWEEN 1 AND 99999),
  pseudonym  text GENERATED ALWAYS AS ('PX-' || CASE WHEN number < 10 THEN '0' ELSE '' END || number::text) STORED,
  CONSTRAINT client_pseudonym_one_key CHECK (num_nonnulls(patient_id, term_key) >= 1),
  CONSTRAINT client_pseudonym_patient UNIQUE (client_id, patient_id),
  CONSTRAINT client_pseudonym_term UNIQUE (client_id, term_key),
  CONSTRAINT client_pseudonym_number UNIQUE (client_id, number),
  CONSTRAINT client_pseudonym_name UNIQUE (client_id, pseudonym),
  FOREIGN KEY (patient_id, client_id) REFERENCES admin.patient (id, client_id)
);
CREATE INDEX IF NOT EXISTS client_pseudonym_patient_id ON admin.client_pseudonym (patient_id) WHERE patient_id IS NOT NULL;

-- The one change a row takes: its missing patient_id or term_key filled in (the link of one person); nothing else.
CREATE OR REPLACE FUNCTION admin.guard_client_pseudonym() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, admin AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.client_id IS DISTINCT FROM OLD.client_id OR NEW.number IS DISTINCT FROM OLD.number
     OR (OLD.patient_id IS NOT NULL AND NEW.patient_id IS DISTINCT FROM OLD.patient_id)
     OR (OLD.term_key IS NOT NULL AND NEW.term_key IS DISTINCT FROM OLD.term_key)
     OR (NEW.patient_id IS NOT DISTINCT FROM OLD.patient_id AND NEW.term_key IS NOT DISTINCT FROM OLD.term_key) THEN
    RAISE EXCEPTION 'a client_pseudonym row never changes (it only takes its missing patient or term once)'
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION admin.guard_client_pseudonym() FROM PUBLIC, anon, authenticated, service_role;
CREATE OR REPLACE TRIGGER frozen_pseudonym BEFORE UPDATE ON admin.client_pseudonym FOR EACH ROW EXECUTE FUNCTION admin.guard_client_pseudonym();
CREATE OR REPLACE TRIGGER refuse_delete BEFORE DELETE ON admin.client_pseudonym FOR EACH ROW EXECUTE FUNCTION admin.refuse_delete();
CREATE OR REPLACE TRIGGER refuse_truncate BEFORE TRUNCATE ON admin.client_pseudonym FOR EACH STATEMENT EXECUTE FUNCTION admin.refuse_delete();
CREATE OR REPLACE TRIGGER zz_audit AFTER INSERT OR UPDATE ON admin.client_pseudonym FOR EACH ROW EXECUTE FUNCTION admin.record_audit();
ALTER TABLE admin.client_pseudonym ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS client_pseudonym_read ON admin.client_pseudonym;
CREATE POLICY client_pseudonym_read ON admin.client_pseudonym FOR SELECT TO authenticated USING (admin.is_lab_staff(auth.uid()));
REVOKE ALL ON admin.client_pseudonym FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON admin.client_pseudonym TO authenticated;

-- The number a code or term spells as a pseudonym ("PX-01", "px1", "PX 001", any dash, dot, underscore or space, leading
-- zeros ignored), or null (frontends/admin src/lib/pseudonym.ts pseudonymNumberIn).
CREATE OR REPLACE FUNCTION admin.pseudonym_number_in(p_text text) RETURNS int
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT (regexp_match(lower(regexp_replace(coalesce(p_text, ''), '[[:space:]._‐-―−-]+', '', 'g')), '^px0*([0-9]{1,5})$'))[1]::int $$;
REVOKE EXECUTE ON FUNCTION admin.pseudonym_number_in(text) FROM PUBLIC, anon, authenticated, service_role;

-- An earlier form of the allocator (patients without their keys), if this file ran before: replaced by the one below.
DROP FUNCTION IF EXISTS admin.assign_client_pseudonyms(uuid, uuid[], text[]);
-- p_patient_keys: the person key of each patient's code, in the order of p_patient_ids (null: none).
CREATE OR REPLACE FUNCTION admin.assign_client_pseudonyms(p_client_id uuid, p_patient_ids uuid[], p_patient_keys text[], p_term_keys text[])
  RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE c admin.client; v_patients uuid[]; v_terms text[]; v_bad int; v_next int; v_taken int[]; r record; v_row admin.client_pseudonym;
BEGIN
  PERFORM admin.require_lab_writer('assign client pseudonyms');
  IF p_patient_ids IS NULL OR array_position(p_patient_ids, NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'patient ids must be a list without empty values' USING ERRCODE = '22023';
  END IF;
  IF p_patient_keys IS NULL OR cardinality(p_patient_keys) <> cardinality(p_patient_ids) OR EXISTS (SELECT 1 FROM unnest(p_patient_keys) AS t(k)
      WHERE t.k IS NOT NULL AND (t.k <> btrim(t.k) OR t.k = '' OR length(t.k) > 200)) THEN
    RAISE EXCEPTION 'patient keys must be one key per patient (null for none), trimmed, non-empty, at most 200 characters' USING ERRCODE = '22023';
  END IF;
  IF p_term_keys IS NULL OR EXISTS (SELECT 1 FROM unnest(p_term_keys) AS t(k)
      WHERE t.k IS NULL OR t.k <> btrim(t.k) OR t.k = '' OR length(t.k) > 200) THEN
    RAISE EXCEPTION 'term keys must be a list of trimmed, non-empty texts of at most 200 characters' USING ERRCODE = '22023';
  END IF;
  -- One build of a client at a time numbers its new people.
  SELECT * INTO c FROM admin.client cl WHERE cl.id = p_client_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'client % not found', p_client_id USING ERRCODE = 'no_data_found';
  END IF;
  IF c.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'client % is archived: it takes no new pseudonym', c.id USING ERRCODE = '55000';
  END IF;
  v_patients := ARRAY(SELECT DISTINCT u FROM unnest(p_patient_ids) AS u);
  SELECT count(*) INTO v_bad FROM unnest(v_patients) AS w(id)
   WHERE NOT EXISTS (SELECT 1 FROM admin.patient p WHERE p.id = w.id AND p.client_id = c.id);
  IF v_bad > 0 THEN
    RAISE EXCEPTION '% of the patient ids is not a patient of this client', v_bad USING ERRCODE = '22023';
  END IF;
  -- The terms once each, in the order first given.
  v_terms := ARRAY(SELECT t.k FROM unnest(p_term_keys) WITH ORDINALITY AS t(k, n) GROUP BY t.k ORDER BY min(t.n));

  SELECT coalesce(max(cp.number), 0) INTO v_next FROM admin.client_pseudonym cp WHERE cp.client_id = c.id;
  -- The numbers a patient code or patient term of the client already spells as a pseudonym: never given.
  v_taken := ARRAY(
    SELECT DISTINCT q.n FROM (SELECT admin.pseudonym_number_in(p.code) AS n FROM admin.patient p WHERE p.client_id = c.id
                              UNION ALL
                              SELECT admin.pseudonym_number_in(s.patient_term) FROM admin.sample s WHERE s.client_id = c.id AND s.patient_term IS NOT NULL) AS q
     WHERE q.n IS NOT NULL);

  -- Patients first, in registration order, each with its key (the first key given for it).
  FOR r IN
    SELECT p.id AS pid, (SELECT k.key FROM unnest(p_patient_ids, p_patient_keys) WITH ORDINALITY AS k(id, key, n)
                          WHERE k.id = p.id AND k.key IS NOT NULL ORDER BY k.n LIMIT 1) AS pkey
      FROM admin.patient p WHERE p.id = ANY (v_patients) ORDER BY p.created_at, p.id
  LOOP
    SELECT * INTO v_row FROM admin.client_pseudonym cp WHERE cp.client_id = c.id AND cp.patient_id = r.pid;
    IF FOUND THEN
      -- A patient numbered before its key was known takes the key, unless another person holds it.
      IF v_row.term_key IS NULL AND r.pkey IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM admin.client_pseudonym cp WHERE cp.client_id = c.id AND cp.term_key = r.pkey) THEN
        UPDATE admin.client_pseudonym SET term_key = r.pkey WHERE id = v_row.id;
      END IF;
      CONTINUE;
    END IF;
    IF r.pkey IS NOT NULL THEN
      SELECT * INTO v_row FROM admin.client_pseudonym cp WHERE cp.client_id = c.id AND cp.term_key = r.pkey;
      IF FOUND AND v_row.patient_id IS NULL THEN
        -- The same person, named by the client's term first: the patient takes that pseudonym.
        UPDATE admin.client_pseudonym SET patient_id = r.pid WHERE id = v_row.id;
        CONTINUE;
      END IF;
    END IF;
    v_next := v_next + 1;
    WHILE v_next = ANY (v_taken) LOOP v_next := v_next + 1; END LOOP;
    -- The key goes with the patient unless another patient already holds it (a duplicate code: never guessed between).
    INSERT INTO admin.client_pseudonym (client_id, patient_id, term_key, number, created_by)
    VALUES (c.id, r.pid, CASE WHEN r.pkey IS NOT NULL AND NOT EXISTS (SELECT 1 FROM admin.client_pseudonym cp WHERE cp.client_id = c.id AND cp.term_key = r.pkey)
                              THEN r.pkey END, v_next, auth.uid());
  END LOOP;
  -- Then terms in the order given: a term keeps its own or its patient's pseudonym.
  FOR r IN SELECT t.k FROM unnest(v_terms) WITH ORDINALITY AS t(k, n)
            WHERE NOT EXISTS (SELECT 1 FROM admin.client_pseudonym cp WHERE cp.client_id = c.id AND cp.term_key = t.k) ORDER BY t.n
  LOOP
    v_next := v_next + 1;
    WHILE v_next = ANY (v_taken) LOOP v_next := v_next + 1; END LOOP;
    INSERT INTO admin.client_pseudonym (client_id, term_key, number, created_by) VALUES (c.id, r.k, v_next, auth.uid());
  END LOOP;
  RETURN coalesce((
    SELECT jsonb_object_agg(e.person, e.pseudonym) FROM (
      SELECT 'patient:' || cp.patient_id::text AS person, cp.pseudonym FROM admin.client_pseudonym cp
       WHERE cp.client_id = c.id AND cp.patient_id = ANY (v_patients)
      UNION ALL
      SELECT 'term:' || cp.term_key, cp.pseudonym FROM admin.client_pseudonym cp
       WHERE cp.client_id = c.id AND cp.term_key = ANY (v_terms)) AS e), '{}'::jsonb);
END $$;

REVOKE EXECUTE ON FUNCTION admin.assign_client_pseudonyms(uuid, uuid[], text[], text[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.assign_client_pseudonyms(uuid, uuid[], text[], text[]) TO authenticated;

-- Intake is never refused because of a pseudonym: an earlier form of this file refused such codes and terms when they
-- were written (it blocked tube receipt, shipment registration and the clinical sync); removed if it ran before.
DROP TRIGGER IF EXISTS refuse_pseudonym_spelling ON admin.patient;
DROP TRIGGER IF EXISTS refuse_pseudonym_spelling ON admin.sample;
DROP FUNCTION IF EXISTS admin.refuse_pseudonym_spelling();

-- ---------------------------------------------------------------- 3. checked_workbook

-- One order dataset build (order_id; its three files) or one study version (study_id; one workbook), as the server
-- built and checked it, for the lab writer it built it for.
CREATE TABLE IF NOT EXISTS admin.checked_workbook (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at       timestamptz NOT NULL DEFAULT now(),
  client_id        uuid NOT NULL REFERENCES admin.client,
  order_id         uuid REFERENCES admin."order",
  study_id         uuid REFERENCES admin.study,
  version          int NOT NULL CHECK (version > 0),
  sha256           text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  analysis_sha256  text CHECK (analysis_sha256 ~ '^[0-9a-f]{64}$'),
  companion_sha256 text CHECK (companion_sha256 ~ '^[0-9a-f]{64}$'),
  checked_for      uuid NOT NULL REFERENCES auth.users,
  CONSTRAINT checked_workbook_one_owner CHECK (num_nonnulls(order_id, study_id) = 1),
  CONSTRAINT checked_workbook_files CHECK ((order_id IS NOT NULL) = (analysis_sha256 IS NOT NULL AND companion_sha256 IS NOT NULL)
                                          AND (study_id IS NULL OR (analysis_sha256 IS NULL AND companion_sha256 IS NULL)))
);
CREATE INDEX IF NOT EXISTS checked_workbook_order ON admin.checked_workbook (order_id, version) WHERE order_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS checked_workbook_study ON admin.checked_workbook (study_id, version) WHERE study_id IS NOT NULL;

CREATE OR REPLACE TRIGGER frozen_check BEFORE UPDATE ON admin.checked_workbook FOR EACH ROW EXECUTE FUNCTION admin.refuse_row_change();
CREATE OR REPLACE TRIGGER refuse_delete BEFORE DELETE ON admin.checked_workbook FOR EACH ROW EXECUTE FUNCTION admin.refuse_delete();
CREATE OR REPLACE TRIGGER refuse_truncate BEFORE TRUNCATE ON admin.checked_workbook FOR EACH STATEMENT EXECUTE FUNCTION admin.refuse_delete();
CREATE OR REPLACE TRIGGER zz_audit AFTER INSERT OR UPDATE ON admin.checked_workbook FOR EACH ROW EXECUTE FUNCTION admin.record_audit();
ALTER TABLE admin.checked_workbook ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS checked_workbook_read ON admin.checked_workbook;
CREATE POLICY checked_workbook_read ON admin.checked_workbook FOR SELECT TO authenticated USING (admin.is_lab_staff(auth.uid()));
REVOKE ALL ON admin.checked_workbook FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON admin.checked_workbook TO authenticated;

-- The server's record, made with the service role after its build and check, for p_user (the signed-in lab writer).
CREATE OR REPLACE FUNCTION admin.record_checked_workbook(p_user uuid, p_order_id uuid, p_study_id uuid, p_version int,
                                                        p_sha256 text, p_analysis_sha256 text, p_companion_sha256 text) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE v_client uuid; v_id uuid;
BEGIN
  IF coalesce(admin.lab_role(p_user) IN ('owner', 'admin', 'operator'), false) IS NOT TRUE THEN
    RAISE EXCEPTION 'a checked workbook is recorded for a lab writer only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF num_nonnulls(p_order_id, p_study_id) <> 1 THEN
    RAISE EXCEPTION 'a checked workbook belongs to exactly one order or one study' USING ERRCODE = '22023';
  END IF;
  IF p_order_id IS NOT NULL THEN
    SELECT o.client_id INTO v_client FROM admin."order" o WHERE o.id = p_order_id AND o.archived_at IS NULL;
  ELSE
    SELECT s.client_id INTO v_client FROM admin.study s WHERE s.id = p_study_id AND s.archived_at IS NULL;
  END IF;
  IF v_client IS NULL THEN
    RAISE EXCEPTION 'order or study not found or archived' USING ERRCODE = 'no_data_found';
  END IF;
  INSERT INTO admin.checked_workbook (client_id, order_id, study_id, version, sha256, analysis_sha256, companion_sha256, checked_for)
  VALUES (v_client, p_order_id, p_study_id, p_version, p_sha256, p_analysis_sha256, p_companion_sha256, p_user)
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;
REVOKE EXECUTE ON FUNCTION admin.record_checked_workbook(uuid, uuid, uuid, int, text, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.record_checked_workbook(uuid, uuid, uuid, int, text, text, text) TO service_role;

-- ---------------------------------------------------------------- 4. dataset_privacy

CREATE TABLE IF NOT EXISTS admin.dataset_privacy (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at       timestamptz NOT NULL DEFAULT now(),
  client_id        uuid NOT NULL REFERENCES admin.client,
  dataset_id       uuid UNIQUE REFERENCES admin.dataset,
  study_dataset_id uuid UNIQUE REFERENCES admin.study_dataset,
  pseudonymised    boolean NOT NULL,
  CONSTRAINT dataset_privacy_one_version CHECK (num_nonnulls(dataset_id, study_dataset_id) = 1)
);
CREATE OR REPLACE TRIGGER frozen_privacy BEFORE UPDATE ON admin.dataset_privacy FOR EACH ROW EXECUTE FUNCTION admin.refuse_row_change();
CREATE OR REPLACE TRIGGER refuse_delete BEFORE DELETE ON admin.dataset_privacy FOR EACH ROW EXECUTE FUNCTION admin.refuse_delete();
CREATE OR REPLACE TRIGGER refuse_truncate BEFORE TRUNCATE ON admin.dataset_privacy FOR EACH STATEMENT EXECUTE FUNCTION admin.refuse_delete();
CREATE OR REPLACE TRIGGER zz_audit AFTER INSERT OR UPDATE ON admin.dataset_privacy FOR EACH ROW EXECUTE FUNCTION admin.record_audit();
ALTER TABLE admin.dataset_privacy ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS dataset_privacy_read ON admin.dataset_privacy;
CREATE POLICY dataset_privacy_read ON admin.dataset_privacy FOR SELECT TO authenticated USING (admin.is_lab_staff(auth.uid()));
REVOKE ALL ON admin.dataset_privacy FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON admin.dataset_privacy TO authenticated;

-- Every version stored before this migration was built without pseudonyms. On a second run only a version without a
-- row yet gets one (a version built since keeps its true).
INSERT INTO admin.dataset_privacy (client_id, dataset_id, pseudonymised)
SELECT d.client_id, d.id, false FROM admin.dataset d
 WHERE NOT EXISTS (SELECT 1 FROM admin.dataset_privacy p WHERE p.dataset_id = d.id);
INSERT INTO admin.dataset_privacy (client_id, study_dataset_id, pseudonymised)
SELECT sd.client_id, sd.id, false FROM admin.study_dataset sd
 WHERE NOT EXISTS (SELECT 1 FROM admin.dataset_privacy p WHERE p.study_dataset_id = sd.id);

-- Whether an order dataset or study dataset version was built with pseudonyms (no row: no).
CREATE OR REPLACE FUNCTION admin.is_pseudonymised_version(p_id uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
  SELECT EXISTS (SELECT 1 FROM admin.dataset_privacy p
                  WHERE (p.dataset_id = p_id OR p.study_dataset_id = p_id) AND p.pseudonymised) $$;
REVOKE EXECUTE ON FUNCTION admin.is_pseudonymised_version(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.is_pseudonymised_version(uuid) TO authenticated; -- evaluated inside dataset_read below

-- ---------------------------------------------------------------- every client read path of a version

-- 0004's dataset_read, plus in the client branch: a version built with pseudonyms only (the row and its manifest:
-- digests, sizes, paths). Lab staff read every version, as before.
DROP POLICY IF EXISTS dataset_read ON admin.dataset;
CREATE POLICY dataset_read ON admin.dataset FOR SELECT TO authenticated
  USING (admin.is_lab_staff(auth.uid())
         OR (status IN ('released', 'superseded', 'withdrawn') AND admin.is_client_member(auth.uid(), client_id)
             AND admin.is_pseudonymised_version(id)));

-- 0021's client side of the deliverable read rule, plus: not linked to a version without pseudonyms. It decides the
-- deliverable row (deliverable_read) and its object in admin-files (is_client_deliverable_object, policy
-- admin_files_client_deliverable_read), so also the download route, which reads both with the user's token. Same
-- signature: the policies and grants that use it are kept.
CREATE OR REPLACE FUNCTION admin.client_sees_deliverable(d admin.deliverable) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin
  AS $$ SELECT d.visible_to_client AND d.archived_at IS NULL AND admin.is_client_member(auth.uid(), d.client_id)
               AND EXISTS (SELECT 1 FROM admin."order" o WHERE o.id = d.order_id AND o.archived_at IS NULL)
               AND (d.dataset_id IS NULL OR admin.is_pseudonymised_version(d.dataset_id)) $$;

-- ---------------------------------------------------------------- build_dataset (0008) with the server's check

-- 0008's function unchanged, plus: before the row is written, the server's record of these three files for this
-- order, version and person (admin.checked_workbook); after, the version is marked as built with pseudonyms.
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
  -- 0058: exactly the name the server stores the combined workbook under (frontends/admin src/lib/release.ts
  -- datasetPaths), not any <name>.xlsx under the digest folder.
  prefix := o.client_id::text || '/' || o.code || '/datasets/' || p_sha256 || '/';
  IF p_storage_path IS DISTINCT FROM prefix || 'dataset-v1.xlsx' THEN
    RAISE EXCEPTION 'p_storage_path must be %dataset-v1.xlsx, the combined workbook under its own digest (got %)', prefix, p_storage_path
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  -- The order row is locked, so concurrent builds of one order see each other's versions (retired ones count).
  SELECT coalesce(max(version), 0) + 1 INTO next_version FROM admin.dataset WHERE order_id = o.id;
  IF p_expected_version <> next_version THEN
    RAISE EXCEPTION 'version % is next for order %, but these files were built for version %; build them again', next_version, o.code, p_expected_version
      USING ERRCODE = 'PT409';
  END IF;
  -- 0058: only files the Admin server built with pseudonyms and checked, for this person.
  IF NOT EXISTS (SELECT 1 FROM admin.checked_workbook w
                  WHERE w.order_id = o.id AND w.version = p_expected_version AND w.sha256 = p_sha256
                    AND w.analysis_sha256 = p_analysis_sha256 AND w.companion_sha256 = p_companion_sha256
                    AND w.checked_for = auth.uid()) THEN
    RAISE EXCEPTION 'these files were not built and checked by the Admin server; build the dataset from Admin'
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

-- ---------------------------------------------------------------- publish_study_dataset (0048) with the server's check

-- 0048's function, plus: the server's record of this workbook for this study, version and person; the version is
-- marked as built with pseudonyms; and "nothing new" refuses only when the latest version already has pseudonyms (the
-- lab republishes the same sources to give the client a pseudonymised version).
CREATE OR REPLACE FUNCTION admin.publish_study_dataset(p_study_id uuid, p_expected_version int, p_storage_path text, p_sha256 text,
                                                       p_source_dataset_ids uuid[], p_sample_count int, p_lipid_count int) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE s admin.study; next_version int; v_sources uuid[]; current uuid[]; prev admin.study_dataset; dropped text; new_id uuid;
BEGIN
  PERFORM admin.require_lab_writer('publish study datasets');
  SELECT * INTO s FROM admin.study WHERE id = p_study_id FOR UPDATE; -- one publish per study at a time
  IF NOT FOUND THEN RAISE EXCEPTION 'study % not found', p_study_id USING ERRCODE = 'no_data_found'; END IF;
  IF s.archived_at IS NOT NULL THEN RAISE EXCEPTION 'study % is archived', s.code USING ERRCODE = 'object_not_in_prerequisite_state'; END IF;
  SELECT coalesce(max(version), 0) + 1 INTO next_version FROM admin.study_dataset WHERE study_id = s.id;
  IF p_expected_version IS DISTINCT FROM next_version THEN
    RAISE EXCEPTION 'version % of % was taken by another publish; build it again as v%', p_expected_version, s.code, next_version USING ERRCODE = 'PT409';
  END IF;
  IF p_sha256 IS NULL OR p_sha256 !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'p_sha256 must be a SHA-256' USING ERRCODE = '22023'; END IF;
  IF p_storage_path IS DISTINCT FROM admin.study_dataset_path(s.client_id, s.code, p_sha256, next_version) THEN
    RAISE EXCEPTION 'the workbook must be stored at %', admin.study_dataset_path(s.client_id, s.code, p_sha256, next_version) USING ERRCODE = '22023';
  END IF;
  IF p_sample_count IS NULL OR p_sample_count < 1 OR p_lipid_count IS NULL OR p_lipid_count < 1 THEN
    RAISE EXCEPTION 'a study dataset needs its sample and lipid counts' USING ERRCODE = '22023';
  END IF;

  SELECT coalesce(array_agg(DISTINCT x ORDER BY x), '{}') INTO v_sources FROM unnest(p_source_dataset_ids) x WHERE x IS NOT NULL;
  current := admin.study_current_sources(s.id);
  IF cardinality(current) = 0 THEN
    RAISE EXCEPTION '% has no released order dataset yet', s.code USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF v_sources IS DISTINCT FROM current OR cardinality(p_source_dataset_ids) <> cardinality(v_sources) THEN
    RAISE EXCEPTION 'the sources must be the released, current datasets of %''s orders; reload and build again', s.code USING ERRCODE = '22023';
  END IF;

  SELECT * INTO prev FROM admin.study_dataset WHERE study_id = s.id AND status = 'released' ORDER BY version DESC LIMIT 1;
  IF FOUND THEN
    IF (SELECT array_agg(x ORDER BY x) FROM unnest(prev.source_dataset_ids) x) = v_sources AND admin.is_pseudonymised_version(prev.id) THEN
      RAISE EXCEPTION 'nothing new since v% of %: no order dataset was released since', prev.version, s.code USING ERRCODE = 'object_not_in_prerequisite_state';
    END IF;
    -- A version only adds: every order of the previous one must still be there (its current dataset, perhaps newer).
    SELECT string_agg(DISTINCT o.code, ', ' ORDER BY o.code) INTO dropped
      FROM admin.dataset d JOIN admin."order" o ON o.id = d.order_id
     WHERE d.id = ANY (prev.source_dataset_ids)
       AND NOT EXISTS (SELECT 1 FROM admin.dataset n WHERE n.id = ANY (v_sources) AND n.order_id = d.order_id);
    IF dropped IS NOT NULL THEN
      RAISE EXCEPTION 'v% of % holds % with no released dataset now; a version only adds orders', prev.version, s.code, dropped
        USING ERRCODE = 'object_not_in_prerequisite_state';
    END IF;
  END IF;
  -- 0058: only a workbook the Admin server built with pseudonyms and checked, for this person.
  IF NOT EXISTS (SELECT 1 FROM admin.checked_workbook w
                  WHERE w.study_id = s.id AND w.version = next_version AND w.sha256 = p_sha256 AND w.checked_for = auth.uid()) THEN
    RAISE EXCEPTION 'this workbook was not built and checked by the Admin server; publish the study dataset from Admin'
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;

  INSERT INTO admin.study_dataset (client_id, study_id, version, storage_path, sha256, source_dataset_ids, sample_count, lipid_count, released_by)
  VALUES (s.client_id, s.id, next_version, p_storage_path, p_sha256, p_source_dataset_ids, p_sample_count, p_lipid_count, auth.uid())
  RETURNING id INTO new_id;
  INSERT INTO admin.dataset_privacy (client_id, study_dataset_id, pseudonymised) VALUES (s.client_id, new_id, true);
  RETURN new_id;
END $$;

-- ---------------------------------------------------------------- Nexo: a client caller opens pseudonymised versions only

-- 0048's function, plus in both branches: a client caller gets no row for a version without pseudonyms (the same empty
-- answer as a dataset that does not exist); lab staff get every version as before. Same signature: grants kept.
CREATE OR REPLACE FUNCTION admin.nexo_dataset_for_caller(p_dataset_id uuid)
  RETURNS TABLE (dataset_id uuid, order_code text, version int, storage_path text, sha256 text, client_id uuid,
                 caller uuid, caller_view text, members_prepare boolean)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
  SELECT d.id, o.code, d.version, d.storage_path, d.sha256, d.client_id, who.uid, who.caller_view,
         c.nexo_access AND c.members_prepare
    FROM admin.dataset d
    JOIN admin."order" o ON o.id = d.order_id
    JOIN admin.client c ON c.id = d.client_id
    CROSS JOIN LATERAL (
      SELECT auth.uid() AS uid,
             CASE WHEN admin.is_lab_staff(auth.uid()) THEN 'staff'
                  WHEN c.nexo_access AND admin.is_client_member(auth.uid(), d.client_id) THEN 'client' END AS caller_view
    ) who
   WHERE d.id = p_dataset_id
     AND d.status = 'released'
     AND d.archived_at IS NULL
     AND o.archived_at IS NULL
     AND who.uid IS NOT NULL
     AND who.caller_view IS NOT NULL
     AND (who.caller_view = 'staff' OR admin.is_pseudonymised_version(d.id))
  UNION ALL
  SELECT sd.id, s.code, sd.version, sd.storage_path, sd.sha256, sd.client_id, who.uid, who.caller_view,
         c.nexo_access AND c.members_prepare
    FROM admin.study_dataset sd
    JOIN admin.study s ON s.id = sd.study_id
    JOIN admin.client c ON c.id = sd.client_id
    CROSS JOIN LATERAL (
      SELECT auth.uid() AS uid,
             CASE WHEN admin.is_lab_staff(auth.uid()) THEN 'staff'
                  WHEN c.nexo_access AND admin.is_client_member(auth.uid(), sd.client_id) THEN 'client' END AS caller_view
    ) who
   WHERE sd.id = p_dataset_id
     AND admin.is_open_study_dataset(sd.id)
     AND s.archived_at IS NULL
     AND who.uid IS NOT NULL
     AND who.caller_view IS NOT NULL
     AND (who.caller_view = 'staff' OR admin.is_pseudonymised_version(sd.id)) $$;

-- 0024's list, plus: a client member is not offered a version without pseudonyms. Same signature: grants kept.
CREATE OR REPLACE FUNCTION admin.nexo_datasets_for_caller()
  RETURNS TABLE (dataset_id uuid, order_code text, version int, client_id uuid, client_name text, released_at timestamptz,
                 members_prepare boolean)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
  SELECT d.id, o.code, d.version, d.client_id, c.name, d.released_at, c.nexo_access AND c.members_prepare
    FROM admin.dataset d
    JOIN admin."order" o ON o.id = d.order_id
    JOIN admin.client c ON c.id = d.client_id
   WHERE d.status = 'released'
     AND d.archived_at IS NULL
     AND o.archived_at IS NULL
     AND auth.uid() IS NOT NULL
     AND (admin.is_lab_staff(auth.uid())
          OR (c.nexo_access AND admin.is_client_member(auth.uid(), d.client_id) AND admin.is_pseudonymised_version(d.id)))
   ORDER BY o.code, d.version $$;

NOTIFY pgrst, 'reload schema';
