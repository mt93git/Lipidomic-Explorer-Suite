-- Behaviour datasets (campaign "Nexo for behaviour datasets", phase P3, 2026-12-08; number 0078, after lab/main's 0066
-- to 0068, P0-ANSWERS G5.1). The contract is docs/integration/behaviour-admin.md; the workbook is
-- docs/integration/behaviour-dataset.md; the Admin's reading rules for the bridge are docs/integration/admin-atlas-bridge.md,
-- section "v1.7 behaviour". 0001-0068 are never edited. Everything here is additive: no lipid table, function, policy or
-- grant is recreated, replaced or altered (P0-ANSWERS G1); db/admin/test/behaviour_dataset.test.js compares their
-- definitions and ACLs with a database stopped before this file.
--
-- 1. Tables, lab-only, insert-only except the version's one move: admin.behaviour_dataset (one row per version of a
--    study's behaviour dataset; versions counted within behaviour only; built -> released by the one lab signature;
--    built or released -> withdrawn), admin.checked_behaviour_workbook (the server's attestation: the workbook's sha256
--    and the Storage object it read back, bound to the frozen draw-to-visit manifest and the bridge facts),
--    admin.checked_behaviour_bytes (the server's read-back of a built version's stored bytes right before a signature),
--    admin.behaviour_draw (the frozen manifest of a published version), admin.behaviour_change (what changed since the
--    previous behaviour version, by opaque draw id) and admin.behaviour_signature (the one signature of a version).
-- 2. admin.behaviour_build_snapshot: the Admin inputs of a build in one statement (lab writers).
--    admin.behaviour_recheck: the one re-check over a frozen manifest (F9) used by the attestation, publish and sign,
--    with the full identifier scan of the conditions (G5.5), identifiers embedded in a condition included
--    (admin.behaviour_condition_embeds, G8.5). It never reads admin.atlas_registry_revision.
--    admin.record_checked_behaviour_workbook and admin.record_checked_behaviour_bytes (service role),
--    admin.publish_behaviour_dataset (lab writers), admin.sign_behaviour_dataset (release signers, after the server's
--    read-back of the stored bytes; the builder may sign: F11 default, pending Gerardo), admin.withdraw_behaviour_dataset
--    (release signers). Publishing and signing first lock what the re-check reads (G5.4): the patient and sample tables
--    in SHARE mode (client-wide codes and terms), the release policy and the signer, the version, the study, the
--    manifest's rows and the Storage object.
-- 3. Storage: lab writers upload <client>/<STDnnn>/behaviour-datasets/<sha256>/behaviour-dataset-v<N>.xlsx of a live
--    study and remove such an object while no version records it; nexo_reader downloads a built or released version of
--    a live study, or any version within 5 minutes after an audited staff reopen. Signed-in users never get a link
--    (signed URL) or a listing of the behaviour folder, and never read a withdrawn version or one of an archived study
--    (G5.6; a restrictive policy beside 0006's staff read, which stays as it is).
-- 4. Nexo: own lookups beside the lipid ones (G1): admin.nexo_behaviour_dataset,
--    admin.nexo_behaviour_dataset_for_caller, admin.nexo_behaviour_datasets_for_caller, admin.nexo_behaviour_dataset_reopen,
--    with the access rules of the lipid lookups: staff see built ("not signed", released_at null) and released versions;
--    a client member sees released (signed) versions of its clients with Nexo access on, carrying members_prepare.
--    Every behaviour version is built with pseudonyms (the workbook has no other patient column).
-- 5. Bridge, Admin to Atlas (F2; the gate gbarcia/behaviour-atlas#6 is deployed): admin.atlas_expectations() rows gain the
--    key conditions (the visit's admin.visit_condition.conditions in stored order, [] when none) on top of lab/main
--    0076's definition (W3, kept by 0077: admin_exclusion, contract 1.8), every key and rule of it kept; admin.set_visit_conditions (0065's body) advances
--    admin.atlas_registry_revision when it writes a visit's conditions; and installing the projection advances the
--    revision once, so the Atlas re-reads the answer (G5.7). Same signatures, so CREATE OR REPLACE keeps their grants.
--
-- One transaction (G5.7): lab/main's deploy applies a deploy's migrations in one transaction, as the PGlite tests apply a
-- file. Run by hand, use psql -1 -v ON_ERROR_STOP=1 (db/admin/README.md). The guard below makes a run outside one
-- transaction install nothing: it then switches the session to read-only, so every later statement fails (psql without
-- ON_ERROR_STOP goes on, and still installs nothing), and no privileged function is ever visible half-installed.
-- Replay-safe (G5.7; the replay tests of 0058, 0059, 0060 and 0062 apply every later file again): tables and indexes IF
-- NOT EXISTS, triggers and this file's own functions CREATE OR REPLACE with the same bodies, this file's own policies
-- dropped if present and created again. CREATE OR REPLACE and DROP POLICY IF EXISTS name only objects 0078 itself
-- creates, plus the two bridge functions of section 5; no lipid function, table or policy is named by a CREATE OR
-- REPLACE, a DROP or an ALTER here.

SELECT set_config('lab.behaviour_0078_xact', pg_current_xact_id()::text, true);
DO $$
BEGIN
  IF current_setting('lab.behaviour_0078_xact', true) IS DISTINCT FROM pg_current_xact_id()::text THEN
    PERFORM set_config('default_transaction_read_only', 'on', false);
    RAISE WARNING '0078 must run in one transaction (psql -1 -v ON_ERROR_STOP=1): nothing is installed, and this session is now read-only';
  END IF;
END $$;

-- ---------------------------------------------------------------- 1. tables

-- The server's attestation of one built workbook (F9): written only by admin.record_checked_behaviour_workbook.
CREATE TABLE IF NOT EXISTS admin.checked_behaviour_workbook (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at               timestamptz NOT NULL DEFAULT now(),
  client_id                uuid NOT NULL REFERENCES admin.client,
  study_id                 uuid NOT NULL,
  version                  int NOT NULL CHECK (version > 0),
  sha256                   text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  size_bytes               int NOT NULL CHECK (size_bytes > 0 AND size_bytes < 83886080),
  manifest                 jsonb NOT NULL CHECK (jsonb_typeof(manifest) = 'array' AND jsonb_array_length(manifest) BETWEEN 1 AND 1000),
  manifest_sha256          text NOT NULL CHECK (manifest_sha256 ~ '^[0-9a-f]{64}$'),
  draw_count               int NOT NULL CHECK (draw_count BETWEEN 1 AND 1000),
  sample_count             int NOT NULL CHECK (sample_count BETWEEN 1 AND 1000),
  bridge_publication_id    text NOT NULL CHECK (bridge_publication_id ~ '^[0-9a-f]{32}$'),
  bridge_written_at        text NOT NULL CHECK (bridge_written_at ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$'),
  atlas_version            int NOT NULL CHECK (atlas_version >= 1),
  bridge_registry_revision bigint NOT NULL CHECK (bridge_registry_revision >= 0),
  admin_registry_revision  bigint NOT NULL,
  object_id                uuid NOT NULL,           -- storage.objects.id of the version's path, read back by the server
  checked_for              uuid NOT NULL REFERENCES auth.users,
  UNIQUE (id, client_id),
  FOREIGN KEY (study_id, client_id) REFERENCES admin.study (id, client_id),
  CHECK (bridge_registry_revision >= admin_registry_revision)
);
CREATE INDEX IF NOT EXISTS checked_behaviour_workbook_study ON admin.checked_behaviour_workbook (study_id, version);

CREATE TABLE IF NOT EXISTS admin.behaviour_dataset (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at               timestamptz NOT NULL DEFAULT now(),
  archived_at              timestamptz,
  archived_reason          text,
  client_id                uuid NOT NULL REFERENCES admin.client,
  study_id                 uuid NOT NULL,
  version                  int NOT NULL CHECK (version > 0),
  storage_path             text NOT NULL UNIQUE,
  sha256                   text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  size_bytes               int NOT NULL CHECK (size_bytes > 0 AND size_bytes < 83886080),
  draw_count               int NOT NULL CHECK (draw_count >= 1),
  sample_count             int NOT NULL CHECK (sample_count >= 1),
  attestation_id           uuid NOT NULL,
  manifest_sha256          text NOT NULL CHECK (manifest_sha256 ~ '^[0-9a-f]{64}$'),
  bridge_publication_id    text NOT NULL CHECK (bridge_publication_id ~ '^[0-9a-f]{32}$'),
  bridge_written_at        text NOT NULL CHECK (bridge_written_at ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$'),
  atlas_version            int NOT NULL CHECK (atlas_version >= 1),
  bridge_registry_revision bigint NOT NULL,
  admin_registry_revision  bigint NOT NULL,
  built_by                 uuid NOT NULL REFERENCES auth.users,
  built_at                 timestamptz NOT NULL DEFAULT now(),
  status                   text NOT NULL DEFAULT 'built' CHECK (status IN ('built', 'released', 'withdrawn')),
  released_at              timestamptz,
  released_by              uuid REFERENCES auth.users,
  UNIQUE (study_id, version),
  UNIQUE (id, client_id),
  FOREIGN KEY (study_id, client_id) REFERENCES admin.study (id, client_id),
  FOREIGN KEY (attestation_id, client_id) REFERENCES admin.checked_behaviour_workbook (id, client_id),
  CHECK ((archived_at IS NULL) = (archived_reason IS NULL)),
  CHECK ((status = 'withdrawn') = (archived_at IS NOT NULL)),
  CHECK ((released_at IS NULL) = (released_by IS NULL)),
  CHECK (status <> 'released' OR released_at IS NOT NULL),
  CHECK (status <> 'built' OR released_at IS NULL)
);
CREATE INDEX IF NOT EXISTS behaviour_dataset_study ON admin.behaviour_dataset (study_id);

-- The frozen manifest of a version: one row per Draws row (behaviour-admin.md section 2). Lab-only; never in the file.
CREATE TABLE IF NOT EXISTS admin.behaviour_draw (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at           timestamptz NOT NULL DEFAULT now(),
  client_id            uuid NOT NULL REFERENCES admin.client,
  behaviour_dataset_id uuid NOT NULL,
  draw_id              text NOT NULL CHECK (draw_id ~ '^DR[0-9]{3,}$'),
  visit_id             uuid NOT NULL,
  tube_issue           uuid NOT NULL,
  patient_id           uuid NOT NULL,
  pseudonym            text NOT NULL CHECK (pseudonym ~ '^PX-(0[1-9]|[1-9][0-9]+)$'),
  day                  int CHECK (day BETWEEN 0 AND 999),
  received_on          date,
  draw_order           int NOT NULL CHECK (draw_order >= 1),
  status               text NOT NULL CHECK (status IN ('exported', 'withheld', 'nothing')),
  "group"              text CHECK ("group" IN ('Healthy donor', 'Hospitalized control', 'Infection without sepsis', 'Severe sepsis',
                                               'Septic shock', 'Flu A', 'Diagnosis pending')),
  conditions           text[] NOT NULL CHECK (array_position(conditions, NULL) IS NULL),
  values_sha256        text NOT NULL CHECK (values_sha256 ~ '^[0-9a-f]{64}$'),
  UNIQUE (behaviour_dataset_id, draw_id),
  UNIQUE (behaviour_dataset_id, visit_id),
  FOREIGN KEY (behaviour_dataset_id, client_id) REFERENCES admin.behaviour_dataset (id, client_id),
  FOREIGN KEY (visit_id, client_id) REFERENCES admin.visit (id, client_id),
  CHECK (("group" IS NOT NULL) = (status = 'exported')),
  CHECK ((cardinality(conditions) >= 1) = (status = 'exported'))
);

-- What changed since the study's previous behaviour version (section 7), by opaque draw id only.
CREATE TABLE IF NOT EXISTS admin.behaviour_change (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at           timestamptz NOT NULL DEFAULT now(),
  client_id            uuid NOT NULL REFERENCES admin.client,
  behaviour_dataset_id uuid NOT NULL,
  change               text NOT NULL CHECK (change IN ('added', 'removed', 'group_changed', 'values_changed')),
  draw_id              text CHECK (draw_id ~ '^DR[0-9]{3,}$'),
  previous_draw_id     text CHECK (previous_draw_id ~ '^DR[0-9]{3,}$'),
  FOREIGN KEY (behaviour_dataset_id, client_id) REFERENCES admin.behaviour_dataset (id, client_id),
  CHECK ((draw_id IS NULL) = (change = 'removed')),
  CHECK ((previous_draw_id IS NULL) = (change = 'added'))
);
CREATE INDEX IF NOT EXISTS behaviour_change_version ON admin.behaviour_change (behaviour_dataset_id);

-- The one lab signature of a version (decision 2), bound to its bytes and its manifest. Never a row of admin.signature.
CREATE TABLE IF NOT EXISTS admin.behaviour_signature (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at           timestamptz NOT NULL DEFAULT now(),
  client_id            uuid NOT NULL REFERENCES admin.client,
  behaviour_dataset_id uuid NOT NULL UNIQUE,
  user_id              uuid NOT NULL REFERENCES auth.users,
  version              int NOT NULL CHECK (version > 0),
  sha256               text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  manifest_sha256      text NOT NULL CHECK (manifest_sha256 ~ '^[0-9a-f]{64}$'),
  note                 text CHECK (note IS NULL OR (note = btrim(note) AND note <> '' AND length(note) <= 500)),
  signed_at            timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (behaviour_dataset_id, client_id) REFERENCES admin.behaviour_dataset (id, client_id)
);

-- The server's read-back of a built version's stored bytes right before a signature (G5.4; ASTRA-3): written only by
-- admin.record_checked_behaviour_bytes (service role), after the server downloaded the version's object and found the
-- version's sha256; admin.sign_behaviour_dataset accepts a signature only from the signer it was made for, within ten
-- minutes, while that same Storage object is still there.
CREATE TABLE IF NOT EXISTS admin.checked_behaviour_bytes (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at           timestamptz NOT NULL DEFAULT now(),
  client_id            uuid NOT NULL REFERENCES admin.client,
  behaviour_dataset_id uuid NOT NULL,
  object_id            uuid NOT NULL,
  sha256               text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  checked_for          uuid NOT NULL REFERENCES auth.users,
  FOREIGN KEY (behaviour_dataset_id, client_id) REFERENCES admin.behaviour_dataset (id, client_id)
);
CREATE INDEX IF NOT EXISTS checked_behaviour_bytes_version ON admin.checked_behaviour_bytes (behaviour_dataset_id, checked_for);

-- A version is frozen: built -> released (released_at, released_by), built or released -> withdrawn (archived_at,
-- archived_reason); nothing else of a row ever changes.
CREATE OR REPLACE FUNCTION admin.freeze_behaviour_dataset() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, admin AS $$
BEGIN
  IF (NEW.id, NEW.created_at, NEW.client_id, NEW.study_id, NEW.version, NEW.storage_path, NEW.sha256, NEW.size_bytes, NEW.draw_count,
      NEW.sample_count, NEW.attestation_id, NEW.manifest_sha256, NEW.bridge_publication_id, NEW.bridge_written_at, NEW.atlas_version,
      NEW.bridge_registry_revision, NEW.admin_registry_revision, NEW.built_by, NEW.built_at)
     IS DISTINCT FROM
     (OLD.id, OLD.created_at, OLD.client_id, OLD.study_id, OLD.version, OLD.storage_path, OLD.sha256, OLD.size_bytes, OLD.draw_count,
      OLD.sample_count, OLD.attestation_id, OLD.manifest_sha256, OLD.bridge_publication_id, OLD.bridge_written_at, OLD.atlas_version,
      OLD.bridge_registry_revision, OLD.admin_registry_revision, OLD.built_by, OLD.built_at)
     OR NOT ((OLD.status = 'built' AND NEW.status = 'released' AND OLD.released_at IS NULL AND NEW.released_at IS NOT NULL
              AND (NEW.archived_at, NEW.archived_reason) IS NOT DISTINCT FROM (OLD.archived_at, OLD.archived_reason))
          OR (OLD.status IN ('built', 'released') AND NEW.status = 'withdrawn'
              AND (NEW.released_at, NEW.released_by) IS NOT DISTINCT FROM (OLD.released_at, OLD.released_by))) THEN
    RAISE EXCEPTION 'a behaviour dataset version is frozen: it is only signed once or withdrawn; build a new version instead'
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER frozen_version BEFORE UPDATE ON admin.behaviour_dataset FOR EACH ROW EXECUTE FUNCTION admin.freeze_behaviour_dataset();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['checked_behaviour_workbook', 'checked_behaviour_bytes', 'behaviour_draw', 'behaviour_change', 'behaviour_signature'] LOOP
    EXECUTE format('CREATE OR REPLACE TRIGGER frozen_row BEFORE UPDATE ON admin.%I FOR EACH ROW EXECUTE FUNCTION admin.refuse_row_change()', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['behaviour_dataset', 'checked_behaviour_workbook', 'checked_behaviour_bytes', 'behaviour_draw', 'behaviour_change', 'behaviour_signature'] LOOP
    EXECUTE format('CREATE OR REPLACE TRIGGER refuse_delete BEFORE DELETE ON admin.%I FOR EACH ROW EXECUTE FUNCTION admin.refuse_delete()', t);
    EXECUTE format('CREATE OR REPLACE TRIGGER refuse_truncate BEFORE TRUNCATE ON admin.%I FOR EACH STATEMENT EXECUTE FUNCTION admin.refuse_delete()', t);
    EXECUTE format('CREATE OR REPLACE TRIGGER zz_audit AFTER INSERT OR UPDATE ON admin.%I FOR EACH ROW EXECUTE FUNCTION admin.record_audit()', t);
    EXECUTE format('ALTER TABLE admin.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON admin.%I FROM PUBLIC, anon, authenticated, service_role', t);
    EXECUTE format('GRANT SELECT ON admin.%I TO authenticated', t);
  END LOOP;
END $$;
-- Lab staff of the client read the versions (as 0048's study_dataset_read); the rest is lab staff only. Client members
-- read nothing here: Nexo answers them through the definer lookups of section 4.
DROP POLICY IF EXISTS behaviour_dataset_read ON admin.behaviour_dataset;
CREATE POLICY behaviour_dataset_read ON admin.behaviour_dataset FOR SELECT TO authenticated
  USING (admin.is_lab_staff(auth.uid()) AND admin.can_read_client(client_id));
DROP POLICY IF EXISTS checked_behaviour_workbook_read ON admin.checked_behaviour_workbook;
CREATE POLICY checked_behaviour_workbook_read ON admin.checked_behaviour_workbook FOR SELECT TO authenticated USING (admin.is_lab_staff(auth.uid()));
DROP POLICY IF EXISTS checked_behaviour_bytes_read ON admin.checked_behaviour_bytes;
CREATE POLICY checked_behaviour_bytes_read ON admin.checked_behaviour_bytes FOR SELECT TO authenticated USING (admin.is_lab_staff(auth.uid()));
DROP POLICY IF EXISTS behaviour_draw_read ON admin.behaviour_draw;
CREATE POLICY behaviour_draw_read ON admin.behaviour_draw FOR SELECT TO authenticated USING (admin.is_lab_staff(auth.uid()));
DROP POLICY IF EXISTS behaviour_change_read ON admin.behaviour_change;
CREATE POLICY behaviour_change_read ON admin.behaviour_change FOR SELECT TO authenticated USING (admin.is_lab_staff(auth.uid()));
DROP POLICY IF EXISTS behaviour_signature_read ON admin.behaviour_signature;
CREATE POLICY behaviour_signature_read ON admin.behaviour_signature FOR SELECT TO authenticated USING (admin.is_lab_staff(auth.uid()));

-- ---------------------------------------------------------------- 2. path, snapshot, manifest, re-check

-- Where version N of a study's behaviour workbook lives in admin-files (the app builds the same path).
CREATE OR REPLACE FUNCTION admin.behaviour_dataset_path(p_client_id uuid, p_study_code text, p_sha256 text, p_version int) RETURNS text
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
  AS $$ SELECT p_client_id::text || '/' || p_study_code || '/behaviour-datasets/' || p_sha256 || '/behaviour-dataset-v' || p_version || '.xlsx' $$;

-- One manifest entry in its one canonical form (jsonb, whose text form is the canonical JSON the app hashes).
CREATE OR REPLACE FUNCTION admin.behaviour_manifest_entry(p_draw_id text, p_visit_id uuid, p_tube_issue uuid, p_patient_id uuid, p_pseudonym text,
                                               p_day int, p_received_on date, p_draw_order int, p_status text, p_group text,
                                               p_conditions text[], p_values_sha256 text) RETURNS jsonb
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT jsonb_build_object('draw_id', p_draw_id, 'visit_id', p_visit_id::text, 'tube_issue', p_tube_issue::text,
                            'patient_id', p_patient_id::text, 'pseudonym', p_pseudonym, 'day', p_day,
                            'received_on', to_char(p_received_on::timestamp, 'YYYY-MM-DD'), 'draw_order', p_draw_order,
                            'status', p_status, 'group', p_group, 'conditions', to_jsonb(coalesce(p_conditions, '{}'::text[])),
                            'values_sha256', p_values_sha256) $$;

-- The digest of a manifest: sha256 of the UTF-8 bytes of its canonical JSON text.
CREATE OR REPLACE FUNCTION admin.behaviour_manifest_sha256(p_manifest jsonb) RETURNS text
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
  AS $$ SELECT encode(sha256(convert_to(p_manifest::text, 'UTF8')), 'hex') $$;

-- A version's frozen manifest, rebuilt from its behaviour_draw rows (equal to the attested one, F9).
CREATE OR REPLACE FUNCTION admin.behaviour_version_manifest(p_behaviour_dataset_id uuid) RETURNS jsonb
  LANGUAGE sql STABLE SET search_path = pg_catalog, admin AS $$
  SELECT coalesce(jsonb_agg(admin.behaviour_manifest_entry(d.draw_id, d.visit_id, d.tube_issue, d.patient_id, d.pseudonym, d.day,
                                                           d.received_on, d.draw_order, d.status, d."group", d.conditions, d.values_sha256)
                            ORDER BY length(d.draw_id), d.draw_id), '[]'::jsonb)
    FROM admin.behaviour_draw d WHERE d.behaviour_dataset_id = p_behaviour_dataset_id $$;

-- The study's live orders and the visits that belong to the study through them (behaviour-admin.md section 3, study
-- inclusion): visit.order_id is a live order of the study, or a live sample of a live order of the study points at it.
-- A visit counts once whatever the number of paths.
CREATE OR REPLACE FUNCTION admin.behaviour_study_visits(p_study_id uuid) RETURNS TABLE (visit_id uuid, relation text)
  LANGUAGE sql STABLE SET search_path = pg_catalog, admin AS $$
  WITH s AS (SELECT id, client_id FROM admin.study WHERE id = p_study_id),
  live_orders AS (SELECT o.id FROM admin."order" o JOIN s ON o.study_id = s.id AND o.client_id = s.client_id WHERE o.archived_at IS NULL)
  SELECT v.id, CASE WHEN v.order_id IN (SELECT id FROM live_orders) THEN 'order' ELSE 'sample' END
    FROM admin.visit v JOIN s ON v.client_id = s.client_id
   WHERE v.order_id IN (SELECT id FROM live_orders)
      OR EXISTS (SELECT 1 FROM admin.sample sm
                  WHERE sm.visit_id = v.id AND sm.archived_at IS NULL AND sm.order_id IN (SELECT id FROM live_orders)) $$;

-- Everything the Admin contributes to one build, in one statement (one snapshot): the study, the next behaviour version,
-- the registry revision, the study's live visits with a token (eligibility fields and registered conditions), the
-- current pseudonyms of their patients, the client's patient codes and sample patient terms, each patient's own sample
-- terms (the allocator's inputs and the identifier checks), and every issued token (so the build tells a token of another study from a token nobody holds,
-- ASTRA3-19). Lab writers only. It writes nothing: pseudonyms are assigned before (ASTRA3-9).
CREATE OR REPLACE FUNCTION admin.behaviour_build_snapshot(p_study_id uuid) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
  SELECT jsonb_build_object(
    'study_id', s.id, 'client_id', s.client_id, 'study_code', s.code, 'study_archived', s.archived_at IS NOT NULL,
    'behaviour_version', (SELECT coalesce(max(b.version), 0) + 1 FROM admin.behaviour_dataset b WHERE b.study_id = s.id),
    'registry_revision', (SELECT r.revision FROM admin.atlas_registry_revision r),
    'visits', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'visit_id', v.id, 'patient_id', v.patient_id, 'day', v.day,
               'received_on', to_char(v.received_on::timestamp, 'YYYY-MM-DD'),
               'tube_token', v.tube_token, 'tube_issue', v.tube_issue, 'relation', sv.relation,
               'state', CASE WHEN 'behaviour_atlas' = ANY (v.requested_for) AND p.archived_at IS NULL AND c.archived_at IS NULL
                             THEN 'expected' ELSE 'withdrawn' END,
               'reason', CASE WHEN p.archived_at IS NOT NULL OR c.archived_at IS NOT NULL THEN 'archived'
                              WHEN NOT ('behaviour_atlas' = ANY (v.requested_for)) THEN 'request_removed' END,
               'excluded', coalesce((SELECT x.excluded FROM admin.visit_atlas_exclusion x WHERE x.visit_id = v.id ORDER BY x.seq DESC LIMIT 1), false),
               'conditions', coalesce((SELECT to_jsonb(vc.conditions) FROM admin.visit_condition vc WHERE vc.visit_id = v.id), '[]'::jsonb))
             ORDER BY v.id)
        FROM admin.behaviour_study_visits(s.id) sv
        JOIN admin.visit v ON v.id = sv.visit_id
        JOIN admin.patient p ON p.id = v.patient_id
        JOIN admin.client c ON c.id = p.client_id
       WHERE v.archived_at IS NULL AND p.archived_at IS NULL AND v.tube_token IS NOT NULL), '[]'::jsonb),
    'patients', coalesce((
      SELECT jsonb_agg(jsonb_build_object('patient_id', p.id, 'code', p.code, 'pseudonym', cp.pseudonym) ORDER BY p.created_at, p.id)
        FROM admin.patient p LEFT JOIN admin.client_pseudonym cp ON cp.client_id = p.client_id AND cp.patient_id = p.id
       WHERE p.client_id = s.client_id), '[]'::jsonb),
    -- Each patient's own sample terms (live samples linked to one of its visits), for the allocator: one person keeps
    -- one pseudonym across lipid and behaviour (0059 Review 7; G5.5).
    'patient_terms', coalesce((
      SELECT jsonb_agg(jsonb_build_array(t.patient_id, t.term) ORDER BY t.patient_id, t.term)
        FROM (SELECT DISTINCT v.patient_id, sm.patient_term AS term
                FROM admin.sample sm JOIN admin.visit v ON v.id = sm.visit_id
               WHERE sm.client_id = s.client_id AND v.client_id = s.client_id AND sm.archived_at IS NULL AND sm.patient_term IS NOT NULL) t), '[]'::jsonb),
    'client_terms', coalesce((
      SELECT jsonb_agg(t.term ORDER BY t.term) FROM (SELECT DISTINCT sm.patient_term AS term FROM admin.sample sm
                                                      WHERE sm.client_id = s.client_id AND sm.patient_term IS NOT NULL) t), '[]'::jsonb),
    'known_tokens', coalesce((SELECT jsonb_agg(v.tube_token ORDER BY v.tube_token) FROM admin.visit v WHERE v.tube_token IS NOT NULL), '[]'::jsonb))
    FROM admin.study s
   WHERE s.id = p_study_id
     AND admin.require_lab_writer('read a behaviour build snapshot')::text = '' $$;

-- The person keys the full identifier scan reads in one condition unit (G5.5): a unit is letters, digits only (the
-- condition alphabet split on '+'), so frontends/admin src/lib/identifier-check.ts carriesCode reads in it exactly the
-- unit as one person (admin.person_key) and, when the unit is a tube label (letters and a number, then a day and a tube
-- number, as sample-label.ts LABEL_BODY), that label's person (P31D7: patient:31). The parity cases are pinned in both
-- test suites (db/admin/test/behaviour_dataset.test.js and frontends/admin/tests/behaviour-dataset-build.test.ts).
CREATE OR REPLACE FUNCTION admin.behaviour_unit_keys(p_unit text) RETURNS text[]
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, admin, pg_temp AS $$
  SELECT array_remove(ARRAY[admin.person_key(p_unit),
           (SELECT admin.person_key(m[1] || '-' || m[2])
              FROM (SELECT regexp_match(p_unit COLLATE "C",
                      '^([A-Za-z]+)[ ._-]*([0-9]+)(?:[ ._-]*(?:day|d)[ ._-]*[0-9]{1,5})?(?:[ ._-]*(?:tube|t|#)[ ._-]*[0-9]{1,3})?$', 'i') AS m) x
             WHERE m IS NOT NULL)], NULL) $$;

-- G8.5 (CANDASTRA-4): whether a condition embeds one of these identifiers (the client's patient codes and terms) inside
-- it, read as the Atlas export check reads a known code (P0-ANSWERS G4.1: after case folding the condition contains the
-- code as a literal substring, or its zero-normalised form contains the zero-normalised code; no minimum length). Both
-- sides folded the same way: NFKC, ASCII letters and digits only, lower case; the condition also without its '+' signs,
-- so it covers every unit. An identifier's forms: its folded text and, for a patient or a donor (admin.person_key
-- patient:n / donor:n), its Atlas spellings p<n>, patient<n> and donor<n>; each form and the condition compared literally
-- and zero-normalised (every run of digits without its leading zeros), any against any (fail-closed). A number alone,
-- empty or NA is no person (as the server's keysOf); Control, the fixed control word, is never read. The server's
-- conditionEmbedsIdentifier (frontends/admin src/lib/behaviour-dataset-build.ts) is the same rule; the parity cases are
-- pinned in both test suites.
CREATE OR REPLACE FUNCTION admin.behaviour_condition_embeds(p_condition text, p_texts text[]) RETURNS boolean
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, admin, pg_temp AS $$
  WITH cond AS (
    SELECT lower(regexp_replace(normalize(p_condition, NFKC) COLLATE "C", '[^A-Za-z0-9]', '', 'g')) AS folded
     WHERE p_condition IS DISTINCT FROM 'Control'
  ),
  mine AS (
    SELECT folded AS text FROM cond
    UNION SELECT regexp_replace(folded COLLATE "C", '(^|[^0-9])0+([0-9])', '\1\2', 'g') FROM cond
  ),
  ids AS (
    SELECT lower(regexp_replace(normalize(t, NFKC) COLLATE "C", '[^A-Za-z0-9]', '', 'g')) AS bare,
           regexp_match(admin.person_key(normalize(t, NFKC)) COLLATE "C", '^(patient|donor):([0-9]+)$') AS person
      FROM unnest(p_texts) AS x(t)
     WHERE btrim(coalesce(t, '')) <> '' AND btrim(t) !~* '^n/?a$'
  ),
  own AS (
    SELECT bare AS form FROM ids WHERE bare ~ '[a-z]'
    UNION SELECT 'p' || person[2] FROM ids WHERE bare ~ '[a-z]' AND person[1] = 'patient'
    UNION SELECT 'patient' || person[2] FROM ids WHERE bare ~ '[a-z]' AND person[1] = 'patient'
    UNION SELECT 'donor' || person[2] FROM ids WHERE bare ~ '[a-z]' AND person[1] = 'donor'
  ),
  forms AS (
    SELECT form FROM own
    UNION SELECT regexp_replace(form COLLATE "C", '(^|[^0-9])0+([0-9])', '\1\2', 'g') FROM own
  )
  SELECT EXISTS (SELECT 1 FROM mine, forms WHERE forms.form <> '' AND strpos(mine.text, forms.form) > 0) $$;

-- The re-check over a frozen manifest (F9; behaviour-admin.md section 3): problems as [{code, draw_id}], codes only,
-- never a text of the client; [] when none. Read now, from the current rows; never reads admin.atlas_registry_revision.
CREATE OR REPLACE FUNCTION admin.behaviour_recheck(p_manifest jsonb, p_study_id uuid) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
  WITH s AS (SELECT id, client_id FROM admin.study WHERE id = p_study_id),
  sv AS (SELECT visit_id FROM admin.behaviour_study_visits(p_study_id)),
  m AS (
    SELECT e->>'draw_id' AS draw_id, (e->>'visit_id')::uuid AS visit_id, lower(e->>'tube_issue') AS tube_issue,
           (e->>'patient_id')::uuid AS patient_id, e->>'pseudonym' AS pseudonym, (e->>'day')::int AS day, e->>'received_on' AS received_on,
           ARRAY(SELECT jsonb_array_elements_text(coalesce(e->'conditions', '[]'::jsonb))) AS conditions
      FROM jsonb_array_elements(p_manifest) AS x(e)
  ),
  per AS (
    SELECT m.*, v.id IS NOT NULL AS found, v.archived_at AS v_archived, v.client_id AS v_client, v.requested_for,
           v.tube_issue AS v_issue, v.patient_id AS v_patient, v.day AS v_day, to_char(v.received_on::timestamp, 'YYYY-MM-DD') AS v_received,
           p.archived_at AS p_archived, c.archived_at AS c_archived,
           v.id IN (SELECT sv.visit_id FROM sv) AS in_study,
           coalesce((SELECT x.excluded FROM admin.visit_atlas_exclusion x WHERE x.visit_id = v.id ORDER BY x.seq DESC LIMIT 1), false) AS excluded,
           (SELECT cp.pseudonym FROM admin.client_pseudonym cp JOIN s ON cp.client_id = s.client_id WHERE cp.patient_id = m.patient_id) AS current_pseudonym
      FROM m
      LEFT JOIN admin.visit v ON v.id = m.visit_id
      LEFT JOIN admin.patient p ON p.id = v.patient_id
      LEFT JOIN admin.client c ON c.id = p.client_id
  ),
  -- The client's own texts (patient codes, archived ones too, and sample patient terms), as 0059's collision check reads them.
  texts AS (
    SELECT p.code AS text FROM admin.patient p JOIN s ON p.client_id = s.client_id
    UNION
    SELECT sm.patient_term FROM admin.sample sm JOIN s ON sm.client_id = s.client_id WHERE sm.patient_term IS NOT NULL
  ),
  spelled AS (SELECT DISTINCT admin.pseudonym_number_in(t.text) AS n FROM texts t),
  keys AS (
    SELECT DISTINCT admin.person_key(t.text) AS person, regexp_replace(lower(t.text), '[^a-z0-9]', '', 'g') AS bare FROM texts t
  ),
  -- G8.5 (CANDASTRA-4): each distinct condition of the manifest once, against every code and term of the client.
  embedded AS (
    SELECT l.label FROM (SELECT DISTINCT c.label FROM per, unnest(per.conditions) AS c(label)) l
     WHERE admin.behaviour_condition_embeds(l.label, ARRAY(SELECT t.text FROM texts t))
  ),
  units AS (
    SELECT DISTINCT per.draw_id, u.unit
      FROM per, unnest(per.conditions) AS c(label),
           LATERAL unnest(ARRAY[c.label, replace(c.label, '+', '')] || string_to_array(c.label, '+')) AS u(unit)
     WHERE u.unit <> ''
  ),
  problems AS (
    SELECT draw_id, 'visit_missing' AS code FROM per WHERE NOT found
    UNION ALL SELECT draw_id, 'visit_archived' FROM per WHERE found AND v_archived IS NOT NULL
    UNION ALL SELECT draw_id, 'not_in_study' FROM per WHERE found AND NOT in_study
    UNION ALL SELECT draw_id, 'request_withdrawn' FROM per WHERE found AND NOT ('behaviour_atlas' = ANY (requested_for))
    UNION ALL SELECT draw_id, 'patient_archived' FROM per WHERE found AND p_archived IS NOT NULL
    UNION ALL SELECT draw_id, 'client_archived' FROM per WHERE found AND c_archived IS NOT NULL
    UNION ALL SELECT draw_id, 'excluded' FROM per WHERE found AND excluded
    UNION ALL SELECT draw_id, 'facts_changed' FROM per
     WHERE found AND (lower(v_issue::text) IS DISTINCT FROM tube_issue OR v_patient IS DISTINCT FROM patient_id
                      OR v_day IS DISTINCT FROM day OR v_received IS DISTINCT FROM received_on)
    UNION ALL SELECT draw_id, 'pseudonym_changed' FROM per WHERE current_pseudonym IS DISTINCT FROM pseudonym
    UNION ALL SELECT draw_id, 'pseudonym_collision' FROM per
     WHERE EXISTS (SELECT 1 FROM spelled sp WHERE sp.n IS NOT NULL AND sp.n = admin.pseudonym_number_in(per.pseudonym))
    UNION ALL SELECT u.draw_id, 'condition_code' FROM units u
     WHERE EXISTS (SELECT 1 FROM keys k WHERE (k.person IS NOT NULL AND k.person = ANY (admin.behaviour_unit_keys(u.unit)))
                                           OR (k.bare <> '' AND k.bare = lower(u.unit)))
    UNION ALL SELECT per.draw_id, 'condition_code' FROM per WHERE per.conditions && ARRAY(SELECT e.label FROM embedded e)
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('code', q.code, 'draw_id', q.draw_id) ORDER BY length(q.draw_id), q.draw_id, q.code), '[]'::jsonb)
    FROM (SELECT DISTINCT draw_id, code FROM problems) q $$;

-- The locks that serialise a publish or a signature with every change the re-check reads (ASTRA3-8; G5.4): the patient
-- and sample tables in SHARE mode, so no patient code or sample term of the client (or any visit link of a sample)
-- changes or appears until this transaction ends (the client-wide collision and identifier checks read them all; a
-- writer of either table waits, and they hold such locks only for one statement or one short transaction); then the
-- client (pseudonym assignment and archiving write it), its patients then its visits in id order (the order every
-- visit writer takes, 0051's lock_atlas_visit, 0055), the study's orders and the samples that point at the visits.
-- The callers take the table locks before any row lock of theirs (admin.lock_behaviour_tables), so a writer that
-- already holds a row of the patient or sample table is waited for, never deadlocked with.
CREATE OR REPLACE FUNCTION admin.lock_behaviour_tables() RETURNS void
  LANGUAGE plpgsql SET search_path = pg_catalog, admin, pg_temp AS $$
BEGIN
  LOCK TABLE admin.patient, admin.sample IN SHARE MODE;
END $$;
CREATE OR REPLACE FUNCTION admin.lock_behaviour_manifest(p_client_id uuid, p_study_id uuid, p_manifest jsonb) RETURNS void
  LANGUAGE plpgsql SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE v_visits uuid[];
BEGIN
  PERFORM admin.lock_behaviour_tables();
  v_visits := ARRAY(SELECT (e->>'visit_id')::uuid FROM jsonb_array_elements(p_manifest) AS x(e));
  PERFORM FROM admin.client WHERE id = p_client_id FOR SHARE;
  PERFORM FROM admin.patient WHERE id IN (SELECT patient_id FROM admin.visit WHERE id = ANY (v_visits)) ORDER BY id FOR SHARE;
  PERFORM FROM admin.visit WHERE id = ANY (v_visits) ORDER BY id FOR UPDATE;
  PERFORM FROM admin."order" WHERE study_id = p_study_id ORDER BY id FOR SHARE;
  PERFORM FROM admin.sample WHERE visit_id = ANY (v_visits) ORDER BY id FOR SHARE;
END $$;

-- The Storage object a version's bytes live in, still the one the server read back (its storage.objects id), locked
-- until the transaction ends so it cannot be removed meanwhile (SOL-12, ASTRA-3). False when it is gone or replaced.
CREATE OR REPLACE FUNCTION admin.lock_behaviour_object(p_path text, p_object_id uuid) RETURNS boolean
  LANGUAGE plpgsql SET search_path = pg_catalog, admin, pg_temp AS $$
BEGIN
  PERFORM FROM storage.objects o WHERE o.bucket_id = 'admin-files' AND o.name = p_path AND o.id = p_object_id FOR SHARE;
  RETURN FOUND;
END $$;

-- The one message of a refused publish or signature: codes and opaque draw ids only.
CREATE OR REPLACE FUNCTION admin.raise_behaviour_problems(p_problems jsonb) RETURNS void
  LANGUAGE plpgsql SET search_path = pg_catalog, admin, pg_temp AS $$
BEGIN
  IF jsonb_array_length(p_problems) > 0 THEN
    RAISE EXCEPTION 'the study changed since this version was built; build it again'
      USING ERRCODE = 'BH409',
            DETAIL = (SELECT string_agg((q->>'draw_id') || ':' || (q->>'code'), ', ') FROM jsonb_array_elements(p_problems) AS x(q));
  END IF;
END $$;

-- ---------------------------------------------------------------- 3. attest, publish, sign, withdraw

-- The server's record, made with the service role after it built the workbook, uploaded it and read it back with the same
-- sha256, for p_user (the lab writer it built it for). The object at the version's path must exist; its storage.objects id
-- is bound to the attestation, and publishing and signing accept only that same object (SOL-12, ASTRA-3). p_manifest: the frozen manifest, one entry per Draws row in Draws
-- order, each exactly in admin.behaviour_manifest_entry's form. p_bridge: {publication_id, written_at, atlas_version,
-- bridge_registry_revision, admin_registry_revision}. Re-checks the manifest first (F9).
CREATE OR REPLACE FUNCTION admin.record_checked_behaviour_workbook(p_user uuid, p_study_id uuid, p_version int, p_sha256 text, p_size_bytes int,
                                                        p_manifest jsonb, p_bridge jsonb) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE s admin.study; v_bad int; v_problems jsonb; v_id uuid; v_samples int; v_admin_rev bigint; v_bridge_rev bigint; v_object uuid;
BEGIN
  IF coalesce(admin.lab_role(p_user) IN ('owner', 'admin', 'operator'), false) IS NOT TRUE THEN
    RAISE EXCEPTION 'a checked behaviour workbook is recorded for a lab writer only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO s FROM admin.study WHERE id = p_study_id AND archived_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'study not found or archived' USING ERRCODE = 'no_data_found'; END IF;
  IF p_version IS NULL OR p_version < 1 OR p_sha256 IS NULL OR p_sha256 !~ '^[0-9a-f]{64}$' OR p_size_bytes IS NULL THEN
    RAISE EXCEPTION 'a version, a SHA-256 and a size are required' USING ERRCODE = '22023';
  END IF;
  IF p_manifest IS NULL OR jsonb_typeof(p_manifest) <> 'array' OR jsonb_array_length(p_manifest) = 0 THEN
    RAISE EXCEPTION 'the manifest must list every draw of the workbook' USING ERRCODE = '22023';
  END IF;
  BEGIN
    SELECT count(*) INTO v_bad
      FROM jsonb_array_elements(p_manifest) WITH ORDINALITY AS x(e, n)
     WHERE jsonb_typeof(e) <> 'object'
        OR e IS DISTINCT FROM admin.behaviour_manifest_entry(e->>'draw_id', (e->>'visit_id')::uuid, (e->>'tube_issue')::uuid,
             (e->>'patient_id')::uuid, e->>'pseudonym', (e->>'day')::int, (e->>'received_on')::date, (e->>'draw_order')::int,
             e->>'status', e->>'group', ARRAY(SELECT jsonb_array_elements_text(e->'conditions')), e->>'values_sha256')
        OR e->>'draw_id' IS DISTINCT FROM 'DR' || CASE WHEN n < 1000 THEN lpad(n::text, 3, '0') ELSE n::text END
        OR coalesce(e->>'pseudonym', '') !~ '^PX-(0[1-9]|[1-9][0-9]+)$'
        OR coalesce(e->>'values_sha256', '') !~ '^[0-9a-f]{64}$'
        OR e->>'status' IS NULL OR e->>'status' NOT IN ('exported', 'withheld', 'nothing')
        OR (e->>'group' IS NULL) <> (e->>'status' <> 'exported')
        OR (jsonb_array_length(e->'conditions') >= 1) <> (e->>'status' = 'exported')
        OR NOT ((e->>'day') IS NULL OR (e->>'day')::int BETWEEN 0 AND 999)
        OR (e->>'draw_order')::int < 1
        OR (SELECT count(DISTINCT c) FROM jsonb_array_elements_text(e->'conditions') AS y(c)) <> jsonb_array_length(e->'conditions');
  EXCEPTION WHEN others THEN
    RAISE EXCEPTION 'the manifest is malformed' USING ERRCODE = '22023';
  END;
  IF v_bad > 0 OR (SELECT count(DISTINCT e->>'visit_id') FROM jsonb_array_elements(p_manifest) AS x(e)) <> jsonb_array_length(p_manifest) THEN
    RAISE EXCEPTION 'the manifest is malformed (% entries)', v_bad USING ERRCODE = '22023';
  END IF;
  SELECT coalesce(sum(jsonb_array_length(e->'conditions')), 0) INTO v_samples FROM jsonb_array_elements(p_manifest) AS x(e);
  IF p_bridge IS NULL OR jsonb_typeof(p_bridge) <> 'object' OR jsonb_typeof(p_bridge->'bridge_registry_revision') <> 'number'
     OR jsonb_typeof(p_bridge->'admin_registry_revision') <> 'number' OR jsonb_typeof(p_bridge->'atlas_version') <> 'number' THEN
    RAISE EXCEPTION 'the bridge facts are required' USING ERRCODE = '22023';
  END IF;
  v_admin_rev := (p_bridge->>'admin_registry_revision')::bigint;
  v_bridge_rev := (p_bridge->>'bridge_registry_revision')::bigint;
  -- The build-time freshness gate (section 5), recorded here and never compared again.
  IF v_bridge_rev < v_admin_rev OR v_admin_rev > (SELECT r.revision FROM admin.atlas_registry_revision r) THEN
    RAISE EXCEPTION 'The Atlas has not read the latest registry yet; try again in a few minutes' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  SELECT o.id INTO v_object FROM storage.objects o
   WHERE o.bucket_id = 'admin-files' AND o.name = admin.behaviour_dataset_path(s.client_id, s.code, p_sha256, p_version);
  IF v_object IS NULL THEN
    RAISE EXCEPTION 'the workbook is not stored at its path; build it again' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  v_problems := admin.behaviour_recheck(p_manifest, s.id);
  PERFORM admin.raise_behaviour_problems(v_problems);
  INSERT INTO admin.checked_behaviour_workbook (client_id, study_id, version, sha256, size_bytes, manifest, manifest_sha256, draw_count,
                                                sample_count, bridge_publication_id, bridge_written_at, atlas_version,
                                                bridge_registry_revision, admin_registry_revision, object_id, checked_for)
  VALUES (s.client_id, s.id, p_version, p_sha256, p_size_bytes, p_manifest, admin.behaviour_manifest_sha256(p_manifest),
          jsonb_array_length(p_manifest), v_samples, p_bridge->>'publication_id', p_bridge->>'written_at',
          (p_bridge->>'atlas_version')::int, v_bridge_rev, v_admin_rev, v_object, p_user)
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

-- Publish (built, not yet visible to clients). The caller passes no manifest, bridge facts or counts: they are copied
-- from the attestation of this study, version, sha256 and caller (ASTRA3-1); any problem of the re-check refuses it.
CREATE OR REPLACE FUNCTION admin.publish_behaviour_dataset(p_study_id uuid, p_expected_version int, p_sha256 text) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE s admin.study; next_version int; w admin.checked_behaviour_workbook; prev admin.behaviour_dataset; new_id uuid;
BEGIN
  PERFORM admin.require_lab_writer('publish behaviour datasets');
  PERFORM admin.lock_behaviour_tables(); -- before any row lock (G5.4)
  SELECT * INTO s FROM admin.study WHERE id = p_study_id FOR UPDATE; -- one publish per study at a time
  IF NOT FOUND THEN RAISE EXCEPTION 'study % not found', p_study_id USING ERRCODE = 'no_data_found'; END IF;
  IF s.archived_at IS NOT NULL THEN RAISE EXCEPTION 'study % is archived', s.code USING ERRCODE = 'object_not_in_prerequisite_state'; END IF;
  SELECT coalesce(max(version), 0) + 1 INTO next_version FROM admin.behaviour_dataset WHERE study_id = s.id;
  IF p_expected_version IS DISTINCT FROM next_version THEN
    RAISE EXCEPTION 'behaviour version % of % was taken by another publish; build it again as v%', p_expected_version, s.code, next_version
      USING ERRCODE = 'PT409';
  END IF;
  IF p_sha256 IS NULL OR p_sha256 !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'p_sha256 must be a SHA-256' USING ERRCODE = '22023'; END IF;
  SELECT * INTO w FROM admin.checked_behaviour_workbook
   WHERE study_id = s.id AND version = next_version AND sha256 = p_sha256 AND checked_for = auth.uid()
   ORDER BY created_at DESC, id DESC LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'this behaviour workbook was not built and checked by the Admin server; build it from Admin'
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  PERFORM admin.lock_behaviour_manifest(s.client_id, s.id, w.manifest);
  IF NOT admin.lock_behaviour_object(admin.behaviour_dataset_path(s.client_id, s.code, w.sha256, next_version), w.object_id) THEN
    RAISE EXCEPTION 'the stored workbook is gone or was replaced since it was checked; build it again'
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  PERFORM admin.raise_behaviour_problems(admin.behaviour_recheck(w.manifest, s.id));

  INSERT INTO admin.behaviour_dataset (client_id, study_id, version, storage_path, sha256, size_bytes, draw_count, sample_count, attestation_id,
                                       manifest_sha256, bridge_publication_id, bridge_written_at, atlas_version, bridge_registry_revision,
                                       admin_registry_revision, built_by)
  VALUES (s.client_id, s.id, next_version, admin.behaviour_dataset_path(s.client_id, s.code, w.sha256, next_version), w.sha256, w.size_bytes,
          w.draw_count, w.sample_count, w.id, w.manifest_sha256, w.bridge_publication_id, w.bridge_written_at, w.atlas_version,
          w.bridge_registry_revision, w.admin_registry_revision, auth.uid())
  RETURNING id INTO new_id;
  INSERT INTO admin.behaviour_draw (client_id, behaviour_dataset_id, draw_id, visit_id, tube_issue, patient_id, pseudonym, day, received_on,
                                    draw_order, status, "group", conditions, values_sha256)
  SELECT s.client_id, new_id, e->>'draw_id', (e->>'visit_id')::uuid, (e->>'tube_issue')::uuid, (e->>'patient_id')::uuid, e->>'pseudonym',
         (e->>'day')::int, (e->>'received_on')::date, (e->>'draw_order')::int, e->>'status', e->>'group',
         ARRAY(SELECT jsonb_array_elements_text(e->'conditions')), e->>'values_sha256'
    FROM jsonb_array_elements(w.manifest) AS x(e);
  IF admin.behaviour_manifest_sha256(admin.behaviour_version_manifest(new_id)) IS DISTINCT FROM w.manifest_sha256 THEN
    RAISE EXCEPTION 'the stored manifest differs from the attested one' USING ERRCODE = 'internal_error';
  END IF;

  -- Section 7: against the study's previous behaviour version (the highest lower version, whatever its status), by visit.
  SELECT * INTO prev FROM admin.behaviour_dataset WHERE study_id = s.id AND version < next_version ORDER BY version DESC LIMIT 1;
  IF FOUND THEN
    INSERT INTO admin.behaviour_change (client_id, behaviour_dataset_id, change, draw_id, previous_draw_id)
    SELECT s.client_id, new_id, ch.change, ch.draw_id, ch.previous_draw_id
      FROM (
        SELECT 'added' AS change, n.draw_id, NULL::text AS previous_draw_id, length(n.draw_id) AS l, n.draw_id AS k
          FROM admin.behaviour_draw n
         WHERE n.behaviour_dataset_id = new_id
           AND NOT EXISTS (SELECT 1 FROM admin.behaviour_draw o WHERE o.behaviour_dataset_id = prev.id AND o.visit_id = n.visit_id)
        UNION ALL
        SELECT 'removed', NULL, o.draw_id, length(o.draw_id), o.draw_id
          FROM admin.behaviour_draw o
         WHERE o.behaviour_dataset_id = prev.id
           AND NOT EXISTS (SELECT 1 FROM admin.behaviour_draw n WHERE n.behaviour_dataset_id = new_id AND n.visit_id = o.visit_id)
        UNION ALL
        SELECT CASE WHEN (n."group", n.status) IS DISTINCT FROM (o."group", o.status) THEN 'group_changed'
                    WHEN n.values_sha256 <> o.values_sha256 THEN 'values_changed' END,
               n.draw_id, o.draw_id, length(n.draw_id), n.draw_id
          FROM admin.behaviour_draw n
          JOIN admin.behaviour_draw o ON o.behaviour_dataset_id = prev.id AND o.visit_id = n.visit_id
         WHERE n.behaviour_dataset_id = new_id
      ) ch
     WHERE ch.change IS NOT NULL
     ORDER BY ch.l, ch.k, ch.change;
  END IF;
  RETURN new_id;
END $$;

-- The server's read-back of a built version's bytes before a signature (G5.4), made with the service role for p_user
-- (the signer it is for) after it downloaded the version's object and found exactly the version's sha256. The version
-- must be built, of a live study, and its object the attested one.
CREATE OR REPLACE FUNCTION admin.record_checked_behaviour_bytes(p_user uuid, p_behaviour_dataset_id uuid, p_sha256 text) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE b admin.behaviour_dataset; w admin.checked_behaviour_workbook; v_id uuid;
BEGIN
  IF p_user IS NULL OR NOT admin.is_release_signer(p_user) THEN
    RAISE EXCEPTION 'a read-back before signing is recorded for an eligible release signer only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO b FROM admin.behaviour_dataset WHERE id = p_behaviour_dataset_id;
  IF NOT FOUND OR b.status <> 'built' THEN
    RAISE EXCEPTION 'this behaviour dataset version can no longer be signed' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF p_sha256 IS DISTINCT FROM b.sha256 THEN
    RAISE EXCEPTION 'the stored workbook does not match the digest recorded when it was built' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO w FROM admin.checked_behaviour_workbook WHERE id = b.attestation_id;
  IF NOT admin.lock_behaviour_object(b.storage_path, w.object_id) THEN
    RAISE EXCEPTION 'the stored workbook is gone or was replaced since it was checked; build a new version'
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  INSERT INTO admin.checked_behaviour_bytes (client_id, behaviour_dataset_id, object_id, sha256, checked_for)
  VALUES (b.client_id, b.id, w.object_id, b.sha256, p_user)
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

-- The one lab signature (decisions 2 and 3; F9, F11; G5.4): an eligible release signer under the current policy (the
-- lipid minimum is neither read nor changed), the version built and its study live, the stored bytes read back by the
-- server for this signer within ten minutes and the Storage object still the attested one, and the re-check over the
-- version's frozen manifest read now. First it locks what those checks read (the patient and sample tables, the
-- release policy and the signer's staff row, the version, the study, the manifest's rows and the object), so a
-- concurrent privacy change, archive or revocation either commits before and is seen, or waits until the signature is
-- in. The signature and the client visibility (status released) in one transaction.
-- F11 default, pending Gerardo: the builder may sign (if decided otherwise, add auth.uid() <> built_by here).
CREATE OR REPLACE FUNCTION admin.sign_behaviour_dataset(p_behaviour_dataset_id uuid, p_sha256 text, p_note text) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE b admin.behaviour_dataset; s admin.study; w admin.checked_behaviour_workbook; v_manifest jsonb; sid uuid;
BEGIN
  PERFORM admin.lock_behaviour_tables();
  PERFORM FROM admin.release_policy WHERE archived_at IS NULL FOR SHARE;
  PERFORM FROM admin.lab_staff WHERE user_id = auth.uid() FOR SHARE;
  IF NOT admin.is_release_signer(auth.uid()) THEN
    RAISE EXCEPTION 'you are not an eligible release signer under the current policy' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO b FROM admin.behaviour_dataset WHERE id = p_behaviour_dataset_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'behaviour dataset % not found', p_behaviour_dataset_id USING ERRCODE = 'no_data_found'; END IF;
  IF b.status <> 'built' THEN
    RAISE EXCEPTION 'this behaviour dataset version is %; it can no longer be signed', b.status USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  SELECT * INTO s FROM admin.study WHERE id = b.study_id FOR SHARE;
  IF s.archived_at IS NOT NULL THEN RAISE EXCEPTION 'study % is archived', s.code USING ERRCODE = 'object_not_in_prerequisite_state'; END IF;
  IF p_sha256 IS DISTINCT FROM b.sha256 THEN
    RAISE EXCEPTION 'the workbook shown is not the one of this version; reload and sign again' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO w FROM admin.checked_behaviour_workbook WHERE id = b.attestation_id;
  IF NOT EXISTS (SELECT 1 FROM admin.checked_behaviour_bytes k
                  WHERE k.behaviour_dataset_id = b.id AND k.checked_for = auth.uid() AND k.sha256 = b.sha256
                    AND k.object_id = w.object_id AND k.created_at >= now() - interval '10 minutes') THEN
    RAISE EXCEPTION 'the stored workbook was not read back by the Admin server for this signature; sign it from Admin'
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF NOT admin.lock_behaviour_object(b.storage_path, w.object_id) THEN
    RAISE EXCEPTION 'the stored workbook is gone or was replaced since it was checked; build a new version'
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  v_manifest := admin.behaviour_version_manifest(b.id);
  IF admin.behaviour_manifest_sha256(v_manifest) IS DISTINCT FROM b.manifest_sha256 THEN
    RAISE EXCEPTION 'the frozen manifest of this version does not match its attestation' USING ERRCODE = 'internal_error';
  END IF;
  PERFORM admin.lock_behaviour_manifest(b.client_id, b.study_id, v_manifest);
  PERFORM admin.raise_behaviour_problems(admin.behaviour_recheck(v_manifest, b.study_id));
  INSERT INTO admin.behaviour_signature (client_id, behaviour_dataset_id, user_id, version, sha256, manifest_sha256, note)
  VALUES (b.client_id, b.id, auth.uid(), b.version, b.sha256, b.manifest_sha256, nullif(btrim(p_note), ''))
  RETURNING id INTO sid;
  UPDATE admin.behaviour_dataset SET status = 'released', released_at = now(), released_by = auth.uid() WHERE id = b.id;
  RETURN sid;
END $$;

CREATE OR REPLACE FUNCTION admin.withdraw_behaviour_dataset(p_behaviour_dataset_id uuid, p_reason text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE b admin.behaviour_dataset;
BEGIN
  IF NOT admin.is_release_signer(auth.uid()) THEN
    RAISE EXCEPTION 'you are not an eligible release signer under the current policy' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF coalesce(btrim(p_reason), '') = '' THEN RAISE EXCEPTION 'withdrawing a behaviour dataset needs a reason' USING ERRCODE = '22023'; END IF;
  SELECT * INTO b FROM admin.behaviour_dataset WHERE id = p_behaviour_dataset_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'behaviour dataset % not found', p_behaviour_dataset_id USING ERRCODE = 'no_data_found'; END IF;
  IF b.status = 'withdrawn' THEN RAISE EXCEPTION 'this behaviour dataset version is already withdrawn' USING ERRCODE = 'object_not_in_prerequisite_state'; END IF;
  UPDATE admin.behaviour_dataset SET status = 'withdrawn', archived_at = now(), archived_reason = btrim(p_reason) WHERE id = b.id;
END $$;

-- ---------------------------------------------------------------- 4. admin-files

-- <client_id>/<STDnnn>/behaviour-datasets/<sha256>/behaviour-dataset-v<N>.xlsx of a live study of that client.
CREATE OR REPLACE FUNCTION admin.is_behaviour_files_path(p_name text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin
  AS $$ SELECT coalesce(p_name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/STD[0-9]{3,}/behaviour-datasets/[0-9a-f]{64}/behaviour-dataset-v[1-9][0-9]{0,5}\.xlsx$', false)
              AND EXISTS (SELECT 1 FROM admin.study s
                           WHERE s.client_id::text = split_part(p_name, '/', 1) AND s.code = split_part(p_name, '/', 2)
                             AND s.archived_at IS NULL) $$;
-- Answers only lab writers (anyone else learns nothing), like 0048's is_referenced_study_file.
CREATE OR REPLACE FUNCTION admin.is_referenced_behaviour_file(p_name text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin
  AS $$ SELECT p_name IS NULL OR NOT admin.is_lab_writer() OR EXISTS (SELECT 1 FROM admin.behaviour_dataset WHERE storage_path = p_name) $$;

DROP POLICY IF EXISTS admin_files_behaviour_insert ON storage.objects;
CREATE POLICY admin_files_behaviour_insert ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'admin-files' AND admin.is_lab_writer() AND admin.is_behaviour_files_path(name));
DROP POLICY IF EXISTS admin_files_behaviour_orphan_delete ON storage.objects;
CREATE POLICY admin_files_behaviour_orphan_delete ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'admin-files' AND admin.is_lab_writer() AND admin.is_behaviour_files_path(name)
         AND NOT admin.is_referenced_behaviour_file(name));

-- Signed-in users and the behaviour folder (G5.6; ASTRA-2). 0006's admin_files_staff_read lets lab staff SELECT every
-- admin-files object for any Storage operation, and Storage mints a signed URL (a bearer link that outlives a
-- withdrawal) for anyone who may SELECT the object. This RESTRICTIVE policy, beside it and touching only behaviour
-- paths, takes away from signed-in users: a signed URL (storage.object.sign, storage.object.sign_many) and a listing
-- (storage.object.list) of any behaviour object, and every read of an object whose versions are all withdrawn or of an
-- archived study. What stays: the server's read-back of an upload no version records yet, and of a built or released
-- version of a live study (the sign action), with an authenticated download. Clients read behaviour versions only
-- through Nexo (nexo_reader); staff reopen a withdrawn one there, audited.
CREATE OR REPLACE FUNCTION admin.behaviour_object_readable(p_name text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
  SELECT coalesce(current_setting('storage.operation', true), '') NOT IN ('storage.object.sign', 'storage.object.sign_many', 'storage.object.list')
     AND (NOT EXISTS (SELECT 1 FROM admin.behaviour_dataset b WHERE b.storage_path = p_name)
          OR EXISTS (SELECT 1 FROM admin.behaviour_dataset b JOIN admin.study s ON s.id = b.study_id
                      WHERE b.storage_path = p_name AND b.status IN ('built', 'released') AND s.archived_at IS NULL)) $$;
DROP POLICY IF EXISTS admin_files_behaviour_signed_in_limit ON storage.objects;
CREATE POLICY admin_files_behaviour_signed_in_limit ON storage.objects AS RESTRICTIVE FOR SELECT TO authenticated
  USING (bucket_id IS DISTINCT FROM 'admin-files' OR name IS NULL OR strpos(name, '/behaviour-datasets/') = 0
         OR admin.behaviour_object_readable(name));

-- ---------------------------------------------------------------- 5. Nexo (own lookups; G1)

-- A version Nexo may open: built or released, of a live study (NEON3-15). Who may see it is decided by the caller
-- functions. Same columns as admin.nexo_dataset (0057).
CREATE OR REPLACE FUNCTION admin.nexo_behaviour_dataset(p_dataset_id uuid)
  RETURNS TABLE (dataset_id uuid, order_code text, version int, storage_path text, sha256 text, client_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
  SELECT b.id, s.code, b.version, b.storage_path, b.sha256, b.client_id
    FROM admin.behaviour_dataset b
    JOIN admin.study s ON s.id = b.study_id
   WHERE b.id = p_dataset_id
     AND b.status IN ('built', 'released')
     AND s.archived_at IS NULL $$;

-- Evaluated inside the nexo_reader storage policy below, with the caller's privileges.
CREATE OR REPLACE FUNCTION admin.is_nexo_behaviour_object(p_name text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
  SELECT EXISTS (SELECT 1 FROM admin.behaviour_dataset b JOIN admin.study s ON s.id = b.study_id
                  WHERE b.storage_path = p_name AND b.status IN ('built', 'released') AND s.archived_at IS NULL) $$;

-- The lipid caller rule (0058's admin.nexo_dataset_for_caller): staff get built and released versions; a client member
-- of a client with Nexo access gets released (signed) versions only; same columns.
CREATE OR REPLACE FUNCTION admin.nexo_behaviour_dataset_for_caller(p_dataset_id uuid)
  RETURNS TABLE (dataset_id uuid, order_code text, version int, storage_path text, sha256 text, client_id uuid,
                 caller uuid, caller_view text, members_prepare boolean)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
  SELECT b.id, s.code, b.version, b.storage_path, b.sha256, b.client_id, who.uid, who.caller_view,
         c.nexo_access AND c.members_prepare
    FROM admin.behaviour_dataset b
    JOIN admin.study s ON s.id = b.study_id
    JOIN admin.client c ON c.id = b.client_id
    CROSS JOIN LATERAL (
      SELECT auth.uid() AS uid,
             CASE WHEN admin.is_lab_staff(auth.uid()) THEN 'staff'
                  WHEN c.nexo_access AND admin.is_client_member(auth.uid(), b.client_id) THEN 'client' END AS caller_view
    ) who
   WHERE b.id = p_dataset_id
     AND b.status IN ('built', 'released')
     AND s.archived_at IS NULL
     AND who.uid IS NOT NULL
     AND who.caller_view IS NOT NULL
     AND (who.caller_view = 'staff' OR b.status = 'released') $$;

-- The list (0058's admin.nexo_datasets_for_caller shape), by study code and version: staff see built ("not signed",
-- released_at null) and released versions; a client member sees released versions of its clients with Nexo access on,
-- each carrying the effective members_prepare.
CREATE OR REPLACE FUNCTION admin.nexo_behaviour_datasets_for_caller()
  RETURNS TABLE (dataset_id uuid, order_code text, version int, client_id uuid, client_name text, released_at timestamptz,
                 members_prepare boolean)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
  SELECT b.id, s.code, b.version, b.client_id, c.name, b.released_at, c.nexo_access AND c.members_prepare
    FROM admin.behaviour_dataset b
    JOIN admin.study s ON s.id = b.study_id
    JOIN admin.client c ON c.id = b.client_id
   WHERE b.status IN ('built', 'released')
     AND s.archived_at IS NULL
     AND auth.uid() IS NOT NULL
     AND (admin.is_lab_staff(auth.uid())
          OR (b.status = 'released' AND c.nexo_access AND admin.is_client_member(auth.uid(), b.client_id)))
   ORDER BY s.code, b.version $$;

-- 0060's staff reopen for behaviour versions: any version ever built (built, released, withdrawn), staff actor only,
-- one nexo_staff_reopen audit event per answered read with kind 'behaviour'.
CREATE OR REPLACE FUNCTION admin.nexo_behaviour_dataset_reopen(p_dataset_id uuid, p_actor uuid)
  RETURNS TABLE (dataset_id uuid, order_code text, version int, storage_path text, sha256 text, client_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
DECLARE r record;
BEGIN
  IF p_dataset_id IS NULL OR p_actor IS NULL OR NOT admin.is_lab_staff(p_actor) THEN
    RETURN;
  END IF;
  SELECT b.id, s.code, b.version, b.storage_path, b.sha256, b.client_id, b.status INTO r
    FROM admin.behaviour_dataset b JOIN admin.study s ON s.id = b.study_id
   WHERE b.id = p_dataset_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  INSERT INTO admin.audit_event (actor, client_id, entity, entity_id, action, after)
    VALUES (p_actor, r.client_id, 'nexo_staff_reopen', r.id, 'INSERT',
            jsonb_build_object('kind', 'behaviour', 'version', r.version, 'status', r.status));
  dataset_id := r.id; order_code := r.code; version := r.version; storage_path := r.storage_path;
  sha256 := r.sha256; client_id := r.client_id;
  RETURN NEXT;
END $$;

CREATE OR REPLACE FUNCTION admin.is_nexo_behaviour_reopen_object(p_name text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin AS $$
  SELECT EXISTS (
    SELECT 1
      FROM admin.behaviour_dataset b
      JOIN admin.audit_event a ON a.entity = 'nexo_staff_reopen' AND a.entity_id = b.id
     WHERE b.storage_path = p_name
       AND a.created_at >= now() - interval '5 minutes'
       AND admin.is_lab_staff(a.actor)) $$;

-- Same operation filter as 0009's admin_files_nexo_read: the authenticated download, nothing else.
DROP POLICY IF EXISTS admin_files_nexo_behaviour_read ON storage.objects;
CREATE POLICY admin_files_nexo_behaviour_read ON storage.objects FOR SELECT TO nexo_reader
  USING (bucket_id = 'admin-files'
         AND current_setting('storage.operation', true) = 'storage.object.get_authenticated'
         AND admin.is_nexo_behaviour_object(name));
DROP POLICY IF EXISTS admin_files_nexo_behaviour_reopen_read ON storage.objects;
CREATE POLICY admin_files_nexo_behaviour_reopen_read ON storage.objects FOR SELECT TO nexo_reader
  USING (bucket_id = 'admin-files'
         AND current_setting('storage.operation', true) = 'storage.object.get_authenticated'
         AND admin.is_nexo_behaviour_reopen_object(name));

-- ---------------------------------------------------------------- 6. bridge, Admin to Atlas: the conditions key (F2)

-- lab/main 0076's function (W3, kept by 0077: admin_exclusion with the note only when written for the Atlas), one more
-- key per row: conditions, the visit's registered conditions in stored order ([] when none). Every key and rule of
-- 0076 is kept (G5.1). Same signature and
-- result type: CREATE OR REPLACE keeps its grants (EXECUTE to atlas_reader only).
CREATE OR REPLACE FUNCTION admin.atlas_expectations() RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
    WITH draws AS (
      SELECT v.tube_token AS token, v.tube_issue AS issue,
             CASE WHEN admin.atlas_label(p.code) IS NOT NULL
                  THEN admin.atlas_label(p.code) || coalesce('-D' || v.day, '') END AS label,
             to_char(v.received_on::timestamp, 'YYYY-MM-DD') AS received_on,
             CASE WHEN 'behaviour_atlas' = ANY(v.requested_for) AND v.archived_at IS NULL AND p.archived_at IS NULL AND c.archived_at IS NULL
                  THEN 'expected' ELSE 'withdrawn' END AS state,
             CASE WHEN v.archived_at IS NOT NULL OR p.archived_at IS NOT NULL OR c.archived_at IS NOT NULL THEN 'archived'
                  WHEN NOT ('behaviour_atlas' = ANY(v.requested_for)) THEN 'request_removed' END AS reason,
             (SELECT CASE WHEN m.excluded THEN jsonb_build_object(
                       'reason', m.reason,
                       'note', CASE WHEN m.note_for_atlas AND NOT admin.looks_like_record_number(m.note)
                                         AND NOT admin.looks_like_email_address(m.note) THEN m.note END,
                       'excluded_at', to_char(m.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')) END
                FROM admin.visit_atlas_exclusion m
               WHERE m.visit_id = v.id
               ORDER BY m.seq DESC LIMIT 1) AS admin_exclusion,
             coalesce((SELECT to_jsonb(vc.conditions) FROM admin.visit_condition vc WHERE vc.visit_id = v.id), '[]'::jsonb) AS conditions
        FROM admin.visit v
        JOIN admin.patient p ON p.id = v.patient_id
        JOIN admin.client c ON c.id = p.client_id
       WHERE v.tube_token IS NOT NULL
    )
    SELECT jsonb_build_object('revision', r.revision, 'count', snapshot.count, 'rows', snapshot.rows)
      FROM admin.atlas_registry_revision r
      CROSS JOIN (SELECT count(*) AS count, coalesce(jsonb_agg(to_jsonb(draws) ORDER BY token), '[]'::jsonb) AS rows
                    FROM draws) snapshot $$;

-- The answer changed (every row gained conditions, and registered conditions appear at once): advance the revision in
-- this same transaction, so an Atlas answer read before the install never passes the build's freshness gate as current
-- (ASTRA-8; admin-atlas-bridge.md, equal revisions give the same answer). A replay recreates the same code, so W3's
-- revision_only_on_change (0077, ASTR14) skips this UPDATE and the revision stays.
UPDATE admin.atlas_registry_revision
   SET revision = greatest(revision + 1, floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint)
 WHERE singleton;

-- 0065's function, plus: writing a visit's conditions advances the registry revision in the same transaction (the
-- Atlas reads the conditions with the revision; equal revisions keep the same answer). Nothing else changes; same
-- signature, so its grants are kept.
CREATE OR REPLACE FUNCTION admin.set_visit_conditions(p_visit_id uuid, p_conditions text[]) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE v admin.visit; v_stored text[]; v_written uuid;
BEGIN
  PERFORM admin.require_lab_writer('set a tube''s conditions');
  IF coalesce(cardinality(p_conditions), 0) = 0 THEN
    RAISE EXCEPTION 'Type at least one condition' USING ERRCODE = '22023';
  END IF;
  IF cardinality(p_conditions) > 6 THEN
    RAISE EXCEPTION 'Six conditions at most' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(p_conditions) AS c(t) WHERE char_length(t) > 30) THEN
    RAISE EXCEPTION 'A condition is 30 characters at most' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(p_conditions) AS c(t) WHERE t IS NULL OR t !~ '^[A-Za-z0-9+]+$') THEN
    RAISE EXCEPTION 'A condition is letters, digits and + only' USING ERRCODE = '22023';
  END IF;
  -- Letters, digits and + only (ASCII), so the record-number check reads them as the browser does.
  IF admin.looks_like_mrn(array_to_string(p_conditions, ' ')) OR admin.looks_like_mrn(array_to_string(p_conditions, '_')) THEN
    RAISE EXCEPTION 'The conditions must not contain a medical record number' USING ERRCODE = '22023';
  END IF;
  -- The visit after its patient, as every writer of a visit (0051).
  v := admin.lock_atlas_visit(p_visit_id);
  IF v.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'This tube is archived: its conditions cannot change' USING ERRCODE = '55000';
  END IF;
  INSERT INTO admin.visit_condition (visit_id, conditions, set_by, set_at)
  VALUES (p_visit_id, p_conditions, auth.uid(), clock_timestamp())
  ON CONFLICT (visit_id) DO NOTHING
  RETURNING visit_id INTO v_written;
  IF v_written IS NOT NULL THEN
    UPDATE admin.atlas_registry_revision
       SET revision = greatest(revision + 1, floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint)
     WHERE singleton;
  END IF;
  SELECT conditions INTO STRICT v_stored FROM admin.visit_condition WHERE visit_id = p_visit_id;
  RETURN jsonb_build_object('conditions', to_jsonb(v_stored));
END $$;

-- ---------------------------------------------------------------- grants

REVOKE EXECUTE ON FUNCTION admin.freeze_behaviour_dataset(), admin.behaviour_dataset_path(uuid, text, text, int),
  admin.behaviour_manifest_entry(text, uuid, uuid, uuid, text, int, date, int, text, text, text[], text),
  admin.behaviour_manifest_sha256(jsonb), admin.behaviour_version_manifest(uuid), admin.behaviour_study_visits(uuid),
  admin.behaviour_build_snapshot(uuid), admin.behaviour_unit_keys(text), admin.behaviour_condition_embeds(text, text[]),
  admin.behaviour_recheck(jsonb, uuid),
  admin.lock_behaviour_tables(), admin.lock_behaviour_manifest(uuid, uuid, jsonb), admin.lock_behaviour_object(text, uuid),
  admin.raise_behaviour_problems(jsonb),
  admin.record_checked_behaviour_workbook(uuid, uuid, int, text, int, jsonb, jsonb), admin.record_checked_behaviour_bytes(uuid, uuid, text),
  admin.behaviour_object_readable(text),
  admin.publish_behaviour_dataset(uuid, int, text), admin.sign_behaviour_dataset(uuid, text, text),
  admin.withdraw_behaviour_dataset(uuid, text), admin.is_behaviour_files_path(text), admin.is_referenced_behaviour_file(text),
  admin.nexo_behaviour_dataset(uuid), admin.is_nexo_behaviour_object(text), admin.nexo_behaviour_dataset_for_caller(uuid),
  admin.nexo_behaviour_datasets_for_caller(), admin.nexo_behaviour_dataset_reopen(uuid, uuid), admin.is_nexo_behaviour_reopen_object(text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.behaviour_build_snapshot(uuid), admin.publish_behaviour_dataset(uuid, int, text),
  admin.sign_behaviour_dataset(uuid, text, text), admin.withdraw_behaviour_dataset(uuid, text),
  admin.nexo_behaviour_dataset_for_caller(uuid), admin.nexo_behaviour_datasets_for_caller() TO authenticated;
-- Evaluated inside the storage policies of section 4, with the caller's privileges.
GRANT EXECUTE ON FUNCTION admin.is_behaviour_files_path(text), admin.is_referenced_behaviour_file(text) TO authenticated;
GRANT EXECUTE ON FUNCTION admin.behaviour_object_readable(text) TO authenticated;
GRANT EXECUTE ON FUNCTION admin.record_checked_behaviour_workbook(uuid, uuid, int, text, int, jsonb, jsonb),
  admin.record_checked_behaviour_bytes(uuid, uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION admin.nexo_behaviour_dataset(uuid), admin.is_nexo_behaviour_object(text),
  admin.nexo_behaviour_dataset_reopen(uuid, uuid), admin.is_nexo_behaviour_reopen_object(text) TO nexo_reader;

NOTIFY pgrst, 'reload schema';
