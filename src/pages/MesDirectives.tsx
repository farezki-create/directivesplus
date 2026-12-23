
import React from "react";
import { useDirectivesDocuments } from "@/hooks/useDirectivesDocuments";
import { useAuth } from "@/contexts/AuthContext";
import { useSearchParams, Navigate } from "react-router-dom";
import AuthenticatedDirectivesView from "@/components/directives/AuthenticatedDirectivesView";
import DirectivesLoadingState from "@/components/documents/DirectivesLoadingState";
import { MesDirectivesSharedAccess } from "@/components/documents/MesDirectivesSharedAccess";
import { useDirectivesStore } from "@/store/directivesStore";
import Header from "@/components/Header";
import Footer from "@/components/Footer";
import type { Document } from "@/types/documents";

const MesDirectives = () => {
  const [searchParams] = useSearchParams();
  const sharedCode = searchParams.get('shared_code');
  const accessType = searchParams.get('access');
  const userId = searchParams.get('user');
  const { user, profile, isAuthenticated, isLoading: authLoading } = useAuth();
  
  const hasInstitutionAccess = sessionStorage.getItem('institutionAccess') === 'true';
  const { documents: storeDocuments } = useDirectivesStore();
  
  const {
    isLoading: documentsLoading,
    documents,
    showAddOptions,
    setShowAddOptions,
    documentToDelete,
    setDocumentToDelete,
    handleDownload,
    handlePrint,
    handleView,
    handleDelete,
    handleUploadComplete,
  } = useDirectivesDocuments();

  const [previewDocument, setPreviewDocument] = React.useState<string | null>(null);

  // Accès d'un tiers (soignant) par code : les documents vérifiés côté serveur
  // sont dans le store, sans session utilisateur.
  const isThirdPartyAccess = !isAuthenticated && storeDocuments.length > 0;
  const displayedDocuments = (isThirdPartyAccess ? storeDocuments : documents) as Document[];

  const shouldAllowAccess = (accessType === 'card' || hasInstitutionAccess) || isAuthenticated || isThirdPartyAccess;


  if (sharedCode) {
    return (
      <div className="min-h-screen bg-gray-50">
        <Header />
        <main className="container mx-auto py-8">
          <MesDirectivesSharedAccess />
        </main>
        <Footer />
      </div>
    );
  }

  if (authLoading || documentsLoading) {
    return (
      <div className="min-h-screen bg-gray-50">
        <Header />
        <main className="container mx-auto py-8">
          <DirectivesLoadingState />
        </main>
        <Footer />
      </div>
    );
  }

  if (!shouldAllowAccess) {
    return <Navigate to="/auth" replace />;
  }

  const handleUploadCompleteWrapper = () => {
    handleUploadComplete();
  };

  const handleViewDocument = (filePath: string, fileType?: string) => {
    setPreviewDocument(filePath);
  };

  const handlePreviewDownload = (filePath: string) => {
    const document = displayedDocuments.find(doc => doc.file_path === filePath);
    const fileName = document?.file_name || 'document.pdf';
    handleDownload(filePath, fileName);
  };

  const handlePreviewPrint = (filePath: string, fileType?: string) => {
    handlePrint(filePath, fileType);
  };

  const handleDeleteDocument = async (document: Document) => {
    await handleDelete(document.id);
  };

  return (
    <div className="min-h-screen bg-gray-50">
      <Header />
      <main className="container mx-auto py-8">
        <AuthenticatedDirectivesView
          user={user}
          profile={profile}
          documents={displayedDocuments}
          isLoading={documentsLoading}
          onView={handleViewDocument}
          onDownload={handleDownload}
          onPrint={handlePrint}
          onDelete={handleDeleteDocument}
          onUploadComplete={handleUploadCompleteWrapper}
          showAddOptions={showAddOptions}
          setShowAddOptions={setShowAddOptions}
          documentToDelete={documentToDelete}
          setDocumentToDelete={setDocumentToDelete}
          previewDocument={previewDocument}
          setPreviewDocument={setPreviewDocument}
          onPreviewDownload={handlePreviewDownload}
          onPreviewPrint={handlePreviewPrint}
          hideUploadForInstitution={hasInstitutionAccess || isThirdPartyAccess}
        />
      </main>
      <Footer />
    </div>
  );
};

export default MesDirectives;
