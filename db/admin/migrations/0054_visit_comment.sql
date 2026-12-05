-- A comment on a tube (admin.visit), asked for by the people who receive tubes (Admin UX sweep 2026-12-04, U2).
--
-- The comment is the lab's internal note: it lives in its own table, admin.visit_comment, never in admin.visit (a client
-- member reads the visit rows of its own client, 0043; admin.visit gets no new column). One row per visit at most: the
-- text (280 characters at most, trimmed), who wrote it and when. Only lab staff read it (admin.is_lab_staff, the same
-- predicate as every lab-only table: 0004 instrument_read, 0046 clinical_workbook_sync_read), and nobody writes it
-- directly: the app role holds SELECT only. admin.set_visit_comment is its only writer, for the roles that receive
-- tubes (admin.require_lab_writer); it refuses a text that looks like a medical record number (admin.looks_like_mrn,
-- the same check as the app's, after any Unicode digit is read as its ASCII digit, as the browser counts them), and the
-- refusal never repeats what was typed. An empty comment clears the text, its author and its time (the row stays with
-- no text, as no row of the schema is ever deleted). It is written with an upsert whose update has a WHERE clause (the
-- API's sessions refuse an UPDATE without one, 0052). The audit trigger (record_audit) is NOT attached: the audit trail,
-- read by lab staff, never keeps the comment's text. 0001-0053 are never edited.

CREATE TABLE admin.visit_comment (
  visit_id   uuid PRIMARY KEY REFERENCES admin.visit,
  comment    text,
  comment_by uuid REFERENCES auth.users,
  comment_at timestamptz,
  CONSTRAINT visit_comment_text CHECK (comment = btrim(comment) AND char_length(comment) BETWEEN 1 AND 280),
  CONSTRAINT visit_comment_written CHECK ((comment IS NULL) = (comment_at IS NULL) AND (comment IS NOT NULL OR comment_by IS NULL))
);
CREATE TRIGGER refuse_delete BEFORE DELETE ON admin.visit_comment FOR EACH ROW EXECUTE FUNCTION admin.refuse_delete();
CREATE TRIGGER refuse_truncate BEFORE TRUNCATE ON admin.visit_comment FOR EACH STATEMENT EXECUTE FUNCTION admin.refuse_delete();
ALTER TABLE admin.visit_comment ENABLE ROW LEVEL SECURITY;
CREATE POLICY visit_comment_read ON admin.visit_comment FOR SELECT TO authenticated USING (admin.is_lab_staff(auth.uid()));
REVOKE ALL ON admin.visit_comment FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON admin.visit_comment TO authenticated;

CREATE FUNCTION admin.set_visit_comment(p_visit_id uuid, p_comment text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE v admin.visit; c admin.visit_comment; v_text text := nullif(btrim(p_comment), ''); v_digits text;
BEGIN
  PERFORM admin.require_lab_writer('comment on a tube');
  IF char_length(v_text) > 280 THEN
    RAISE EXCEPTION 'A comment is 280 characters at most' USING ERRCODE = '22023';
  END IF;
  -- The record-number check reads every decimal digit as its ASCII digit (only for the check; the text is stored as
  -- typed), so "１２３４５６７" or "١٢٣٤٥٦٧" is refused as the browser refuses it. NFKC as the browser does, then each
  -- run of Unicode decimal digits (\p{Nd}) by the code point of its zero: Arabic-Indic, Devanagari,
  -- Bengali ... full-width (FF10) and mathematical (1D7CE-1D7F6). admin.looks_like_mrn itself is unchanged.
  SELECT translate(normalize(v_text, NFKC), string_agg(chr(z.first + d.n), '' ORDER BY z.first, d.n), string_agg(d.n::text, '' ORDER BY z.first, d.n))
    INTO v_digits
    FROM (SELECT ('x' || lpad(h, 8, '0'))::bit(32)::int AS first
            FROM unnest(string_to_array('0660,06F0,07C0,0966,09E6,0A66,0AE6,0B66,0BE6,0C66,0CE6,0D66,0DE6,0E50,0ED0,0F20,'
              || '1040,1090,17E0,1810,1946,19D0,1A80,1A90,1B50,1BB0,1C40,1C50,A620,A8D0,A900,A9D0,A9F0,AA50,ABF0,FF10,'
              || '104A0,10D30,10D40,11066,110F0,11136,111D0,112F0,11450,114D0,11650,116C0,116D0,116DA,11730,118E0,11950,'
              || '11BF0,11C50,11D50,11DA0,11DE0,11F50,16130,16A60,16AC0,16B50,16D70,1CCF0,1D7CE,1D7D8,1D7E2,1D7EC,1D7F6,'
              || '1E140,1E2F0,1E4F0,1E5F1,1E950,1FBF0', ',')) AS h) AS z,
         generate_series(0, 9) AS d(n);
  IF admin.looks_like_mrn(v_digits) THEN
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

REVOKE EXECUTE ON FUNCTION admin.set_visit_comment(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.set_visit_comment(uuid, text) TO authenticated;

NOTIFY pgrst, 'reload schema';
