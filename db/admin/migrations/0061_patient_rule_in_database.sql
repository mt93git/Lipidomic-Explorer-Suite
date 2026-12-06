-- The patient naming rule and create-only inside the database (2026-12-05). 0001-0060 are never edited.
--
-- Until now the rule of a person's name (frontends/admin/src/lib/sample-label.ts: standardName, personKey) lived only in
-- the Admin app; admin.receive_tube (0051) and admin.assign_order_visits (0050) matched codes by lower(code) only, so a
-- direct RPC call or an order's PatientTerm could create a second spelling of a person (Patient-31 beside P-31), a
-- create-only reception raced its own preflight read, a legacy pick (P31 beside P-31) was rewritten to the hyphenated
-- spelling, and long bare numbers became patient codes (review of 2026-12-04, findings 1, 2, 4, 5). This migration:
--   - one client-scoped resolver (admin.person_key, admin.person_standard_code, admin.resolve_person) mirroring
--     personKey exactly: any dash, any case, spaces, underscores or dots between the parts, leading zeros; P/Patient a
--     patient and D/Donor a donor ("patient:31", "donor:24"); P-3 is not P-31; a study's prefix keeps its number as
--     written; a number alone has no kind (it is itself, never P-<n>). Both writers use it inside their transaction,
--     under the per-client lock assign_order_visits already took (hashtext('admin.patient:' || client)).
--   - admin.receive_tube gains p_patient_id with p_patient_chosen (an EXISTING person the operator CHOSE, checked
--     against the client and the text, its stored spelling never changed; an id sent without p_patient_chosen was only
--     inferred by the app, so the database resolves the text itself and refuses when it is not that person),
--     p_create_only (refused, before any visit or token, when any patient of the client has the same person key or the
--     exact code), p_request_key (a repeat with the same key returns the first answer and writes nothing) and
--     p_confirm_new (the operator confirmed a new person beside a live legacy bare number, below). The canonical
--     spelling (P-<n>, Donor-<n>) is given only to a person it CREATES. Without a choice, two live people with the key
--     are refused at write time (hint person_ambiguous) even when one is the exact code, so a person that appeared
--     after the page read the roster is never guessed (review of 2026-12-05, item 3); otherwise the client's exact
--     stored code (any case, archived included, as before 0061) is the person, then the person key. A create-only of a
--     taken person is refused (hint person_taken), so the app can offer fresh choices. Creating P-<n> or Donor-<n>
--     while a live patient of the client is stored only as the bare number <n> (any leading zeros) is refused (hint
--     person_bare_number) unless p_confirm_new (item 4). The old 8-argument calls keep working through the defaults.
--   - admin.assign_order_visits resolves each PatientTerm the same way, with the exact stored code first (as before
--     0061): existing people are linked, never renamed; new ones get the canonical spelling; an ambiguous term is left
--     unlinked (without_patient). A sample already linked to a visit whose patient its PatientTerm still names (the
--     exact code or the person key) stays on that patient: a rerun never moves it to an alias (review of 2026-12-05).
--   - every boundary that creates or links a patient refuses record-number-like text (admin.looks_like_mrn, 0050, and
--     the browser's rule admin.looks_like_record_number, 0055: NFKC, every separator removed, U+0001 included) and a
--     bare number of five digits or more after the same folding (admin.is_long_bare_number). So does the comment RPC
--     (admin.set_visit_comment, 0054; finding 9).
--   - which visits can get an Atlas token does not change: admin.guard_atlas_visit, the automatic mark, the
--     reassignment trigger, admin.is_atlas_bridge_code() and admin.atlas_expectations() are 0051's. A new Donor-<n>
--     is issued a token on request as before; a stored D-<n> is refused as before (finding 6 kept as it was).
-- Existing rows are never renamed, merged or deleted; no row is updated here. Production may hold legacy pairs of one
-- person (Patient-31 and P-31): nothing fails on them; the resolver asks for the patient id instead. No unique index on
-- the person key for that reason: the per-client advisory lock serialises the writers.
-- Running it twice is harmless.

-- ---------------------------------------------------------------- 1. the person's key (sample-label.ts)

-- String.prototype.trim: JavaScript's WhiteSpace and LineTerminator characters at both ends.
CREATE OR REPLACE FUNCTION admin.person_trim(p_text text) RETURNS text
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT regexp_replace(p_text,
    '^[\u0009-\u000D    -     　﻿]+|[\u0009-\u000D    -     　﻿]+$',
    '', 'g') $$;

-- normalise() of sample-label.ts: Unicode dashes (U+2010-U+2015, U+2212) become "-", each run of JavaScript whitespace
-- (\s) one space, then trimmed.
CREATE OR REPLACE FUNCTION admin.person_text(p_text text) RETURNS text
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT btrim(regexp_replace(regexp_replace(p_text, '[‐-―−]', '-', 'g'),
    '[\u0009-\u000D    -     　﻿]+', ' ', 'g'), ' ') $$;

-- standardName(text) without a chosen kind: P-<n> or Donor-<n> (no leading zeros) for the prefixes P, Patient, D, Donor
-- in any case; a study's code as letters (as typed), a hyphen and the number as written; NULL for record-number-like
-- text, a number alone and anything that is not ASCII letters and digits with optional space, ".", "_" or "-" between.
CREATE OR REPLACE FUNCTION admin.person_standard_code(p_text text) RETURNS text
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, admin, pg_temp AS $$
  SELECT CASE
           WHEN m IS NULL OR admin.looks_like_record_number(clean) THEN NULL
           WHEN lower(m[1]) IN ('p', 'patient') THEN 'P-' || coalesce(nullif(ltrim(m[2], '0'), ''), '0')
           WHEN lower(m[1]) IN ('d', 'donor') THEN 'Donor-' || coalesce(nullif(ltrim(m[2], '0'), ''), '0')
           ELSE m[1] || '-' || m[2]
         END
    FROM (SELECT admin.person_text(p_text) AS clean) t
   CROSS JOIN LATERAL (SELECT regexp_match(t.clean COLLATE "C", '^([A-Za-z]+)[ ._-]*([0-9]+)$') AS m) r $$;

-- personKey: "patient:<n>" / "donor:<n>" for the two kinds, else the standard code ignoring case, else the trimmed text
-- ignoring case (a number alone, "Mouse A", a stored whole code such as P31D5).
CREATE OR REPLACE FUNCTION admin.person_key(p_text text) RETURNS text
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, admin, pg_temp AS $$
  SELECT CASE
           WHEN s COLLATE "C" ~ '^P-[0-9]+$' THEN 'patient:' || substr(s, 3)
           WHEN s COLLATE "C" ~ '^Donor-[0-9]+$' THEN 'donor:' || substr(s, 7)
           WHEN s IS NOT NULL THEN lower(s COLLATE pg_c_utf8)
           ELSE lower(admin.person_trim(p_text) COLLATE pg_c_utf8)
         END
    FROM (SELECT admin.person_standard_code(p_text) AS s) x $$;

-- A bare number of five digits or more once folded as the record-number rule folds it (NFKC, every decimal digit as
-- its ASCII digit, everything that is neither a letter nor a digit removed): "00031", "12 345", full-width digits.
CREATE OR REPLACE FUNCTION admin.is_long_bare_number(p_text text) RETURNS boolean
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, admin, pg_temp AS $$
  SELECT coalesce(regexp_replace(admin.ascii_digits(p_text) COLLATE pg_c_utf8, '[^[:alpha:]0-9]+', '', 'g') ~ '^[0-9]{5,}$', false) $$;

-- Text that never creates or links a patient: record-number-like (0050's and the browser's rule) or a long bare number.
CREATE OR REPLACE FUNCTION admin.refuses_patient_code(p_text text) RETURNS boolean
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, admin, pg_temp AS $$
  SELECT admin.looks_like_mrn(p_text) OR admin.looks_like_record_number(p_text) OR admin.is_long_bare_number(p_text) $$;

-- ---------------------------------------------------------------- 2. the one resolver

-- The client's person this text names, under the per-client lock (held until commit, so two writers of one client run
-- one after the other and the second sees the first's person). exact: the client's code equal to the trimmed text
-- ignoring case (unique per client, archived included), as before 0061. p_exact_first: the exact code wins over two
-- live people with the key (order assignment, as before 0061); without it (reception) two live people with the key are
-- ambiguous even when one is the exact code. p_confirm_new: a new P-<n> or Donor-<n> may be created beside a live
-- patient stored only as the bare number <n>. outcome:
--   taken        p_create_only and the exact code or any patient of the client (live or archived) with the key exists;
--   ambiguous    two or more live patients have the key (or, none live and no exact code, two or more archived ones);
--   found        the exact code, or the one live patient;  archived  the exact code archived, or the one archived patient;
--   bare_number  nobody had it, and a live patient is stored as its bare number (person_id: that patient);
--   created      nobody had it: p_new_code was inserted;  not_a_person  nobody had it and p_new_code is NULL.
CREATE OR REPLACE FUNCTION admin.resolve_person(p_client_id uuid, p_text text, p_new_code text, p_create_only boolean,
                                                p_exact_first boolean, p_confirm_new boolean,
                                                OUT person_id uuid, OUT outcome text)
  LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE v_key text := admin.person_key(p_text); exact admin.patient; live uuid[]; archived uuid[]; bare uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('admin.patient:' || p_client_id::text));
  SELECT * INTO exact FROM admin.patient p WHERE p.client_id = p_client_id AND lower(p.code) = lower(btrim(p_text));
  live := ARRAY(SELECT p.id FROM admin.patient p
                 WHERE p.client_id = p_client_id AND p.archived_at IS NULL AND admin.person_key(p.code) = v_key ORDER BY p.id);
  archived := ARRAY(SELECT p.id FROM admin.patient p
                     WHERE p.client_id = p_client_id AND p.archived_at IS NOT NULL AND admin.person_key(p.code) = v_key ORDER BY p.id);
  IF coalesce(p_create_only, false) AND (exact.id IS NOT NULL OR cardinality(live) + cardinality(archived) > 0) THEN
    outcome := 'taken';
  ELSIF exact.id IS NOT NULL AND (coalesce(p_exact_first, false) OR cardinality(live) <= 1) THEN
    person_id := exact.id; outcome := CASE WHEN exact.archived_at IS NULL THEN 'found' ELSE 'archived' END;
  ELSIF cardinality(live) > 1 OR (cardinality(live) = 0 AND cardinality(archived) > 1) THEN
    outcome := 'ambiguous';
  ELSIF cardinality(live) = 1 THEN
    person_id := live[1]; outcome := 'found';
  ELSIF cardinality(archived) = 1 THEN
    person_id := archived[1]; outcome := 'archived';
  ELSIF p_new_code IS NULL THEN
    outcome := 'not_a_person';
  ELSE
    IF NOT coalesce(p_confirm_new, false) AND v_key COLLATE "C" ~ '^(patient|donor):[0-9]+$' THEN
      SELECT p.id INTO bare FROM admin.patient p
       WHERE p.client_id = p_client_id AND p.archived_at IS NULL AND admin.person_trim(p.code) COLLATE "C" ~ '^[0-9]+$'
         AND coalesce(nullif(ltrim(admin.person_trim(p.code), '0'), ''), '0') = split_part(v_key, ':', 2)
       ORDER BY p.id LIMIT 1;
    END IF;
    IF bare IS NOT NULL THEN
      person_id := bare; outcome := 'bare_number';
    ELSE
      INSERT INTO admin.patient (client_id, code) VALUES (p_client_id, p_new_code) RETURNING id INTO person_id;
      outcome := 'created';
    END IF;
  END IF;
END $$;

REVOKE EXECUTE ON FUNCTION admin.person_trim(text), admin.person_text(text), admin.person_standard_code(text),
  admin.person_key(text), admin.is_long_bare_number(text), admin.refuses_patient_code(text),
  admin.resolve_person(uuid, text, text, boolean, boolean, boolean) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------- 3. the reception's idempotency key

-- One row per reception that came with a key: who sent it, what it asked (a digest), and the answer it got. Written only
-- by admin.receive_tube, read by nobody else; no client data beyond the ids in the answer.
CREATE TABLE IF NOT EXISTS admin.reception_request (
  request_key uuid PRIMARY KEY,
  actor       uuid,
  fingerprint text NOT NULL,
  result      jsonb NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE admin.reception_request ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON admin.reception_request FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS refuse_delete ON admin.reception_request;
CREATE TRIGGER refuse_delete BEFORE DELETE ON admin.reception_request FOR EACH ROW EXECUTE FUNCTION admin.refuse_delete();
DROP TRIGGER IF EXISTS refuse_truncate ON admin.reception_request;
CREATE TRIGGER refuse_truncate BEFORE TRUNCATE ON admin.reception_request FOR EACH STATEMENT EXECUTE FUNCTION admin.refuse_delete();

-- ---------------------------------------------------------------- 4. admin.receive_tube

-- Five optional parameters at the end; every existing call (positional 3 to 8 arguments, or named) resolves through
-- the defaults. Returns 0051's answer.
DROP FUNCTION IF EXISTS admin.receive_tube(uuid, text, int, uuid, uuid, text[], text, date);
CREATE OR REPLACE FUNCTION admin.receive_tube(
  p_client_id uuid, p_code text, p_day int, p_order_id uuid DEFAULT NULL,
  p_requested_by uuid DEFAULT NULL, p_requested_for text[] DEFAULT '{}',
  p_partner_recipient text DEFAULT NULL, p_received_on date DEFAULT NULL,
  p_patient_id uuid DEFAULT NULL, p_create_only boolean DEFAULT false, p_request_key uuid DEFAULT NULL,
  p_patient_chosen boolean DEFAULT false, p_confirm_new boolean DEFAULT false
) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE c admin.client; o admin."order"; p admin.patient; v admin.visit; resolved record; done admin.reception_request;
        v_key text := admin.person_key(p_code); v_fingerprint text; v_patient_created boolean := false; v_visit_created boolean;
        result jsonb;
        reception_date date := coalesce(p_received_on, (clock_timestamp() AT TIME ZONE 'America/New_York')::date);
BEGIN
  PERFORM admin.require_lab_writer('receive tubes');

  -- A repeat of a reception already recorded (its answer was lost): the first answer, nothing written. The digest is of
  -- what the page asked (the person by its key, not by how the server addressed it: a retry finds the person the first
  -- call created, and may send its id).
  IF p_request_key IS NOT NULL THEN
    v_fingerprint := md5(jsonb_build_array(p_client_id, v_key, p_day, p_order_id, p_requested_by,
      to_jsonb(ARRAY(SELECT DISTINCT d FROM unnest(coalesce(p_requested_for, '{}')) AS d ORDER BY d)),
      admin.atlas_partner_recipient(p_partner_recipient), p_received_on, coalesce(p_create_only, false))::text);
    PERFORM pg_advisory_xact_lock(hashtext('admin.reception_request:' || p_request_key::text));
    SELECT * INTO done FROM admin.reception_request WHERE request_key = p_request_key;
    IF FOUND THEN
      IF done.actor IS DISTINCT FROM auth.uid() OR done.fingerprint <> v_fingerprint
         OR (p_patient_id IS NOT NULL AND p_patient_id IS DISTINCT FROM (done.result ->> 'patient_id')::uuid) THEN
        RAISE EXCEPTION 'This reception was already recorded for another tube: nothing was recorded' USING ERRCODE = '22023';
      END IF;
      RETURN done.result;
    END IF;
  END IF;

  SELECT * INTO c FROM admin.client WHERE id = p_client_id FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'client % not found', p_client_id USING ERRCODE = 'no_data_found'; END IF;
  IF c.archived_at IS NOT NULL THEN RAISE EXCEPTION 'client % is archived', c.name USING ERRCODE = 'object_not_in_prerequisite_state'; END IF;
  IF p_order_id IS NOT NULL THEN
    SELECT * INTO o FROM admin."order" WHERE id = p_order_id;
    IF NOT FOUND OR o.client_id <> c.id THEN
      RAISE EXCEPTION 'order not found for client %', c.name USING ERRCODE = 'no_data_found';
    END IF;
  END IF;
  IF admin.looks_like_mrn(p_code) OR admin.looks_like_record_number(p_code) THEN
    RAISE EXCEPTION 'Use a patient pseudonym without a medical record number' USING ERRCODE = '22023';
  END IF;
  -- The text is a person's ID by itself (letters and a number) or a stored code of the client (a whole code such as
  -- P31D5, a bare legacy number): the resolver refuses anything else (not_a_person).
  IF p_code IS NULL OR length(p_code) > 80 OR admin.is_long_bare_number(p_code) THEN
    RAISE EXCEPTION 'A patient ID is letters and a number, like Yale-012' USING ERRCODE = '22023';
  END IF;
  IF p_day IS NOT NULL AND p_day NOT BETWEEN -99999 AND 99999 THEN
    RAISE EXCEPTION 'The study day is out of range' USING ERRCODE = '22023';
  END IF;

  IF p_patient_id IS NOT NULL THEN
    IF coalesce(p_create_only, false) THEN
      RAISE EXCEPTION 'A new person cannot be a patient already chosen' USING ERRCODE = '22023';
    END IF;
    SELECT * INTO p FROM admin.patient WHERE id = p_patient_id AND client_id = c.id FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'patient not found for client %', c.name USING ERRCODE = 'no_data_found'; END IF;
    IF admin.person_key(p.code) IS DISTINCT FROM v_key THEN
      RAISE EXCEPTION 'The patient ID does not name the person chosen: nothing was recorded' USING ERRCODE = '22023';
    END IF;
  END IF;
  -- Only a person the operator chose is taken by its id; an id the app inferred from the roster it read is checked
  -- against what the database resolves now (review of 2026-12-05, item 3).
  IF p_patient_id IS NULL OR NOT coalesce(p_patient_chosen, false) THEN
    resolved := admin.resolve_person(c.id, p_code, admin.person_standard_code(p_code), p_create_only, false, p_confirm_new);
    IF resolved.outcome = 'taken' THEN
      RAISE EXCEPTION 'This person is already recorded for this client: nothing was recorded'
        USING ERRCODE = '23505', HINT = 'person_taken';
    ELSIF resolved.outcome = 'ambiguous' THEN
      RAISE EXCEPTION 'Two or more people of this client have this ID: choose which one. Nothing was recorded.'
        USING ERRCODE = '21000', HINT = 'person_ambiguous';
    ELSIF resolved.outcome = 'bare_number' THEN
      SELECT * INTO p FROM admin.patient WHERE id = resolved.person_id;
      RAISE EXCEPTION 'An existing patient is recorded only as %: choose it or confirm a new person. Nothing was recorded.', p.code
        USING ERRCODE = '21000', HINT = 'person_bare_number';
    ELSIF resolved.outcome = 'not_a_person' THEN
      RAISE EXCEPTION 'A patient ID is letters and a number, like Yale-012' USING ERRCODE = '22023';
    END IF;
    IF p_patient_id IS NOT NULL AND resolved.person_id IS DISTINCT FROM p_patient_id THEN
      RAISE EXCEPTION 'Two or more people of this client have this ID: choose which one. Nothing was recorded.'
        USING ERRCODE = '21000', HINT = 'person_ambiguous';
    END IF;
    SELECT * INTO p FROM admin.patient WHERE id = resolved.person_id FOR SHARE;
    v_patient_created := resolved.outcome = 'created';
  END IF;
  IF p.archived_at IS NOT NULL THEN RAISE EXCEPTION 'patient % is archived', p.code USING ERRCODE = 'object_not_in_prerequisite_state'; END IF;

  -- As 0051: the dated visit, or the pending one of that reception date; retried when a concurrent writer moves it.
  LOOP
    IF p_day IS NOT NULL THEN
      INSERT INTO admin.visit (client_id, patient_id, day, order_id, received_on)
        VALUES (c.id, p.id, p_day, p_order_id, reception_date)
        ON CONFLICT (patient_id, day) DO NOTHING RETURNING * INTO v;
    ELSE
      INSERT INTO admin.visit (client_id, patient_id, order_id, received_on)
        VALUES (c.id, p.id, p_order_id, reception_date)
        ON CONFLICT (patient_id, received_on) WHERE day IS NULL DO NOTHING RETURNING * INTO v;
    END IF;
    v_visit_created := FOUND;
    EXIT WHEN v_visit_created;
    IF p_day IS NOT NULL THEN
      SELECT * INTO v FROM admin.visit WHERE patient_id = p.id AND day = p_day FOR UPDATE;
    ELSE
      SELECT * INTO v FROM admin.visit
       WHERE patient_id = p.id AND day IS NULL AND received_on = reception_date FOR UPDATE;
    END IF;
    EXIT WHEN FOUND;
  END LOOP;

  IF NOT v_visit_created OR p_requested_by IS NOT NULL OR cardinality(p_requested_for) > 0 OR p_partner_recipient IS NOT NULL THEN
    v := admin.merge_visit_requests(v.id, p_requested_by, p_requested_for, p_partner_recipient);
  END IF;
  result := jsonb_build_object('patient_id', p.id, 'visit_id', v.id, 'patient_created', v_patient_created,
                               'visit_created', v_visit_created, 'tube_token', v.tube_token, 'tube_issue', v.tube_issue,
                               'received_on', v.received_on);
  IF p_request_key IS NOT NULL THEN
    INSERT INTO admin.reception_request (request_key, actor, fingerprint, result)
      VALUES (p_request_key, auth.uid(), v_fingerprint, result);
  END IF;
  RETURN result;
END $$;

REVOKE EXECUTE ON FUNCTION admin.receive_tube(uuid, text, int, uuid, uuid, text[], text, date, uuid, boolean, uuid, boolean, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.receive_tube(uuid, text, int, uuid, uuid, text[], text, date, uuid, boolean, uuid, boolean, boolean) TO authenticated;

-- ---------------------------------------------------------------- 5. admin.assign_order_visits (signature and grants kept)

CREATE OR REPLACE FUNCTION admin.assign_order_visits(p_order_id uuid) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE o admin."order"; n_patients int := 0; n_visits int; n_refused bigint; result jsonb;
        term record; resolved record; terms text[] := '{}'; people uuid[] := '{}'; t_samples uuid[]; t_people uuid[];
BEGIN
  PERFORM admin.require_lab_writer('link samples to visits');
  SELECT * INTO o FROM admin."order" WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'order % not found', p_order_id USING ERRCODE = 'no_data_found'; END IF;
  IF o.study_id IS NULL THEN RAISE EXCEPTION 'order % is not in a study', o.code USING ERRCODE = 'object_not_in_prerequisite_state'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('admin.patient:' || o.client_id::text)); -- one writer of the client's people at a time

  -- Each term the order's live samples name, once (ignoring case and the ends' spaces): the client's exact stored code
  -- first (as before 0061), else the person its key names (never renamed), else a new one with the canonical spelling
  -- (a term that is not letters and a number keeps its trimmed text, as before). Ambiguous terms stay unlinked.
  FOR term IN
    SELECT DISTINCT ON (lower(btrim(x.patient_term))) lower(btrim(x.patient_term)) AS exact, btrim(x.patient_term) AS text
      FROM admin.sample x
     WHERE x.order_id = o.id AND x.archived_at IS NULL AND nullif(btrim(x.patient_term), '') IS NOT NULL
       AND NOT admin.refuses_patient_code(x.patient_term) AND admin.visit_day(x.time_point_term) IS NOT NULL
     ORDER BY lower(btrim(x.patient_term)), x.sample_number
  LOOP
    resolved := admin.resolve_person(o.client_id, term.text, coalesce(admin.person_standard_code(term.text), term.text), false, true, true);
    IF resolved.outcome IN ('found', 'archived', 'created') THEN
      terms := terms || term.exact;
      people := people || resolved.person_id;
      IF resolved.outcome = 'created' THEN n_patients := n_patients + 1; END IF;
    END IF;
  END LOOP;

  -- Each sample's patient: the one of the visit it is already linked to while its PatientTerm still names that patient
  -- (the exact code or the person key; a rerun never moves it to an alias), else the one its term resolved to.
  SELECT coalesce(array_agg(x.id ORDER BY x.sample_number), '{}'),
         coalesce(array_agg(coalesce(cur.patient_id, m.patient_id) ORDER BY x.sample_number), '{}')
    INTO t_samples, t_people
    FROM admin.sample x
    LEFT JOIN LATERAL (SELECT v.patient_id FROM admin.visit v JOIN admin.patient p ON p.id = v.patient_id
                        WHERE v.id = x.visit_id AND (lower(p.code) = lower(btrim(x.patient_term))
                                                     OR admin.person_key(p.code) = admin.person_key(x.patient_term))) cur ON true
    LEFT JOIN unnest(terms, people) AS m(term, patient_id) ON m.term = lower(btrim(x.patient_term))
   WHERE x.order_id = o.id AND x.archived_at IS NULL AND nullif(btrim(x.patient_term), '') IS NOT NULL
     AND NOT admin.refuses_patient_code(x.patient_term) AND admin.visit_day(x.time_point_term) IS NOT NULL
     AND coalesce(cur.patient_id, m.patient_id) IS NOT NULL;

  INSERT INTO admin.visit (client_id, patient_id, day, label)
    SELECT DISTINCT ON (t.patient_id, admin.visit_day(x.time_point_term)) o.client_id, t.patient_id, admin.visit_day(x.time_point_term), admin.visit_label(x.time_point_term)
      FROM unnest(t_samples, t_people) AS t(sample_id, patient_id)
      JOIN admin.sample x ON x.id = t.sample_id
     ORDER BY t.patient_id, admin.visit_day(x.time_point_term), x.sample_number
  ON CONFLICT (patient_id, day) DO NOTHING;
  GET DIAGNOSTICS n_visits = ROW_COUNT;

  UPDATE admin.sample x SET visit_id = v.id
    FROM unnest(t_samples, t_people) AS t(sample_id, patient_id), admin.visit v
   WHERE x.id = t.sample_id
     AND v.patient_id = t.patient_id AND v.day = admin.visit_day(x.time_point_term)
     AND x.visit_id IS DISTINCT FROM v.id;

  SELECT jsonb_build_object(
    'linked', count(*) FILTER (WHERE x.visit_id IS NOT NULL),
    'visits', count(DISTINCT x.visit_id),
    'patients_created', n_patients,
    'visits_created', n_visits,
    'without_day', coalesce(jsonb_agg(jsonb_build_object('sample_code', x.sample_code, 'time_point_term', x.time_point_term) ORDER BY x.sample_number)
                      FILTER (WHERE x.visit_id IS NULL AND NOT admin.refuses_patient_code(x.patient_term)
                              AND admin.visit_day(x.time_point_term) IS NULL), '[]'),
    'without_patient', coalesce(jsonb_agg(x.sample_code ORDER BY x.sample_number)
                      FILTER (WHERE x.visit_id IS NULL AND (admin.refuses_patient_code(x.patient_term)
                              OR admin.visit_day(x.time_point_term) IS NOT NULL)), '[]')),
    count(*) FILTER (WHERE x.visit_id IS NULL AND admin.refuses_patient_code(x.patient_term))
    INTO result, n_refused
    FROM admin.sample x WHERE x.order_id = o.id AND x.archived_at IS NULL;
  IF n_refused > 0 THEN
    RAISE NOTICE 'Skipped % samples with patient codes that resemble medical record numbers', n_refused;
  END IF;
  RETURN result;
END $$;

-- ---------------------------------------------------------------- 6. finding 9: the comment RPC (signature and grants kept)

-- 0054's body; the record-number check is now also the browser's rule (admin.looks_like_record_number, 0055: every
-- separator removed, control and format characters such as U+0001 or U+200B included).
CREATE OR REPLACE FUNCTION admin.set_visit_comment(p_visit_id uuid, p_comment text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE v admin.visit; c admin.visit_comment; v_text text := nullif(btrim(p_comment), '');
BEGIN
  PERFORM admin.require_lab_writer('comment on a tube');
  IF char_length(v_text) > 280 THEN
    RAISE EXCEPTION 'A comment is 280 characters at most' USING ERRCODE = '22023';
  END IF;
  IF admin.looks_like_mrn(admin.ascii_digits(v_text)) OR admin.looks_like_record_number(v_text) THEN
    RAISE EXCEPTION 'A comment must not contain a medical record number' USING ERRCODE = '22023';
  END IF;
  -- The visit after its patient, as every writer of a visit (0051).
  v := admin.lock_atlas_visit(p_visit_id);
  IF v.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'This tube is archived: its comment cannot change' USING ERRCODE = '55000';
  END IF;
  INSERT INTO admin.visit_comment AS vc (visit_id, comment, comment_by, comment_at)
  VALUES (p_visit_id, v_text, CASE WHEN v_text IS NULL THEN NULL ELSE auth.uid() END, CASE WHEN v_text IS NULL THEN NULL ELSE clock_timestamp() END)
  ON CONFLICT (visit_id) DO UPDATE
     SET comment = EXCLUDED.comment, comment_by = EXCLUDED.comment_by, comment_at = EXCLUDED.comment_at
   WHERE vc.visit_id = EXCLUDED.visit_id
  RETURNING * INTO STRICT c;
  RETURN jsonb_build_object('comment', c.comment, 'comment_by', c.comment_by, 'comment_at', c.comment_at);
END $$;
