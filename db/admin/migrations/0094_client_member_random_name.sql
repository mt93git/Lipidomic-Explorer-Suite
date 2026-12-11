-- A client member without a name is never named by their email address (lab decision, 2026-12-10: "a name chosen at
-- random"). 0001-0093 are never edited.
--
-- 0023 named a member who accepted an invitation by the full name of the access request it came from, else by the name
-- the row already had, else by the invited email; its backfill did the same. The email then showed as a name to the
-- lab and to the client's other members (client_member_read, 0004), went to Nexo as the member's name (nexo_people,
-- 0022; the session token's display name) and stayed in the audit of every later change to the row.
--
-- 1. admin.random_member_name(client): "Member <word> <word>" from two fixed lists (16 x 24 = 384 names), chosen at
--    random among those no other member of that client has (with a number once all are taken). It never reads the
--    email or any other data about the person. Owner only: the trigger below and this file call it.
-- 2. admin.name_client_member() (0023's body): the access request's full name, else the name the row already has,
--    else a random name. A name that is an email address counts as no name (admin.looks_like_email_address, 0076, or
--    an "@" after NFKC, as 0081 reads a signer's name); so does a blank one. A name the person writes when accepting
--    (accept_invitation, 0069; accept_my_invitation, 0070) is written after this trigger, so it still replaces the
--    random one.
-- 3. Backfill: every member whose name is an email address (archived ones too) gets a random name, one row at a time
--    so that each draw sees the names given before it. Members with no name stay without one, as before. Each change
--    is audited like any other (zz_audit) and its "before" holds the old address: the Admin's audit log and its CSV
--    stop showing a client member's name that is an address (frontends/admin/src/lib/audit.ts, as 0089 did for
--    invitations). Production has no client members yet, so this only renames rows on staging.
-- 4. accept_invitation (0069's body) and accept_my_invitation (0070's body) refuse a name that is an address (22023,
--    as for a blank one), for lab and client invitations alike; the Admin's form says so before sending it.
--
-- Two members of one client get different names while a free one exists and their acceptances do not overlap; two
-- acceptances committing at the same moment, or a client past 384 members, can repeat a name (the ids stay distinct).
--
-- SECURITY DEFINER and grants as before; search_path pg_catalog, admin, pg_temp. Every UPDATE has a WHERE clause.
-- No role, membership, CURRENT_USER, SESSION_USER or SET ROLE is touched. Running it twice is harmless (OR REPLACE;
-- the backfill then finds no address).
--
-- Rollback (by hand, as the migration owner, in one transaction; no row is deleted, and names given here stay):
--   CREATE OR REPLACE FUNCTION admin.name_client_member() RETURNS trigger
--     LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$ <the body of 0023> $$;
--   CREATE OR REPLACE FUNCTION admin.accept_invitation(p_token text, p_user_id uuid, p_name text DEFAULT NULL)
--     RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp
--     AS $$ <0069's body> $$;
--   CREATE OR REPLACE FUNCTION admin.accept_my_invitation(p_token text, p_name text DEFAULT NULL)
--     RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp
--     AS $$ <0070's body> $$;
--   DROP FUNCTION admin.random_member_name(uuid);
--   NOTIFY pgrst, 'reload schema';

-- ---------------------------------------------------------------- 1. a random name

CREATE OR REPLACE FUNCTION admin.random_member_name(p_client_id uuid) RETURNS text
  LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE
  v_first constant text[] := ARRAY['Azure', 'Bright', 'Calm', 'Cedar', 'Copper', 'Coral', 'Golden', 'Ivory', 'Maple',
    'Misty', 'Quiet', 'Silver', 'Slate', 'Steady', 'Teal', 'Woodland'];
  v_second constant text[] := ARRAY['Badger', 'Bison', 'Crane', 'Dolphin', 'Falcon', 'Finch', 'Fox', 'Hare', 'Heron',
    'Kestrel', 'Lark', 'Lynx', 'Marten', 'Osprey', 'Otter', 'Owl', 'Plover', 'Raven', 'Seal', 'Sparrow', 'Tern',
    'Thrush', 'Walrus', 'Wren'];
  v_name text;
BEGIN
  -- One of the names no member of the client has yet, all equally likely; when all 384 are taken, one with a number.
  SELECT format('Member %s %s', f, s) INTO v_name
    FROM unnest(v_first) AS a(f), unnest(v_second) AS b(s)
   WHERE NOT EXISTS (SELECT 1 FROM admin.client_member m
                      WHERE m.client_id = p_client_id AND m.display_name = format('Member %s %s', f, s))
   ORDER BY random() LIMIT 1;
  RETURN coalesce(v_name, format('Member %s %s %s',
    v_first[1 + floor(random() * cardinality(v_first))::int],
    v_second[1 + floor(random() * cardinality(v_second))::int],
    1 + floor(random() * 9000)::int));
END $$;

-- ---------------------------------------------------------------- 2. naming on acceptance (0023's body)

CREATE OR REPLACE FUNCTION admin.name_client_member() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
BEGIN
  UPDATE admin.client_member m
     SET display_name = coalesce(
           (SELECT nullif(btrim(r.full_name), '') FROM admin.access_request r
             WHERE r.invitation_id = NEW.id AND NOT admin.looks_like_email_address(r.full_name)
               AND strpos(normalize(coalesce(r.full_name, ''), NFKC), '@') = 0),
           CASE WHEN NOT admin.looks_like_email_address(m.display_name)
                 AND strpos(normalize(coalesce(m.display_name, ''), NFKC), '@') = 0
                THEN nullif(btrim(m.display_name), '') END,
           admin.random_member_name(NEW.client_id))
   WHERE m.client_id = NEW.client_id AND m.user_id = NEW.accepted_by;
  RETURN NULL;
END $$;

-- ---------------------------------------------------------------- 3. backfill

-- One UPDATE per member, so each random draw sees the names given before it.
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT m.id, m.client_id FROM admin.client_member m
            WHERE admin.looks_like_email_address(m.display_name)
               OR strpos(normalize(coalesce(m.display_name, ''), NFKC), '@') > 0
            ORDER BY m.created_at, m.id
  LOOP
    -- Checked again: the row may have been renamed since the loop started.
    UPDATE admin.client_member SET display_name = admin.random_member_name(r.client_id)
     WHERE id = r.id AND (admin.looks_like_email_address(display_name)
                          OR strpos(normalize(coalesce(display_name, ''), NFKC), '@') > 0);
  END LOOP;
END $$;

-- ---------------------------------------------------------------- 4. a name that is an address is refused

-- 0069's body; a name that is an address is refused like a blank one.
CREATE OR REPLACE FUNCTION admin.accept_invitation(p_token text, p_user_id uuid, p_name text DEFAULT NULL) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE i admin.invitation; v_name text := admin.clinical_clean(p_name);
BEGIN
  IF p_name IS NOT NULL AND (v_name IS NULL OR char_length(v_name) > 120) THEN
    RAISE EXCEPTION 'Write your name (120 characters at most)' USING ERRCODE = '22023';
  END IF;
  IF admin.looks_like_email_address(v_name) OR strpos(normalize(coalesce(v_name, ''), NFKC), '@') > 0 THEN
    RAISE EXCEPTION 'Write your name, not an email address' USING ERRCODE = '22023';
  END IF;
  PERFORM admin.join_invitation(p_token, p_user_id);
  IF v_name IS NULL THEN RETURN; END IF;
  SELECT * INTO i FROM admin.invitation WHERE token_sha256 = admin.token_digest(p_token);
  IF i.lab_role IS NOT NULL THEN
    UPDATE admin.lab_staff SET display_name = v_name WHERE user_id = p_user_id;
  ELSE
    UPDATE admin.client_member SET display_name = v_name WHERE client_id = i.client_id AND user_id = p_user_id;
  END IF;
END $$;

-- 0070's body; a name that is an address is refused like a blank one.
CREATE OR REPLACE FUNCTION admin.accept_my_invitation(p_token text, p_name text DEFAULT NULL) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE i admin.invitation; v_name text := admin.clinical_clean(p_name);
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sign in to accept this invitation' USING ERRCODE = '42501'; END IF;
  IF p_name IS NOT NULL AND (v_name IS NULL OR char_length(v_name) > 120) THEN
    RAISE EXCEPTION 'Write your name (120 characters at most)' USING ERRCODE = '22023';
  END IF;
  IF admin.looks_like_email_address(v_name) OR strpos(normalize(coalesce(v_name, ''), NFKC), '@') > 0 THEN
    RAISE EXCEPTION 'Write your name, not an email address' USING ERRCODE = '22023';
  END IF;
  PERFORM admin.join_invitation(p_token, auth.uid());
  IF v_name IS NULL THEN RETURN; END IF;
  SELECT * INTO i FROM admin.invitation WHERE token_sha256 = admin.token_digest(p_token);
  IF i.lab_role IS NOT NULL THEN
    UPDATE admin.lab_staff SET display_name = v_name WHERE user_id = auth.uid();
  ELSE
    UPDATE admin.client_member SET display_name = v_name WHERE client_id = i.client_id AND user_id = auth.uid();
  END IF;
END $$;

-- ---------------------------------------------------------------- grants

REVOKE EXECUTE ON FUNCTION admin.random_member_name(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE EXECUTE ON FUNCTION admin.name_client_member() FROM PUBLIC, anon, authenticated, service_role;
REVOKE EXECUTE ON FUNCTION admin.accept_invitation(text, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.accept_invitation(text, uuid, text) TO service_role;
REVOKE EXECUTE ON FUNCTION admin.accept_my_invitation(text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION admin.accept_my_invitation(text, text) TO authenticated;

NOTIFY pgrst, 'reload schema';
