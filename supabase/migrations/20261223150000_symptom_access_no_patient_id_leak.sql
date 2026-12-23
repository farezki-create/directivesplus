-- verify_symptom_shared_access renvoyait l'identifiant du patient même quand
-- l'identité saisie ne correspondait pas : un code seul suffisait à l'obtenir.
-- En cas d'échec, plus aucune information n'est renvoyée, que le code soit
-- inconnu ou que l'identité soit fausse.
CREATE OR REPLACE FUNCTION public.verify_symptom_shared_access(
  input_access_code text,
  input_last_name text,
  input_first_name text,
  input_birth_date date
)
RETURNS TABLE(patient_id uuid, access_granted boolean, patient_info jsonb)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_patient_id UUID;
  v_profile RECORD;
BEGIN
  SELECT DISTINCT st.patient_id INTO v_patient_id
  FROM public.symptom_tracking st
  WHERE st.symptome_access_code = input_access_code
    AND (st.shared_access_expires_at IS NULL OR st.shared_access_expires_at > now())
  LIMIT 1;

  IF v_patient_id IS NOT NULL THEN
    SELECT * INTO v_profile FROM public.profiles WHERE id = v_patient_id;

    IF v_profile.last_name = input_last_name
       AND v_profile.first_name = input_first_name
       AND v_profile.birth_date = input_birth_date THEN
      RETURN QUERY
      SELECT
        v_patient_id,
        true,
        jsonb_build_object(
          'first_name', v_profile.first_name,
          'last_name', v_profile.last_name,
          'birth_date', v_profile.birth_date
        );
      RETURN;
    END IF;
  END IF;

  RETURN QUERY SELECT NULL::UUID, false, NULL::JSONB;
END;
$function$;
