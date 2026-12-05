-- Two tube actions of the patient page, asked for by the people who use it (Admin UX sweep 2026-12-04, U3).
-- 0001-0054 are never edited.
--
-- 1. Exclude a tube from the Atlas, with a reason. Decided by the project owner (2026-12-04): a mark in the Admin only.
--    It lives in its own table, admin.visit_atlas_exclusion, so no admin.visit row changes: admin.atlas_expectations()
--    (0051) answers exactly the same rows and the same revision, and the token is kept. One row per exclusion and per
--    inclusion, never changed or deleted (the history), numbered 1, 2, 3... per tube (seq, unique per tube: two writers
--    extending the same history cannot both succeed): excluded, the reason (excluding only: one of a short list), a
--    required note, who and when. The current state is the row with the highest seq. The note is cleaned first
--    (admin.clean_note: zero-width, format and control characters removed, every run of Unicode whitespace one space,
--    trimmed), then it is 10 to 280 real characters and never looks like a medical record number with the browser's rule
--    (admin.looks_like_record_number, the database's copy of looksLikeRecordNumber in
--    frontends/admin/src/lib/atlas-file-name.ts). Only a tube with an Atlas request is excluded; only an excluded tube
--    is included again. Lab-only: only lab staff read it (admin.is_lab_staff, the same predicate as admin.visit_comment,
--    0054); a client member reads no row of it, not even for its own tubes. Nobody writes it directly: the app role holds
--    SELECT only, and admin.set_visit_atlas_exclusion is its only writer. The audit trail (zz_audit) keeps who did it; it
--    is read by lab staff only (0004).
-- 2. Request a tube for Lipidomics. requested_for (0051) also allows 'lipidomics'. Who asked and when are stamped by the
--    database (auth.uid(), clock_timestamp()) the first time it appears, whatever path writes it (admin.receive_tube at
--    reception, admin.request_visit_lipidomics on the patient page), and are never written by hand. The request is
--    kept: it only records the wish; registering the derived samples in an order stays in the Sample registry. The
--    Atlas reads only 'behaviour_atlas' in requested_for, so its rows do not change.
-- Writes: lab writers (admin.require_lab_writer, the roles that receive tubes), through the two functions. Every UPDATE
-- and DELETE has a WHERE clause (0052); this migration writes none itself, and the exclusion table is never updated.

-- ---------------------------------------------------------------- 1. exclusion from the Atlas

-- The text with every decimal digit read as its ASCII digit (NFKC first), for the record-number check only: the same
-- translation as admin.set_visit_comment (0054), which is left as it is. admin.looks_like_mrn itself is unchanged.
CREATE FUNCTION admin.ascii_digits(p_text text) RETURNS text
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, admin, pg_temp AS $$
  SELECT translate(normalize(p_text, NFKC), string_agg(chr(z.first + d.n), '' ORDER BY z.first, d.n), string_agg(d.n::text, '' ORDER BY z.first, d.n))
    FROM (SELECT ('x' || lpad(h, 8, '0'))::bit(32)::int AS first
            FROM unnest(string_to_array('0660,06F0,07C0,0966,09E6,0A66,0AE6,0B66,0BE6,0C66,0CE6,0D66,0DE6,0E50,0ED0,0F20,'
              || '1040,1090,17E0,1810,1946,19D0,1A80,1A90,1B50,1BB0,1C40,1C50,A620,A8D0,A900,A9D0,A9F0,AA50,ABF0,FF10,'
              || '104A0,10D30,10D40,11066,110F0,11136,111D0,112F0,11450,114D0,11650,116C0,116D0,116DA,11730,118E0,11950,'
              || '11BF0,11C50,11D50,11DA0,11DE0,11F50,16130,16A60,16AC0,16B50,16D70,1CCF0,1D7CE,1D7D8,1D7E2,1D7EC,1D7F6,'
              || '1E140,1E2F0,1E4F0,1E5F1,1E950,1FBF0', ',')) AS h) AS z,
         generate_series(0, 9) AS d(n)
$$;
REVOKE EXECUTE ON FUNCTION admin.ascii_digits(text) FROM PUBLIC, anon, authenticated, service_role;

-- A note as it is checked and stored: zero-width, format and control characters removed (Cc that is not whitespace,
-- Cf, Default_Ignorable_Code_Point), then every run of Unicode whitespace (White_Space) one space, then trimmed. So
-- "1<U+200B>2<U+200B>3..." is read as "123..." and a note of tabs is empty. The browser cleans with the same two lists
-- (cleanNote, frontends/admin/src/lib/atlas-exclusion.ts; its test checks them against Unicode's properties).
CREATE FUNCTION admin.clean_note(p_text text) RETURNS text
  LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog AS $$
  SELECT btrim(regexp_replace(regexp_replace(p_text,
    '[\u0001-\u0008\u000E-\u001F\u007F-\u0084\u0086-\u009F\u00AD\u034F\u0600-\u0605\u061C\u06DD\u070F\u0890-\u0891\u08E2\u115F-\u1160\u17B4-\u17B5\u180B-\u180F\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFE00-\uFE0F\uFEFF\uFFA0\uFFF0-\uFFFB\U000110BD\U000110CD\U00013430-\U0001343F\U0001BCA0-\U0001BCA3\U0001D173-\U0001D17A\U000E0000-\U000E0FFF]',
    '', 'g'),
    '[\u0009-\u000D\u0020\u0085\u00A0\u1680\u2000-\u200A\u2028-\u2029\u202F\u205F\u3000]+', ' ', 'g'), ' ')
$$;
REVOKE EXECUTE ON FUNCTION admin.clean_note(text) FROM PUBLIC, anon, authenticated, service_role;

-- The browser's record-number rule (looksLikeRecordNumber, frontends/admin/src/lib/atlas-file-name.ts): seven decimal
-- digits with nothing but separators between them, a separator being anything that is not a letter or a digit. NFKC and
-- every Unicode decimal digit read as its ASCII digit (admin.ascii_digits), then everything that is neither a letter nor
-- an ASCII digit removed. A letter is [[:alpha:]] in the pg_c_utf8 collation (PostgreSQL 17: Unicode's Alphabetic
-- property, whatever the database's locale). It differs from the browser's \p{L} only on characters no note types: a
-- combining vowel sign or a letter-like numeral (Alphabetic, not a letter) joins digits here as a letter would, and a
-- letter newer than the database's Unicode version separates them. admin.looks_like_mrn (0050) is unchanged.
CREATE FUNCTION admin.looks_like_record_number(p_text text) RETURNS boolean
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, admin, pg_temp AS $$
  SELECT coalesce(regexp_replace(admin.ascii_digits(p_text) COLLATE pg_c_utf8, '[^[:alpha:]0-9]+', '', 'g') ~ '[0-9]{7}', false)
$$;
REVOKE EXECUTE ON FUNCTION admin.looks_like_record_number(text) FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE admin.visit_atlas_exclusion (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id   uuid NOT NULL REFERENCES admin.client,
  visit_id    uuid NOT NULL,
  -- The tube's marks numbered 1, 2, 3...: admin.set_visit_atlas_exclusion writes the next one. The current mark is the
  -- highest; two writers extending the same history write the same number and the second is refused.
  seq         integer NOT NULL CHECK (seq >= 1),
  excluded    boolean NOT NULL,
  reason      text,
  note        text NOT NULL,
  created_by  uuid REFERENCES auth.users,
  created_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT visit_atlas_exclusion_reason CHECK (
    CASE WHEN excluded
         THEN reason IS NOT NULL AND reason IN ('sample_not_usable', 'wrong_tube_or_label', 'protocol_not_followed', 'withdrawn', 'other')
         ELSE reason IS NULL END),
  CONSTRAINT visit_atlas_exclusion_note CHECK (note = admin.clean_note(note) AND char_length(note) BETWEEN 10 AND 280),
  CONSTRAINT visit_atlas_exclusion_seq UNIQUE (visit_id, seq),
  FOREIGN KEY (visit_id, client_id) REFERENCES admin.visit (id, client_id)
);
CREATE INDEX visit_atlas_exclusion_client ON admin.visit_atlas_exclusion (client_id);

CREATE FUNCTION admin.refuse_visit_atlas_exclusion_update() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, admin, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'admin.visit_atlas_exclusion is append-only: a mark is never changed' USING ERRCODE = 'insufficient_privilege';
END $$;
REVOKE EXECUTE ON FUNCTION admin.refuse_visit_atlas_exclusion_update() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER refuse_update BEFORE UPDATE ON admin.visit_atlas_exclusion FOR EACH ROW EXECUTE FUNCTION admin.refuse_visit_atlas_exclusion_update();
CREATE TRIGGER refuse_delete BEFORE DELETE ON admin.visit_atlas_exclusion FOR EACH ROW EXECUTE FUNCTION admin.refuse_delete();
CREATE TRIGGER refuse_truncate BEFORE TRUNCATE ON admin.visit_atlas_exclusion FOR EACH STATEMENT EXECUTE FUNCTION admin.refuse_delete();
CREATE TRIGGER zz_audit AFTER INSERT OR UPDATE ON admin.visit_atlas_exclusion FOR EACH ROW EXECUTE FUNCTION admin.record_audit();
ALTER TABLE admin.visit_atlas_exclusion ENABLE ROW LEVEL SECURITY;
CREATE POLICY visit_atlas_exclusion_read ON admin.visit_atlas_exclusion FOR SELECT TO authenticated USING (admin.is_lab_staff(auth.uid()));
REVOKE ALL ON admin.visit_atlas_exclusion FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON admin.visit_atlas_exclusion TO authenticated;

-- Exclude (p_excluded true, with a reason) or include again (false, no reason) a tube; both need a note, cleaned before
-- its checks and stored cleaned. Writes the next seq of the tube. Answers the row written. The refusals never repeat the
-- note.
CREATE FUNCTION admin.set_visit_atlas_exclusion(p_visit_id uuid, p_excluded boolean, p_reason text, p_note text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE v admin.visit; current_mark admin.visit_atlas_exclusion; saved admin.visit_atlas_exclusion; v_note text := admin.clean_note(p_note);
BEGIN
  PERFORM admin.require_lab_writer('exclude a tube from the Atlas');
  IF p_excluded IS NULL THEN RAISE EXCEPTION 'Say whether the tube is excluded from the Atlas' USING ERRCODE = '22023'; END IF;
  IF p_excluded AND (p_reason IS NULL
      OR p_reason NOT IN ('sample_not_usable', 'wrong_tube_or_label', 'protocol_not_followed', 'withdrawn', 'other')) THEN
    RAISE EXCEPTION 'Choose a reason from the list' USING ERRCODE = '22023';
  END IF;
  IF NOT p_excluded AND p_reason IS NOT NULL THEN
    RAISE EXCEPTION 'Including a tube again takes a note, not a reason' USING ERRCODE = '22023';
  END IF;
  IF v_note IS NULL OR char_length(v_note) < 10 THEN
    RAISE EXCEPTION 'Write a note of at least 10 characters' USING ERRCODE = '22023';
  END IF;
  IF char_length(v_note) > 280 THEN RAISE EXCEPTION 'A note is 280 characters at most' USING ERRCODE = '22023'; END IF;
  IF admin.looks_like_record_number(v_note) THEN
    RAISE EXCEPTION 'A note must not contain a medical record number' USING ERRCODE = '22023';
  END IF;
  -- The visit after its patient, as every writer of a visit (0051). Locked, never updated.
  v := admin.lock_atlas_visit(p_visit_id);
  IF v.archived_at IS NOT NULL THEN RAISE EXCEPTION 'This tube is archived: it cannot change' USING ERRCODE = '55000'; END IF;
  SELECT * INTO current_mark FROM admin.visit_atlas_exclusion WHERE visit_id = v.id ORDER BY seq DESC LIMIT 1;
  IF p_excluded THEN
    IF current_mark.excluded THEN RAISE EXCEPTION 'This tube is already excluded from the Atlas' USING ERRCODE = '55000'; END IF;
    IF NOT ('behaviour_atlas' = ANY(v.requested_for)) THEN
      RAISE EXCEPTION 'Only a tube requested for the Atlas can be excluded from it' USING ERRCODE = '55000';
    END IF;
  ELSIF current_mark.excluded IS NOT TRUE THEN
    RAISE EXCEPTION 'This tube is not excluded from the Atlas' USING ERRCODE = '55000';
  END IF;
  -- The next number after the current mark (the visit is locked; the unique (visit_id, seq) refuses a second writer).
  INSERT INTO admin.visit_atlas_exclusion (client_id, visit_id, seq, excluded, reason, note, created_by)
    VALUES (v.client_id, v.id, coalesce(current_mark.seq, 0) + 1, p_excluded, p_reason, v_note, auth.uid())
    RETURNING * INTO saved;
  RETURN jsonb_build_object('seq', saved.seq, 'excluded', saved.excluded, 'reason', saved.reason, 'note', saved.note,
                            'created_by', saved.created_by, 'created_at', saved.created_at);
END $$;

REVOKE EXECUTE ON FUNCTION admin.set_visit_atlas_exclusion(uuid, boolean, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.set_visit_atlas_exclusion(uuid, boolean, text, text) TO authenticated;

-- ---------------------------------------------------------------- 2. request for Lipidomics

ALTER TABLE admin.visit
  DROP CONSTRAINT visit_requested_for_allowed,
  ADD CONSTRAINT visit_requested_for_allowed CHECK (requested_for <@ ARRAY['behaviour_atlas', 'partner_centre', 'lipidomics']),
  ADD COLUMN lipidomics_requested_by uuid REFERENCES auth.users,
  ADD COLUMN lipidomics_requested_at timestamptz,
  ADD CONSTRAINT visit_lipidomics_request_stamped CHECK (('lipidomics' = ANY(requested_for)) = (lipidomics_requested_at IS NOT NULL)
                                                        AND (lipidomics_requested_at IS NOT NULL OR lipidomics_requested_by IS NULL));

-- Who asked for Lipidomics and when: written here only, the first time 'lipidomics' appears in requested_for.
CREATE FUNCTION admin.stamp_lipidomics_request() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE had boolean := TG_OP = 'UPDATE' AND 'lipidomics' = ANY(OLD.requested_for);
BEGIN
  IF (TG_OP = 'INSERT' AND (NEW.lipidomics_requested_by IS NOT NULL OR NEW.lipidomics_requested_at IS NOT NULL))
     OR (TG_OP = 'UPDATE' AND (NEW.lipidomics_requested_by, NEW.lipidomics_requested_at)
                              IS DISTINCT FROM (OLD.lipidomics_requested_by, OLD.lipidomics_requested_at)) THEN
    RAISE EXCEPTION 'Who asked for Lipidomics and when are written by the database; they cannot be written' USING ERRCODE = '428C9';
  END IF;
  IF had AND NOT ('lipidomics' = ANY(NEW.requested_for)) THEN
    RAISE EXCEPTION 'A Lipidomics request is kept: it cannot be removed' USING ERRCODE = '55000';
  END IF;
  IF NOT had AND 'lipidomics' = ANY(NEW.requested_for) THEN
    NEW.lipidomics_requested_by := auth.uid();
    NEW.lipidomics_requested_at := clock_timestamp();
  END IF;
  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION admin.stamp_lipidomics_request() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER stamp_lipidomics_request BEFORE INSERT OR UPDATE ON admin.visit
  FOR EACH ROW EXECUTE FUNCTION admin.stamp_lipidomics_request();

-- The patient page's "Request for Lipidomics": adds it to the tube's requests (merged as a reception does). Asking
-- again writes nothing. Answers the requests and who asked for Lipidomics and when.
CREATE FUNCTION admin.request_visit_lipidomics(p_visit_id uuid) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE v admin.visit;
BEGIN
  PERFORM admin.require_lab_writer('request a tube for Lipidomics');
  v := admin.lock_atlas_visit(p_visit_id);
  IF v.archived_at IS NOT NULL THEN RAISE EXCEPTION 'This tube is archived: it cannot change' USING ERRCODE = '55000'; END IF;
  IF NOT ('lipidomics' = ANY(v.requested_for)) THEN
    v := admin.merge_visit_requests(v.id, NULL, ARRAY['lipidomics'], NULL);
  END IF;
  RETURN jsonb_build_object('requested_for', to_jsonb(v.requested_for), 'lipidomics_requested_by', v.lipidomics_requested_by,
                            'lipidomics_requested_at', v.lipidomics_requested_at);
END $$;

REVOKE EXECUTE ON FUNCTION admin.request_visit_lipidomics(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.request_visit_lipidomics(uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
