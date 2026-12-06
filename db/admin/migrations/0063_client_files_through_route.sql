-- A client's files only through the Admin's download route (2026-12-06). 0001-0062 are never edited.
--
-- Until now a client member could SELECT the Storage object of each deliverable they see (0021,
-- admin_files_client_deliverable_read, through admin.is_client_deliverable_object). Supabase Storage issues a signed URL
-- to anyone who may SELECT the object, for as long as the caller asks, and the URL keeps working after the file is
-- retired or its dataset version withdrawn, superseded or archived (0062). The policy was also keyed by the object
-- path, so a second live row at the same path (the same bytes and file name added again as a visible order file after
-- the first row was retired) reopened the object of the first (review of 2026-12-06, findings 1 and 2).
--
-- This migration drops that policy. A client member reads no object in admin-files directly any more. The Admin's
-- download route (frontends/admin/src/app/(workspace)/deliverables/[id]/route.ts) reads the deliverable ROW with the
-- client's own token, so RLS and admin.client_sees_deliverable (0059, 0062) still decide which file a client may have,
-- and only then takes that row's bytes with the server's service client, checking their size and sha256. Access is
-- therefore per row, never per path. Lab staff (admin_files_staff_read), Nexo (admin_files_nexo_read,
-- admin_files_nexo_reopen_read) and every write policy are unchanged; admin.is_client_deliverable_object stays (nothing
-- calls it after this). Signed URLs a client may already have minted are not revoked here: the app never minted any.
-- Running it twice is harmless.

DROP POLICY IF EXISTS admin_files_client_deliverable_read ON storage.objects;
