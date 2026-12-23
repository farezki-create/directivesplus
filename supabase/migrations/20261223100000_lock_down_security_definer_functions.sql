-- Verrouillage pré-déploiement des fonctions SECURITY DEFINER.
--
-- Constat (audit du 23/12/2026) : les 91 fonctions SECURITY DEFINER du schéma
-- public étaient exécutables par `anon` via /rest/v1/rpc, dont
-- get_user_by_email (ligne auth.users complète), validate_directive_access
-- (directives sans vérification du code) et secure_document_access (tout
-- document par simple UUID).
--
-- Cette migration ne supprime aucune fonction ni aucune donnée : service_role
-- garde EXECUTE partout, les Edge Functions continuent donc de fonctionner.
-- Les triggers ne sont pas affectés (EXECUTE n'est pas vérifié au déclenchement).

-- 1. Tout révoquer pour PUBLIC, anon et authenticated.
DO $$
DECLARE
  f regprocedure;
BEGIN
  FOR f IN
    SELECT p.oid::regprocedure
    FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace
      AND p.prosecdef
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
END $$;

-- 2. Fonctions appelées par les politiques RLS : elles doivent rester
--    exécutables par les rôles soumis à ces politiques.
GRANT EXECUTE ON FUNCTION public.has_role(uuid, public.app_role) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_admin() TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_current_user_admin() TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_user_admin() TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_user_admin(uuid) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.user_is_conversation_participant(uuid, uuid) TO anon, authenticated;

-- 3. Parcours d'accès par code utilisés par le front sans session
--    (soignant, institution, QR code). Chacun exige un code en paramètre,
--    sauf get_public_document qui exige un partage actif sur le document.
GRANT EXECUTE ON FUNCTION public.get_institution_directives_complete(text, text, date, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_symptom_shared_access(text, text, text, date) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_shared_documents_by_access_code(text, text, text, date) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_public_document(uuid) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.secure_document_access(uuid, text, inet, text, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_rate_limit_secure(text, text, integer, integer, inet, text) TO anon, authenticated;

-- 4. Fonctions appelées par le front pour un utilisateur connecté.
GRANT EXECUTE ON FUNCTION public.generate_institution_code() TO authenticated;
GRANT EXECUTE ON FUNCTION public.generate_patient_access_code() TO authenticated;
GRANT EXECUTE ON FUNCTION public.generate_symptom_access_code() TO authenticated;
GRANT EXECUTE ON FUNCTION public.institution_has_patient_access(text, text, text, date) TO authenticated;
GRANT EXECUTE ON FUNCTION public.log_security_event(text, uuid, inet, text, jsonb, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.log_security_event_secure(text, uuid, inet, text, jsonb, text, uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.log_security_event_enhanced(text, uuid, inet, text, jsonb, text, uuid, text) TO authenticated;

-- 5. secure_document_access accordait l'accès à tout document existant.
--    Désormais : propriétaire ou administrateur uniquement. Les accès tiers
--    passent par get_public_document (partage actif) ou les RPC à code.
CREATE OR REPLACE FUNCTION public.secure_document_access(
  p_document_id uuid,
  p_access_method text,
  p_ip_address inet DEFAULT NULL::inet,
  p_user_agent text DEFAULT NULL::text,
  p_session_id text DEFAULT NULL::text
)
RETURNS TABLE(id uuid, file_name text, file_path text, content_type text, user_id uuid, access_granted boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_document RECORD;
  v_access_granted BOOLEAN := FALSE;
  v_failure_reason TEXT;
BEGIN
  SELECT * INTO v_document
  FROM pdf_documents
  WHERE pdf_documents.id = p_document_id;

  IF NOT FOUND THEN
    v_failure_reason := 'Document not found';
  ELSIF auth.uid() IS NULL THEN
    v_failure_reason := 'Authentication required';
  ELSIF v_document.user_id = auth.uid() OR public.has_role(auth.uid(), 'admin'::public.app_role) THEN
    v_access_granted := TRUE;
  ELSE
    v_failure_reason := 'Not authorized';
  END IF;

  INSERT INTO medical_access_audit (
    user_id, resource_type, resource_id, access_method, ip_address,
    user_agent, access_granted, failure_reason, session_id
  ) VALUES (
    auth.uid(), 'pdf_document', p_document_id, p_access_method, p_ip_address,
    p_user_agent, v_access_granted, v_failure_reason, p_session_id
  );

  IF v_access_granted THEN
    RETURN QUERY
    SELECT v_document.id, v_document.file_name, v_document.file_path,
           v_document.content_type, v_document.user_id, v_access_granted;
  END IF;
END;
$function$;

-- 6. Politique anon sur pdf_documents : l'existence d'un code suffisait à
--    rendre le document listable, sans présenter le code.
DROP POLICY IF EXISTS "Public access via valid access codes" ON public.pdf_documents;

-- 7. Le trigger de validation des journaux lisait des colonnes absentes de
--    security_audit_logs (message_content, error_message) : toute insertion
--    échouait, le journal de sécurité était muet depuis juin 2025.
CREATE OR REPLACE FUNCTION public.validate_log_data()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_row jsonb := to_jsonb(NEW);
  v_pattern constant text := '(password|mot.de.passe|secret|token|api.key)';
BEGIN
  IF coalesce(v_row->>'message_content', '') ~* v_pattern
     OR coalesce(v_row->>'error_message', '') ~* v_pattern
     OR coalesce(v_row->>'user_agent', '') ~* v_pattern THEN
    RAISE EXCEPTION 'Sensitive data detected in log entry';
  END IF;

  RETURN NEW;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.validate_log_data() FROM PUBLIC, anon, authenticated;
