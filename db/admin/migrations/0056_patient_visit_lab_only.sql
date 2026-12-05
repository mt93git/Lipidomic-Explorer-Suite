-- Patients and visits are read by lab staff only (2026-12-04). 0001-0055 are never edited.
--
-- Decision of the project owner: a client-zone user does not read its own client's patients ("No, solo el
-- laboratorio"). 0043 gave admin.patient and admin.visit the policy admin.can_read_client(client_id) (lab staff, or a
-- member of the row's client); no later migration changed it, and no client-zone screen reads either table. Their SELECT
-- policies now take the predicate of the lab-only tables (visit_comment 0054, visit_atlas_exclusion 0055):
-- admin.is_lab_staff(auth.uid()), that is a live lab Owner, Admin or Operator, who sees every client as before; a lab
-- "member" is not lab staff and reads none (as before, unless it was also a client member). A client member reads zero
-- rows of both.
--
-- Nothing else changes: grants (SELECT to authenticated), the absence of write policies, triggers and every function.
-- The writers (receive_tube, assign_order_visits, the clinical sync, the Atlas setters) and admin.atlas_expectations are
-- SECURITY DEFINER and read as the owner, not under the caller's policies. No other table's policy, no view and no
-- invoker function a client can call reads either table (checked for 0056); a client's samples keep their visit_id.
-- Running it twice is harmless (DROP POLICY IF EXISTS, then the same CREATE).

DROP POLICY IF EXISTS patient_read ON admin.patient;
CREATE POLICY patient_read ON admin.patient FOR SELECT TO authenticated USING (admin.is_lab_staff(auth.uid()));

DROP POLICY IF EXISTS visit_read ON admin.visit;
CREATE POLICY visit_read ON admin.visit FOR SELECT TO authenticated USING (admin.is_lab_staff(auth.uid()));
