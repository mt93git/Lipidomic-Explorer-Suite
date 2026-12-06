-- Revisión u21b (2026-12-06). 0001-0061 no se editan nunca; todo aquí es aditivo y reemplaza dos funciones con la misma
-- firma (CREATE OR REPLACE conserva sus permisos y las políticas que las llaman). No cambia ninguna fila.
--
-- 1. Hallazgo 1: un archivo unido a una versión del dataset (dataset_id puesto) lo ve el cliente SOLO mientras esa
--    versión está publicada (released) y sin archivar. withdraw_dataset y supersede_dataset (0007/0008) cambian el estado
--    y archivan la versión en la misma sentencia, así que desde ese commit los archivos de la versión dejan de verse,
--    retire o no la app el archivo después (release.ts, que queda como limpieza), y una copia tardía de una versión
--    anterior que el personal confirma y muestra sigue oculta. La regla vive en admin.client_sees_deliverable, que decide
--    la fila (deliverable_read), su objeto en admin-files (is_client_deliverable_object, política
--    admin_files_client_deliverable_read) y por tanto la ruta de descarga. Se conservan todas las condiciones de 0059.
--    Un archivo sin versión (del pedido): la regla de siempre. El personal del lab lee filas y objetos por sus propias
--    políticas (sin cambios).
-- 2. Hallazgo 5: admin.apply_clinical_rows (el cuerpo de 0051, que usan apply_clinical y sync_clinical_workbook) nunca
--    pone día a la visita de un donante. El donante se reconoce por la forma estándar de su código guardado (admin.person_standard_code de 0061, Donor-<n>)
--    (los prefijos D y Donor con mayúsculas o minúsculas y cualquier separador, como los lee patientKind en la app). Solo difiere
--    de patientKind en códigos con forma de número de historia, que la base de datos nunca guarda como código de paciente
--    (0050, 0055); con ellos todo sigue como hoy.
-- Ejecutarla dos veces no hace daño (solo CREATE OR REPLACE).

-- ---------------------------------------------------------------- 1. archivos de una versión retirada

-- La parte del cliente de la regla de lectura de 0059, más: un archivo unido a una versión necesita además que esa
-- versión esté publicada y sin archivar (las retiradas y sustituidas se archivan; una construida aún no está publicada).
CREATE OR REPLACE FUNCTION admin.client_sees_deliverable(d admin.deliverable) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, admin
  AS $$ SELECT d.visible_to_client AND d.archived_at IS NULL AND admin.is_client_member(auth.uid(), d.client_id)
               AND EXISTS (SELECT 1 FROM admin."order" o WHERE o.id = d.order_id AND o.archived_at IS NULL)
               AND (d.dataset_id IS NULL
                    OR (admin.is_pseudonymised_version(d.dataset_id) AND d.confirmed_at IS NOT NULL
                        AND EXISTS (SELECT 1 FROM admin.dataset v
                                     WHERE v.id = d.dataset_id AND v.status = 'released' AND v.archived_at IS NULL))) $$;

-- ---------------------------------------------------------------- 2. ningún día en la visita de un donante

-- El código guardado de un donante (la clave de persona "donor:<n>" de 0061). Interna: la llama apply_clinical_rows,
-- que corre dentro de apply_clinical y sync_clinical_workbook (SECURITY DEFINER).
CREATE OR REPLACE FUNCTION admin.is_donor_code(p_code text) RETURNS boolean
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, admin, pg_temp
  -- Solo la forma estándar Donor-<n> (0061): un código que solo empieza por texto de donante (Donor:case-7) es un paciente.
  AS $$ SELECT coalesce(admin.person_standard_code(p_code) COLLATE "C" ~ '^Donor-[0-9]+$', false) $$;
REVOKE EXECUTE ON FUNCTION admin.is_donor_code(text) FROM PUBLIC, anon, authenticated, service_role;

-- El bucle de 0051, más: se ignoran los visit_days de un donante. Misma firma; CREATE OR REPLACE conserva los permisos
-- de 0047.
CREATE OR REPLACE FUNCTION admin.apply_clinical_rows(p_client_id uuid, p_rows jsonb) RETURNS jsonb
  LANGUAGE plpgsql SET search_path = pg_catalog, admin, pg_temp AS $$
DECLARE r jsonb; d jsonb; p admin.patient; q admin.patient; v admin.visit; patients uuid[];
        v_disease text; v_diagnosis text; v_age int; v_sex text; v_hosp boolean; v_care text; v_died boolean; v_dtd int;
        v_day int; v_time text;
        n_patients int := 0; n_visits int := 0; n_times int := 0; n_conflicts int := 0; n_complete int := 0; n_unknown int := 0;
BEGIN
  IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'The clinical rows must be a list' USING ERRCODE = '22023'; END IF;
  patients := ARRAY(
    SELECT id FROM admin.patient
     WHERE client_id = p_client_id AND archived_at IS NULL
       AND lower(code) IN (SELECT lower(btrim(value ->> 'patient')) FROM jsonb_array_elements(p_rows))
     ORDER BY id FOR NO KEY UPDATE
  );
  FOR r IN SELECT value FROM jsonb_array_elements(p_rows) LOOP
    SELECT * INTO p FROM admin.patient
     WHERE id = ANY(patients) AND client_id = p_client_id
       AND lower(code) = lower(btrim(r ->> 'patient')) AND archived_at IS NULL;
    IF NOT FOUND THEN n_unknown := n_unknown + 1; CONTINUE; END IF;

    v_disease := nullif(btrim(r ->> 'disease_category'), '');
    v_diagnosis := nullif(btrim(r ->> 'diagnosis'), '');
    v_age := CASE WHEN jsonb_typeof(r -> 'age') = 'number' THEN least((r ->> 'age')::numeric, 90)::int END;
    v_sex := CASE WHEN r ->> 'sex' IN ('female', 'male', 'other') THEN r ->> 'sex' END;
    v_hosp := CASE WHEN jsonb_typeof(r -> 'hospitalized') = 'boolean' THEN (r ->> 'hospitalized')::boolean END;
    v_care := nullif(btrim(r ->> 'care_level'), '');
    v_died := CASE WHEN jsonb_typeof(r -> 'died_in_hospital') = 'boolean' THEN (r ->> 'died_in_hospital')::boolean END;
    v_dtd := CASE WHEN jsonb_typeof(r -> 'days_to_discharge') = 'number' THEN (r ->> 'days_to_discharge')::int END;
    n_conflicts := n_conflicts + admin.clinical_conflict(p.disease_category, v_disease) + admin.clinical_conflict(p.diagnosis, v_diagnosis)
      + admin.clinical_conflict(p.age::text, v_age::text) + admin.clinical_conflict(p.sex, v_sex)
      + admin.clinical_conflict(p.hospitalized::text, v_hosp::text) + admin.clinical_conflict(p.care_level, v_care)
      + admin.clinical_conflict(p.died_in_hospital::text, v_died::text) + admin.clinical_conflict(p.days_to_discharge::text, v_dtd::text);

    UPDATE admin.patient SET disease_category = coalesce(disease_category, v_disease), diagnosis = coalesce(diagnosis, v_diagnosis),
           age = coalesce(age, v_age), sex = coalesce(sex, v_sex), hospitalized = coalesce(hospitalized, v_hosp),
           care_level = coalesce(care_level, v_care), died_in_hospital = coalesce(died_in_hospital, v_died),
           days_to_discharge = coalesce(days_to_discharge, v_dtd)
     WHERE id = p.id
       AND (disease_category, diagnosis, age, sex, hospitalized, care_level, died_in_hospital, days_to_discharge)
           IS DISTINCT FROM (coalesce(disease_category, v_disease), coalesce(diagnosis, v_diagnosis), coalesce(age, v_age), coalesce(sex, v_sex),
                             coalesce(hospitalized, v_hosp), coalesce(care_level, v_care), coalesce(died_in_hospital, v_died), coalesce(days_to_discharge, v_dtd))
    RETURNING * INTO q;
    IF FOUND THEN n_patients := n_patients + 1; ELSE q := p; END IF;
    IF q.status <> 'complete' AND admin.patient_clinical_complete(q) THEN
      UPDATE admin.patient SET status = 'complete' WHERE id = q.id;
      n_complete := n_complete + 1;
    END IF;

    -- A pending visit of this patient gets the day of the draw the app matched (by the order's received date).
    -- 0062: nunca la visita de un donante (no tiene curso clínico, su tubo no tiene día): sus filas se ignoran, como
    -- las descarta la app (clinical-import.ts).
    FOR d IN SELECT value FROM jsonb_array_elements(CASE WHEN admin.is_donor_code(p.code) THEN '[]'::jsonb
                                                          ELSE coalesce(r -> 'visit_days', '[]') END) LOOP
      v_day := CASE WHEN jsonb_typeof(d -> 'day') = 'number' THEN (d ->> 'day')::int END;
      SELECT * INTO v FROM admin.visit WHERE id = (CASE WHEN d ->> 'visit_id' ~ '^[0-9a-f-]{36}$' THEN (d ->> 'visit_id')::uuid END)
                                          AND patient_id = p.id AND archived_at IS NULL FOR UPDATE;
      IF NOT FOUND OR v_day IS NULL OR v.day IS NOT NULL
         OR (v.tube_token IS NOT NULL AND v_day NOT BETWEEN 0 AND 999)
         OR EXISTS (SELECT 1 FROM admin.visit WHERE patient_id = p.id AND day = v_day) THEN
        n_conflicts := n_conflicts + 1;
        CONTINUE;
      END IF;
      UPDATE admin.visit SET day = v_day WHERE id = v.id;
      n_visits := n_visits + 1;
    END LOOP;

    -- Each draw's time of day goes on the patient's visit of that day.
    FOR d IN SELECT value FROM jsonb_array_elements(coalesce(r -> 'draws', '[]')) LOOP
      v_day := CASE WHEN jsonb_typeof(d -> 'day') = 'number' THEN (d ->> 'day')::int END;
      v_time := CASE WHEN d ->> 'collection_time' ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' THEN d ->> 'collection_time' END;
      IF v_day IS NULL OR v_time IS NULL THEN CONTINUE; END IF;
      SELECT * INTO v FROM admin.visit WHERE patient_id = p.id AND day = v_day AND archived_at IS NULL FOR UPDATE;
      IF NOT FOUND THEN CONTINUE; END IF;
      IF v.collection_time IS NULL THEN
        UPDATE admin.visit SET collection_time = v_time WHERE id = v.id;
        n_times := n_times + 1;
      ELSE
        n_conflicts := n_conflicts + admin.clinical_conflict(v.collection_time, v_time);
      END IF;
    END LOOP;
  END LOOP;
  RETURN jsonb_build_object('patients_updated', n_patients, 'visits_dated', n_visits, 'times_set', n_times,
                            'conflicts', n_conflicts, 'complete', n_complete, 'unknown', n_unknown);
END $$;

NOTIFY pgrst, 'reload schema';
