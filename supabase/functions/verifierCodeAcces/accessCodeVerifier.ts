import { determineAccessType } from "./accessTypeUtils.ts";
import { logAccessAttempt } from "./loggingService.ts";
import { StandardResponse } from "./types.ts";

export interface PatientIdentity {
  firstName: string;
  lastName: string;
  birthDate: string; // AAAA-MM-JJ
}

const GENERIC_ERROR = "Informations incorrectes ou accès expiré";

/** Comparaison insensible à la casse, aux accents et aux espaces superflus. */
function normalizeName(value: unknown): string {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** Ramène une date (AAAA-MM-JJ, ISO complet ou JJ/MM/AAAA) à AAAA-MM-JJ. */
export function normalizeDate(value: unknown): string | null {
  const raw = String(value ?? "").trim();
  const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const fr = raw.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (fr) return `${fr[3]}-${fr[2]}-${fr[1]}`;
  return null;
}

function identityMatches(
  identity: PatientIdentity,
  firstName: unknown,
  lastName: unknown,
  birthDate: unknown
): boolean {
  return (
    normalizeName(firstName) === normalizeName(identity.firstName) &&
    normalizeName(lastName) === normalizeName(identity.lastName) &&
    normalizeDate(birthDate) === identity.birthDate
  );
}

async function loadUserDocuments(supabase: any, userId: string) {
  const { data: pdfDocuments, error: pdfDocsError } = await supabase
    .from("pdf_documents")
    .select("*")
    .eq("user_id", userId)
    .order("created_at", { ascending: false });

  if (pdfDocsError) {
    throw new Error("pdf_documents: " + pdfDocsError.message);
  }

  const { data: directivesDocuments, error: directivesDocsError } = await supabase
    .from("directives")
    .select("*")
    .eq("user_id", userId)
    .order("created_at", { ascending: false });

  if (directivesDocsError) {
    throw new Error("directives: " + directivesDocsError.message);
  }

  const authenticDirectives = (directivesDocuments || []).filter((doc: any) => {
    const content = doc.content;
    return !(
      content?.title?.toLowerCase().includes("test") ||
      content?.titre?.toLowerCase().includes("test") ||
      content?.content?.toLowerCase().includes("test") ||
      content?.contenu?.toLowerCase().includes("test") ||
      content?.created_for_institution_access === true
    );
  });

  return [
    ...(pdfDocuments || []).map((doc: any) => ({
      ...doc,
      file_type: doc.content_type || "application/pdf",
      source: "pdf_documents",
    })),
    ...authenticDirectives.map((doc: any) => ({
      id: doc.id,
      file_name: doc.content?.title || doc.content?.titre || "Directive anticipée",
      file_path: doc.id,
      created_at: doc.created_at,
      updated_at: doc.updated_at,
      description: "Directive anticipée authentique",
      content_type: "application/json",
      file_type: "directive",
      user_id: doc.user_id,
      content: doc.content,
      source: "directives",
    })),
  ];
}

/**
 * Vérifie un code d'accès. Le code seul ne suffit jamais : nom, prénom et
 * date de naissance doivent correspondre au dossier, et le code ne doit pas
 * être expiré.
 */
export async function verifyAccessCode(
  supabase: any,
  accessCode: string,
  identity: PatientIdentity,
  accessContext?: string
): Promise<StandardResponse> {
  const code = accessCode.trim();

  // 1. Profils partagés
  const { data: sharedProfiles, error: sharedProfileError } = await supabase
    .from("shared_profiles")
    .select("*")
    .eq("access_code", code);

  if (sharedProfileError) {
    throw new Error("shared_profiles: " + sharedProfileError.message);
  }

  const now = Date.now();
  const profile = (sharedProfiles || []).find(
    (p: any) =>
      identityMatches(identity, p.first_name, p.last_name, p.birthdate) &&
      (!p.expires_at || new Date(p.expires_at).getTime() > now)
  );

  if (profile) {
    const documents = await loadUserDocuments(supabase, profile.user_id);
    const accessTypeInfo = determineAccessType(accessContext);

    await logAccessAttempt(
      supabase,
      profile.user_id,
      true,
      `Accès par code (profil partagé ${profile.id}), documents: ${documents.length}`
    );

    return {
      success: true,
      dossier: {
        id: profile.id,
        userId: profile.user_id,
        isFullAccess: true,
        isDirectivesOnly: accessTypeInfo.isDirectivesOnly,
        isMedicalOnly: accessTypeInfo.isMedicalOnly,
        profileData: {
          first_name: profile.first_name,
          last_name: profile.last_name,
          birth_date: profile.birthdate,
        },
        contenu: {
          documents,
          patient: {
            nom: profile.last_name,
            prenom: profile.first_name,
            date_naissance: profile.birthdate,
          },
        },
      },
    };
  }

  // 2. Dossiers médicaux : l'identité est portée par contenu_dossier.patient
  const { data: dossiers, error: dossierError } = await supabase
    .from("dossiers_medicaux")
    .select("*")
    .eq("code_acces", code);

  if (dossierError) {
    throw new Error("dossiers_medicaux: " + dossierError.message);
  }

  const dossier = (dossiers || []).find((d: any) => {
    const patient = d.contenu_dossier?.patient;
    return (
      patient &&
      identityMatches(identity, patient.prenom, patient.nom, patient.date_naissance)
    );
  });

  if (dossier) {
    await logAccessAttempt(supabase, null, true, "Accès par code (dossier médical)", dossier.id);

    return {
      success: true,
      dossier: {
        id: dossier.id,
        isFullAccess: true,
        isDirectivesOnly: true,
        isMedicalOnly: false,
        contenu: dossier.contenu_dossier,
      },
    };
  }

  return { success: false, error: GENERIC_ERROR };
}
