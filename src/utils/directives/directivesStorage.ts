
import { savePdfToDatabase } from "@/utils/pdfStorage";
import { supabase } from "@/integrations/supabase/client";

interface DirectivesStorageOptions {
  userId: string;
  pdfOutput: string | null;
  description: string;
  profileData?: any;
  redirectToViewer?: boolean;
}

export const saveDirectivesWithDualStorage = async (
  options: DirectivesStorageOptions
): Promise<{ success: boolean; error?: string; documentId?: string; accessCode?: string }> => {
  try {
    if (!options.pdfOutput) {
      throw new Error("Aucune donnée PDF n'a été générée. Veuillez réessayer.");
    }
    
    // 1. Enregistrer d'abord le nouveau document : en cas d'échec, l'ancien reste intact.
    const savedData = await savePdfToDatabase({
      userId: options.userId,
      pdfOutput: options.pdfOutput,
      description: options.description
    });

    const newDocumentId = savedData?.[0]?.id;
    if (!newDocumentId) {
      throw new Error("Le document n'a pas pu être enregistré. Vos directives précédentes sont conservées.");
    }

    // 2. Seulement ensuite, retirer les anciennes versions (jamais le document qui vient d'être créé).
    const { error: deleteError } = await supabase
      .from('pdf_documents')
      .delete()
      .eq('user_id', options.userId)
      .ilike('description', '%directives anticipées%')
      .neq('id', newDocumentId);

    if (deleteError) {
      console.warn("Anciennes versions non supprimées:", deleteError);
    }
    
    // 3. Sauvegarde dans le système d'accès par code (dossiers_medicaux)
    const { data: accessCodes, error: accessCodesError } = await supabase
      .from('document_access_codes')
      .select('access_code')
      .eq('user_id', options.userId)
      .eq('is_full_access', false)
      .order('created_at', { ascending: false })
      .limit(1);

    if (accessCodesError) {
      throw new Error("Impossible de lire le code d'accès: " + accessCodesError.message);
    }
    
    let accessCode: string;
    
    if (accessCodes && accessCodes.length > 0) {
      accessCode = accessCodes[0].access_code;
    } else {
      // Code tiré d'un générateur cryptographique, sans caractères ambigus (0/O, 1/I).
      const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
      const bytes = crypto.getRandomValues(new Uint8Array(10));
      accessCode = Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
      
      const { error: accessCodeError } = await supabase
        .from('document_access_codes')
        .insert({
          user_id: options.userId,
          access_code: accessCode,
          is_full_access: false
        });
      
      if (accessCodeError) {
        console.error("Erreur lors de la création du code d'accès:", accessCodeError);
        throw new Error("Impossible de créer un code d'accès: " + accessCodeError.message);
      }
    }
    
    const dossierContent = {
      patient: {
        nom: options.profileData?.last_name || "Non renseigné",
        prenom: options.profileData?.first_name || "Non renseigné",
        date_naissance: options.profileData?.birth_date || null,
        adresse: options.profileData?.address || "Non renseignée",
        telephone: options.profileData?.phone_number || "Non renseigné"
      },
      directives_anticipees: {
        contenu: options.pdfOutput,
        date_creation: new Date().toISOString(),
        type_document: "pdf",
        description: options.description
      }
    };
    
    const { data: existingDossier, error: existingDossierError } = await supabase
      .from("dossiers_medicaux")
      .select("id")
      .eq("code_acces", accessCode)
      .maybeSingle();

    if (existingDossierError) {
      throw new Error("Impossible de lire le dossier médical: " + existingDossierError.message);
    }
    
    if (existingDossier) {
      const { error: updateError } = await supabase
        .from("dossiers_medicaux")
        .update({ contenu_dossier: dossierContent })
        .eq("code_acces", accessCode);
      
      if (updateError) {
        console.error("Erreur lors de la mise à jour du dossier médical:", updateError);
        throw new Error("Impossible de mettre à jour le dossier médical: " + updateError.message);
      }
    } else {
      const { error: insertError } = await supabase
        .from("dossiers_medicaux")
        .insert({
          code_acces: accessCode,
          contenu_dossier: dossierContent
        });
      
      if (insertError) {
        console.error("Erreur lors de la création du dossier médical:", insertError);
        if (!insertError.message.includes("row-level security policy")) {
          throw new Error("Impossible de créer le dossier médical: " + insertError.message);
        }
      }
    }
    
    return { 
      success: true, 
      documentId: newDocumentId,
      accessCode
    };
  } catch (error: any) {
    console.error("Erreur lors du double enregistrement des directives:", error);
    return { 
      success: false, 
      error: error.message || "Une erreur s'est produite lors de l'enregistrement des directives" 
    };
  }
};

export const getDirectivesAccessCode = async (userId: string): Promise<string | null> => {
  try {
    const { data } = await supabase
      .from('document_access_codes')
      .select('access_code')
      .eq('user_id', userId)
      .eq('is_full_access', false)
      .order('created_at', { ascending: false })
      .limit(1);
    
    return data && data.length > 0 ? data[0].access_code : null;
  } catch (error) {
    console.error("Erreur lors de la récupération du code d'accès:", error);
    return null;
  }
};
