import { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.38.4";
import { DeletionOperationResult } from "./types.ts";

/**
 * Suppression des données d'un compte.
 *
 * La plupart des tables ont une clé étrangère ON DELETE CASCADE vers
 * auth.users : elles sont vidées, dans une seule transaction, par la
 * suppression du compte d'authentification. Ce module traite ce que cette
 * cascade ne couvre pas : tables sans clé étrangère, clés sans cascade (qui
 * bloqueraient la suppression du compte), dossiers liés par code d'accès et
 * fichiers du stockage.
 *
 * Toute erreur interrompt le traitement : le compte n'est supprimé que si
 * tout ce qui précède a réussi. L'opération peut être relancée sans risque.
 */

class StepError extends Error {
  constructor(public step: string, message: string) {
    super(`${step}: ${message}`);
  }
}

async function run(
  results: DeletionOperationResult[],
  step: string,
  query: PromiseLike<{ error: { message: string } | null }>
) {
  const { error } = await query;
  if (error) throw new StepError(step, error.message);
  results.push({ table: step, success: true });
}

async function selectIds(
  step: string,
  query: PromiseLike<{ data: any[] | null; error: { message: string } | null }>,
  column = "id"
): Promise<string[]> {
  const { data, error } = await query;
  if (error) throw new StepError(step, error.message);
  return (data || []).map((row) => row[column]).filter(Boolean);
}

/** Liste récursivement les fichiers d'un dossier d'un bucket. */
async function listFiles(supabase: SupabaseClient, bucket: string, folder: string, depth = 0): Promise<string[]> {
  if (depth > 5) return [];
  const paths: string[] = [];
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await supabase.storage.from(bucket).list(folder, { limit: 1000, offset });
    if (error) throw new StepError(`storage:${bucket}`, error.message);
    for (const entry of data || []) {
      const path = `${folder}/${entry.name}`;
      if (entry.id === null) {
        paths.push(...(await listFiles(supabase, bucket, path, depth + 1)));
      } else {
        paths.push(path);
      }
    }
    if (!data || data.length < 1000) break;
  }
  return paths;
}

async function deleteUserFiles(supabase: SupabaseClient, userId: string, results: DeletionOperationResult[]) {
  const { data: buckets, error } = await supabase.storage.listBuckets();
  if (error) throw new StepError("storage", error.message);

  for (const bucket of buckets || []) {
    const paths = await listFiles(supabase, bucket.id, userId);
    for (let i = 0; i < paths.length; i += 100) {
      const { error: removeError } = await supabase.storage.from(bucket.id).remove(paths.slice(i, i + 100));
      if (removeError) throw new StepError(`storage:${bucket.id}`, removeError.message);
    }
    results.push({ table: `storage:${bucket.id} (${paths.length})`, success: true });
  }
}

export async function deleteUserData(
  supabase: SupabaseClient,
  userId: string,
  email?: string | null
): Promise<DeletionOperationResult[]> {
  const results: DeletionOperationResult[] = [];

  // 1. Dossiers médicaux : reliés au compte uniquement par le code d'accès.
  // Seuls les codes de document_access_codes font foi (contrainte d'unicité :
  // un code ne peut appartenir qu'à un compte). Un code que l'utilisateur a pu
  // saisir librement ailleurs (shared_profiles, profil) ne prouve rien, et un
  // code également revendiqué par un autre compte n'est jamais utilisé.
  const ownCodes = await selectIds("document_access_codes", supabase.from("document_access_codes").select("access_code").eq("user_id", userId), "access_code");
  if (ownCodes.length > 0) {
    const claimedElsewhere = new Set([
      ...(await selectIds("shared_profiles", supabase.from("shared_profiles").select("access_code").in("access_code", ownCodes).neq("user_id", userId), "access_code")),
      ...(await selectIds("profiles", supabase.from("profiles").select("medical_access_code").in("medical_access_code", ownCodes).neq("id", userId), "medical_access_code")),
    ]);
    const codes = ownCodes.filter((code) => !claimedElsewhere.has(code));
    const dossierIds = codes.length > 0
      ? await selectIds("dossiers_medicaux", supabase.from("dossiers_medicaux").select("id").in("code_acces", codes))
      : [];
    if (dossierIds.length > 0) {
      await run(results, "logs_acces", supabase.from("logs_acces").delete().in("dossier_id", dossierIds));
      await run(results, "dossiers_medicaux", supabase.from("dossiers_medicaux").delete().in("id", dossierIds));
    }
  }

  // 2. Demandes d'accès rattachées aux données de l'utilisateur (clés sans cascade).
  const medicalDataIds = await selectIds("medical_data", supabase.from("medical_data").select("id").eq("user_id", userId));
  if (medicalDataIds.length > 0) {
    await run(results, "medical_data_access_requests", supabase.from("medical_data_access_requests").delete().in("medical_data_id", medicalDataIds));
  }
  const advanceDirectiveIds = await selectIds("advance_directives", supabase.from("advance_directives").select("id").eq("user_id", userId));
  if (advanceDirectiveIds.length > 0) {
    await run(results, "access_requests", supabase.from("access_requests").delete().in("directive_id", advanceDirectiveIds));
  }

  // 3. Suivi des symptômes et alertes (notifications avant contacts et suivi).
  for (const table of ["alert_notifications_sent", "patient_alert_contacts", "patient_alert_settings", "symptom_tracking", "symptomes", "alertes"]) {
    await run(results, table, supabase.from(table).delete().eq("patient_id", userId));
  }

  // 4. Tables sans cascade ou sans clé étrangère vers le compte.
  for (const table of ["feedback_responses", "uploaded_documents", "document_access_logs", "institution_access_logs"]) {
    await run(results, table, supabase.from(table).delete().eq("user_id", userId));
  }
  if (email) {
    await run(results, "user_otp", supabase.from("user_otp").delete().eq("email", email));
  }

  // 5. Fichiers du stockage (dossier au nom de l'identifiant utilisateur).
  await deleteUserFiles(supabase, userId, results);

  return results;
}
