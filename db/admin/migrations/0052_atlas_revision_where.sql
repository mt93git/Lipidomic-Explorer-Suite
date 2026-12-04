-- The registry revision bump carries a WHERE clause (2026-12-04). 0001-0051 are never edited.
--
-- The API's sessions load safeupdate (the authenticator role's session_preload_libraries), which refuses an UPDATE or
-- DELETE with no WHERE clause, also inside a trigger function. 0051's admin.bump_atlas_registry_revision() updated its
-- one-row table with no WHERE: psql and the test database have no safeupdate, so every check passed, but through the
-- app every commit that inserted, changed or removed a visit, or changed a patient's code, client or archived state, or
-- a client's archived state, ended in "UPDATE requires a WHERE clause" (21000). Receive a tube, the visit's Atlas
-- request and the clinical workbook's collection times were all refused.
--
-- Same function, same owner, grants and triggers (CREATE OR REPLACE keeps them); the only change is the clause on the
-- table's one row. db/admin/test/safe_update.test.js now checks the body of every function of the schema for it.
CREATE OR REPLACE FUNCTION admin.bump_atlas_registry_revision() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, admin, pg_temp AS $$
BEGIN
  -- At commit, readers see the revision and its inputs together under MVCC.
  UPDATE admin.atlas_registry_revision
     SET revision = greatest(revision + 1, floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint)
   WHERE singleton;
  RETURN NULL;
END $$;
