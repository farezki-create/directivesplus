-- get_shared_documents_by_access_code renvoie les documents partagés sur la
-- seule foi du code quand le nom et le prénom sont omis. Aucune page du site
-- n'en dépend : on retire l'accès aux visiteurs et aux comptes connectés.
REVOKE EXECUTE ON FUNCTION public.get_shared_documents_by_access_code(text, text, text, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_shared_documents_by_access_code(text, text, text, date) TO service_role;
